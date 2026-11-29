'use strict';
// Всё, что окно может попросить у программы. Заменяет /api/* версии 2.0.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ipcMain, dialog, shell, clipboard, BrowserWindow } = require('electron');

function registerIpc({ settings, engine, updater = null, activity = {}, log, appVersion, pageUrl }) {
  function handle(channel, fn) {
    ipcMain.handle(`el:${channel}`, (event, ...args) => {
      // отвечаем только своей странице
      if (event.senderFrame?.url !== pageUrl) throw new Error('forbidden');
      return fn(event, ...args);
    });
  }

  const platform = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
  const view = () => ({ ...settings.get(), platform, versions: engine.versions(), app: appVersion });

  handle('settings:get', () => view());
  handle('settings:save', (_e, patch) => {
    const r = settings.save(patch);
    return r.ok ? { ok: true, settings: view() } : r;
  });

  // действия пользователя: пока они идут, программа не перезапускается для обновления
  const touch = (fn) => (...args) => { activity.t = Date.now(); return fn(...args); };
  handle('analyze', touch((_e, url) => engine.analyze(url)));
  handle('details', touch((_e, body) => engine.details(body)));
  handle('download', touch((_e, body) => engine.download(body)));
  handle('job', touch((_e, action, id) => engine.jobAction(action, id)));
  handle('engine:retry', () => engine.retry());
  handle('state', (_e, analysisId) => ({ ...engine.state(analysisId), update: updater ? updater.state() : null }));

  handle('clipboard:read', () => clipboard.readText());

  handle('pick', async (event, kind, initial) => {
    const folder = kind !== 'file';
    const title = folder ? 'Куда сохранять файлы' : 'Выберите файл cookies.txt';
    const start = initial || settings.get().folder;
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title,
      message: title,
      defaultPath: fs.existsSync(start) ? start : os.homedir(),
      properties: folder ? ['openDirectory', 'createDirectory'] : ['openFile'],
      filters: folder ? [] : [{ name: 'cookies.txt', extensions: ['txt'] }, { name: '*', extensions: ['*'] }],
    });
    return { path: r.canceled ? null : r.filePaths[0] };
  });

  // Файл только показываем в папке, но не открываем; открываются лишь папки.
  handle('reveal', async (_e, target) => {
    const p = String(target || settings.get().folder);
    if (!path.isAbsolute(p)) return { ok: false };
    try {
      if (!fs.existsSync(p)) {
        if (p !== settings.get().folder) return { ok: false };
        fs.mkdirSync(p, { recursive: true });
      }
      if (fs.statSync(p).isDirectory() && !(process.platform === 'darwin' && p.endsWith('.app'))) {
        const error = await shell.openPath(p);
        if (error) log('reveal failed:', error);
        return { ok: !error };
      }
      shell.showItemInFolder(p);
      return { ok: true };
    } catch (e) {
      log('reveal failed:', e.message);
      return { ok: false };
    }
  });

  handle('log:show', () => {
    if (!fs.existsSync(log.file)) log('log opened');
    shell.showItemInFolder(log.file);
    return { ok: true };
  });
}

module.exports = { registerIpc };
