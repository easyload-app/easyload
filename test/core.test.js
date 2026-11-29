'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { dataDir } = require('../src/main/paths');
const { createSettings } = require('../src/main/settings');
const { createEngine } = require('../src/main/engine-stub');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'easyload-'));

test('папка данных та же, что в 2.0', () => {
  assert.strictEqual(dataDir({ platform: 'win32', env: { LOCALAPPDATA: '/la' }, home: '/h' }), path.join('/la', 'EasyLoad'));
  assert.strictEqual(dataDir({ platform: 'darwin', env: {}, home: '/h' }),
    path.join('/h', 'Library', 'Application Support', 'EasyLoad'));
});

test('читает settings.json из 2.0, чужие типы пропускает', () => {
  const home = tmp(), dir = tmp();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(
    { folder: '/music/Загрузки', sort_by_type: false, compat: 'yes', cookies: 'firefox', welcomed: true }));
  const s = createSettings({ dir, home }).get();
  assert.strictEqual(s.folder, '/music/Загрузки');
  assert.strictEqual(s.sort_by_type, false);
  assert.strictEqual(s.compat, false);
  assert.strictEqual(s.cookies, 'firefox');
  assert.strictEqual(s.welcomed, true);
});

test('повреждённый файл — значения по умолчанию', () => {
  const home = tmp(), dir = tmp();
  fs.writeFileSync(path.join(dir, 'settings.json'), '{oops');
  const s = createSettings({ dir, home }).get();
  assert.strictEqual(s.folder, path.join(home, 'EasyLoad'));
  assert.strictEqual(s.welcomed, false);
});

test('сохраняет, создаёт папку (с кириллицей), раскрывает ~', () => {
  const home = tmp(), dir = path.join(tmp(), 'data');
  const settings = createSettings({ dir, home });
  assert.deepStrictEqual(settings.save({ folder: '~/Музыка', welcomed: true, cookies: 'bad' }), { ok: true });
  assert.ok(fs.statSync(path.join(home, 'Музыка')).isDirectory());
  const again = createSettings({ dir, home }).get();
  assert.strictEqual(again.folder, path.join(home, 'Музыка'));
  assert.strictEqual(again.cookies, 'none');
});

test('неподходящая папка не меняет настройки', () => {
  const home = tmp(), dir = tmp();
  fs.writeFileSync(path.join(home, 'file'), '');
  const settings = createSettings({ dir, home });
  const before = settings.get();
  assert.strictEqual(settings.save({ folder: '' }).ok, false);
  assert.strictEqual(settings.save({ folder: path.join(home, 'file', 'x') }).ok, false);
  assert.deepStrictEqual(settings.get(), before);
});

test('заглушка отличает ссылку от текста', () => {
  const engine = createEngine();
  assert.strictEqual(engine.analyze('привет').kind, 'invalid');
  assert.strictEqual(engine.analyze('https://youtu.be/abcdefghijk').video_status, 'error');
});
