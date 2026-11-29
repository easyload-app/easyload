'use strict';
// Обновление самой программы из GitHub Releases. Компоненты (yt-dlp и др.) обновляет engine/components.js.
// В каждом выпуске лежит latest.json: версия и файл для каждой системы с размером и sha256
// (собирает scripts/release-manifest.mjs). Windows: установщик NSIS в тихом режиме.
// Mac: своя замена EasyLoad.app скриптом после выхода — без подписи Apple (dev/DECISIONS.md).
// Без Electron, покрыт тестами (test/updater.test.js).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

const REPO = 'easyload-app/easyload';
const MANIFEST = 'latest.json';
const HOUR = 3600_000;

// Ждёт выхода EasyLoad, ставит новую .app на место старой, при неудаче возвращает старую.
// $1 — pid, $2 — новая .app, $3 — где стоит программа, $4 — 1, если запустить снова.
const MAC_SCRIPT = `#!/bin/sh
pid="$1"; new="$2"; app="$3"
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i+1)); [ "$i" -gt 600 ] && exit 1
  sleep 0.3
done
old="$app.old-$$"
mv "$app" "$old" || exit 1
if mv "$new" "$app"; then rm -rf "$old"; else mv "$old" "$app"; fi
xattr -dr com.apple.quarantine "$app" 2>/dev/null
[ "$4" = 1 ] && open "$app"
exit 0
`;

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim());
  return m ? { nums: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.') : [] } : null;
}

// > 0, если a новее b. «3.0.0-dev» старше «3.0.0». Непонятная версия новой не считается.
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn && +p !== +q) return +p - +q;
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

// Файл выпуска для этой системы. Windows ARM работает через эмуляцию x64.
function pickFile(manifest, platform, arch) {
  const keys = platform === 'win32' ? ['win-x64', 'win'] : platform === 'darwin' ? [`mac-${arch}`, 'mac'] : [];
  const files = (manifest && manifest.files) || {};
  for (const k of keys) {
    const f = files[k];
    if (f && /^[\w.-]+$/.test(f.name || '') && Number.isInteger(f.size) && f.size > 0 &&
        /^[0-9a-f]{64}$/i.test(f.sha256 || '')) return { ...f, sha256: f.sha256.toLowerCase() };
  }
  return null;
}

// /Applications/EasyLoad.app/Contents/MacOS/EasyLoad → /Applications/EasyLoad.app
function macBundle(execPath) {
  const p = path.resolve(execPath, '..', '..', '..');
  return p.endsWith('.app') ? p : null;
}

function dittoExtract(zipFile, out) {
  return new Promise((res, rej) => childProcess.execFile('ditto', ['-x', '-k', zipFile, out],
    (err, _o, stderr) => (err ? rej(new Error(`ditto: ${stderr || err.message}`)) : res())));
}

const errText = (e) => [e && e.name, e && e.message, e && e.code, e && e.cause && e.cause.code].filter(Boolean).join(' ');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function createUpdater({ version, dir, platform = process.platform, arch = process.arch, appPath = null,
  fetch = globalThis.fetch, spawn = childProcess.spawn, extractApp = dittoExtract, log = () => {},
  github = 'https://github.com', repo = REPO, userAgent = 'EasyLoad', isBusy = () => false,
  lastActivity = () => 0, quit = () => {}, dryRun = false, every = 6 * HOUR, idleMs = 10 * 60_000,
  pid = process.pid, now = Date.now, retryDelay = 2000 }) {
  const UPD = path.join(dir, 'update');
  const headers = { 'User-Agent': userAgent };
  // show — показывать окно с прогрессом; blocked — почему обновиться нельзя
  const ST = { state: 'idle', show: false, version: '', done: 0, total: 0, speed: 0, eta: null, blocked: '' };
  const set = (kw) => Object.assign(ST, kw);
  let ready = null;      // { version, path } — скачано и проверено
  let applied = false;
  let running = null;
  let lastCheck = 0;

  function cleanup() {
    try { fs.rmSync(UPD, { recursive: true, force: true }); } catch (e) { log('update cleanup:', e.code || e.message); }
  }

  // Mac: заменить программу можно, только если она лежит в обычной папке и туда можно писать
  function blockedReason() {
    if (platform === 'win32') return '';
    if (platform !== 'darwin' || !appPath || !appPath.endsWith('.app')) return 'platform';
    if (/\/AppTranslocation\//.test(appPath) || appPath.startsWith('/Volumes/')) return 'location';
    try {
      fs.accessSync(path.dirname(appPath), fs.constants.W_OK);
      fs.accessSync(appPath, fs.constants.W_OK);
    } catch { return 'readonly'; }
    return '';
  }

  async function download(url, dest, file) {
    const ctl = new AbortController();
    let idle = setTimeout(() => ctl.abort(), 30_000);
    const hash = crypto.createHash('sha256');
    const samples = [];   // [время, байты] за последние 4 секунды — для скорости
    let got = 0;
    set({ done: 0, speed: 0, eta: null });
    try {
      const r = await fetch(url, { headers, signal: ctl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
      const out = fs.createWriteStream(dest);
      try {
        for await (const chunk of r.body) {
          clearTimeout(idle);
          idle = setTimeout(() => ctl.abort(), 30_000);
          got += chunk.length;
          if (got > file.size) throw new Error(`файл больше ожидаемого: ${url}`);
          hash.update(chunk);
          if (!out.write(chunk)) await new Promise(res => out.once('drain', res));
          const t = now();
          samples.push([t, got]);
          while (samples.length && t - samples[0][0] > 4000) samples.shift();
          const [t1, b1] = samples[0], [t2, b2] = samples[samples.length - 1];
          const speed = t2 > t1 ? (b2 - b1) / ((t2 - t1) / 1000) : 0;
          set({ done: got, speed, eta: speed > 0 ? (file.size - got) / speed : null });
        }
      } finally {
        await new Promise((res, rej) => out.end(err => (err ? rej(err) : res())));
      }
    } finally { clearTimeout(idle); }
    if (got !== file.size) throw new Error(`обрыв загрузки: ${got} из ${file.size}`);
    if (hash.digest('hex') !== file.sha256) throw new Error('контрольная сумма не совпала');
  }

  async function doCheck(show) {
    lastCheck = now();
    if (ready || applied) return false;
    const blocked = blockedReason();
    if (blocked === 'platform') return false;

    const r = await fetch(`${github}/${repo}/releases/latest/download/${MANIFEST}`,
      { headers, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${MANIFEST}`);
    const man = JSON.parse(await r.text());
    if (compareVersions(man.version, version) <= 0) { log('update: up to date', version, 'latest', man.version); return false; }
    const file = pickFile(man, platform, arch);
    if (!file) { log('update: no file for', platform, arch, 'in', man.version); return false; }
    if (blocked) { log('update', man.version, 'blocked:', blocked, appPath); set({ blocked }); return false; }

    // тег берём из адреса, куда GitHub перенаправил /latest/
    const m = /\/releases\/download\/([^/]+)\//.exec(r.url || '');
    const tag = m ? decodeURIComponent(m[1]) : `v${man.version}`;
    const url = `${github}/${repo}/releases/download/${encodeURIComponent(tag)}/${file.name}`;
    show = show && !isBusy();
    set({ state: 'downloading', show, version: man.version, done: 0, total: file.size, speed: 0, eta: null });
    log('update', version, '->', man.version, 'download', url, show ? 'with window' : 'in background');

    cleanup();
    fs.mkdirSync(UPD, { recursive: true });
    const dest = path.join(UPD, file.name);
    for (let attempt = 1; ; attempt++) {
      try { await download(url, dest + '.part', file); break; } catch (e) {
        log('update download attempt', attempt, 'failed:', errText(e));
        if (attempt >= 3) throw e;
        await sleep(retryDelay);
      }
    }
    fs.renameSync(dest + '.part', dest);

    let target = dest;
    if (platform === 'darwin') {
      set({ state: 'installing', eta: 0 });
      const out = path.join(UPD, 'app');
      await extractApp(dest, out);
      const name = fs.readdirSync(out).find(n => n.endsWith('.app'));
      if (!name || !fs.existsSync(path.join(out, name, 'Contents', 'MacOS'))) throw new Error('в архиве нет программы');
      target = path.join(out, name);
      fs.rmSync(dest, { force: true });
    }
    ready = { version: man.version, path: target };
    set({ state: 'ready' });
    log('update ready', man.version);
    if (show && apply({ relaunch: true })) return true;
    set({ show: false });
    return true;
  }

  // Проверить и скачать. show — сразу показать окно и перезапустить (при запуске программы).
  function check({ show = false } = {}) {
    if (running) return running;
    running = doCheck(show).catch(e => {
      log('update failed:', errText(e));
      ready = null;
      set({ state: 'idle', show: false });
      cleanup();
      return false;
    }).finally(() => { running = null; });
    return running;
  }

  // Поставить скачанное. relaunch — сразу перезапустить программу, иначе обновится при следующем запуске.
  function apply({ relaunch, force = false }) {
    if (!ready || applied || (!force && isBusy())) return false;
    applied = true;
    set({ state: 'installing', show: relaunch, eta: 0 });
    log('update apply', ready.version, relaunch ? 'and relaunch' : 'on quit', dryRun ? '(dry run)' : '');
    const failed = (e) => {
      log('update apply failed:', errText(e));
      applied = false;
      ready = null;
      set({ state: 'idle', show: false });
    };
    if (dryRun) {
      if (relaunch) setTimeout(() => { applied = false; ready = null; set({ state: 'idle', show: false }); }, 3000);
      return true;
    }
    let child;
    try {
      if (platform === 'win32') {
        child = spawn(ready.path, ['/S', '--updated', ...(relaunch ? ['--force-run'] : [])], { detached: true, stdio: 'ignore' });
      } else {
        const script = path.join(UPD, 'apply.sh');
        fs.writeFileSync(script, MAC_SCRIPT, { mode: 0o755 });
        child = spawn('/bin/sh', [script, String(pid), ready.path, appPath, relaunch ? '1' : '0'], { detached: true, stdio: 'ignore' });
      }
    } catch (e) { failed(e); return false; }
    child.once('error', failed);
    // окно успевает показать «перезапускаем»
    if (relaunch) child.once('spawn', () => setTimeout(() => { if (applied) quit(); }, 800));
    child.unref();
    return true;
  }

  // Раз в минуту: пора ли проверить и можно ли поставить скачанное (нет загрузок, 10 минут без действий).
  function tick() {
    if (now() - lastCheck >= every && !isBusy() && !running) check();
    if (!ready || applied || ST.state !== 'ready') return false;
    if (isBusy() || now() - lastActivity() < idleMs) return false;
    return apply({ relaunch: true });
  }

  function start({ show = false } = {}) {
    cleanup();   // остатки прошлого обновления
    const p = check({ show });
    const timer = setInterval(tick, 60_000);
    timer.unref?.();
    return p;
  }

  // Программа закрывается: скачанное ставим без перезапуска.
  function onQuit() { if (ready && !applied) apply({ relaunch: false, force: true }); }

  return { start, check, tick, apply, onQuit, state: () => ({ ...ST }) };
}

module.exports = { createUpdater, compareVersions, pickFile, macBundle, MAC_SCRIPT, MANIFEST };
