'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, dialog, nativeTheme, screen } = require('electron');

const { dataDir } = require('./paths');
const { createLog } = require('./log');
const { createSettings } = require('./settings');
const { createEngine } = require('./engine');
const { registerIpc } = require('./ipc');
const { createUpdater, macBundle } = require('./updater');

const DATA = dataDir({ platform: process.platform, env: process.env, home: os.homedir() });
const PAGE = path.join(__dirname, '..', 'renderer', 'index.html');
const ICON = path.join(__dirname, '..', '..', 'assets', 'icon', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

// Служебные файлы Electron держим в подпапке: в самой папке данных лежат settings.json,
// engine/ и cache/ из 2.0, а Electron создал бы там свою Cache.
// Путь задаётся до блокировки «одна копия»: она привязана к этой папке.
const SHELL_DATA = path.join(DATA, 'electron');
fs.mkdirSync(SHELL_DATA, { recursive: true });
app.setPath('userData', SHELL_DATA);
// тот же идентификатор, что у ярлыков установщика: один значок на панели задач
if (process.platform === 'win32') app.setAppUserModelId('app.easyload.desktop');

let win = null;
let engine = null;
let updater = null;
const activity = { t: 0 };   // когда пользователь последний раз что-то делал — для обновления в покое
let closeConfirmed = false;

// Для проверок без настоящих компонентов: EASYLOAD_DEV_YTDLP='["python3","-m","yt_dlp"]'
function devOverride() {
  const v = process.env.EASYLOAD_DEV_YTDLP;
  if (!v) return null;
  try { return { ytdlp: JSON.parse(v) }; } catch { return { ytdlp: [v] }; }
}

// Закрытие окна во время загрузок: спросить. Так же и для ⌘Q на Mac — он тоже закрывает окно.
function confirmClose(e) {
  if (closeConfirmed || !engine || !engine.busy()) return;
  e.preventDefault();
  const choice = dialog.showMessageBoxSync(win, {
    type: 'question',
    buttons: ['Закрыть', 'Не закрывать'],
    defaultId: 1,
    cancelId: 1,
    title: 'EasyLoad',
    message: 'Идут загрузки. Закрыть EasyLoad и прервать их?',
  });
  if (choice !== 0) return;
  closeConfirmed = true;
  app.quit();
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1000, area.width),
    height: Math.min(880, area.height),
    minWidth: 420,
    minHeight: 520,
    title: 'EasyLoad',
    icon: ICON,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121317' : '#EEF0F3',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  // окно показывает только свою страницу
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => win.show());
  win.on('close', confirmClose);
  win.on('closed', () => { win = null; });
  win.loadFile(PAGE);
}

// На Mac без меню не работают ⌘C, ⌘V и ⌘Q. На Windows меню не нужно.
function setMenu() {
  if (process.platform !== 'darwin') return Menu.setApplicationMenu(null);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'EasyLoad', submenu: [
      { role: 'hide', label: 'Скрыть EasyLoad' },
      { role: 'hideOthers', label: 'Скрыть остальные' },
      { role: 'unhide', label: 'Показать все' },
      { type: 'separator' },
      { role: 'quit', label: 'Завершить EasyLoad' },
    ] },
    { label: 'Правка', submenu: [
      { role: 'undo', label: 'Отменить' },
      { role: 'redo', label: 'Повторить' },
      { type: 'separator' },
      { role: 'cut', label: 'Вырезать' },
      { role: 'copy', label: 'Скопировать' },
      { role: 'paste', label: 'Вставить' },
      { role: 'selectAll', label: 'Выбрать все' },
    ] },
    { label: 'Окно', submenu: [
      { role: 'minimize', label: 'Свернуть' },
      { role: 'close', label: 'Закрыть' },
    ] },
  ]));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!app.isReady()) return;
    if (!win) return createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    const log = createLog(DATA);
    log(`start v${app.getVersion()} ${process.platform}-${process.arch} electron ${process.versions.electron}`);
    const settings = createSettings({ dir: DATA, home: os.homedir() });
    engine = createEngine({ dataDir: DATA, settings, log, override: devOverride(), userAgent: `EasyLoad/${app.getVersion()}` });
    engine.start();
    // Обновление программы. Не из сборки — только для проверки на поддельном выпуске
    // (EASYLOAD_UPDATE_GITHUB=адрес) и без установки: иначе заменился бы Electron из node_modules.
    const updGithub = process.env.EASYLOAD_UPDATE_GITHUB;
    updater = createUpdater({
      version: app.getVersion(),
      dir: DATA,
      // проверка на Linux идёт как на Windows: установка всё равно не запускается
      platform: !app.isPackaged && process.platform === 'linux' ? 'win32' : process.platform,
      log,
      userAgent: `EasyLoad/${app.getVersion()}`,
      github: updGithub || undefined,
      appPath: process.platform === 'darwin' ? macBundle(process.execPath) : process.execPath,
      isBusy: () => engine.busy(),
      lastActivity: () => activity.t,
      quit: () => app.quit(),
      dryRun: !app.isPackaged,
    });
    // при первом запуске окно обновления не показываем: сначала приветствие
    if (app.isPackaged || updGithub) updater.start({ show: Boolean(settings.get().welcomed) });
    registerIpc({
      settings,
      engine,
      updater,
      activity,
      log,
      appVersion: app.getVersion(),
      pageUrl: pathToFileURL(PAGE).href,
    });
    setMenu();
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
  // недокачанное не оставляем, процессы yt-dlp и ffmpeg завершаем вместе с программой
  // скачанное обновление ставится при выходе, если не успело поставиться раньше
  app.on('will-quit', () => {
    if (engine) engine.shutdown();
    if (updater) updater.onQuit();
  });
}
