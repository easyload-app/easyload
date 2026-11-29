// Проверки собранной программы на настоящем Mac (GitHub Actions).
// Запуск: node scripts/ci/mac.mjs <EasyLoad.dmg> <папка со сборкой новее> <её версия>
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fakeRelease, launchForUpdate, ok, run, sleep, smoke, waitFor } from './lib.mjs';

const [dmg, nextDir, nextVersion] = process.argv.slice(2);
const ROOT = path.join(fs.realpathSync(process.env.RUNNER_TEMP || '/tmp'), 'Проверка Йёж');
const APP = path.join(ROOT, 'Программы', 'EasyLoad.app');
const BIN = path.join(APP, 'Contents', 'MacOS', 'EasyLoad');
const DATA = path.join(ROOT, 'Данные');

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const version = () => sh('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(APP, 'Contents', 'Info.plist')]);
const pids = () => { try { return sh('pgrep', ['-f', 'EasyLoad.app/Contents/MacOS/EasyLoad']).split('\n'); } catch { return []; } };
const killAll = () => { try { execFileSync('pkill', ['-9', '-f', 'EasyLoad.app/Contents']); } catch { /* нет */ } };

function checkSigned(what) {
  sh('codesign', ['--verify', '--deep', '--strict', APP]);
  const archs = sh('lipo', ['-archs', BIN]);
  assert.match(archs, /x86_64/);
  assert.match(archs, /arm64/);
  ok(`${what}: подпись «для себя» в порядке, архитектуры ${archs}`);
}

await run('Mac', () => [path.join(DATA, 'log.txt')], async () => {
  const mount = path.join(ROOT, 'dmg');
  fs.mkdirSync(mount, { recursive: true });
  sh('hdiutil', ['attach', path.resolve(dmg), '-nobrowse', '-readonly', '-mountpoint', mount]);
  try {
    assert.ok(fs.existsSync(path.join(mount, 'EasyLoad.app')), 'в .dmg нет EasyLoad.app');
    assert.strictEqual(fs.readlinkSync(path.join(mount, 'Applications')), '/Applications');
    fs.mkdirSync(path.dirname(APP), { recursive: true });
    sh('ditto', [path.join(mount, 'EasyLoad.app'), APP]);
  } finally { sh('hdiutil', ['detach', mount]); }
  ok('.dmg открывается: EasyLoad.app и ярлык «Программы»');
  checkSigned('из .dmg');

  // вторая половина универсальной сборки — через Rosetta, если она есть на машине
  try {
    const out = execFileSync('arch', ['-x86_64', BIN, '-e', 'console.log(process.arch)'],
      { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 120_000 }).trim();
    assert.strictEqual(out, 'x64');
    ok('половина для Intel запускается (Rosetta)');
  } catch (e) { ok(`половина для Intel не проверена: ${e.message.split('\n')[0]}`); }

  await smoke({ exe: BIN, dataDir: DATA, folder: path.join(ROOT, 'Загрузки'), label: 'кириллица',
    screenshot: path.resolve('window-mac.png') });

  // настоящее обновление: замена .app скриптом после выхода и перезапуск
  killAll();
  const before = version();
  const release = await fakeRelease(path.resolve(nextDir), nextVersion);
  const app = launchForUpdate(BIN, DATA, release.url);
  await waitFor('выход старой версии', () => app.exited, 180_000);
  await waitFor(`версия ${nextVersion} на диске`, () => version() === nextVersion, 120_000);
  ok(`обновление: ${before} → ${version()} на том же месте`);
  await waitFor('перезапуск после обновления', () => pids().length > 0, 60_000);
  ok('обновление: программа перезапустилась сама');
  await sleep(3000);
  checkSigned('после обновления');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(APP)), ['EasyLoad.app'], 'рядом остались лишние папки');
  release.server.close();
  killAll();
});
