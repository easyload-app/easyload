'use strict';
// Сведения о видео для окна, имена файлов и параметры yt-dlp. Перенесено из версии 2.0.
const path = require('node:path');

const MP3_BPS = 192_000;   // MP3 192 кбит/с: качество выше, чем у звука на YouTube, и предсказуемый размер
const AUDIO_EXTS = ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'weba'];
const UNAVAILABLE = ['[Private video]', '[Deleted video]', '[Unavailable video]'];

const none = (v) => v === undefined || v === null || v === 'none';
const topic = (s) => String(s || '').replace(/\s*-\s*Topic$/, '');

// Наибольший элемент по ключу-кортежу (как max(key=…) в Python: при равенстве — первый).
function maxBy(list, key) {
  let best, bestKey;
  for (const x of list) {
    const k = key(x);
    if (best === undefined || cmp(k, bestKey) > 0) { best = x; bestKey = k; }
  }
  return best;
}
function cmp(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}

function res(f) {
  const w = f.width, h = f.height;
  return w && h ? Math.min(w, h) : h;
}

// [размер, точный ли]
function fsize(f, dur) {
  if (f.filesize) return [Math.trunc(f.filesize), true];
  if (f.filesize_approx) return [Math.trunc(f.filesize_approx), false];
  const tbr = f.tbr || ((f.vbr || 0) + (f.abr || 0)) || null;
  if (tbr && dur) return [Math.trunc(tbr * 1000 / 8 * dur), false];
  return [null, false];
}

const isH264 = (f) => /^(avc1|h264|avc)/.test(f.vcodec || '');

function qlabel(r) {
  if (r >= 2100) return '4K';
  if (r >= 1400) return '2K';
  return `${r}p`;
}

// Качества с размерами для выбора в окне.
function describeVideo(info, compat) {
  const dur = info.duration;
  const fmts = info.formats || [];
  let video = fmts.filter(f => f.vcodec !== 'none' && res(f) && f.ext !== 'mhtml'
    && !String(f.format_note || '').toLowerCase().includes('storyboard'));
  const audio = fmts.filter(f => f.vcodec === 'none' && !none(f.acodec));
  const bestAudio = audio.length
    ? maxBy(audio, f => [String(f.acodec || '').startsWith('mp4a') ? 1 : 0, f.abr || f.tbr || 0]) : null;
  if (compat) {
    const c = video.filter(f => isH264(f) && res(f) <= 1080);
    const capped = video.filter(f => res(f) <= 1080);
    video = c.length ? c : capped.length ? capped : video;
  }
  const byRes = new Map();
  for (const f of video) {
    const r = res(f);
    if (!byRes.has(r)) byRes.set(r, []);
    byRes.get(r).push(f);
  }
  const [aSize, aExact] = bestAudio ? fsize(bestAudio, dur) : [null, false];
  const qualities = [...byRes.keys()].sort((a, b) => b - a).map(r => {
    const f = maxBy(byRes.get(r), x => [x.fps || 0, isH264(x) ? 1 : 0, x.tbr || 0]);
    const [vs, exact] = fsize(f, dur);
    let total = vs, bothExact = exact;
    if (vs !== null && none(f.acodec) && bestAudio) {
      total = vs + (aSize || 0);
      bothExact = exact && aExact;
    }
    return { q: r, label: qlabel(r), size: total, exact: Boolean(bothExact), vsize: vs };
  });
  const onlyAudio = fmts.length
    ? fmts.every(f => f.vcodec === 'none')
    : info.vcodec === 'none' || AUDIO_EXTS.includes(info.ext || '');
  return { qualities, audio_size: dur ? Math.trunc(dur * MP3_BPS / 8) : null, only_audio: onlyAudio };
}

function absUrl(url, base) {
  if (url && base && !/^[a-z]+:\/\//.test(url)) {
    try { return new URL(url, base).href; } catch { return url; }
  }
  return url;
}

function thumb0(info, preferW) {
  const th = (info.thumbnails || []).filter(t => t.url);
  if (th.length) {
    const sized = th.filter(t => t.width);
    if (sized.length) {
      const bigger = sized.filter(t => t.width >= 240);
      const pick = bigger.length
        ? bigger.reduce((a, b) => (Math.abs(b.width - preferW) < Math.abs(a.width - preferW) ? b : a))
        : sized.reduce((a, b) => (b.width > a.width ? b : a));
      return pick.url;
    }
    return th[th.length - 1].url;
  }
  return info.thumbnail || null;
}

const thumb = (info, preferW = 480) => absUrl(thumb0(info, preferW), info.webpage_url || info.original_url) || null;

function isMusic(info, hint) {
  if (hint) return true;
  const ch = info.channel || info.uploader || '';
  return Boolean(info.track && (info.artists || info.artist)) && ch.endsWith(' - Topic');
}

function artist(info) {
  for (const k of ['artists', 'creators']) if (Array.isArray(info[k]) && info[k].length) return info[k][0];
  for (const k of ['artist', 'creator']) if (info[k]) return String(info[k]).split(',')[0].trim();
  return topic(info.channel || info.uploader) || null;
}

function infoKey(info) {
  const ie = String(info.extractor_key || info.ie_key || info.extractor || '').toLowerCase();
  return info.id ? `${ie}:${info.id}` : null;
}

const ytThumb = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

function videoView(info, musicHint, compat) {
  const music = isMusic(info, musicHint);
  const vid = info.id;
  let th = thumb(info);
  if (String(info.extractor_key || '').toLowerCase() === 'youtube' && vid) th = ytThumb(vid);
  const live = ['is_live', 'is_upcoming', 'post_live'].includes(info.live_status) ? info.live_status : null;
  return {
    id: vid,
    key: infoKey(info),
    url: info.webpage_url || info.original_url,
    title: music && info.track ? info.track : info.title,
    channel: (music ? artist(info) : null) || info.channel || info.uploader || null,
    duration: info.duration ?? null,
    thumb: th,
    live,
    music,
    suggest: music ? 'audio' : 'video',
    ...describeVideo(info, compat),
  };
}

// Пункт плейлиста. archive — {video: Set, audio: Set} уже скачанного.
function entryView(e, i, music, archive, makeVideoUrl) {
  const vid = e.id;
  const ie = String(e.ie_key || e.extractor_key || '').toLowerCase();
  const th = ie === 'youtube' && vid ? ytThumb(vid) : thumb(e, 240);
  const title = e.title || vid || '—';
  const off = UNAVAILABLE.includes(title) || ['private', 'subscriber_only'].includes(e.availability);
  const key = vid ? `${ie}:${vid}` : null;
  let url = e.url || e.webpage_url;
  if (ie === 'youtube' && vid) url = makeVideoUrl(vid, music);
  let ch = e.channel || e.uploader || '';
  if (music) ch = topic(ch);
  return {
    i, id: vid, key, url, title, channel: ch || null,
    duration: e.duration ?? null, thumb: th, off: Boolean(off),
    dv: Boolean(key && archive.video.has(key)), da: Boolean(key && archive.audio.has(key)),
  };
}

const isAudioEntry = (e) => e.vcodec === 'none' || ['Soundcloud', 'Bandcamp'].includes(e.ie_key);

// Как sanitize_filename в yt-dlp (не «restricted»): запрещённые знаки — их широкие двойники.
const WIDE = { '/': '⧸', '\\': '⧹' };
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
function safeName(s, limit = 110) {
  let r = String(s || '');
  r = r.replace(/[0-9]+(?::[0-9]+)+/g, m => m.replace(/:/g, '_'));   // время 12:34 → 12_34
  r = [...r].map(ch => {
    if (ch === '\n') return ' ';
    if ('"*:<>?|/\\'.includes(ch)) return WIDE[ch] || String.fromCharCode(ch.charCodeAt(0) + 0xfee0);
    const c = ch.codePointAt(0);
    if (c < 32 || c === 127) return '';
    return ch;
  }).join('');
  r = r.replace(/^\.+/, '').replace(/\s+/g, ' ').trim();
  if ([...r].length > limit) r = [...r].slice(0, limit).join('').replace(/[ .\-_]+$/, '');
  r = r.replace(/[. ]+$/, '');
  if (RESERVED.test(r)) r = '_' + r;
  return r || 'video';
}

// Параметры формата для пункта загрузки (mode: video | audio | noaudio, q: 'best' или высота).
function formatArgs(it, compat) {
  const { mode, q } = it;
  if (mode === 'audio') {
    const a = ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '192K',
      '--embed-thumbnail', '--embed-metadata'];
    if (it.music) a.push('--convert-thumbnails', 'jpg', '--ppa', 'ThumbnailsConvertor+FFmpeg_o:-c:v mjpeg -vf crop=ih:ih');
    return a;
  }
  let sort;
  if (compat) sort = `vcodec:h264,res:${q === 'best' ? 1080 : Math.min(Number(q), 1080)},fps,acodec:aac`;
  else if (q === 'best') sort = 'res,fps,vcodec:h264,acodec:aac';
  else sort = `res:${q},fps,vcodec:h264,acodec:aac`;
  if (mode === 'noaudio') return ['-f', 'bv*/b', '-S', sort];
  return ['-f', 'bv*+ba/b', '-S', sort, '--merge-output-format', 'mp4', '--embed-metadata'];
}

// Папка и имя файла (без расширения) для пункта загрузки.
function target(job, it, raw, sortByType) {
  let base = job.folder;
  if (sortByType) base = path.join(base, it.mode === 'audio' ? 'Аудио' : 'Видео');
  if (job.playlist) base = path.join(base, job.playlist);
  let name;
  if (it.mode === 'audio' && it.music && raw.track) {
    const a = artist(raw);
    name = a ? `${a} - ${raw.track}` : raw.track;
  } else name = raw.title || it.title;
  name = it.prefix + safeName(name);
  if (it.mode !== 'audio' && it.q !== 'best') name += ` [${qlabel(it.q)}]`;
  if (it.mode === 'noaudio') name += ' (без звука)';
  return { folder: base, name };
}

module.exports = {
  MP3_BPS, describeVideo, videoView, entryView, isAudioEntry, infoKey, artist, thumb, topic, ytThumb,
  fsize, qlabel, safeName, formatArgs, target,
};
