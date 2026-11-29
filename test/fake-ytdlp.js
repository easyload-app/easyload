'use strict';
// Поддельный yt-dlp для тестов движка. Отвечает так же, как настоящий с шаблонами EasyLoad.
// Ссылки http://fake.test/<вид>/<id>: v — видео, pl — плейлист, rl — первый раз «YouTube ограничил», rr — всегда,
// slow — долгая загрузка, err — страница не найдена. Счётчики попыток — в папке FAKE_STATE.
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.lastIndexOf(name); return i >= 0 ? args[i + 1] : null; };
const T = '\t';
const say = (...parts) => process.stdout.write(parts.join(T) + '\n');
const fail = (text) => { process.stderr.write(`ERROR: ${text}\n`); process.exit(1); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function info(url) {
  const [, kind, id = 'x'] = new URL(url).pathname.split('/');
  if (kind === 'err') fail('[generic] nope: Unable to download webpage: HTTP Error 404: File not found');
  if (kind === 'pl') {
    return { _type: 'playlist', id: 'pl', title: 'Плейлист: тест', extractor_key: 'Generic', webpage_url: url,
      entries: ['a', 'b', 'c'].map(x => ({ _type: 'url', ie_key: 'Generic', id: x, title: `Пункт ${x}`, url: `http://fake.test/v/${x}`, duration: 5 })) };
  }
  return { _type: 'video', id: `${kind}${id}`, title: `Видео ${kind} ${id}`, extractor_key: 'Generic', webpage_url: url,
    duration: 10, formats: [{ format_id: 'v720', vcodec: 'avc1.4d401f', acodec: 'mp4a.40.2', width: 1280, height: 720, filesize: 4000, ext: 'mp4' }] };
}

function count(id) {
  const dir = process.env.FAKE_STATE;
  const f = path.join(dir, id);
  const n = (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0) + 1;
  fs.writeFileSync(f, String(n));
  return n;
}

async function main() {
  if (args.includes('-J')) return process.stdout.write(JSON.stringify(info(args[args.length - 1])));
  const raw = JSON.parse(fs.readFileSync(opt('--load-info-json'), 'utf8'));
  const n = count(raw.id);
  if ((raw.id.startsWith('rl') && n === 1) || raw.id.startsWith('rr')) fail('[youtube] x: Sign in to confirm you’re not a bot');
  const file = path.join(opt('-P'), opt('-o').replace('.%(ext)s', '.mp4').replace(/%%/g, '%'));
  if (fs.existsSync(file)) { say('EL_FILE', JSON.stringify(file)); return; }
  say('EL_PRE', JSON.stringify({ format_id: 'v720', filesize: 4000 }), '[]');
  const steps = raw.id.startsWith('slow') ? 200 : 4;
  for (let i = 1; i <= steps; i++) {
    say('EL_DL', JSON.stringify({ status: 'downloading', downloaded_bytes: i * (4000 / steps), total_bytes: 4000, speed: 1000, eta: 1 }), '"v720"');
    fs.writeFileSync(file + '.part', 'x'.repeat(i));
    await sleep(raw.id.startsWith('slow') ? 50 : 5);
  }
  say('EL_DL', JSON.stringify({ status: 'finished', downloaded_bytes: 4000, total_bytes: 4000 }), '"v720"');
  fs.renameSync(file + '.part', file);
  say('EL_PP', JSON.stringify({ status: 'started', postprocessor: 'MoveFiles' }));
  say('EL_FILE', JSON.stringify(file));
}
main();
