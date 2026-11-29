// Общее для проверок собранной программы на машинах GitHub Actions (windows.mjs, mac.mjs).
// Результаты печатаются аннотациями ::notice:: и ::error:: — они видны на странице прогона и через API.
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { buildManifest } from '../release-manifest.mjs';

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const passed = [];
export const ok = (text) => { passed.push(text); console.log('OK  ', text); };
const escape = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

export const tail = (file, n = 25) => {
  try { return fs.readFileSync(file, 'utf8').trim().split('\n').slice(-n).join('\n'); } catch { return `(нет ${file})`; }
};

export async function waitFor(what, fn, timeout = 120_000, step = 1000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(step);
  }
  throw new Error(`не дождались: ${what}${last ? ` (${last.message})` : ''}`);
}

// Запуск всех проверок: logs — журналы, которые показать при ошибке
export async function run(title, logs, fn) {
  try {
    await fn();
    console.log(`::notice title=${title}::${escape(passed.join('\n'))}`);
  } catch (e) {
    const parts = [`Прошло: ${passed.join('; ') || 'ничего'}`, e.stack || e.message,
      ...logs().map(f => `--- ${f}\n${tail(f)}`)];
    console.log(`::error title=${title}::${escape(parts.join('\n'))}`);
    process.exit(1);
  }
  process.exit(0);
}

function serve(handler) {
  return new Promise(res => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => res({ url: `http://127.0.0.1:${server.address().port}`, server }));
  });
}

// три секунды тона 440 Гц
function wav() {
  const rate = 44100, n = rate * 3, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2);
  return b;
}

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

// Настоящая программа: окно, загрузка компонентов с GitHub, ссылка, MP3 в папку с кириллицей.
export async function smoke({ exe, args = [], dataDir, folder, env = {}, screenshot = null, label }) {
  const body = wav();
  const media = await serve((req, res) => {
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(folder, { recursive: true });
  const settings = path.join(dataDir, 'settings.json');
  if (!fs.existsSync(settings)) fs.writeFileSync(settings, JSON.stringify({ welcomed: true, folder }), 'utf8');

  const app = await _electron.launch({ executablePath: exe, args, env: { ...process.env, EASYLOAD_DATA: dataDir, ...env }, timeout: 60_000 });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.waitForLoadState('domcontentloaded');
    await waitFor('мост window.easyload', () => page.evaluate(() => Boolean(window.easyload)), 30_000);
    const view = await page.evaluate(() => window.easyload.getSettings());
    ok(`${label}: окно открылось, версия ${view.app}`);

    await waitFor('компоненты', async () => {
      const { engine } = await page.evaluate(() => window.easyload.state());
      if (engine.state === 'error') throw new Error(`компоненты: ${engine.error} ${engine.detail}`);
      return engine.state === 'ready';
    }, 600_000);
    const versions = (await page.evaluate(() => window.easyload.getSettings())).versions;
    ok(`${label}: компоненты готовы ${JSON.stringify(versions)}`);

    const link = `${media.url}/${encodeURIComponent('Проверка звука')}.wav`;
    const first = await page.evaluate(u => window.easyload.analyze(u), link);
    const analysis = await waitFor('разбор ссылки', async () => {
      const a = (await page.evaluate(id => window.easyload.state(id), first.id)).analysis;
      if (a.video_status === 'error') throw new Error(`разбор: ${JSON.stringify(a.video_error)}`);
      return a.video_status === 'ready' && a;
    });
    const started = await page.evaluate(b => window.easyload.download(b),
      { aid: analysis.id, source: 'video', folder, items: [{ mode: 'audio', q: 'best' }] });
    assert.ok(started.ok, `download: ${JSON.stringify(started)}`);
    const item = await waitFor('загрузка MP3', async () => {
      const it = (await page.evaluate(() => window.easyload.state())).jobs[0].items[0];
      return ['done', 'exists', 'error', 'cancelled'].includes(it.state) && it;
    }, 240_000);
    assert.strictEqual(item.state, 'done', `пункт: ${JSON.stringify(item)}`);
    const mp3 = walk(folder).filter(f => f.endsWith('.mp3'));
    assert.ok(mp3.length === 1 && fs.statSync(mp3[0]).size > 10_000, `mp3 в ${folder}: ${walk(folder)}`);
    assert.match(path.basename(mp3[0]), /Проверка звука/);
    ok(`${label}: MP3 «${path.basename(mp3[0])}» сохранён в ${folder}`);
    if (screenshot) await page.screenshot({ path: screenshot });
    assert.deepStrictEqual(errors, [], 'ошибки в окне');
  } finally {
    await app.close().catch(() => {});
    media.server.close();
  }
}

// Поддельный выпуск на localhost — с тем же перенаправлением /latest/, что у GitHub.
export async function fakeRelease(dir, version) {
  const manifest = await buildManifest(dir, version);
  const base = '/easyload-app/easyload/releases';
  const got = [];
  const server = await serve((req, res) => {
    got.push(req.url);
    if (req.url === `${base}/latest/download/latest.json`) {
      res.writeHead(302, { Location: `${base}/download/v${version}/latest.json` });
      return res.end();
    }
    const name = req.url.startsWith(`${base}/download/v${version}/`) ? path.basename(req.url) : '';
    if (name === 'latest.json') return res.end(JSON.stringify(manifest));
    const f = Object.values(manifest.files).find(x => x.name === name);
    if (!f) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Length': f.size });
    fs.createReadStream(path.join(dir, name)).pipe(res);
  });
  return { ...server, got, manifest };
}

// Запустить установленную программу как обычный процесс (без playwright): ей предстоит выйти и перезапуститься.
export function launchForUpdate(exe, dataDir, github) {
  const child = spawn(exe, [], { env: { ...process.env, EASYLOAD_DATA: dataDir, EASYLOAD_UPDATE_GITHUB: github },
    detached: true, stdio: 'ignore' });
  const state = { child, exited: false };
  child.on('exit', () => { state.exited = true; });
  child.unref();
  return state;
}
