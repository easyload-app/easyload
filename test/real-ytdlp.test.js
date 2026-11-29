'use strict';
// Настоящий yt-dlp (из pip: python3 -m yt_dlp) и ffmpeg на локальном сервере с тестовыми видео.
// Если их нет, тест пропускается. YouTube отсюда недоступен — его проверяет пользователь.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { tmp } = require('./helpers');
const { createSettings } = require('../src/main/settings');
const { createEngine } = require('../src/main/engine');

const PY = process.env.EASYLOAD_TEST_PYTHON || 'python3';
const have = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const skip = !(have(PY, ['-m', 'yt_dlp', '--version']) && have('ffmpeg', ['-version']) && have('ffprobe', ['-version']))
  && 'нужны python3 -m yt_dlp, ffmpeg и ffprobe';

function makeMedia(dir) {
  const ff = (...a) => assert.strictEqual(spawnSync('ffmpeg', ['-v', 'error', '-y', ...a]).status, 0);
  ff('-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-t', '120', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', path.join(dir, 'clip.mp4'));
  for (const h of [360, 240]) {
    fs.mkdirSync(path.join(dir, `v${h}`));
    ff('-i', path.join(dir, 'clip.mp4'), '-vf', `scale=-2:${h}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac',
      '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', path.join(dir, `v${h}`, 'index.m3u8'));
  }
  fs.writeFileSync(path.join(dir, 'master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360\n'
    + 'v360/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=426x240\nv240/index.m3u8\n');
  fs.writeFileSync(path.join(dir, 'two.html'), '<html><head><title>Две песни</title></head><body>'
    + '<video src="clip.mp4"></video><video src="v240/index.m3u8"></video></body></html>');
}

async function serve(dir) {
  const server = http.createServer((req, res) => {
    const f = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end(); }
    const type = f.endsWith('.html') ? 'text/html; charset=utf-8' : f.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': fs.statSync(f).size });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function until(fn, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('не дождались');
    await new Promise(r => setTimeout(r, 20));
  }
}

const hasAudio = (file) => spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index',
  '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout.trim() !== '';

test('настоящий yt-dlp: качества, видео, MP3, без звука, страница с двумя роликами', { skip, timeout: 240000 }, async () => {
  const media = tmp();
  makeMedia(media);
  const srv = await serve(media);
  const home = tmp(), data = tmp();
  const settings = createSettings({ dir: data, home });
  const engine = createEngine({ dataDir: data, settings, fetch: async () => { throw new Error('offline'); },
    override: { ytdlp: [PY, '-m', 'yt_dlp'] } });
  engine.start();
  const st = (id) => engine.state(id);
  const items = () => st().jobs.flatMap(j => j.items);
  try {
    const a = engine.analyze(`${srv.url}/master.m3u8`);
    const v = await until(() => { const x = st(a.id).analysis; return x.video_status !== 'loading' && x; });
    assert.strictEqual(v.video_status, 'ready', JSON.stringify(v.video_error));
    assert.deepStrictEqual(v.video.qualities.map(q => q.label), ['360p', '240p']);
    assert.ok(v.video.audio_size > 0);

    engine.download({ aid: a.id, source: 'video', items: [{ mode: 'video', q: 'best' }] });
    engine.download({ aid: a.id, source: 'video', items: [{ mode: 'audio' }] });
    engine.download({ aid: a.id, source: 'video', items: [{ mode: 'noaudio', q: 240 }] });
    const pcts = new Set(), notes = new Set(), postPcts = new Set();
    await until(() => {
      for (const it of items()) { if (it.pct) pcts.add(Math.round(it.pct)); if (it.note) notes.add(it.note); if (it.post_pct) postPcts.add(Math.round(it.post_pct)); }
      return items().every(it => ['done', 'error', 'exists'].includes(it.state));
    }, 180000);
    for (const it of items()) assert.strictEqual(it.state, 'done', JSON.stringify(it.error));
    assert.ok(pcts.size > 1, 'проценты менялись');
    assert.ok(notes.has('Делаем MP3'), [...notes].join(', '));
    assert.ok(postPcts.size > 1, 'проценты при создании MP3');
    const [noaudio, mp3, video] = items().map(it => it.file);
    assert.strictEqual(video, path.join(home, 'EasyLoad', 'Видео', 'master.mp4'));
    assert.ok(hasAudio(video));
    assert.strictEqual(mp3, path.join(home, 'EasyLoad', 'Аудио', 'master.mp3'));
    assert.strictEqual(noaudio, path.join(home, 'EasyLoad', 'Видео', 'master [240p] (без звука).mp4'));
    assert.ok(!hasAudio(noaudio), 'звук убран');
    const leftovers = fs.readdirSync(path.join(home, 'EasyLoad', 'Видео')).filter(n => /\.(part|ytdl|temp)|\.f\d+\./.test(n));
    assert.deepStrictEqual(leftovers, []);

    const p = engine.analyze(`${srv.url}/two.html`);
    const pl = await until(() => { const x = st(p.id).analysis; return x.video_status !== 'loading' && x.playlist_status === 'ready' && x; });
    assert.strictEqual(pl.playlist.count, 2);
    engine.download({ aid: p.id, source: 'playlist', items: [{ i: 1, mode: 'video', q: 'best' }] });
    const it = await until(() => { const x = items()[0]; return ['done', 'error'].includes(x.state) && x; });
    assert.strictEqual(it.state, 'done', JSON.stringify(it.error));
    assert.match(path.basename(it.file), /^02 - .+\.mp4$/);
  } finally { srv.close(); engine.shutdown(); }
});
