// Проверки собранного установщика на настоящей Windows (GitHub Actions).
// Запуск: node scripts/ci/windows.mjs <EasyLoad-Setup.exe> <папка со сборкой новее> <её версия>
import assert from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fakeRelease, launchForUpdate, ok, run, sleep, smoke, waitFor } from './lib.mjs';

const [setup, nextDir, nextVersion] = process.argv.slice(2);
const SETUP = path.resolve(setup);
const LOCAL = process.env.LOCALAPPDATA;
const DEFAULT_DIR = path.join(LOCAL, 'Programs', 'EasyLoad');
const DEFAULT_DATA = path.join(LOCAL, 'EasyLoad');
// пробелы и кириллица (в том числе «й» и «ё») — как у пользователя с русским именем
const ROOT = path.join(process.env.RUNNER_TEMP || process.env.TEMP, 'Проверка Йёж');
const CYR_DIR = path.join(ROOT, 'Программы', 'EasyLoad');
const CYR_DATA = path.join(ROOT, 'Данные');
const OLD_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\EasyLoad';
const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

const ps = (script) => execFileSync('powershell', ['-NoProfile', '-Command',
  `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { encoding: 'utf8' }).trim();
const q = (s) => `'${s.replace(/'/g, "''")}'`;
const regExists = (key) => { try { execFileSync('reg', ['query', key], { stdio: 'ignore' }); return true; } catch { return false; } };
const version = (exe) => ps(`(Get-Item -LiteralPath ${q(exe)}).VersionInfo.ProductVersion`);
const running = () => Number(ps(`@(Get-Process EasyLoad -ErrorAction SilentlyContinue).Count`));
const killAll = () => { try { execFileSync('taskkill', ['/F', '/T', '/IM', 'EasyLoad.exe'], { stdio: 'ignore' }); } catch { /* нет */ } };

// /D= должен идти последним и без кавычек — так его понимает NSIS
function install(dir = null) {
  execFileSync(SETUP, ['/S', ...(dir ? [`/D=${dir}`] : [])], { windowsVerbatimArguments: true, timeout: 300_000 });
}
async function uninstall(dir) {
  const un = path.join(dir, 'Uninstall EasyLoad.exe');
  // деинсталлятор копирует себя во временную папку и сразу выходит
  execFileSync(un, ['/currentuser', '/S'], { timeout: 300_000 });
  await waitFor('удаление', () => !fs.existsSync(path.join(dir, 'EasyLoad.exe')), 120_000);
}

function fake20() {
  fs.mkdirSync(path.join(DEFAULT_DIR, 'app'), { recursive: true });
  fs.mkdirSync(path.join(DEFAULT_DIR, 'python'), { recursive: true });
  fs.writeFileSync(path.join(DEFAULT_DIR, 'app', 'easyload.py'), '# 2.0');
  fs.writeFileSync(path.join(DEFAULT_DIR, 'EasyLoad.ico'), 'ico');
  fs.writeFileSync(path.join(DEFAULT_DIR, 'Uninstall.exe'), '2.0');
  const pyw = path.join(DEFAULT_DIR, 'python', 'pythonw.exe');
  fs.copyFileSync(process.execPath, pyw);   // «запущенная 2.0»
  const old = spawn(pyw, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
  old.unref();
  execFileSync('reg', ['add', OLD_KEY, '/v', 'UninstallString', '/d', `"${DEFAULT_DIR}\\Uninstall.exe"`, '/f']);
  fs.mkdirSync(DEFAULT_DATA, { recursive: true });
  const folder = path.join(ROOT, 'Из версии 2.0');
  fs.writeFileSync(path.join(DEFAULT_DATA, 'settings.json'), JSON.stringify({ welcomed: true, folder }), 'utf8');
  return { old, folder };
}

await run('Windows', () => [path.join(DEFAULT_DATA, 'log.txt'), path.join(CYR_DATA, 'log.txt')], async () => {
  killAll();
  const { old, folder } = fake20();
  let oldGone = false;
  old.on('exit', () => { oldGone = true; });
  await sleep(1000);

  install();
  const exe = path.join(DEFAULT_DIR, 'EasyLoad.exe');
  assert.ok(fs.existsSync(exe), `нет ${exe}`);
  for (const n of ['app', 'python', 'EasyLoad.ico', 'Uninstall.exe']) {
    assert.ok(!fs.existsSync(path.join(DEFAULT_DIR, n)), `остался файл 2.0: ${n} (запущенная 2.0 закрыта: ${oldGone})`);
  }
  assert.ok(!regExists(OLD_KEY), 'остался ключ реестра 2.0');
  await waitFor('закрытие запущенной 2.0', () => oldGone, 10_000);
  assert.ok(fs.readFileSync(path.join(DEFAULT_DATA, 'settings.json'), 'utf8').includes('Из версии 2.0'), 'настройки 2.0 пропали');
  assert.match(ps(`(Get-ChildItem Registry::${UNINSTALL} | ForEach-Object { $_.GetValue('DisplayName') }) -join ';'`), /EasyLoad/);
  for (const where of ['Desktop', 'Programs']) {
    const target = ps(`(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('${where}')) 'EasyLoad.lnk')).TargetPath`);
    assert.strictEqual(target.toLowerCase(), exe.toLowerCase(), `ярлык ${where}`);
  }
  ok('установка поверх 2.0: файлы и ключ 2.0 убраны, 2.0 закрыта, настройки на месте, ярлыки ведут на EasyLoad.exe');

  await smoke({ exe, dataDir: DEFAULT_DATA, folder, label: 'поверх 2.0', screenshot: path.resolve('window-windows.png') });

  await uninstall(DEFAULT_DIR);
  assert.ok(fs.existsSync(path.join(DEFAULT_DATA, 'settings.json')), 'тихое удаление стёрло настройки');
  ok('тихое удаление: программа удалена, настройки остались');

  install(CYR_DIR);
  const cyr = path.join(CYR_DIR, 'EasyLoad.exe');
  assert.ok(fs.existsSync(cyr), `нет ${cyr}`);
  ok(`установка в папку с кириллицей: ${CYR_DIR}`);
  await smoke({ exe: cyr, dataDir: CYR_DATA, folder: path.join(ROOT, 'Загрузки'), label: 'кириллица' });

  // настоящее обновление: тихий установщик и перезапуск
  const before = version(cyr);
  const release = await fakeRelease(path.resolve(nextDir), nextVersion);
  const app = launchForUpdate(cyr, CYR_DATA, release.url);
  await waitFor('выход старой версии', () => app.exited, 180_000);
  await waitFor(`версия ${nextVersion} на диске`, () => version(cyr).startsWith(nextVersion), 240_000);
  ok(`обновление: ${before} → ${version(cyr)} в той же папке`);
  await waitFor('перезапуск после обновления', () => running() > 0, 90_000);
  ok('обновление: программа перезапустилась сама');
  release.server.close();
  killAll();
  await sleep(2000);
  await uninstall(CYR_DIR);
  ok('удаление после обновления прошло');
});
