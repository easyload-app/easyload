// Страница скачивания (docs/): ссылки совпадают с именами файлов сборки, свои файлы на месте.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'docs', 'index.html'), 'utf8');
const config = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');

test('ссылки скачивания ведут на файлы выпуска', () => {
  const base = 'https://github.com/easyload-app/easyload/releases/latest/download/';
  const names = [...config.matchAll(/artifactName: (\S+)/g)].map((m) => m[1].replace('${ext}', 'exe'));
  assert.deepStrictEqual(names, ['EasyLoad-Setup.exe', 'EasyLoad.dmg']);
  for (const file of names) assert.ok(html.includes(`href="${base}${file}"`), file);
});

test('все локальные файлы страницы существуют', () => {
  const refs = [...html.matchAll(/(?:href|src)="([^":#]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length >= 4);
  for (const ref of refs) assert.ok(fs.existsSync(path.join(root, 'docs', ref)), ref);
});
