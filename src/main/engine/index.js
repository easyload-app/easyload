'use strict';
// Движок загрузки. Функции и формы ответов — как /api/* версии 2.0 (dev/ARCHITECTURE.md, «Связь окна и программы»).
// yt-dlp запускается отдельной программой; сведения о ссылке сохраняются и передаются в загрузку
// через --load-info-json, чтобы не спрашивать сайт второй раз.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createComponents } = require('./components');
const { resolveLink, classify, videoUrl, playlistUrl } = require('./links');
const { errKind, errView } = require('./errors');
const M = require('./media');
const Y = require('./ytdlp');

const INFO_TTL = 2.5 * 3600_000;    // ссылки на потоки YouTube живут около 6 часов
const RATE_LIMIT_WAIT = 600_000;    // пауза всей очереди при ограничении YouTube (тесты задают свою)
const REPAIR_EVERY = 1800_000;
const ACTIVE = ['active', 'post', 'waiting', 'prepare'];
const BUSY = ['queued', ...ACTIVE];
const T = '\t';
const DL_TEMPLATE = `download:EL_DL${T}%(progress.{status,downloaded_bytes,total_bytes,total_bytes_estimate,speed,eta})j${T}%(info.format_id)j`;
const PP_TEMPLATE = `postprocess:EL_PP${T}%(progress.{status,postprocessor})j`;
const FIELDS = 'format_id,filesize,filesize_approx,tbr,vbr,abr';
const PRE_PRINT = `before_dl:EL_PRE${T}%(.{${FIELDS}})j${T}%(requested_formats.:.{${FIELDS}})j`;
const FILE_PRINT = `after_move:EL_FILE${T}%(filepath)j`;

const PP_TEXT = {
  Merger: 'Склеиваем видео и звук',
  ExtractAudio: 'Делаем MP3',
  EmbedThumbnail: 'Добавляем обложку',
  ThumbnailsConvertor: 'Готовим обложку',
  Metadata: 'Записываем название',
  FFmpegMetadata: 'Записываем название',
  VideoConvertor: 'Перекодируем видео',
  VideoRemuxer: 'Упаковываем видео',
  FixupM3u8: 'Проверяем файл',
  FixupM4a: 'Проверяем файл',
  FixupStretched: 'Проверяем файл',
  FixupDuplicateMoov: 'Проверяем файл',
  FixupTimestamp: 'Проверяем файл',
};

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const now = () => Date.now();
const sec = (ms) => ms / 1000;
const hex = (n) => crypto.randomBytes(n).toString('hex');

class PlaylistResult extends Error {
  constructor(info) { super('playlist'); this.info = info; }
}

// Убрать служебные поля (с «_» в начале), как _clean в 2.0.
function clean(obj) {
  if (Array.isArray(obj)) return obj.map(clean);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) if (!k.startsWith('_')) out[k] = clean(v);
    return out;
  }
  return obj;
}

function createEngine({ dataDir, settings, log = () => {}, fetch = globalThis.fetch, components, override,
  platform = process.platform, arch = process.arch, github, userAgent = 'EasyLoad', rateLimitWait = RATE_LIMIT_WAIT }) {
  const ENGINE_DIR = path.join(dataDir, 'engine');
  const CACHE = path.join(dataDir, 'cache');
  const INFO_DIR = path.join(CACHE, 'easyload-info');
  const ARCHIVE_FILE = path.join(dataDir, 'downloaded.json');
  for (const d of [ENGINE_DIR, CACHE]) fs.mkdirSync(d, { recursive: true });
  fs.rmSync(INFO_DIR, { recursive: true, force: true });

  const ANALYSES = new Map();
  const INFO = new Map();        // url → { t, info }
  const INFLIGHT = new Map();    // url → Promise (кто-то уже получает эти сведения)
  const JOBS = [];               // новые — первыми
  const PROCS = new Set();
  const pause = { until: 0, total: 0 };
  let lastRepair = 0;

  const comps = components || createComponents({ dir: ENGINE_DIR, platform, arch, fetch, log, github, userAgent,
    override, isIdle: () => !busy() });

  // ---------- список скачанного ----------
  const ARCHIVE = { video: new Set(), audio: new Set() };
  try {
    const a = JSON.parse(fs.readFileSync(ARCHIVE_FILE, 'utf8').replace(/^﻿/, ''));
    for (const k of ['video', 'audio']) ARCHIVE[k] = new Set(a[k] || []);
  } catch { /* ещё ничего не скачано */ }
  function saveArchive() {
    try {
      const tmp = ARCHIVE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ video: [...ARCHIVE.video].sort(), audio: [...ARCHIVE.audio].sort() }, null, 1), 'utf8');
      fs.renameSync(tmp, ARCHIVE_FILE);
    } catch (e) { log('archive save failed:', e.message); }
  }

  // ---------- запуск программ ----------
  // Каждый запуск — под «use»: пока он идёт, компоненты не подменяются.
  function ytdlp(args, opts = {}) {
    return comps.use(async () => {
      const t = comps.tools();
      const s = settings.get();
      const full = [...Y.baseArgs({ cacheDir: CACHE, ffmpegDir: t.ffmpegDir, deno: t.deno, settings: s }), ...args];
      const p = Y.run(t.ytdlp, full, { ...opts, log });
      PROCS.add(p.child);
      if (opts.onStart) opts.onStart(p.child);
      try { return await p.done; } finally { PROCS.delete(p.child); }
    });
  }
  function tool(file, args) {
    return comps.use(async () => {
      const p = Y.run([file], args, { keepStdout: true, log });
      PROCS.add(p.child);
      try { return await p.done; } finally { PROCS.delete(p.child); }
    });
  }
  async function dumpJson(args) {
    const r = await ytdlp(['-J', ...args], { keepStdout: true });
    if (r.code !== 0) throw new Error(r.error || `yt-dlp: код ${r.code}`);
    try { return JSON.parse(r.stdout); } catch { throw new Error(r.error || 'yt-dlp: непонятный ответ'); }
  }

  // ---------- сведения о ссылке ----------
  async function extractSingle(url) {
    const info = await dumpJson(['--no-playlist', '--flat-playlist', url]);
    if (info._type === 'playlist') throw new PlaylistResult(info);
    return info;
  }

  // Один запрос на ссылку, даже если просят сразу несколько.
  async function getRaw(url, refresh = false) {
    for (;;) {
      const hit = INFO.get(url);
      if (hit && !refresh && (url.startsWith('entry://') || now() - hit.t < INFO_TTL)) return hit.info;
      const flight = INFLIGHT.get(url);
      if (flight) {
        try { await flight; } catch { /* у другого не получилось — попробуем сами */ }
        refresh = false;
        if (INFO.has(url)) return INFO.get(url).info;
        if (INFLIGHT.get(url) === flight) INFLIGHT.delete(url);
        continue;
      }
      const p = extractSingle(url);
      INFLIGHT.set(url, p);
      try {
        const info = await p;
        INFO.set(url, { t: now(), info });
        while (INFO.size > 300) INFO.delete(INFO.keys().next().value);
        return info;
      } finally { INFLIGHT.delete(url); }
    }
  }

  // ---------- анализ ссылки ----------
  function analyze(text) {
    const url = resolveLink(text);
    if (!url) return { kind: 'invalid' };
    const c = classify(url);
    const a = {
      id: hex(5), url, kind: c.kind, host: c.host, youtube: c.youtube, music: c.music || c.audio_site, started: sec(now()),
      preview: { title: null, channel: null, thumb: null },
      video: null, video_status: null, video_error: null,
      playlist: null, playlist_status: null, playlist_error: null,
      video_url: null, playlist_url: null,
    };
    if (c.kind === 'channel') {
      a.video_status = 'error';
      a.video_error = { kind: 'channel', text: 'Это ссылка на канал. Откройте нужное видео или плейлист и скопируйте ссылку на него.' };
    } else {
      if (c.video_id) {
        a.video_url = videoUrl(c.video_id, c.music);
        a.preview.thumb = M.ytThumb(c.video_id);
      }
      if (c.list) a.playlist_url = playlistUrl(c.list, c.music);
      else if (c.kind === 'playlist' || c.kind === 'album') a.playlist_url = url;
      if (['video', 'track', 'video_in_playlist', 'other'].includes(c.kind)) {
        a.video_status = 'loading';
        a.video_url = a.video_url || url;
      }
      if (a.playlist_url) a.playlist_status = 'loading';
    }
    ANALYSES.set(a.id, a);
    while (ANALYSES.size > 30) ANALYSES.delete(ANALYSES.keys().next().value);

    if (a.video_status === 'loading') loadVideo(a);
    if (a.playlist_status === 'loading') loadPlaylist(a);
    if (c.youtube && c.kind !== 'channel') loadOembed(a, a.video_url || a.playlist_url);
    return analysisView(a);
  }

  async function loadOembed(a, url) {
    try {
      const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url),
        { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const p = a.preview;
      p.title = p.title || j.title || null;
      p.channel = p.channel || M.topic(j.author_name) || null;
      p.thumb = p.thumb || j.thumbnail_url || null;
    } catch (e) { log('oembed failed:', e.message); }
  }

  async function loadVideo(a) {
    const url = a.video_url;
    try {
      let raw;
      try { raw = await getRaw(url); } catch (e) {
        if (!(e instanceof PlaylistResult)) throw e;
        a.video_status = null;   // страница с несколькими видео — показываем как плейлист
        fillPlaylist(a, e.info);
        return;
      }
      const view = M.videoView(raw, a.music, settings.get().compat);
      if (a.kind === 'other') a.kind = view.only_audio ? 'track' : 'video';
      if (view.only_audio && a.kind === 'video') a.kind = 'track';
      Object.assign(a, { video: view, video_status: 'ready' });
    } catch (e) {
      log('analyze video failed:', url, e.message);
      noteRateLimit(e.message);
      Object.assign(a, { video_status: 'error', video_error: errView(e.message) });
    }
  }

  async function loadPlaylist(a) {
    const url = a.playlist_url;
    try {
      fillPlaylist(a, await dumpJson(['--yes-playlist', '--flat-playlist', url]));
    } catch (e) {
      log('analyze playlist failed:', url, e.message);
      noteRateLimit(e.message);
      Object.assign(a, { playlist_status: 'error', playlist_error: errView(e.message) });
    }
  }

  function fillPlaylist(a, info) {
    const entries = (info.entries || []).filter(Boolean);
    // Полные сведения о роликах (бывает на обычных сайтах) сохраним — скачаем их без повторного запроса.
    entries.forEach((e, i) => {
      if (!['url', 'url_transparent', 'playlist'].includes(e._type) && (e.formats || e.url)) {
        const raw = { ...e };
        for (const k of ['webpage_url', 'original_url', 'extractor', 'extractor_key']) if (raw[k] == null) raw[k] = info[k];
        const key = `entry://${a.id}/${i}`;
        INFO.set(key, { t: now(), info: raw });
        e.url = key;
      }
    });
    let music = a.music || a.kind === 'album';
    if (!music && entries.length && entries.every(M.isAudioEntry)) music = true;
    const items = entries.map((e, i) => M.entryView(e, i, music, ARCHIVE, videoUrl));
    const pl = {
      title: String(info.title || 'Плейлист').replace(/^Album - /, ''),
      channel: M.topic(info.channel || info.uploader) || null,
      count: items.length,
      duration: items.reduce((s, e) => s + (e.duration || 0), 0) || null,
      entries: items,
      music,
    };
    let kind = a.kind;
    if (kind === 'other') kind = music ? 'album' : 'playlist';
    else if (kind === 'track' && items.length > 1) kind = 'album';
    Object.assign(a, { playlist: pl, playlist_status: 'ready', kind, playlist_url: a.playlist_url || a.url });
  }

  // Подробности (качества и размеры) для отдельных видео плейлиста — по одному, по очереди.
  function details(body) {
    const a = ANALYSES.get(body && body.aid);
    if (!a || !a.playlist) return { ok: false };
    const idx = (body.items || []).map(Number).filter(Number.isInteger).slice(0, 60);
    (async () => {
      for (const i of idx) {
        if (!ANALYSES.has(a.id)) return;
        const e = a.playlist.entries[i];
        if (!e || e.qs != null || e.off || e._loading) continue;
        e._loading = true;
        try {
          const d = M.describeVideo(await getRaw(e.url), settings.get().compat);
          Object.assign(e, { qs: d.qualities, asz: d.audio_size, _loading: false });
        } catch (ex) {
          log('details failed:', e.url, ex.message);
          Object.assign(e, { qs: [], _loading: false });
        }
      }
    })();
    return { ok: true };
  }

  function analysisView(a) {
    return { ...clean(a), elapsed: Math.round((sec(now()) - a.started) * 10) / 10 };
  }

  // ---------- очередь ----------
  function busy() { return JOBS.some(j => j.items.some(it => BUSY.includes(it.state))); }

  function newItem(url, title, thumb, mode, q, { music = false, key = null, prefix = '', rawUrl = null } = {}) {
    if (!['video', 'audio', 'noaudio'].includes(mode)) mode = 'video';
    if (q !== 'best') { q = parseInt(q, 10); if (!Number.isFinite(q)) q = 'best'; }
    return { id: hex(4), url, raw_url: rawUrl || url, title, thumb, mode, q, music, key, prefix,
      state: 'queued', stage: null, note: null, done: 0, total: null, speed: null, eta: null,
      pct: 0, file: null, error: null, stage_started: null, wait_until: null, wait_total: null,
      size: null, post_pct: null, post_eta: null, _cancel: false, _proc: null };
  }

  function download(body) {
    const a = ANALYSES.get(body && body.aid);
    if (!a) return { ok: false, error: 'Ссылка устарела — вставьте её ещё раз.' };
    const folder = String(body.folder || settings.get().folder).trim();
    const specs = body.items || [];
    if (!specs.length) return { ok: false, error: 'Ничего не выбрано.' };
    let job;
    if (body.source === 'playlist' && a.playlist) {
      const pl = a.playlist;
      const width = pl.entries.length >= 100 ? 3 : 2;
      const items = specs.map(s => {
        const e = pl.entries[Number(s.i)];
        return e && newItem(e.url, e.title, e.thumb, s.mode || 'video', s.q ?? 'best',
          { music: pl.music, key: e.key, prefix: `${String(e.i + 1).padStart(width, '0')} - ` });
      }).filter(Boolean);
      if (!items.length) return { ok: false, error: 'Ничего не выбрано.' };
      job = newJob(pl.title, items[0].thumb, folder, M.safeName(pl.title, 80), pl.music, items);
    } else {
      const v = a.video || {}, p = a.preview || {}, s = specs[0];
      const title = v.title || p.title || a.url;
      const thumb = v.thumb || p.thumb;
      const music = Boolean(a.video ? v.music : a.music);
      const it = newItem(v.url || a.video_url || a.url, title, thumb, s.mode || 'video', s.q ?? 'best',
        { music, key: v.key, rawUrl: a.video_url });
      job = newJob(title, thumb, folder, null, music, [it]);
    }
    JOBS.unshift(job);
    wake();
    return { ok: true, job: job.id };
  }

  function newJob(title, thumb, folder, playlist, music, items) {
    return { id: hex(5), title, thumb, folder, playlist, music, created: sec(now()), items };
  }

  function nextQueued(except) {
    for (let j = JOBS.length - 1; j >= 0; j--) {   // самые старые — первыми
      for (const it of JOBS[j].items) if (it.state === 'queued' && it !== except) return [JOBS[j], it];
    }
    return null;
  }

  let working = false;
  async function wake() {
    if (working) return;
    working = true;
    try {
      for (let nxt = nextQueued(); nxt; nxt = nextQueued()) {
        const [job, it] = nxt;
        if (!(await waitPause(it))) continue;
        try { await runItem(job, it); } catch (e) {
          log('worker crash:', e.message, e.stack);
          Object.assign(it, { state: 'error', error: errView(e.message) });
        }
      }
    } finally { working = false; }
  }

  // ---------- общая пауза при ограничении YouTube ----------
  function startPause() {
    if (pause.until > now()) return;
    pause.until = now() + rateLimitWait;
    pause.total = rateLimitWait;
    log('rate limit: queue paused for', rateLimitWait / 1000, 's');
  }
  function noteRateLimit(text) { if (errKind(text) === 'ratelimit') startPause(); }

  // Ждать конца паузы, показывая отсчёт на пункте. false — пункт отменили.
  async function waitPause(it) {
    if (pause.until <= now()) return true;
    Object.assign(it, { state: 'waiting', stage: null, note: null, speed: null, eta: null,
      wait_until: sec(pause.until), wait_total: sec(pause.total) });
    while (pause.until > now()) {
      if (it._cancel || it.state !== 'waiting') {
        it.state = 'cancelled';
        return false;
      }
      await sleep(500);
    }
    it.state = 'queued';
    return true;
  }

  function prefetchNext(current) {
    const nxt = nextQueued(current);
    if (!nxt || pause.until > now()) return;
    getRaw(nxt[1].raw_url).catch(() => {});   // ошибку покажет сама загрузка
  }

  async function runItem(job, it) {
    Object.assign(it, { state: 'prepare', stage: 'info', stage_started: sec(now()), note: null, error: null });
    prefetchNext(it);
    let refetched = false, repaired = false, waited = false, netRetry = false;
    for (;;) {
      if (it._cancel) { it.state = 'cancelled'; return; }
      try {
        await downloadOnce(job, it, refetched);
        return;
      } catch (e) {
        if (e instanceof Y.Cancelled || it._cancel) {
          Object.assign(it, { state: 'cancelled', stage: null, speed: null, eta: null });
          cleanupPartial(it);
          return;
        }
        const text = e.message;
        const kind = errKind(text);
        log('item failed', it.url, kind, text);
        if (kind === 'live') { Object.assign(it, { state: 'error', error: errView(text) }); return; }
        if (kind === 'expired' && !refetched) { refetched = true; continue; }
        if (['unknown', 'format', 'ratelimit', 'login', 'expired', 'unsupported'].includes(kind) && !repaired
            && now() - lastRepair > REPAIR_EVERY) {
          repaired = true;
          lastRepair = now();
          Object.assign(it, { state: 'prepare', stage: 'update', note: 'Обновляем загрузчик', stage_started: sec(now()) });
          if (await comps.check('repair')) {
            INFO.clear();
            refetched = true;
            continue;
          }
        }
        if (kind === 'ratelimit') {
          startPause();   // пауза для всей очереди: следующие пункты тоже подождут
          if (!waited) {
            waited = true;
            if (!(await waitPause(it))) { cleanupPartial(it); return; }
            refetched = true;
            Object.assign(it, { state: 'prepare', stage: 'info', stage_started: sec(now()), note: null });
            continue;
          }
        }
        if (kind === 'network' && !netRetry) { netRetry = true; await sleep(4000); continue; }
        Object.assign(it, { state: 'error', stage: null, speed: null, eta: null, error: errView(text) });
        cleanupPartial(it);
        return;
      }
    }
  }

  async function downloadOnce(job, it, refresh) {
    Object.assign(it, { state: 'prepare', stage: 'info', stage_started: sec(now()), note: null, pct: 0, done: 0 });
    let raw;
    try { raw = await getRaw(it.raw_url, refresh); } catch (e) {
      if (e instanceof PlaylistResult) throw new Error('Unsupported URL: ожидалось одно видео');
      throw e;
    }
    if (['is_live', 'is_upcoming'].includes(raw.live_status)) throw new Error('is_live');
    if (it._cancel) throw new Y.Cancelled();

    const s = settings.get();
    const { folder, name } = M.target(job, it, raw, s.sort_by_type);
    fs.mkdirSync(folder, { recursive: true });
    it._folder = folder;
    it._name = name;
    const dur = raw.duration;
    fs.mkdirSync(INFO_DIR, { recursive: true });
    const infoFile = path.join(INFO_DIR, `${it.id}.json`);
    fs.writeFileSync(infoFile, JSON.stringify(raw), 'utf8');

    const per = {}, totals = {};
    let seenDl = false;
    const onLine = (line) => {
      const [tag, a, b] = line.split(T);
      let x, y;
      try { x = JSON.parse(a); y = b !== undefined ? JSON.parse(b) : undefined; } catch { return; }
      if (tag === 'EL_PRE') {
        const reqs = Array.isArray(y) && y.length ? y : [x];
        for (const f of reqs) totals[f.format_id || '?'] = M.fsize(f, dur)[0];
        const total0 = Object.values(totals).reduce((t, v) => t + (v || 0), 0) || null;
        Object.assign(it, { total: total0, size: total0, state: 'active', stage: 'download', stage_started: sec(now()) });
        if (it.mode === 'audio' && dur) it.size = Math.trunc(dur * M.MP3_BPS / 8);
      } else if (tag === 'EL_DL') {
        const fid = y || '?';
        if (x.status === 'downloading') {
          seenDl = true;
          per[fid] = x.downloaded_bytes || 0;
          const cur = x.total_bytes || x.total_bytes_estimate;
          if (cur) totals[fid] = cur;
          const done = Object.values(per).reduce((t, v) => t + v, 0);
          let total = Object.values(totals).reduce((t, v) => t + (v || 0), 0) || null;
          if (total && done > total) total = done;
          const speed = x.speed || null;
          const eta = total && speed ? (total - done) / speed : (x.eta ?? null);
          // оценка размера по ходу уточняется — полоска не должна прыгать назад
          const pct = total ? Math.min(99.5, Math.max(it.pct || 0, done / total * 100)) : null;
          Object.assign(it, { state: 'active', stage: 'download', done, total, speed, eta, pct, note: null });
        } else if (x.status === 'finished') {
          const got = x.total_bytes || x.downloaded_bytes;
          if (got) { per[fid] = got; totals[fid] = Math.max(totals[fid] || 0, got); }
        }
      } else if (tag === 'EL_PP' && x.status === 'started') {
        const text = PP_TEXT[x.postprocessor];
        if (!text) return;
        Object.assign(it, { state: 'post', stage: 'post', note: text, stage_started: sec(now()),
          speed: null, eta: null, post_pct: null, post_eta: null });
        if (x.postprocessor === 'ExtractAudio') watchMp3(it, folder, name, dur);
      } else if (tag === 'EL_FILE' && typeof x === 'string') it.file = x;
    };

    const args = [...M.formatArgs(it, s.compat), '-P', folder, '-o', name.replace(/%/g, '%%') + '.%(ext)s',
      '--no-playlist', '--load-info-json', infoFile, '--newline', '--progress', '--no-simulate',
      '--progress-template', DL_TEMPLATE, '--progress-template', PP_TEMPLATE,
      '--print', PRE_PRINT, '--print', FILE_PRINT];
    let r;
    try {
      r = await ytdlp(args, { onLine, onStart: (child) => { it._proc = child; if (it._cancel) Y.killTree(child); } });
    } finally {
      it._proc = null;
      fs.rm(infoFile, { force: true }, () => {});
    }
    if (it._cancel) throw new Y.Cancelled();
    if (r.code !== 0) throw new Error(r.error || `yt-dlp: код ${r.code}`);

    let fp = it.file && fs.existsSync(it.file) ? it.file : null;
    if (!fp) {
      // уже было скачано раньше: найдём файл по имени
      let cands = [];
      try {
        cands = fs.readdirSync(folder).filter(n => n.startsWith(name + '.') && !/\.(part|ytdl|temp|f\d+\.\w+)$/.test(n))
          .map(n => path.join(folder, n)).sort((p, q) => fs.statSync(q).mtimeMs - fs.statSync(p).mtimeMs);
      } catch { /* папки нет */ }
      fp = cands[0] || null;
    }
    if (!fp) throw new Error(r.error || 'Файл не найден после загрузки');

    if (it.mode === 'noaudio') {
      Object.assign(it, { state: 'post', stage: 'post', note: 'Убираем звук', stage_started: sec(now()) });
      fp = await stripAudio(fp);
    }
    it.file = fp;
    try { it.size = fs.statSync(fp).size; } catch { /* оставим оценку */ }
    Object.assign(it, { state: seenDl ? 'done' : 'exists', stage: null, pct: 100, speed: null, eta: null, note: null });
    const key = it.key || M.infoKey(raw);
    if (key) {
      ARCHIVE[it.mode === 'audio' ? 'audio' : 'video'].add(key);
      saveArchive();
    }
  }

  // Длительность файла через ffprobe (когда сайт её не сообщил).
  async function probeDuration(file) {
    if (!file || !fs.existsSync(file)) return null;
    const r = await tool(comps.ffprobe(), ['-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', file]);
    const d = parseFloat(r.stdout);
    return Number.isFinite(d) ? d : null;
  }

  // FFmpeg не сообщает, сколько осталось. Следим за ростом MP3: при 192 кбит/с его итоговый
  // размер известен заранее — отсюда проценты и оставшееся время.
  async function watchMp3(it, folder, name, dur) {
    const len = dur || await probeLatest(folder, name);
    if (!len) return;
    const expected = len * M.MP3_BPS / 8;
    const files = [path.join(folder, name + '.mp3'), path.join(folder, name + '.temp.mp3')];
    const started = now();
    const timer = setInterval(() => {
      if (it.state !== 'post' || it.note !== PP_TEXT.ExtractAudio || it._cancel) return clearInterval(timer);
      let size = 0;
      for (const f of files) { try { size = Math.max(size, fs.statSync(f).size); } catch { /* ещё нет */ } }
      if (!size) return;
      const pct = Math.min(99, size / expected * 100);
      const spent = (now() - started) / 1000;
      Object.assign(it, { post_pct: pct, post_eta: pct > 1 ? spent * (100 - pct) / pct : null });
    }, 500);
  }
  async function probeLatest(folder, name) {
    try {
      const src = fs.readdirSync(folder).filter(n => n.startsWith(name + '.') && !n.endsWith('.mp3') && !/\.(part|ytdl)$/.test(n));
      return src.length ? await probeDuration(path.join(folder, src[0])) : null;
    } catch { return null; }
  }

  async function stripAudio(fp) {
    const ext = path.extname(fp);
    const tmp = fp.slice(0, -ext.length) + '.noaudio' + ext;
    const r = await tool(comps.ffmpeg(), ['-y', '-v', 'error', '-i', fp, '-map', '0:v', '-c', 'copy', tmp]);
    if (r.code !== 0 || !fs.existsSync(tmp)) {
      log('strip audio failed:', String(r.stderr).slice(-500));
      fs.rmSync(tmp, { force: true });
      return fp;
    }
    fs.renameSync(tmp, fp);
    return fp;
  }

  function cleanupPartial(it) {
    const folder = it._folder, name = it._name;
    if (!folder || !name) return;
    let names = [];
    try { names = fs.readdirSync(folder); } catch { return; }
    for (const n of names) {
      if (n.startsWith(name) && /\.(part|ytdl|temp)$|\.part-Frag\d+|\.f\d+\.\w+$|\.temp\.\w+$/.test(n)) {
        try { fs.unlinkSync(path.join(folder, n)); } catch { /* занят — оставим */ }
      }
    }
  }

  function jobsView() {
    const t = sec(now());
    return JOBS.map(j => ({
      ...clean({ ...j, items: undefined }),
      items: j.items.map(it => {
        const v = clean(it);
        if (it.stage_started) v.stage_sec = Math.trunc(t - it.stage_started);
        if (it.state === 'waiting' && it.wait_until) v.wait_left = Math.max(0, Math.trunc(it.wait_until - t));
        return v;
      }),
    }));
  }

  function jobAction(action, id) {
    if (action === 'clear') {
      const keep = JOBS.filter(j => j.items.some(it => BUSY.includes(it.state)));
      JOBS.splice(0, JOBS.length, ...keep);
      return { ok: true };
    }
    const job = JOBS.find(j => j.id === id);
    if (!job) return { ok: false };
    if (action === 'cancel') {
      for (const it of job.items) {
        if (it.state === 'queued') it.state = 'cancelled';
        else if (ACTIVE.includes(it.state)) {
          it._cancel = true;
          if (it._proc) Y.killTree(it._proc);
        }
      }
    } else if (action === 'retry') {
      for (const it of job.items) {
        if (['error', 'cancelled'].includes(it.state)) {
          Object.assign(it, { state: 'queued', error: null, _cancel: false, pct: 0, done: 0, speed: null, eta: null });
        }
      }
      wake();
    } else if (action === 'remove') {
      if (!job.items.some(it => ACTIVE.includes(it.state))) JOBS.splice(JOBS.indexOf(job), 1);
    }
    return { ok: true };
  }

  // Программа закрывается: остановить всё и убрать недокачанное.
  function shutdown() {
    for (const j of JOBS) for (const it of j.items) if (BUSY.includes(it.state)) it._cancel = true;
    for (const p of PROCS) Y.killTree(p);
    for (const j of JOBS) for (const it of j.items) if (it._cancel) cleanupPartial(it);
  }

  return {
    start: () => comps.start(),
    analyze, details, download, jobAction,
    retry: () => { comps.check('retry'); return { ok: true }; },
    state: (aid) => {
      const out = { engine: comps.state(), jobs: jobsView() };
      if (aid && ANALYSES.has(aid)) out.analysis = analysisView(ANALYSES.get(aid));
      return out;
    },
    versions: () => comps.versions(),
    busy, shutdown,
  };
}

module.exports = { createEngine };
