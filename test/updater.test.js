'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const { tmp, makeZip, fakeGithub } = require('./helpers');
const { createUpdater, compareVersions, pickFile, macBundle, MAC_SCRIPT } = require('../src/main/updater');
const zip = require('../src/main/engine/zip');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const SETUP = Buffer.from('MZ установщик 3.1.0 '.repeat(5000));
const MACZIP = makeZip({ 'EasyLoad.app/Contents/MacOS/EasyLoad': 'новая', 'EasyLoad.app/Contents/Info.plist': 'plist' });

function release({ version = '3.1.0', setup = SETUP, setupSha, macSha } = {}) {
  const man = { version, files: {
    'win-x64': { name: 'EasyLoad-Setup.exe', size: setup.length, sha256: setupSha || sha(setup) },
    mac: { name: 'EasyLoad-mac.zip', size: MACZIP.length, sha256: macSha || sha(MACZIP) },
  } };
  return { 'easyload-app/easyload': { tag: `v${version}`, assets: {
    'latest.json': Buffer.from(JSON.stringify(man)), 'EasyLoad-Setup.exe': setup, 'EasyLoad-mac.zip': MACZIP } } };
}

function fakeSpawn(calls, fail) {
  return (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const ch = new EventEmitter();
    ch.unref = () => {};
    process.nextTick(() => (fail ? ch.emit('error', Object.assign(new Error('blocked'), { code: 'EACCES' })) : ch.emit('spawn')));
    return ch;
  };
}

function make(gh, extra = {}) {
  const calls = [], quits = [];
  const u = createUpdater({ version: '3.0.0', dir: tmp(), platform: 'win32', arch: 'x64', github: gh.url,
    spawn: fakeSpawn(calls, extra.spawnFails), quit: () => quits.push(1), retryDelay: 10, ...extra });
  return { u, calls, quits };
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));

test('версии: сравнение и выбор файла', () => {
  assert.ok(compareVersions('3.0.1', '3.0.0') > 0);
  assert.ok(compareVersions('3.0.0', '3.0.0-dev') > 0);
  assert.ok(compareVersions('v3.10.0', '3.9.9') > 0);
  assert.ok(compareVersions('3.0.0-beta.2', '3.0.0-beta.10') < 0);
  assert.strictEqual(compareVersions('3.0.0', '3.0.0'), 0);
  assert.strictEqual(compareVersions('мусор', '3.0.0'), 0);
  const man = JSON.parse(release()['easyload-app/easyload'].assets['latest.json']);
  assert.strictEqual(pickFile(man, 'win32', 'arm64').name, 'EasyLoad-Setup.exe');
  assert.strictEqual(pickFile(man, 'darwin', 'arm64').name, 'EasyLoad-mac.zip');
  assert.strictEqual(pickFile(man, 'linux', 'x64'), null);
  assert.strictEqual(pickFile({ files: { mac: { ...man.files.mac, name: '../x.zip' } } }, 'darwin', 'x64'), null);
  // путь Mac проверяется не на Windows: там path.resolve добавил бы букву диска
  if (process.platform !== 'win32') assert.strictEqual(macBundle('/Applications/EasyLoad.app/Contents/MacOS/EasyLoad'), '/Applications/EasyLoad.app');
  assert.strictEqual(macBundle('/usr/bin/electron'), null);
});

test('новой версии нет — ничего не качается', async () => {
  const gh = await fakeGithub(release({ version: '3.0.0' }));
  try {
    const { u, calls } = make(gh);
    assert.strictEqual(await u.start({ show: true }), false);
    assert.strictEqual(u.state().state, 'idle');
    assert.ok(!gh.hits.some(h => h.includes('Setup')));
    assert.strictEqual(calls.length, 0);
  } finally { gh.close(); }
});

test('выпусков нет или GitHub недоступен — тихо продолжаем', async () => {
  const gh = await fakeGithub({});
  try {
    const { u } = make(gh);
    assert.strictEqual(await u.check({ show: true }), false);
    assert.deepStrictEqual([u.state().state, u.state().show], ['idle', false]);
  } finally { gh.close(); }
});

test('Windows при запуске: окно с прогрессом, тихая установка и перезапуск', async () => {
  const gh = await fakeGithub(release());
  try {
    const seen = [];
    const { u, calls, quits } = make(gh, { log: () => seen.push(u.state()) });
    assert.strictEqual(await u.start({ show: true }), true);
    assert.ok(seen.some(s => s.state === 'downloading' && s.show && s.version === '3.1.0' && s.total === SETUP.length));
    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0].cmd.endsWith(path.join('update', 'EasyLoad-Setup.exe')));
    assert.deepStrictEqual(calls[0].args, ['/S', '--updated', '--force-run']);
    assert.strictEqual(calls[0].opts.detached, true);
    assert.ok(fs.readFileSync(calls[0].cmd).equals(SETUP));
    assert.deepStrictEqual([u.state().state, u.state().show, u.state().done], ['installing', true, SETUP.length]);
    await wait(900);
    assert.strictEqual(quits.length, 1);
    assert.ok(gh.hits.includes('GET /easyload-app/easyload/releases/download/v3.1.0/EasyLoad-Setup.exe'));
  } finally { gh.close(); }
});

test('неверная контрольная сумма — файл не запускается и удаляется', async () => {
  const gh = await fakeGithub(release({ setupSha: 'a'.repeat(64) }));
  try {
    const logs = [];
    const { u, calls } = make(gh, { log: (...a) => logs.push(a.join(' ')) });
    assert.strictEqual(await u.check({ show: true }), false);
    assert.strictEqual(calls.length, 0);
    assert.deepStrictEqual([u.state().state, u.state().show], ['idle', false]);
    assert.ok(logs.some(l => /контрольная сумма/.test(l)));
    assert.strictEqual(logs.filter(l => /attempt/.test(l)).length, 3);
  } finally { gh.close(); }
});

test('идут загрузки — не перезапускаем; ставим, когда всё скачано и 10 минут нет действий', async () => {
  const gh = await fakeGithub(release());
  try {
    let busy = true, t = 1_000_000, act = t;
    const { u, calls, quits } = make(gh, { isBusy: () => busy, now: () => t, lastActivity: () => act });
    assert.strictEqual(await u.start({ show: true }), true);
    assert.deepStrictEqual([u.state().state, u.state().show], ['ready', false]);
    assert.strictEqual(u.tick(), false);
    busy = false;
    t += 5 * 60_000;
    assert.strictEqual(u.tick(), false);   // недавно что-то делали
    t += 6 * 60_000;
    assert.strictEqual(u.tick(), true);
    assert.deepStrictEqual(calls[0].args, ['/S', '--updated', '--force-run']);
    assert.strictEqual(u.state().show, true);
    await wait(900);
    assert.strictEqual(quits.length, 1);
  } finally { gh.close(); }
});

test('закрытие программы до установки — ставим без перезапуска', async () => {
  const gh = await fakeGithub(release());
  try {
    const { u, calls, quits } = make(gh, { isBusy: () => true });
    await u.check();
    u.onQuit();
    assert.deepStrictEqual(calls[0].args, ['/S', '--updated']);
    u.onQuit();
    assert.strictEqual(calls.length, 1);
    await wait(900);
    assert.strictEqual(quits.length, 0);
  } finally { gh.close(); }
});

test('установщик не запустился — программа работает дальше', async () => {
  const gh = await fakeGithub(release());
  try {
    const { u, quits } = make(gh, { spawnFails: true });
    await u.check({ show: true });
    await wait(900);
    assert.strictEqual(quits.length, 0);
    assert.deepStrictEqual([u.state().state, u.state().show], ['idle', false]);
  } finally { gh.close(); }
});

test('Mac: распаковка, скрипт замены; переносной диск и чужая папка — без обновления', async () => {
  const gh = await fakeGithub(release());
  try {
    const apps = tmp();
    const app = path.join(apps, 'EasyLoad.app');
    fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
    const extractApp = async (z, out) => zip.extractAll(z, out);
    const { u, calls } = make(gh, { platform: 'darwin', arch: 'arm64', appPath: app, extractApp, pid: 4242 });
    assert.strictEqual(await u.check({ show: true }), true);
    const c = calls[0];
    assert.strictEqual(c.cmd, '/bin/sh');
    assert.deepStrictEqual(c.args.slice(1).map((a, i) => (i === 1 ? path.basename(path.dirname(a)) : a)),
      ['4242', 'app', app, '1']);
    assert.strictEqual(fs.readFileSync(path.join(c.args[2], 'Contents', 'MacOS', 'EasyLoad'), 'utf8'), 'новая');
    assert.strictEqual(fs.readFileSync(c.args[0], 'utf8'), MAC_SCRIPT);

    for (const where of ['/Volumes/EasyLoad/EasyLoad.app', '/private/var/folders/x/AppTranslocation/1/d/EasyLoad.app']) {
      const m = make(gh, { platform: 'darwin', arch: 'arm64', appPath: where, extractApp });
      assert.strictEqual(await m.u.check({ show: true }), false);
      assert.strictEqual(m.u.state().blocked, 'location');
      assert.strictEqual(m.calls.length, 0);
    }
  } finally { gh.close(); }
});

test('Mac: скрипт ждёт выхода, меняет программу, при неудаче возвращает старую', { skip: process.platform === 'win32' }, () => {
  const d = tmp();
  const script = path.join(d, 'apply.sh');
  fs.writeFileSync(script, MAC_SCRIPT);
  const app = path.join(d, 'Мои программы', 'EasyLoad.app');
  const fresh = path.join(d, 'update', 'app', 'EasyLoad.app');
  for (const [p, v] of [[app, 'старая'], [fresh, 'новая']]) {
    fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, 'v'), v);
  }
  const gone = execFileSync('sh', ['-c', 'sh -c "exit 0" & echo $!']).toString().trim();
  execFileSync('/bin/sh', [script, gone, fresh, app, '0']);
  assert.strictEqual(fs.readFileSync(path.join(app, 'v'), 'utf8'), 'новая');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(app)), ['EasyLoad.app']);
  // новой программы нет — старая остаётся на месте
  execFileSync('/bin/sh', [script, gone, path.join(d, 'нет.app'), app, '0']);
  assert.strictEqual(fs.readFileSync(path.join(app, 'v'), 'utf8'), 'новая');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(app)), ['EasyLoad.app']);
});

test('latest.json для выпуска', async () => {
  const { buildManifest } = await import('../scripts/release-manifest.mjs');
  const d = tmp();
  fs.writeFileSync(path.join(d, 'EasyLoad-Setup.exe'), SETUP);
  fs.writeFileSync(path.join(d, 'EasyLoad-mac.zip'), MACZIP);
  const man = await buildManifest(d, '3.1.0');
  assert.deepStrictEqual(man, JSON.parse(release()['easyload-app/easyload'].assets['latest.json']));
  await assert.rejects(buildManifest(tmp(), '3.1.0'), /нет файлов сборки/);
});
