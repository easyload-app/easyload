'use strict';
// Распознавание ссылок, ошибки, качества и имена файлов. Ожидания сверены с функциями версии 2.0.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { resolveLink, classify } = require('../src/main/engine/links');
const { errView } = require('../src/main/engine/errors');
const M = require('../src/main/engine/media');

test('ссылки: виды, как в 2.0', () => {
  const cases = [
    ['youtube.com/watch?v=dQw4w9WgXcQ', 'video', 'dQw4w9WgXcQ', null],
    ['https://youtu.be/dQw4w9WgXcQ?si=x', 'video', 'dQw4w9WgXcQ', null],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123456', 'video_in_playlist', 'dQw4w9WgXcQ', 'PL123456'],
    ['https://music.youtube.com/watch?v=abcdefghijk', 'track', 'abcdefghijk', null],
    ['https://music.youtube.com/playlist?list=OLAK5uy_x', 'album', null, 'OLAK5uy_x'],
    ['https://www.youtube.com/@channel', 'channel', null, null],
    ['https://youtube.com/shorts/abcdefgh123', 'video', 'abcdefgh123', null],
    ['https://www.youtube.com/watch?v=abcdefghijk&list=RDabc', 'video', 'abcdefghijk', null],
    ['https://soundcloud.com/a/sets/b', 'album', null, null],
    ['https://bandcamp.com/track/x', 'track', null, null],
    ['«https://vimeo.com/123»', 'other', null, null],
    ['  https://m.youtube.com/watch?v=abcdefghijk  extra', 'video', 'abcdefghijk', null],
    ['https://www.youtube.com/browse/VLPL1', 'playlist', null, null],
    ['https://www.youtube.com/live/abcdefghijk', 'video', 'abcdefghijk', null],
  ];
  for (const [text, kind, v, list] of cases) {
    const c = classify(resolveLink(text));
    assert.deepStrictEqual([c.kind, c.video_id, c.list], [kind, v, list], text);
  }
  for (const bad of ['привет мир', 'ftp://x.com/a', 'http://localhost/a', '']) assert.strictEqual(resolveLink(bad), null, bad);
  assert.strictEqual(classify(resolveLink('сайт.рф/видео')).host, 'сайт.рф');
});

test('ошибки: понятные тексты', () => {
  const kind = (t) => errView(t).kind;
  assert.strictEqual(kind('ERROR: [youtube] x: Sign in to confirm you’re not a bot'), 'ratelimit');
  assert.strictEqual(kind('ERROR: HTTP Error 403: Forbidden'), 'expired');
  assert.strictEqual(kind('ERROR: [generic] nope: Unable to download webpage: HTTP Error 404'), 'unavailable');
  assert.strictEqual(kind('OSError: [Errno 28] No space left on device'), 'disk');
  assert.strictEqual(kind('ERROR: Private video. Sign in'), 'private');
  assert.deepStrictEqual(errView('ERROR: \x1b[0;31mstrange\x1b[0m thing'),
    { kind: 'unknown', text: 'Не удалось скачать.', detail: 'strange thing' });
});

const F = (format_id, vcodec, acodec, w, h, extra = {}) => ({ format_id, vcodec, acodec, width: w, height: h, fps: 30, ext: 'mp4', ...extra });
const INFO = {
  id: 'abcdefghijk', title: 'Песня: 12:34', extractor_key: 'Youtube', duration: 200, channel: 'Artist - Topic',
  track: 'Трек', artists: ['Артист'],
  formats: [
    F('sb0', 'none', 'none', 48, 27, { ext: 'mhtml', format_note: 'storyboard' }),
    F('140', 'none', 'mp4a.40.2', null, null, { tbr: 129, filesize: 3300000, abr: 129 }),
    F('251', 'none', 'opus', null, null, { tbr: 140, filesize_approx: 3500000, abr: 140 }),
    F('134', 'avc1.4d401e', 'none', 640, 360, { tbr: 300, filesize: 7000000 }),
    F('243', 'vp9', 'none', 640, 360, { tbr: 280 }),
    F('136', 'avc1.4d401f', 'none', 1280, 720, { tbr: 1200, filesize: 30000000 }),
    F('298', 'avc1.4d4020', 'none', 1280, 720, { fps: 60, tbr: 2000 }),
    F('401', 'av01', 'none', 3840, 2160, { tbr: 18000, filesize: 440000000 }),
  ],
};

test('качества: размеры, 4K, совместимый режим', () => {
  const d = M.describeVideo(INFO, false);
  assert.deepStrictEqual(d.qualities.map(q => q.label), ['4K', '720p', '360p']);
  assert.deepStrictEqual(d.qualities[0], { q: 2160, label: '4K', size: 443300000, exact: true, vsize: 440000000 });
  assert.strictEqual(d.qualities[1].size, 2000 * 125 * 200 + 3300000, '720p60 оценивается по битрейту');
  assert.strictEqual(d.audio_size, 200 * 192000 / 8);
  assert.deepStrictEqual(M.describeVideo(INFO, true).qualities.map(q => q.label), ['720p', '360p']);
  const v = M.videoView(INFO, false, false);
  assert.strictEqual(v.music, true, 'канал «- Topic» с треком — музыка');
  assert.strictEqual(v.title, 'Трек');
  assert.strictEqual(v.thumb, 'https://i.ytimg.com/vi/abcdefghijk/mqdefault.jpg');
});

test('имена файлов и папки', () => {
  assert.strictEqual(M.safeName('Песня: 12:34 / live?'), 'Песня： 12_34 ⧸ live？');
  assert.strictEqual(M.safeName('Ж'.repeat(130)).length, 110);
  assert.strictEqual(M.safeName('CON'), '_CON');
  assert.strictEqual(M.safeName('   '), 'video');
  const it = { mode: 'audio', q: 'best', music: true, prefix: '01 - ', title: 'T' };
  assert.deepStrictEqual(M.target({ folder: '/d', playlist: 'Альбом' }, it, INFO, true),
    { folder: path.join('/d', 'Аудио', 'Альбом'), name: '01 - Артист - Трек' });
  assert.deepStrictEqual(M.target({ folder: '/d', playlist: null }, { ...it, mode: 'noaudio', q: 720, prefix: '' }, INFO, false),
    { folder: '/d', name: 'Песня： 12_34 [720p] (без звука)' });
  assert.deepStrictEqual(M.formatArgs({ mode: 'video', q: 1080 }, true),
    ['-f', 'bv*+ba/b', '-S', 'vcodec:h264,res:1080,fps,acodec:aac', '--merge-output-format', 'mp4', '--embed-metadata']);
});
