'use strict';
// Движок с поддельным yt-dlp (test/fake-ytdlp.js): без сети и без Python.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers');
const { createSettings } = require('../src/main/settings');
const { createEngine } = require('../src/main/engine');

const FAKE = path.join(__dirname, 'fake-ytdlp.js');
const noFetch = async () => { throw new Error('нет сети в тестах'); };

function setup(extra = {}) {
  const home = tmp(), data = tmp(), state = tmp();
  process.env.FAKE_STATE = state;
  const settings = createSettings({ dir: data, home });
  const engine = createEngine({ dataDir: data, settings, fetch: noFetch,
    override: { ytdlp: [process.execPath, FAKE] }, ...extra });
  engine.start();
  return { engine, settings, home, data };
}

async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('не дождались');
    await new Promise(r => setTimeout(r, 25));
  }
}

const analysis = (engine, id) => engine.state(id).analysis;
const items = (engine) => engine.state().jobs.flatMap(j => j.items);

test('распознавание: ошибочная ссылка, канал, видео с качеством', async () => {
  const { engine } = setup();
  assert.deepStrictEqual(engine.analyze('просто текст'), { kind: 'invalid' });
  const ch = engine.analyze('https://www.youtube.com/@someone');
  assert.strictEqual(ch.video_error.kind, 'channel');
  const a = engine.analyze('http://fake.test/v/1');
  assert.strictEqual(a.video_status, 'loading');
  const done = await until(() => { const x = analysis(engine, a.id); return x.video_status === 'ready' && x; });
  assert.strictEqual(done.kind, 'video');
  assert.strictEqual(done.video.title, 'Видео v 1');
  assert.deepStrictEqual(done.video.qualities.map(q => q.label), ['720p']);
});

test('ошибка сайта — понятный текст', async () => {
  const { engine } = setup();
  const a = engine.analyze('http://fake.test/err/1');
  const x = await until(() => { const v = analysis(engine, a.id); return v.video_status === 'error' && v; });
  assert.strictEqual(x.video_error.text, 'Видео недоступно: удалено или скрыто.');
});

test('плейлист: страница с несколькими видео, загрузка выбранных с номерами', async () => {
  const { engine, home } = setup();
  const a = engine.analyze('http://fake.test/pl/1');
  const x = await until(() => { const v = analysis(engine, a.id); return v.playlist_status === 'ready' && v; });
  assert.strictEqual(x.kind, 'playlist');
  assert.strictEqual(x.playlist.count, 3);
  const r = engine.download({ aid: a.id, source: 'playlist', items: [{ i: 0 }, { i: 2, mode: 'video', q: 720 }] });
  assert.ok(r.ok);
  await until(() => items(engine).every(it => it.state === 'done'));
  const dir = path.join(home, 'EasyLoad', 'Видео', 'Плейлист： тест');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['01 - Видео v a.mp4', '03 - Видео v c [720p].mp4']);
});

test('видео: прогресс, готово, второй раз — «уже было скачано», запись в downloaded.json', async () => {
  const { engine, data, home } = setup();
  const a = engine.analyze('http://fake.test/v/2');
  await until(() => analysis(engine, a.id).video_status === 'ready');
  engine.download({ aid: a.id, source: 'video', items: [{ mode: 'video', q: 'best' }] });
  const it = await until(() => items(engine).find(x => x.state === 'done'));
  assert.strictEqual(it.pct, 100);
  assert.strictEqual(it.file, path.join(home, 'EasyLoad', 'Видео', 'Видео v 2.mp4'));
  assert.strictEqual(it.size, fs.statSync(it.file).size, 'размер — настоящего файла');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(data, 'downloaded.json'), 'utf8')).video, ['generic:v2']);
  engine.download({ aid: a.id, source: 'video', items: [{ mode: 'video', q: 'best' }] });
  await until(() => items(engine).some(x => x.state === 'exists'));
  const again = engine.analyze('http://fake.test/pl/x');
  await until(() => analysis(engine, again.id).playlist_status === 'ready');
});

test('отмена: процесс останавливается, недокачанное удаляется', async () => {
  const { engine, home } = setup();
  const a = engine.analyze('http://fake.test/slow/1');
  await until(() => analysis(engine, a.id).video_status === 'ready');
  const { job } = engine.download({ aid: a.id, source: 'video', items: [{}] });
  await until(() => { const x = items(engine)[0]; return x.state === 'active' && x.pct > 5; });
  assert.ok(engine.busy());
  engine.jobAction('cancel', job);
  await until(() => items(engine)[0].state === 'cancelled');
  const dir = path.join(home, 'EasyLoad', 'Видео');
  await until(() => fs.readdirSync(dir).length === 0, 3000);
  assert.ok(!engine.busy());
  engine.jobAction('retry', job);
  await until(() => items(engine)[0].state === 'done', 20000);
});

test('ограничение YouTube: общая пауза для всей очереди с отсчётом', async () => {
  const { engine } = setup({ rateLimitWait: 1500 });
  const a = engine.analyze('http://fake.test/rl/1');
  const b = engine.analyze('http://fake.test/v/3');
  await until(() => analysis(engine, a.id).video_status === 'ready' && analysis(engine, b.id).video_status === 'ready');
  engine.download({ aid: a.id, source: 'video', items: [{}] });
  engine.download({ aid: b.id, source: 'video', items: [{}] });
  const waiting = await until(() => items(engine).find(x => x.state === 'waiting'));
  assert.ok(waiting.wait_left >= 0 && waiting.wait_total === 1.5);
  assert.strictEqual(items(engine).find(x => x.title === 'Видео v 3').state, 'queued', 'вторая загрузка ждёт паузу');
  await until(() => items(engine).every(x => x.state === 'done'), 10000);
});

test('ограничение повторилось после паузы: пункт с ошибкой, следующие снова ждут', async () => {
  const { engine } = setup({ rateLimitWait: 800 });
  const a = engine.analyze('http://fake.test/rr/1');
  const b = engine.analyze('http://fake.test/v/4');
  await until(() => analysis(engine, a.id).video_status === 'ready' && analysis(engine, b.id).video_status === 'ready');
  engine.download({ aid: a.id, source: 'video', items: [{}] });
  engine.download({ aid: b.id, source: 'video', items: [{}] });
  const seen = new Set();
  await until(() => {
    for (const x of items(engine)) seen.add(`${x.title}:${x.state}`);
    return items(engine).every(x => ['done', 'error'].includes(x.state));
  }, 10000);
  const [second, first] = items(engine);
  assert.strictEqual(first.state, 'error');
  assert.strictEqual(first.error.kind, 'ratelimit');
  assert.strictEqual(second.state, 'done');
  assert.ok(seen.has('Видео v 4:waiting'), 'следующий пункт ждал вторую паузу');
});
