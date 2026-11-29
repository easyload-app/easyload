'use strict';
// Запуск yt-dlp, ffmpeg и ffprobe отдельными процессами: без окна консоли, с отменой всего дерева процессов.
const { spawn, spawnSync } = require('node:child_process');

const IS_WIN = process.platform === 'win32';
const BROWSERS = ['firefox', 'chrome', 'edge', 'safari', 'brave'];

class Cancelled extends Error {
  constructor() { super('cancelled'); this.cancelled = true; }
}

// Общие параметры yt-dlp, как base_args в 2.0.
function baseArgs({ cacheDir, ffmpegDir, deno, settings }) {
  const a = ['--ignore-config', '--color', 'never', '--socket-timeout', '20', '--cache-dir', cacheDir,
    '--no-mtime', '--concurrent-fragments', '4', '--retries', '5', '--fragment-retries', '10'];
  if (ffmpegDir) a.push('--ffmpeg-location', ffmpegDir);
  if (deno) a.push('--js-runtimes', `deno:${deno}`);
  if (settings.cookies === 'file') {
    if (settings.cookies_file) a.push('--cookies', settings.cookies_file);
  } else if (BROWSERS.includes(settings.cookies)) a.push('--cookies-from-browser', settings.cookies);
  return a;
}

// Завершить процесс вместе с дочерними (yt-dlp запускает ffmpeg).
function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  try {
    if (IS_WIN) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    else {
      process.kill(-child.pid, 'SIGTERM');
      setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* уже завершён */ } }, 2000).unref();
    }
  } catch { try { child.kill('SIGKILL'); } catch { /* уже завершён */ } }
}

// Запустить программу. onLine — каждая строка stdout. Возвращает { done: Promise, child }.
// done → { code, stdout, stderr, error }; error — текст ошибки yt-dlp (строки ERROR:).
function run(cmd, args, { onLine, keepStdout = false, log = () => {} } = {}) {
  const child = spawn(cmd[0], [...cmd.slice(1), ...args], {
    windowsHide: true, detached: !IS_WIN, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } });   // кириллица в путях и ошибках
  let out = '', rest = '', errRest = '', err = '';
  const errors = [];
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (s) => {
    if (keepStdout) out += s;
    if (!onLine) return;
    rest += s;
    const lines = rest.split(/\r?\n|\r/);
    rest = lines.pop();
    for (const line of lines) if (line) onLine(line);
  });
  // строки постобработки (EL_PP) yt-dlp пишет в stderr, остальное — в stdout
  child.stderr.on('data', (s) => {
    errRest += s;
    const lines = errRest.split(/\r?\n|\r/);
    errRest = lines.pop();
    for (const line of lines) {
      if (line.startsWith('EL_')) { if (onLine) onLine(line); } else err = (err + line + '\n').slice(-20000);
    }
  });
  const done = new Promise((resolve) => {
    child.on('error', (e) => resolve({ code: -1, stdout: out, stderr: err, error: `${e.code || ''} ${e.message}` }));
    child.on('close', (code, signal) => {
      if (onLine && rest) onLine(rest);
      if (errRest) err += errRest;
      for (const line of err.split(/\r?\n/)) {
        if (/^ERROR:/.test(line)) errors.push(line);
        else if (/^WARNING:/.test(line)) log('yt-dlp WARN', line.slice(9, 400));
      }
      const tail = err.trim().split(/\r?\n/).slice(-5).join('\n');
      resolve({ code: code ?? -1, signal, stdout: out, stderr: err, error: errors.join('\n') || tail });
    });
  });
  return { child, done };
}

module.exports = { run, baseArgs, killTree, Cancelled };
