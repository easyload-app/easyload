'use strict';
// Помощники для тестов: временные папки, zip-архивы, поддельный GitHub с выпусками.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'easyload-'));

// files: { 'a/b.txt': Buffer|string }. Нечётные файлы сжимаются, чётные хранятся как есть.
function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0, n = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const deflate = n++ % 2 === 0;
    const body = deflate ? zlib.deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data) >>> 0;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6);
    head.writeUInt16LE(deflate ? 8 : 0, 8); head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(body.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(nameBuf.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt8(3, 5); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x800, 8);
    cen.writeUInt16LE(deflate ? 8 : 0, 10); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(((name.endsWith('.exe') ? 0o755 : 0o644) << 16) >>> 0, 38); cen.writeUInt32LE(offset, 42);
    locals.push(head, nameBuf, body);
    centrals.push(cen, nameBuf);
    offset += head.length + nameBuf.length + body.length;
  }
  const cdir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10);
  end.writeUInt32LE(cdir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdir, end]);
}

// Поддельный GitHub: releases = { 'owner/repo': { tag, assets: { name: Buffer } } }.
// Ведёт себя как настоящий: /latest/download/ перенаправляет на /download/<tag>/.
async function fakeGithub(releases) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const m = /^\/([^/]+\/[^/]+)\/releases\/(latest\/download|download\/([^/]+))\/([^/?]+)$/.exec(req.url);
    const rel = m && releases[m[1]];
    if (!rel || releases.down) { res.statusCode = releases.down ? 503 : 404; return res.end(); }
    if (m[2] === 'latest/download') {
      res.writeHead(302, { Location: `/${m[1]}/releases/download/${encodeURIComponent(rel.tag)}/${m[4]}` });
      return res.end();
    }
    const body = rel.assets[m[4]];
    if (!body || decodeURIComponent(m[3]) !== rel.tag) { res.statusCode = 404; return res.end(); }
    res.writeHead(200, { 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, hits, close: () => server.close() };
}

module.exports = { tmp, makeZip, fakeGithub };
