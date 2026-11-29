'use strict';
// settings.json в формате версии 2.0: те же ключи и значения.
const fs = require('node:fs');
const path = require('node:path');

const COOKIES = ['none', 'firefox', 'chrome', 'edge', 'safari', 'file'];

function defaultFolder(home) {
  const downloads = path.join(home, 'Downloads');
  const base = fs.existsSync(downloads) ? downloads : home;
  return path.join(base, 'EasyLoad');
}

function expandHome(p, home) {
  return p === '~' || /^~[\\/]/.test(p) ? path.join(home, p.slice(1)) : p;
}

function createSettings({ dir, home }) {
  const file = path.join(dir, 'settings.json');
  const values = {
    folder: defaultFolder(home),
    sort_by_type: true,   // раскладывать по папкам «Видео» и «Аудио»
    compat: false,        // видео для старых плееров: MP4 H.264, до 1080p
    cookies: 'none',
    cookies_file: '',
    welcomed: false,
  };

  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    for (const key of Object.keys(values)) {
      if (data && typeof data[key] === typeof values[key]) values[key] = data[key];
    }
  } catch { /* файла ещё нет или он повреждён — остаются значения по умолчанию */ }

  function save(patch) {
    const next = { ...values };
    for (const key of ['folder', 'cookies', 'cookies_file']) {
      if (typeof patch?.[key] === 'string') next[key] = patch[key].trim();
    }
    for (const key of ['sort_by_type', 'compat', 'welcomed']) {
      if (patch && key in patch) next[key] = Boolean(patch[key]);
    }
    if (!COOKIES.includes(next.cookies)) next.cookies = 'none';

    next.folder = expandHome(next.folder, home);
    if (!path.isAbsolute(next.folder)) return { ok: false, error: 'Не удалось создать папку: укажите полный путь.' };
    try {
      fs.mkdirSync(next.folder, { recursive: true });
    } catch (e) {
      return { ok: false, error: `Не удалось создать папку: ${e.code || e.message}` };
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = path.join(dir, 'settings.tmp');
      fs.writeFileSync(tmp, JSON.stringify(next, null, 1), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      return { ok: false, error: `Не удалось сохранить настройки: ${e.code || e.message}` };
    }
    Object.assign(values, next);
    return { ok: true };
  }

  return { get: () => ({ ...values }), save };
}

module.exports = { createSettings, defaultFolder };
