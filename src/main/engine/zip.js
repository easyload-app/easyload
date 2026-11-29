'use strict';
// Распаковка zip (архивы yt-dlp и Deno) без сторонних библиотек: хватает zlib из Node.
// Поддерживает «stored» и «deflate», проверяет CRC, не выпускает файлы за пределы папки.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function entries(buf) {
  // конец центрального каталога ищем с конца (за ним может быть комментарий до 64 КБ)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip: не найден каталог архива');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new Error('zip: формат zip64 не поддерживается');
  const list = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip: повреждён каталог архива');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const made = buf.readUInt8(p + 5);   // 3 — архив сделан в Unix, в старших битах лежат права
    const attrs = buf.readUInt32LE(p + 38);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nlen);
    list.push({ name, method, crc, csize, size, local, mode: made === 3 ? (attrs >>> 16) & 0o777 : 0 });
    p += 46 + nlen + xlen + clen;
  }
  return list;
}

function read(buf, e) {
  if (buf.readUInt32LE(e.local) !== 0x04034b50) throw new Error(`zip: повреждён файл ${e.name}`);
  const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
  const raw = buf.subarray(start, start + e.csize);
  let data;
  if (e.method === 0) data = raw;
  else if (e.method === 8) data = zlib.inflateRawSync(raw);
  else throw new Error(`zip: неизвестное сжатие ${e.method} в ${e.name}`);
  if (data.length !== e.size || (zlib.crc32(data) >>> 0) !== e.crc) throw new Error(`zip: файл ${e.name} повреждён`);
  return data;
}

// Распаковать весь архив в папку dest. Возвращает список путей файлов.
function extractAll(file, dest) {
  const buf = fs.readFileSync(file);
  const root = path.resolve(dest);
  const out = [];
  for (const e of entries(buf)) {
    const to = path.resolve(root, e.name);
    if (to !== root && !to.startsWith(root + path.sep)) throw new Error(`zip: недопустимый путь ${e.name}`);
    if (e.name.endsWith('/')) { fs.mkdirSync(to, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, read(buf, e));
    if (e.mode & 0o111) fs.chmodSync(to, 0o755);
    out.push(to);
  }
  return out;
}

// Достать один файл по имени (без папок внутри архива) и записать в dest.
function extractOne(file, baseName, dest) {
  const buf = fs.readFileSync(file);
  const e = entries(buf).find(x => x.name.split('/').pop() === baseName);
  if (!e) throw new Error(`в архиве нет ${baseName}`);
  fs.writeFileSync(dest, read(buf, e));
}

module.exports = { extractAll, extractOne };
