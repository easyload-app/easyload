'use strict';
// Папки программы. Папка данных та же, что в версии 2.0, чтобы сохранились настройки.
const path = require('node:path');

function dataDir({ platform, env, home }) {
  if (env.EASYLOAD_DATA) return env.EASYLOAD_DATA;
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'EasyLoad');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'EasyLoad');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'EasyLoad');
}

module.exports = { dataDir };
