'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { tmp, makeZip, fakeGithub } = require('./helpers');
const { createComponents } = require('../src/main/engine/components');
const zip = require('../src/main/engine/zip');

function releases(platform, ytTag = '2026.11.23') {
  const win = platform === 'win32';
  const ff = win ? 'win32-x64' : 'linux-x64';
  return {
    'yt-dlp/yt-dlp': { tag: ytTag, assets: win
      ? { 'yt-dlp_win.zip': makeZip({ 'yt-dlp.exe': 'exe ' + ytTag, '_internal/python.dll': 'dll', '_internal/Кириллица.txt': 'ок' }) }
      : { 'yt-dlp_linux': Buffer.from('bin ' + ytTag) } },
    'denoland/deno': { tag: 'v2.9.8', assets: {
      [win ? 'deno-x86_64-pc-windows-msvc.zip' : 'deno-x86_64-unknown-linux-gnu.zip']: makeZip({ [win ? 'deno.exe' : 'deno']: 'deno' }) } },
    'eugeneware/ffmpeg-static': { tag: 'b6.1.1', assets: {
      [`ffmpeg-${ff}.gz`]: zlib.gzipSync('ffmpeg'), [`ffprobe-${ff}.gz`]: zlib.gzipSync('ffprobe') } },
  };
}

const make = (dir, gh, platform = 'linux', extra = {}) =>
  createComponents({ dir, platform, arch: 'x64', github: gh.url, ...extra });

test('zip: распаковка, права, защита от выхода из папки', () => {
  const d = tmp();
  const f = path.join(d, 'a.zip');
  fs.writeFileSync(f, makeZip({ 'x/run.exe': 'r', 'x/Файл.txt': 'текст' }));
  zip.extractAll(f, path.join(d, 'out'));
  assert.strictEqual(fs.readFileSync(path.join(d, 'out', 'x', 'Файл.txt'), 'utf8'), 'текст');
  if (process.platform !== 'win32') assert.ok(fs.statSync(path.join(d, 'out', 'x', 'run.exe')).mode & 0o100);
  fs.writeFileSync(f, makeZip({ '../evil.txt': 'x' }));
  assert.throws(() => zip.extractAll(f, path.join(d, 'out2')), /недопустимый путь/);
  const bad = makeZip({ 'z.txt': 'z', 'a.txt': 'aaaa' });   // второй файл хранится без сжатия
  bad[bad.indexOf('aaaa')] = 98;
  fs.writeFileSync(f, bad);
  assert.throws(() => zip.extractAll(f, path.join(d, 'out3')), /повреждён/);
});

test('первый запуск: всё скачивается и ставится, повторная проверка ничего не качает', async () => {
  const gh = await fakeGithub(releases('linux'));
  try {
    const dir = tmp();
    const c = make(dir, gh);
    assert.strictEqual(await c.check('launch'), true);
    const st = c.state();
    assert.strictEqual(st.state, 'ready');
    assert.strictEqual(st.version, '2026.11.23');
    assert.strictEqual(fs.readFileSync(c.tools().ytdlp[0], 'utf8'), 'bin 2026.11.23');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'ffprobe'), 'utf8'), 'ffprobe');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'deno'), 'utf8'), 'deno');
    assert.deepStrictEqual(c.versions(), { ytdlp: '2026.11.23', deno: 'v2.9.8', ffmpeg: 'b6.1.1', ffprobe: 'b6.1.1' });
    assert.ok(!fs.existsSync(path.join(dir, '.download')));

    const before = gh.hits.filter(h => h.startsWith('GET')).length;
    const again = make(dir, gh);
    again.start();
    await again.whenReady();
    assert.strictEqual(await again.check('launch'), false);
    assert.strictEqual(gh.hits.filter(h => h.startsWith('GET')).length, before, 'ничего не скачивалось');
  } finally { gh.close(); }
});

test('новая версия yt-dlp ставится рядом, старая удаляется', async () => {
  const rel = releases('linux');
  const gh = await fakeGithub(rel);
  try {
    const dir = tmp();
    const c = make(dir, gh);
    await c.check('launch');
    const old = c.tools().ytdlp[0];
    Object.assign(rel, { 'yt-dlp/yt-dlp': releases('linux', '2026.12.01')['yt-dlp/yt-dlp'] });
    assert.strictEqual(await c.check('periodic'), false, 'периодическая проверка yt-dlp ещё рано');
    assert.strictEqual(await c.check('launch'), true);
    assert.strictEqual(fs.readFileSync(c.tools().ytdlp[0], 'utf8'), 'bin 2026.12.01');
    assert.ok(!fs.existsSync(old));
  } finally { gh.close(); }
});

test('Windows после 2.0: .pyz заменяется сборкой папкой, ffmpeg и Deno остаются', async () => {
  const gh = await fakeGithub(releases('win32'));
  try {
    const dir = tmp();
    for (const f of ['deno.exe', 'ffmpeg.exe', 'ffprobe.exe']) fs.writeFileSync(path.join(dir, f), 'old ' + f);
    fs.writeFileSync(path.join(dir, 'yt-dlp-2025.10.22.pyz'), 'pyz');
    const now = Date.now() / 1000;
    fs.writeFileSync(path.join(dir, 'versions.json'), JSON.stringify({
      ytdlp: { version: '2025.10.22', file: 'yt-dlp-2025.10.22.pyz', checked: now },
      deno: { version: 'v2.9.8', checked: now }, ffmpeg: { version: 'b6.1.1', checked: now }, ffprobe: { version: 'b6.1.1', checked: now } }));
    const c = make(dir, gh, 'win32');
    const seen = [];
    const timer = setInterval(() => seen.push(c.state().title), 1);
    assert.strictEqual(await c.check('launch'), true);
    clearInterval(timer);
    assert.ok(seen.includes('Обновляем загрузчик'));
    const exe = c.tools().ytdlp[0];
    assert.strictEqual(path.basename(exe), 'yt-dlp.exe');
    assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'exe 2026.11.23');
    assert.ok(fs.existsSync(path.join(path.dirname(exe), '_internal', 'Кириллица.txt')));
    assert.strictEqual(fs.readFileSync(path.join(dir, 'ffmpeg.exe'), 'utf8'), 'old ffmpeg.exe');
    assert.ok(!fs.existsSync(path.join(dir, 'yt-dlp-2025.10.22.pyz')));
  } finally { gh.close(); }
});

test('нет связи при первом запуске — понятная ошибка, «Повторить» помогает', async () => {
  const rel = releases('linux');
  rel.down = true;
  const gh = await fakeGithub(rel);
  try {
    const c = make(tmp(), gh);
    await c.check('launch');
    const st = c.state();
    assert.strictEqual(st.state, 'error');
    assert.match(st.error, /Не удалось загрузить компоненты|Нет связи/);
    rel.down = false;
    assert.strictEqual(await c.check('retry'), true);
    assert.strictEqual(c.state().state, 'ready');
  } finally { gh.close(); }
});

test('сеть недоступна совсем — текст про интернет', async () => {
  const c = createComponents({ dir: tmp(), platform: 'linux', arch: 'x64', github: 'http://127.0.0.1:9' });
  await c.check('launch');
  assert.strictEqual(c.state().error, 'Нет связи с сервером загрузки. Проверьте интернет и нажмите «Повторить».');
});

test('файлы не подменяются, пока идёт загрузка', async () => {
  const rel = releases('linux');
  const gh = await fakeGithub(rel);
  try {
    const c = make(tmp(), gh);
    await c.check('launch');
    Object.assign(rel, { 'yt-dlp/yt-dlp': releases('linux', '2026.12.24')['yt-dlp/yt-dlp'] });
    let release;
    const busy = c.use(() => new Promise(r => { release = r; }));
    const upd = c.check('repair');
    await new Promise(r => setTimeout(r, 300));
    assert.strictEqual(c.versions().ytdlp, '2026.11.23', 'пока занято — старая версия');
    release();
    await busy;
    assert.strictEqual(await upd, true);
    assert.strictEqual(c.versions().ytdlp, '2026.12.24');
  } finally { gh.close(); }
});
