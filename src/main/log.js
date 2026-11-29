'use strict';
// Журнал log.txt в папке данных. Больше 2 МБ — старый уезжает в log.old.txt.
const fs = require('node:fs');
const path = require('node:path');

function createLog(dir) {
  const file = path.join(dir, 'log.txt');
  function log(...parts) {
    const stamp = new Date().toLocaleString('sv-SE');
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 2_000_000) fs.renameSync(file, path.join(dir, 'log.old.txt'));
      fs.appendFileSync(file, `${stamp} ${parts.join(' ')}\n`, 'utf8');
    } catch { /* журнал не должен ронять программу */ }
  }
  log.file = file;
  return log;
}

module.exports = { createLog };
