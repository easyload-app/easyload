'use strict';
// Компоненты yt-dlp, Deno, ffmpeg, ffprobe: скачать с GitHub, установить, обновлять.
// Логика и тексты — как в engine_check версии 2.0. Папка и versions.json те же, что в 2.0.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { execFile } = require('node:child_process');
const zip = require('./zip');

const HOUR = 3600_000, DAY = 24 * HOUR;

function platformKey(platform, arch) {
  const arm = arch === 'arm64';
  if (platform === 'win32') return 'win-x64';   // на Windows ARM работают через эмуляцию
  if (platform === 'darwin') return arm ? 'mac-arm64' : 'mac-x64';
  return arm ? 'linux-arm64' : 'linux-x64';
}

function definitions(plat) {
  const win = plat === 'win-x64', exe = win ? '.exe' : '';
  const ff = { 'win-x64': 'win32-x64', 'mac-arm64': 'darwin-arm64', 'mac-x64': 'darwin-x64',
    'linux-x64': 'linux-x64', 'linux-arm64': 'linux-arm64' }[plat];
  const deno = { 'win-x64': 'x86_64-pc-windows-msvc', 'mac-arm64': 'aarch64-apple-darwin',
    'mac-x64': 'x86_64-apple-darwin', 'linux-x64': 'x86_64-unknown-linux-gnu', 'linux-arm64': 'aarch64-unknown-linux-gnu' }[plat];
  // yt-dlp на Windows — сборка «папкой»: запускается быстрее одиночного .exe, который каждый раз
  // распаковывается во временную папку. На Mac и Linux — одиночный файл.
  const ytdlp = win
    ? { asset: 'yt-dlp_win.zip', kind: 'zipdir', exe: 'yt-dlp.exe', size: 24_000_000 }
    : { asset: { 'mac-arm64': 'yt-dlp_macos', 'mac-x64': 'yt-dlp_macos', 'linux-x64': 'yt-dlp_linux',
      'linux-arm64': 'yt-dlp_linux_aarch64' }[plat], kind: 'bin', size: 38_000_000 };
  return {
    // every — как часто проверять новую версию
    ytdlp: { repo: 'yt-dlp/yt-dlp', ...ytdlp, every: 6 * HOUR, build: `${plat}:${ytdlp.kind}` },
    deno: { repo: 'denoland/deno', asset: `deno-${deno}.zip`, kind: 'zip', member: 'deno' + exe, every: 7 * DAY, size: 42_000_000 },
    ffmpeg: { repo: 'eugeneware/ffmpeg-static', asset: `ffmpeg-${ff}.gz`, kind: 'gz', target: 'ffmpeg' + exe, every: 30 * DAY, size: 26_000_000 },
    ffprobe: { repo: 'eugeneware/ffmpeg-static', asset: `ffprobe-${ff}.gz`, kind: 'gz', target: 'ffprobe' + exe, every: 30 * DAY, size: 26_000_000 },
  };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// В Windows антивирус ненадолго блокирует только что скачанные .exe — подождём и повторим.
async function retryFs(fn, tries = 20) {
  for (let i = 0; ; i++) {
    try { return fn(); } catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || i >= tries - 1) throw e;
      await sleep(500);
    }
  }
}

function errorText(e) {
  const c = e && e.cause;
  return [e && e.name, e && e.message, e && e.code, c && c.code, c && c.message].filter(Boolean).join(' ');
}

function friendly(text) {
  if (/CERT|SSL|TLS|certificate/i.test(text)) return 'Не удалось установить защищённое соединение с сервером загрузки.';
  if (/EPERM|EACCES|EBUSY|operation not permitted|permission denied/i.test(text)) return 'Не удалось сохранить файлы программы — возможно, их блокирует антивирус.';
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR|timeout|aborted|fetch failed|socket|network/i.test(text)) {
    return 'Нет связи с сервером загрузки. Проверьте интернет и нажмите «Повторить».';
  }
  return 'Не удалось загрузить компоненты. Нажмите «Повторить».';
}

function createComponents({ dir, platform = process.platform, arch = process.arch, fetch = globalThis.fetch,
  log = () => {}, github = 'https://github.com', userAgent = 'EasyLoad', isIdle = () => true, override = null }) {
  const plat = platformKey(platform, arch);
  const DEFS = definitions(plat);
  const KEYS = Object.keys(DEFS);
  const versionsFile = path.join(dir, 'versions.json');
  const VERS = {};
  const ENG = { state: 'checking', mode: null, title: '', text: '', done: 0, total: 0,
    speed: 0, eta: null, error: '', detail: '', version: '' };

  // готовность: пока компонентов нет, загрузки ждут
  let ready = false, readyWait = null, readyGo = null;
  function setReady(on) {
    if (on) { ready = true; if (readyGo) readyGo(); readyWait = readyGo = null; return; }
    ready = false;
    if (!readyWait) readyWait = new Promise(r => { readyGo = r; });
  }
  setReady(false);
  const whenReady = () => (ready ? Promise.resolve() : readyWait);

  // пока идут загрузки, файлы не подменяем, и наоборот
  let users = 0, installing = false;
  const waiters = new Set();
  const notify = () => { for (const w of [...waiters]) w(); };
  const changed = (ms) => new Promise(r => {
    const t = ms ? setTimeout(() => done(), ms) : null;
    function done() { waiters.delete(done); clearTimeout(t); r(); }
    waiters.add(done);
  });
  async function use(fn) {
    for (;;) {
      await whenReady();
      if (!installing) break;
      await changed();
    }
    users++;
    try { return await fn(); } finally { users--; notify(); }
  }
  async function lockForInstall(timeoutMs) {
    installing = true;
    const end = Date.now() + timeoutMs;
    while (users) {
      const left = end - Date.now();
      if (left <= 0) { installing = false; notify(); return false; }
      await changed(left);
    }
    return true;
  }
  const unlock = () => { installing = false; notify(); };

  function readVersions() {
    try { Object.assign(VERS, JSON.parse(fs.readFileSync(versionsFile, 'utf8').replace(/^﻿/, ''))); } catch { /* нет файла */ }
  }
  function writeVersions() {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = versionsFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(VERS, null, 1), 'utf8');
    fs.renameSync(tmp, versionsFile);
  }

  function compPath(key) {
    if (key === 'ytdlp') {
      const v = VERS.ytdlp;
      // .pyz из версии 2.0 не подходит: нужна сборка для этой системы
      return v && v.file && v.build === DEFS.ytdlp.build ? path.join(dir, v.file) : null;
    }
    return path.join(dir, DEFS[key].target || DEFS[key].member);
  }
  const present = (key) => { const p = compPath(key); return Boolean(p && key in VERS && fs.existsSync(p)); };
  const set = (kw) => Object.assign(ENG, kw);
  const ytVersion = () => (VERS.ytdlp && VERS.ytdlp.version) || '';

  async function latestTag(def) {
    const r = await fetch(`${github}/${def.repo}/releases/latest/download/${def.asset}`, {
      method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(8000) });
    const m = /\/releases\/download\/([^/]+)\//.exec(r.headers.get('location') || '');
    return m ? decodeURIComponent(m[1]) : null;
  }
  async function remoteSize(url) {
    try {
      const r = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(8000) });
      const n = Number(r.headers.get('content-length'));
      return r.ok && n > 0 ? n : null;
    } catch { return null; }
  }
  // как run_parallel в 2.0: ошибка или долгий ответ — null
  function parallel(fns, timeoutMs) {
    return Promise.all(fns.map(f => Promise.race([
      f().catch(e => { log('parallel error:', errorText(e)); return null; }),
      sleep(timeoutMs).then(() => null),
    ])));
  }

  async function download(url, dest, onBytes) {
    const ctl = new AbortController();
    let idle = setTimeout(() => ctl.abort(), 30_000);
    try {
      const r = await fetch(url, { headers: { 'User-Agent': userAgent }, signal: ctl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
      const real = Number(r.headers.get('content-length')) || null;
      const out = fs.createWriteStream(dest);
      let got = 0;
      try {
        for await (const chunk of r.body) {
          clearTimeout(idle);
          idle = setTimeout(() => ctl.abort(), 30_000);
          if (!out.write(chunk)) await new Promise(res => out.once('drain', res));
          got += chunk.length;
          onBytes(got, real);
        }
      } finally {
        await new Promise((res, rej) => out.end(err => (err ? rej(err) : res())));
      }
      if (real && got !== real) throw new Error(`обрыв загрузки ${url}: ${got} из ${real}`);
      return got;
    } finally { clearTimeout(idle); }
  }

  // программы без подписи macOS на Apple Silicon не запускает — подпишем «для себя»
  function signIfNeeded(file) {
    if (platform !== 'darwin') return Promise.resolve();
    return new Promise(res => execFile('codesign', ['-v', file], (err) => {
      if (!err) return res();
      execFile('codesign', ['--force', '--sign', '-', file], (e2) => { if (e2) log('codesign failed:', file, e2.message); res(); });
    }));
  }

  async function install(key, tmp, tag) {
    const def = DEFS[key];
    if (key === 'ytdlp') {
      const safe = String(tag || new Date().toISOString().replace(/\D/g, '').slice(0, 14)).replace(/[^\w.-]/g, '_');
      const name = `yt-dlp-${safe}`;
      const dest = path.join(dir, name);
      fs.rmSync(dest, { recursive: true, force: true });
      let file;
      if (def.kind === 'zipdir') {
        const unpacked = tmp + '.dir';
        fs.rmSync(unpacked, { recursive: true, force: true });
        zip.extractAll(tmp, unpacked);
        await retryFs(() => fs.renameSync(unpacked, dest));
        file = `${name}/${def.exe}`;
      } else {
        await retryFs(() => fs.renameSync(tmp, dest));
        fs.chmodSync(dest, 0o755);
        await signIfNeeded(dest);
        file = name;
      }
      VERS.ytdlp = { version: tag || '', file, build: def.build, checked: Date.now() / 1000 };
      return;
    }
    const target = compPath(key);
    const fresh = target + '.new';
    if (def.kind === 'zip') zip.extractOne(tmp, def.member, fresh);
    else await pipeline(fs.createReadStream(tmp), zlib.createGunzip(), fs.createWriteStream(fresh));
    fs.chmodSync(fresh, 0o755);
    await retryFs(() => fs.renameSync(fresh, target));
    await signIfNeeded(target);
    VERS[key] = { version: tag || '', checked: Date.now() / 1000 };
  }

  // старые версии yt-dlp (и .pyz из 2.0) — удалить, если ими никто не пользуется
  function cleanupOld() {
    const keep = VERS.ytdlp && VERS.ytdlp.build === DEFS.ytdlp.build ? VERS.ytdlp.file.split('/')[0] : null;
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const n of names) {
      if (!/^yt-dlp-/.test(n) || n === keep) continue;
      try { fs.rmSync(path.join(dir, n), { recursive: true, force: true }); } catch (e) { log('cleanup failed:', n, e.code || e.message); }
    }
  }

  async function doCheck(reason) {
    readVersions();
    const now = Date.now();
    const missing = KEYS.filter(k => !present(k));
    const firstRun = missing.length === KEYS.length;
    if (missing.length) setReady(false);
    if (missing.length || reason !== 'periodic') set({ state: 'checking', error: '' });

    const toCheck = KEYS.filter(k => !missing.includes(k) && (
      (reason === 'repair' && (k === 'ytdlp' || k === 'deno')) ||
      (k === 'ytdlp' && (reason === 'launch' || reason === 'retry')) ||
      now - ((VERS[k] && VERS[k].checked) || 0) * 1000 >= DEFS[k].every));
    const keys = [...missing, ...toCheck];
    const tagList = await parallel(keys.map(k => () => latestTag(DEFS[k])), 12_000);
    const tags = Object.fromEntries(keys.map((k, i) => [k, tagList[i]]));

    const plan = [...missing];
    for (const k of toCheck) {
      if (!tags[k]) continue;
      VERS[k].checked = now / 1000;
      if (tags[k] !== VERS[k].version) plan.push(k);
    }
    writeVersions();
    log('engine check', reason, 'missing:', missing.join(',') || '-', 'tags:', JSON.stringify(tags), 'plan:', plan.join(',') || '-');

    if (!plan.length) {
      set({ state: 'ready', mode: null, version: ytVersion() });
      setReady(true);
      cleanupOld();
      return false;
    }

    const urls = {};
    for (const k of plan) {
      const d = DEFS[k], tag = tags[k];
      urls[k] = tag ? `${github}/${d.repo}/releases/download/${encodeURIComponent(tag)}/${d.asset}`
        : `${github}/${d.repo}/releases/latest/download/${d.asset}`;
    }
    const sizeList = await parallel(plan.map(k => () => remoteSize(urls[k])), 10_000);
    const sizes = Object.fromEntries(plan.map((k, i) => [k, sizeList[i] || DEFS[k].size]));

    // после версии 2.0 остался .pyz вместо сборки yt-dlp — это обновление, а не поломка
    const from2 = missing.length === 1 && missing[0] === 'ytdlp' && VERS.ytdlp && VERS.ytdlp.build !== DEFS.ytdlp.build;
    let title, text;
    if (firstRun) [title, text] = ['Подготовка к первому запуску', 'Загружаем компоненты программы. Это нужно сделать один раз.'];
    else if (reason === 'repair') [title, text] = ['Обновляем загрузчик', 'Скачать не получилось — пробуем исправить обновлением. Подождите немного.'];
    else if (missing.length && !from2) [title, text] = ['Восстанавливаем программу', 'Не хватает некоторых файлов — загружаем их заново.'];
    else [title, text] = ['Обновляем загрузчик', 'Вышла новая версия. Подождите немного — это ненадолго.'];
    let total = Object.values(sizes).reduce((a, b) => a + b, 0);
    set({ state: 'updating', mode: firstRun ? 'first' : 'update', title, text, done: 0, total, speed: 0, eta: null });

    const tmpdir = path.join(dir, '.download');
    fs.mkdirSync(tmpdir, { recursive: true });
    const t0 = Date.now();
    const samples = [];   // [время, байты] за последние 4 секунды — для скорости
    let base = 0;
    const files = {};
    for (const k of plan) {
      const dest = path.join(tmpdir, DEFS[k].asset);
      let got = 0;
      for (let attempt = 1; ; attempt++) {
        try {
          got = await download(urls[k], dest, (n, real) => {
            if (real && real !== sizes[k]) { total += real - sizes[k]; sizes[k] = real; }
            const t = Date.now(), done = base + n;
            samples.push([t, done]);
            while (samples.length && t - samples[0][0] > 4000) samples.shift();
            const [t1, b1] = samples[0], [t2, b2] = samples[samples.length - 1];
            const speed = t2 > t1 ? (b2 - b1) / ((t2 - t1) / 1000) : 0;
            set({ done, total: Math.max(total, done), speed, eta: speed > 0 ? (total - done) / speed : null });
          });
          break;
        } catch (e) {
          log('download', k, 'attempt', attempt, 'failed:', errorText(e));
          if (attempt >= 3) throw e;
          await sleep(2000);
        }
      }
      files[k] = dest;
      base += got;
    }
    log('engine downloads done in', ((Date.now() - t0) / 1000).toFixed(1), 's');

    // подмена файлов — только когда загрузчиком никто не пользуется
    set({ text: 'Устанавливаем…', eta: 0 });
    if (!(await lockForInstall(300_000))) throw new Error('компоненты заняты');
    try {
      for (const k of plan) await install(k, files[k], tags[k]);
      writeVersions();
    } finally { unlock(); }
    fs.rmSync(tmpdir, { recursive: true, force: true });
    cleanupOld();
    set({ state: 'ready', mode: null, version: ytVersion() });
    setReady(true);
    return true;
  }

  // Проверить компоненты и при необходимости обновить. reason: launch | periodic | repair | retry.
  // Возвращает true, если что-то обновилось. Проверки идут по одной.
  let chain = Promise.resolve();
  function check(reason = 'launch') {
    const run = chain.then(async () => {
      if (override) { set({ state: 'ready', mode: null, version: 'dev' }); setReady(true); return false; }
      try {
        return await doCheck(reason);
      } catch (e) {
        const text = errorText(e);
        log('engine check failed:', text, e && e.stack);
        const missing = KEYS.filter(k => !present(k));
        if (missing.length) {
          set({ state: 'error', error: friendly(text), detail: text.slice(0, 300) });
          setReady(false);
        } else {
          set({ state: 'ready', mode: null });
          setReady(true);
        }
        return false;
      }
    });
    chain = run.catch(() => {});
    return run;
  }

  // при запуске: всё на месте — можно работать сразу, проверка обновлений идёт в фоне
  function start() {
    readVersions();
    if (override || KEYS.every(present)) { set({ state: 'ready', version: override ? 'dev' : ytVersion() }); setReady(true); }
    check('launch');
    const timer = setInterval(() => {
      const last = ((VERS.ytdlp && VERS.ytdlp.checked) || 0) * 1000;
      if (Date.now() - last >= DEFS.ytdlp.every && !users && isIdle()) check('periodic');
    }, 30 * 60_000);
    timer.unref?.();
  }

  // Как запускать yt-dlp и где лежат ffmpeg и Deno
  function tools() {
    if (override) return { ytdlp: override.ytdlp, ffmpegDir: override.ffmpegDir || null, deno: override.deno || null };
    const deno = compPath('deno');
    return { ytdlp: [compPath('ytdlp')], ffmpegDir: dir, deno: fs.existsSync(deno) ? deno : null };
  }

  return {
    start, check, use, whenReady, tools, state: () => ({ ...ENG }),
    versions: () => (override ? { ytdlp: 'dev' } : Object.fromEntries(KEYS.map(k => [k, (VERS[k] && VERS[k].version) || null]))),
    busy: () => users > 0,
    ffprobe: () => (override ? (override.ffprobe || 'ffprobe') : compPath('ffprobe')),
    ffmpeg: () => (override ? (override.ffmpeg || 'ffmpeg') : compPath('ffmpeg')),
  };
}

module.exports = { createComponents, platformKey, definitions, friendly };
