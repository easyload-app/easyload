'use strict';
// Распознавание ссылки: мгновенно, без обращения к сайту. Перенесено из resolve_link и classify версии 2.0.
const { domainToUnicode } = require('node:url');

const AUDIO_SITES = ['soundcloud.com', 'bandcamp.com', 'mixcloud.com', 'audiomack.com', 'deezer.com'];

// Текст из поля → ссылка или null. «youtube.com/watch?v=…» без https:// тоже подходит.
function resolveLink(text) {
  let t = String(text || '').trim().split(/\s+/)[0] || '';
  t = t.replace(/^["'<>«»]+|["'<>«»]+$/g, '');
  if (!t) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(t)) {
    if (/^[\p{L}\p{N}_-]+(\.[\p{L}\p{N}_-]+)+(\/|$|\?)/u.test(t)) t = 'https://' + t;
    else return null;
  }
  let u;
  try { u = new URL(t); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || !u.hostname.includes('.')) return null;
  return t;
}

function classify(url) {
  const u = new URL(url);
  // окно показывает домен как заголовок, поэтому «сайт.рф», а не «xn--80aswg.xn--p1ai»
  const host = (domainToUnicode(u.hostname) || u.hostname).toLowerCase().replace(/^(www|m)\./, '');
  const q = u.searchParams;
  const path = u.pathname || '/';
  const r = { host, youtube: false, music: false, audio_site: false, kind: 'other', video_id: null, list: null };
  if (host === 'music.youtube.com') r.youtube = r.music = true;
  else if (['youtube.com', 'youtu.be', 'youtube-nocookie.com'].includes(host)) r.youtube = true;
  if (AUDIO_SITES.some(s => host === s || host.endsWith('.' + s))) r.audio_site = true;

  if (!r.youtube) {
    // SoundCloud sets и альбомы Bandcamp — это альбомы
    if (r.audio_site) r.kind = /\/sets\/|\/album\/|\/playlist/.test(path) ? 'album' : 'track';
    return r;
  }

  let v = q.get('v') || null;
  if (!v && host === 'youtu.be') v = (path.match(/^\/([\w-]{6,})/) || [])[1] || null;
  if (!v) v = (path.match(/^\/(shorts|live|embed|v)\/([\w-]{6,})/) || [])[2] || null;
  let list = q.get('list') || null;
  if (list && list.startsWith('RD')) list = null;   // «Миксы» — бесконечные подборки, качаем только само видео
  r.video_id = v;
  r.list = list;
  if (v && list) r.kind = 'video_in_playlist';
  else if (v) r.kind = r.music ? 'track' : 'video';
  else if (list || path.startsWith('/browse/')) r.kind = r.music ? 'album' : 'playlist';
  else if (/^\/(@|channel\/|c\/|user\/)/.test(path)) r.kind = 'channel';
  return r;
}

const videoUrl = (vid, music = false) => `https://${music ? 'music' : 'www'}.youtube.com/watch?v=${vid}`;
const playlistUrl = (list, music = false) => `https://${music ? 'music' : 'www'}.youtube.com/playlist?list=${list}`;

module.exports = { resolveLink, classify, videoUrl, playlistUrl };
