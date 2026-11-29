'use strict';
const bridge = window.easyload;
const $ = (s, el = document) => el.querySelector(s);

// ---------- форматирование ----------
const nf1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
function fmtSize(b) {
  if (b == null || !isFinite(b)) return '';
  if (b >= 1e9) return nf1.format(b / 1073741824) + ' ГБ';
  if (b >= 1048576) { const m = b / 1048576; return (m < 10 ? nf1 : nf0).format(m) + ' МБ'; }
  return nf0.format(Math.max(1, b / 1024)) + ' КБ';
}
function fmtDur(s) {
  if (!s && s !== 0) return '';
  s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
}
function fmtLong(s) {
  if (!s) return '';
  s = Math.round(s / 60); const h = Math.floor(s / 60), m = s % 60;
  return h ? `${h} ч${m ? ' ' + m + ' мин' : ''}` : `${Math.max(1, m)} мин`;
}
function fmtEta(s) {
  if (s == null || !isFinite(s)) return '';
  s = Math.max(0, Math.round(s));
  if (s < 60) return s + ' с';
  if (s < 3600) return Math.round(s / 60) + ' мин';
  return Math.floor(s / 3600) + ' ч ' + Math.round(s % 3600 / 60) + ' мин';
}
function plural(n, f) { const a = n % 10, b = n % 100; return f[a === 1 && b !== 11 ? 0 : a >= 2 && a <= 4 && (b < 10 || b >= 20) ? 1 : 2]; }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function shortPath(p) { p = p || ''; return p.length > 54 ? p.slice(0, 16) + '…' + p.slice(-36) : p; }
const img = (src, alt = '') => src ? `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer">` : '';

// ---------- состояние ----------
const S = {
  settings: null, engine: null, jobs: [], a: null, aid: null, lastUrl: '', aStart: 0,
  ui: null, cardSig: '', expanded: new Set(),
};
function freshUi() {
  return { source: 'video', mode: null, q: 'best', folder: S.settings ? S.settings.folder : '', perItem: false,
           sel: null, per: {}, detailsAsked: new Set() };
}

// ---------- ввод ссылки ----------
const urlEl = $('#url'), hintEl = $('#hint');
function setHint(text, err) { hintEl.textContent = text || ''; hintEl.classList.toggle('err', !!err); }
function looksLikeLink(t) { return /^\s*(https?:\/\/|www\.|[\w-]+\.[a-z]{2,}\/)\S+/i.test(t); }

async function analyze(text) {
  text = (text || '').trim();
  $('#clear').classList.toggle('hidden', !text);
  if (!text) { resetCard(); return; }
  if (text === S.lastUrl && S.a) return;
  S.lastUrl = text;
  setHint('');
  let a;
  try { a = await bridge.analyze(text); } catch (e) { return; }
  if (a.kind === 'invalid') {
    resetCard();
    setHint('Это не похоже на ссылку. Скопируйте её из адресной строки браузера или кнопкой «Поделиться».', true);
    return;
  }
  S.a = a; S.aid = a.id; S.aStart = Date.now(); S.ui = freshUi(); S.cardSig = '';
  renderCard(true);
  schedule(50);
}
urlEl.addEventListener('paste', () => setTimeout(() => analyze(urlEl.value), 0));
urlEl.addEventListener('keydown', e => { if (e.key === 'Enter') analyze(urlEl.value); });
let typeTimer;
urlEl.addEventListener('input', () => {
  $('#clear').classList.toggle('hidden', !urlEl.value);
  clearTimeout(typeTimer);
  if (!urlEl.value.trim()) { resetCard(); return; }
  if (looksLikeLink(urlEl.value)) typeTimer = setTimeout(() => analyze(urlEl.value), 600);
});
$('#clear').onclick = () => { urlEl.value = ''; $('#clear').classList.add('hidden'); resetCard(); urlEl.focus(); };
$('#pasteBtn').onclick = async () => {
  try {
    const t = await bridge.readClipboard();
    if (t) { urlEl.value = t.trim(); analyze(urlEl.value); return; }
  } catch (e) { /* нет доступа к буферу */ }
  urlEl.focus();
  setHint(S.settings && S.settings.platform === 'mac' ? 'Нажмите ⌘V, чтобы вставить ссылку.' : 'Нажмите Ctrl+V, чтобы вставить ссылку.');
};
function resetCard() { S.a = null; S.aid = null; S.lastUrl = ''; S.cardSig = ''; $('#card').innerHTML = ''; idleHint(); }
function idleHint() { if (!urlEl.value.trim()) setHint('YouTube, YouTube Music, Instagram, TikTok, VK и многие другие сайты.'); }

// ---------- карточка ----------
function isMusicKind(a) { return a.kind === 'track' || a.kind === 'album'; }
function cardSource(a) {
  if (a.kind === 'playlist' || a.kind === 'album') return 'playlist';
  if (a.kind === 'video_in_playlist') return S.ui.source;
  if (!a.video_status && a.playlist_status) return 'playlist';
  return 'video';
}
function curMode(a) {
  if (S.ui.mode) return S.ui.mode;
  if (isMusicKind(a)) return 'audio';
  if (a.video && a.video.suggest) return a.video.suggest;
  if (a.playlist && a.playlist.music) return 'audio';
  return 'video';
}
function waitLine(text) { return `<div class="wait"><span class="spin"></span><span>${esc(text)}</span><span class="js-elapsed num"></span></div>`; }

function videoCardHTML(a) {
  const v = a.video, p = a.preview || {};
  const loading = a.video_status === 'loading';
  const err = a.video_status === 'error' ? a.video_error : null;
  const music = isMusicKind(a);
  const title = (v && v.title) || p.title;
  const chan = (v && v.channel) || p.channel;
  const thumb = (v && v.thumb) || p.thumb;
  const dur = v && v.duration;
  const sq = music;
  let h = '';
  if (err && (err.kind === 'channel' || (!title && !thumb))) {
    return `<div class="notice"><span>${esc(err.text)}${err.detail ? `<br><small style="color:var(--muted)">${esc(err.detail)}</small>` : ''}</span>` +
      (err.kind !== 'channel' ? `<button class="btn ghost small" data-act="reanalyze">Ещё раз</button>` : '') + `</div>`;
  }
  h += `<div class="media"><div class="thumb${sq ? ' square' : ''}">${img(thumb)}${dur && !sq ? `<span class="dur num">${fmtDur(dur)}</span>` : ''}</div><div class="meta">`;
  h += title ? `<h2 class="title">${esc(title)}</h2>` : (err ? `<h2 class="title">${esc(a.host || 'Ссылка')}</h2>` : `<span class="skel t"></span>`);
  const subParts = [];
  if (chan) subParts.push(esc(chan));
  if (dur && sq) subParts.push(fmtDur(dur));
  h += subParts.length ? `<p class="sub">${subParts.join(', ')}</p>` : (loading && !title ? `<span class="skel s"></span>` : '');
  if (loading && a.kind === 'other') h += waitLine('Ищем видео на странице…');
  h += `</div></div>`;

  if (err) {
    h += `<div class="notice"><span>${esc(err.text)}${err.detail ? `<br><small style="color:var(--muted)">${esc(err.detail)}</small>` : ''}</span>`;
    if (err.kind !== 'channel') h += `<button class="btn ghost small" data-act="reanalyze">Ещё раз</button>`;
    h += `</div>`;
    return h;
  }
  if (v && v.live) {
    const t = v.live === 'is_upcoming' ? 'Трансляция ещё не началась.' :
      v.live === 'post_live' ? 'Эфир только что закончился. Запись появится через некоторое время.' :
      'Идёт прямой эфир. Скачать запись можно будет после окончания.';
    return h + `<div class="notice info"><span>${t}</span></div>`;
  }
  if (loading && a.kind === 'other') return h;

  const mode = curMode(a);
  h += `<div class="opts">`;
  if (!music && !(v && v.only_audio)) {
    h += `<label class="k">Формат</label><div>${segHTML('mode', [['video', 'Видео'], ['audio', 'Только звук (MP3)'], ['noaudio', 'Видео без звука']], mode)}</div>`;
    if (mode !== 'audio') h += `<label class="k" for="q">Качество</label><div class="qrow">${qualitySelect(v, mode, loading)}</div>`;
  }
  h += folderRow();
  h += `</div>`;
  const size = singleSize(v, mode);
  const label = (music || mode === 'audio') ? 'Скачать MP3' : 'Скачать';
  h += `<div class="actions"><button class="btn primary" data-act="download">${label}${size ? ` <span class="num" style="font-weight:500;opacity:.85"> ${size}</span>` : ''}</button></div>`;
  return h;
}

function qualitySelect(v, mode, loading) {
  const qs = (v && v.qualities) || [];
  let opts = '';
  if (!qs.length) {
    opts = `<option value="best">Лучшее</option>`;
  } else {
    qs.forEach((q, i) => {
      const sz = mode === 'noaudio' ? q.vsize : q.size;
      const s = sz ? ` — ${q.exact ? '' : '≈ '}${fmtSize(sz)}` : '';
      opts += `<option value="${i === 0 ? 'best' : q.q}">${q.label}${i === 0 ? ' (лучшее)' : ''}${s}</option>`;
    });
  }
  const val = S.ui.q;
  const html = `<select id="q" data-ctl="q">${opts.replace(`value="${val}"`, `value="${val}" selected`)}</select>`;
  return html + (loading ? `<span class="note"><span class="spin"></span>уточняем размер</span>` : '');
}

function singleSize(v, mode) {
  if (!v) return '';
  if (mode === 'audio' || isMusicKind(S.a)) return v.audio_size ? '≈ ' + fmtSize(v.audio_size) : '';
  const qs = v.qualities || [];
  if (!qs.length) return '';
  const q = S.ui.q === 'best' ? qs[0] : qs.find(x => String(x.q) === String(S.ui.q)) || qs[0];
  const sz = mode === 'noaudio' ? q.vsize : q.size;
  return sz ? (q.exact ? '' : '≈ ') + fmtSize(sz) : '';
}

function folderRow() {
  return `<label class="k">Сохранить в</label><div class="folder"><span class="path" title="${esc(S.ui.folder)}">${esc(shortPath(S.ui.folder))}</span><button class="link-btn" data-act="folder">Изменить</button></div>`;
}

function segHTML(ctl, items, cur, extraAttr = '') {
  return `<div class="seg" role="group">${items.map(([v, t, dis]) =>
    `<button data-ctl="${ctl}" data-v="${v}" aria-pressed="${String(v) === String(cur)}"${dis ? ' disabled' : ''} ${extraAttr}>${t}</button>`).join('')}</div>`;
}

const STD_Q = [['best', 'Лучшее'], [2160, '4K'], [1440, '2K'], [1080, '1080p'], [720, '720p'], [480, '480p'], [360, '360p']];

function playlistCardHTML(a) {
  const pl = a.playlist;
  if (a.playlist_status === 'loading') {
    let h = `<div class="plhead"><h2 class="title">${esc((a.preview && a.preview.title) || '')}</h2></div>`;
    if (!(a.preview && a.preview.title)) h = `<span class="skel t"></span>`;
    h += waitLine('Загружаем список…');
    h += `<div class="list"><div class="rows">${'<div class="row"><span class="skel" style="width:100%"></span></div>'.repeat(4)}</div></div>`;
    return h;
  }
  if (a.playlist_status === 'error') {
    const e = a.playlist_error || {};
    return `<h2 class="title">Плейлист</h2><div class="notice"><span>${esc(e.text || 'Не удалось открыть плейлист.')}</span><button class="btn ghost small" data-act="reanalyze">Ещё раз</button></div>`;
  }
  const music = pl.music;
  const ents = pl.entries;
  const mode = curMode(a);
  if (!S.ui.sel) {
    S.ui.sel = new Set(ents.filter(e => !e.off && !(mode === 'audio' ? e.da : e.dv)).map(e => e.i));
    if (!S.ui.sel.size) S.ui.sel = new Set(ents.filter(e => !e.off).map(e => e.i));
  }
  const n = ents.length, sel = S.ui.sel.size;
  const avail = ents.filter(e => !e.off).length;
  const what = music ? `Альбом, ${n} ${plural(n, ['трек', 'трека', 'треков'])}` : `Плейлист, ${n} видео`;
  let h = `<div class="plhead"><h2 class="title">${esc(pl.title)}</h2><p class="sub">${esc(what)}${pl.channel ? ', ' + esc(pl.channel) : ''}${pl.duration ? ', ' + fmtLong(pl.duration) : ''}</p></div>`;

  if (!music) {
    h += `<div class="opts">`;
    if (!S.ui.perItem) {
      h += `<label class="k">Формат</label><div>${segHTML('mode', [['video', 'Видео'], ['audio', 'Только звук (MP3)'], ['noaudio', 'Видео без звука']], mode)}</div>`;
      if (mode !== 'audio') h += `<label class="k" for="q">Качество</label><div class="qrow"><select id="q" data-ctl="q">${STD_Q.map(([v, t]) => `<option value="${v}"${String(v) === String(S.ui.q) ? ' selected' : ''}>${t}</option>`).join('')}</select></div>`;
    }
    h += `<span></span><div><button class="link-btn" data-act="peritem">${S.ui.perItem ? 'Одинаково для всех видео' : 'Настроить каждое видео отдельно'}</button></div>`;
    h += `</div>`;
  }

  h += `<div class="list"><label class="all"><input type="checkbox" data-ctl="all"${sel === avail && avail ? ' checked' : ''}>Выбрать все<span class="cnt num">выбрано ${sel} из ${avail}</span></label><div class="rows" id="rows">`;
  for (const e of ents) {
    const checked = S.ui.sel.has(e.i);
    const per = S.ui.per[e.i] || { mode, q: S.ui.q };
    const doneTag = (S.ui.perItem ? per.mode : mode) === 'audio' ? e.da : e.dv;
    h += `<label class="row${e.off ? ' off' : ''}"><input type="checkbox" data-ctl="item" data-i="${e.i}"${checked ? ' checked' : ''}${e.off ? ' disabled' : ''}>`;
    h += `<span class="n num">${e.i + 1}</span>`;
    h += `<span class="th${music ? ' sq' : ''}">${img(e.thumb)}</span>`;
    h += `<span class="rt"><div class="nm" title="${esc(e.title)}">${esc(e.title)}</div>`;
    if (music && e.channel) h += `<div class="ch">${esc(e.channel)}</div>`;
    if (S.ui.perItem && !music && !e.off) h += `<div class="per">${perItemControls(e, per)}</div>`;
    h += `</span>`;
    if (e.off) h += `<span class="tag grey">недоступно</span>`;
    else if (doneTag) h += `<span class="tag">скачано</span>`;
    h += `<span class="d num">${fmtDur(e.duration)}</span></label>`;
  }
  h += `</div></div>`;
  h += `<div class="opts">${folderRow()}</div>`;
  const word = music ? plural(sel, ['трек', 'трека', 'треков']) : 'видео';
  h += `<div class="actions"><button class="btn primary" data-act="download"${sel ? '' : ' disabled'}>Скачать ${sel} ${word}</button></div>`;
  return h;
}

function perItemControls(e, per) {
  let h = `<select data-ctl="pmode" data-i="${e.i}">${[['video', 'Видео'], ['audio', 'Только звук'], ['noaudio', 'Без звука']].map(([v, t]) =>
    `<option value="${v}"${per.mode === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  if (per.mode !== 'audio') {
    let opts;
    if (e.qs && e.qs.length) {
      opts = e.qs.map((q, k) => {
        const sz = per.mode === 'noaudio' ? q.vsize : q.size;
        return [k === 0 ? 'best' : q.q, q.label + (k === 0 ? ' (лучшее)' : '') + (sz ? ` — ${q.exact ? '' : '≈ '}${fmtSize(sz)}` : '')];
      });
    } else opts = STD_Q;
    h += `<select data-ctl="pq" data-i="${e.i}">${opts.map(([v, t]) => `<option value="${v}"${String(v) === String(per.q) ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  } else if (e.asz) {
    h += `<span class="tag grey">≈ ${fmtSize(e.asz)}</span>`;
  }
  return h;
}

function cardHTML(a) {
  const src = cardSource(a);
  let h = '';
  if (a.kind === 'video_in_playlist') {
    const pl = a.playlist;
    const plLabel = a.playlist_status === 'ready' ? `Весь плейлист (${pl.count})` : a.playlist_status === 'error' ? 'Весь плейлист' : 'Весь плейлист…';
    h += `<div class="scope">${segHTML('source', [['video', 'Только это видео'], ['playlist', plLabel, a.playlist_status !== 'ready']], src)}</div>`;
  }
  h += src === 'playlist' ? playlistCardHTML(a) : videoCardHTML(a);
  return `<section class="card">${h}</section>`;
}

function renderCard(force) {
  const box = $('#card');
  if (!S.a) { box.innerHTML = ''; return; }
  const html = cardHTML(S.a);
  if (!force && html === S.cardSig) return;
  const act = document.activeElement;
  if (!force && act && act.tagName === 'SELECT' && box.contains(act)) return;  // не мешаем выбору
  const rows = $('#rows'); const scroll = rows ? rows.scrollTop : 0;
  box.innerHTML = html;
  S.cardSig = html;
  const rows2 = $('#rows'); if (rows2) rows2.scrollTop = scroll;
  tickElapsed();
}
function tickElapsed() {
  if (!S.a) return;
  const s = Math.floor((Date.now() - S.aStart) / 1000);
  document.querySelectorAll('.js-elapsed').forEach(el => el.textContent = s >= 2 ? s + ' с' : '');
}
setInterval(tickElapsed, 500);

// клики и выбор в карточке
$('#card').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  const a = S.a; if (!a) return;
  if (b.dataset.ctl === 'mode') { S.ui.mode = b.dataset.v; if (S.ui.mode !== 'audio' && !S.ui.q) S.ui.q = 'best'; renderCard(true); }
  else if (b.dataset.ctl === 'source') { S.ui.source = b.dataset.v; renderCard(true); }
  else if (b.dataset.act === 'peritem') {
    S.ui.perItem = !S.ui.perItem;
    if (S.ui.perItem) {
      const m = curMode(a);
      for (const en of a.playlist.entries) if (!S.ui.per[en.i]) S.ui.per[en.i] = { mode: m, q: S.ui.q };
      askDetails([...S.ui.sel]);
    }
    renderCard(true);
  }
  else if (b.dataset.act === 'folder') {
    const r = await bridge.pick('folder', S.ui.folder);
    if (r.path) { S.ui.folder = r.path; renderCard(true); }
  }
  else if (b.dataset.act === 'reanalyze') { const t = S.lastUrl; S.lastUrl = ''; analyze(t); }
  else if (b.dataset.act === 'download') startDownload();
});
$('#card').addEventListener('change', e => {
  const t = e.target, a = S.a; if (!a) return;
  const ctl = t.dataset.ctl;
  if (ctl === 'q') { S.ui.q = t.value; renderCard(true); }
  else if (ctl === 'all') {
    S.ui.sel = t.checked ? new Set(a.playlist.entries.filter(x => !x.off).map(x => x.i)) : new Set();
    renderCard(true);
  }
  else if (ctl === 'item') {
    const i = +t.dataset.i; t.checked ? S.ui.sel.add(i) : S.ui.sel.delete(i);
    if (S.ui.perItem && t.checked) askDetails([i]);
    renderCard(true);
  }
  else if (ctl === 'pmode' || ctl === 'pq') {
    const i = +t.dataset.i; const p = S.ui.per[i] || (S.ui.per[i] = { mode: curMode(a), q: 'best' });
    if (ctl === 'pmode') p.mode = t.value; else p.q = t.value;
    renderCard(true);
  }
});
function askDetails(idx) {
  const need = idx.filter(i => !S.ui.detailsAsked.has(i)).slice(0, 60);
  if (!need.length || !S.aid) return;
  need.forEach(i => S.ui.detailsAsked.add(i));
  bridge.details({ aid: S.aid, items: need }).catch(() => {});
}

async function startDownload() {
  const a = S.a; if (!a) return;
  const src = cardSource(a);
  let items;
  const mode = curMode(a);
  if (src === 'playlist') {
    const ids = a.playlist.entries.filter(e => S.ui.sel.has(e.i) && !e.off).map(e => e.i);
    items = ids.map(i => S.ui.perItem ? { i, ...(S.ui.per[i] || { mode, q: S.ui.q }) } : { i, mode, q: S.ui.q });
    if (a.playlist.music) items = items.map(x => ({ ...x, mode: 'audio' }));
  } else {
    items = [{ mode: isMusicKind(a) ? 'audio' : mode, q: S.ui.q }];
  }
  if (!items.length) return;
  const btn = $('#card [data-act=download]'); if (btn) btn.disabled = true;
  try {
    const r = await bridge.download({ aid: a.id, source: src, folder: S.ui.folder, items });
    if (!r.ok) { toast(r.error || 'Не получилось начать загрузку.'); if (btn) btn.disabled = false; return; }
    urlEl.value = ''; $('#clear').classList.add('hidden'); resetCard();
    schedule(50);
  } catch (e) { if (btn) btn.disabled = false; }
}

// ---------- загрузки ----------
const ACTIVE = ['prepare', 'active', 'post', 'waiting'];
function itemLine(it) {
  switch (it.state) {
    case 'queued': return { text: 'В очереди', bar: 'none' };
    case 'prepare':
      if (it.stage === 'update') return { text: 'Обновляем загрузчик…', bar: 'ind' };
      return { text: 'Получаем данные…' + (it.stage_sec >= 2 ? ` ${it.stage_sec} с` : ''), bar: 'ind' };
    case 'active': {
      const parts = [];
      if (it.total) parts.push(`${fmtSize(it.done)} из ${fmtSize(it.total)}`); else if (it.done) parts.push(fmtSize(it.done));
      if (it.speed) parts.push(fmtSize(it.speed) + '/с');
      if (it.eta != null && it.total) parts.push('осталось ' + fmtEta(it.eta));
      return { parts, bar: it.pct != null ? 'pct' : 'ind', pct: it.pct || 0 };
    }
    case 'post':
      if (it.post_pct != null) {
        const parts = [`${it.note || 'Обработка'}: ${Math.floor(it.post_pct)}%`];
        if (it.post_eta != null) parts.push('осталось ' + fmtEta(it.post_eta));
        return { parts, bar: 'pct', pct: it.post_pct };
      }
      return { text: (it.note || 'Обработка') + '…' + (it.stage_sec >= 2 ? ` ${it.stage_sec}\u00a0с` : ''), bar: 'ind' };
    case 'waiting': {
      const left = it.wait_left || 0;
      return { text: `YouTube временно ограничил загрузки. Повторим через ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`,
               bar: 'wait', pct: it.wait_total ? 100 * (1 - left / it.wait_total) : 0 };
    }
    case 'done': return { text: 'Готово' + (it.size ? ', ' + fmtSize(it.size) : ''), cls: 'ok' };
    case 'exists': return { text: 'Уже было скачано', cls: 'ok' };
    case 'error': return { text: (it.error && it.error.text) || 'Не удалось скачать.', detail: it.error && it.error.detail, cls: 'err' };
    case 'cancelled': return { text: 'Отменено' };
  }
  return { text: '' };
}

function jobView(j) {
  const n = j.items.length;
  const cur = j.items.find(it => ACTIVE.includes(it.state));
  const ok = j.items.filter(it => it.state === 'done' || it.state === 'exists').length;
  const err = j.items.filter(it => it.state === 'error').length;
  const canc = j.items.filter(it => it.state === 'cancelled').length;
  const queued = j.items.filter(it => it.state === 'queued').length;
  const running = !!cur || queued > 0;
  if (n === 1) {
    const it = j.items[0], L = itemLine(it);
    return { running, L, it, ok, err, canc };
  }
  let L;
  if (cur) {
    const inner = itemLine(cur);
    const idx = j.items.indexOf(cur) + 1;
    const curPart = cur.state === 'active' ? (cur.pct || 0) * 0.9 / 100 : cur.state === 'post' ? 0.9 + (cur.post_pct || 0) / 1000 : 0;
    const overall = 100 * (ok + curPart) / n;
    L = { ...inner, bar: inner.bar === 'wait' ? 'wait' : 'pct', pct: inner.bar === 'wait' ? inner.pct : overall,
          head: `${idx} из ${n}: ${cur.title}` };
  } else if (queued) L = { text: `В очереди: ${n} ${plural(n, ['файл', 'файла', 'файлов'])}`, bar: 'none' };
  else if (err && !ok) L = { text: `Не удалось скачать (${err} из ${n})`, cls: 'err' };
  else if (err) L = { text: `Скачано ${ok} из ${n}, с ошибками: ${err}`, cls: 'err' };
  else if (canc === n) L = { text: 'Отменено' };
  else L = { text: `Готово: ${ok} ${plural(ok, ['файл', 'файла', 'файлов'])}` + (canc ? `, отменено: ${canc}` : ''), cls: 'ok' };
  return { running, L, ok, err, canc };
}

function renderJobs() {
  const box = $('#jobs');
  const jobs = S.jobs;
  $('#dlHead').classList.toggle('hidden', !jobs.length);
  box.classList.toggle('hidden', !jobs.length);
  $('#clearJobs').classList.toggle('hidden', !jobs.some(j => !jobView(j).running));
  const ids = new Set(jobs.map(j => j.id));
  [...box.children].forEach(el => { if (!ids.has(el.dataset.id)) el.remove(); });
  jobs.forEach((j, idx) => {
    let el = box.querySelector(`[data-id="${j.id}"]`);
    if (!el) {
      el = document.createElement('div');
      el.className = 'job'; el.dataset.id = j.id;
      el.innerHTML = `<div class="jt${j.music ? ' sq' : ''}">${img(j.thumb)}</div>
        <div class="jb"><div class="jn"></div><div class="jc hidden"></div><div class="bar hidden"><i></i></div><div class="js"></div></div>
        <div class="ja"></div><div class="details hidden"></div>`;
      $('.jn', el).textContent = j.title; $('.jn', el).title = j.title;
    }
    if (box.children[idx] !== el) box.insertBefore(el, box.children[idx] || null);
    updateJob(el, j);
  });
}

function updateJob(el, j) {
  const V = jobView(j), L = V.L;
  const cEl = $('.jc', el);
  cEl.classList.toggle('hidden', !L.head);
  if (L.head && cEl.textContent !== L.head) { cEl.textContent = L.head; cEl.title = L.head; }
  const bar = $('.bar', el), bi = $('i', bar);
  const showBar = L.bar && L.bar !== 'none';
  bar.classList.toggle('hidden', !showBar);
  bar.classList.toggle('ind', L.bar === 'ind');
  bar.classList.toggle('wait', L.bar === 'wait');
  if (showBar && L.bar !== 'ind') bi.style.width = Math.max(1, Math.min(100, L.pct || 0)).toFixed(1) + '%';
  const sEl = $('.js', el);
  sEl.className = 'js' + (L.cls ? ' ' + L.cls : '');
  const sHtml = L.parts ? L.parts.map(p => `<span class="num">${esc(p)}</span>`).join('') :
    esc(L.text) + (L.detail ? `<br><small style="color:var(--muted)">${esc(L.detail)}</small>` : '');
  if (sEl.innerHTML !== sHtml) sEl.innerHTML = sHtml;

  // кнопки — перерисовываем только при смене состояния
  const files = j.items.filter(it => it.file);
  let btnSig = V.running ? 'run' : (V.err || V.canc ? 'retry' : '') + (files.length ? 'show' : '') + 'x';
  if (j.items.length > 1) btnSig += S.expanded.has(j.id) ? 'D' : 'd';
  const ja = $('.ja', el);
  if (ja.dataset.sig !== btnSig) {
    ja.dataset.sig = btnSig;
    let h = '';
    if (j.items.length > 1) h += `<button class="btn ghost small" data-act="toggle">${S.expanded.has(j.id) ? 'Скрыть' : 'Список'}</button>`;
    if (V.running) h += `<button class="btn ghost small" data-act="cancel">Отменить</button>`;
    else {
      if (files.length) h += `<button class="btn ghost small" data-act="show">Показать в папке</button>`;
      if (V.err || V.canc) h += `<button class="btn ghost small" data-act="retry">Повторить</button>`;
      h += `<button class="icon-btn" data-act="remove" title="Убрать из списка" aria-label="Убрать из списка"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="width:16px;height:16px"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
    }
    ja.innerHTML = h;
  }

  const det = $('.details', el);
  const open = j.items.length > 1 && S.expanded.has(j.id);
  det.classList.toggle('hidden', !open);
  if (open) {
    const icon = st => ({ done: '✓', exists: '✓', error: '!', cancelled: '–', queued: '·' }[st] || '↓');
    const dh = j.items.map(it => {
      const L2 = itemLine(it);
      const st = L2.parts ? `${Math.round(it.pct || 0)}%` : (it.state === 'error' ? 'ошибка' : it.state === 'queued' ? '' : L2.text.split('…')[0]);
      return `<div class="it"><span class="s" style="color:${it.state === 'error' ? 'var(--red)' : it.state === 'done' || it.state === 'exists' ? 'var(--green)' : 'var(--muted)'}">${icon(it.state)}</span><span class="nm" title="${esc(it.error ? it.error.text : it.title)}">${esc(it.title)}</span><span class="st">${esc(st)}</span></div>`;
    }).join('');
    if (det.innerHTML !== dh) det.innerHTML = dh;
  }
}

$('#jobs').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const el = b.closest('.job'); const jid = el.dataset.id;
  const j = S.jobs.find(x => x.id === jid); if (!j) return;
  const act = b.dataset.act;
  if (act === 'toggle') { S.expanded.has(jid) ? S.expanded.delete(jid) : S.expanded.add(jid); updateJob(el, j); }
  else if (act === 'cancel') await bridge.job('cancel', jid);
  else if (act === 'retry') await bridge.job('retry', jid);
  else if (act === 'remove') { await bridge.job('remove', jid); }
  else if (act === 'show') {
    const f = j.items.find(it => it.file);
    const target = j.items.length > 1 ? f.file.replace(/[\\/][^\\/]+$/, '') : f.file;
    await bridge.reveal(target);
  }
  schedule(30);
});
$('#clearJobs').onclick = async () => { await bridge.job('clear'); schedule(30); };

// ---------- окна: обновление, приветствие, настройки ----------
const modals = $('#modals');
let modalKind = '';
function showModal(kind, html) {
  if (modalKind === kind && modals.firstChild) return modals.firstChild;
  modalKind = kind;
  modals.innerHTML = `<div class="modal-bg"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  return modals.firstChild;
}
function closeModal(kind) { if (!kind || modalKind === kind) { modalKind = ''; modals.innerHTML = ''; } }

function renderEngine() {
  const e = S.engine, st = S.settings;
  if (!e || !st) return;
  if (!st.welcomed) return renderWelcome();
  const u = S.update;
  if (u && u.blocked === 'location' && !S.blockedShown) {
    S.blockedShown = true;
    toast('Чтобы EasyLoad обновлялся сам, перенесите его в папку «Программы».', 10000);
  }
  if (u && u.show) {
    const m = showModal('app', `<div class="upd"><h3>Обновляем EasyLoad</h3><p id="aX"></p><div class="bar"><i id="aB"></i></div><div class="stats num"><span id="aS"></span><span id="aE"></span></div></div>`);
    return updApp(m);
  }
  if (modalKind === 'app') closeModal('app');
  const firstRun = !st.versions || !st.versions.ytdlp;
  if (e.state === 'updating' || (e.state === 'checking' && firstRun)) {
    const m = showModal('upd', `<div class="upd"><h3 id="uT"></h3><p id="uX"></p><div class="bar"><i id="uB"></i></div><div class="stats num"><span id="uS"></span><span id="uE"></span></div></div>`);
    updEngine(m);
  } else if (e.state === 'error') {
    showModal('err', `<h3>Не удалось подготовить программу</h3><p>${esc(e.error)}</p>` +
      (e.detail ? `<p style="font-size:12px;color:var(--faint);overflow-wrap:anywhere;margin-top:-6px">${esc(e.detail)}</p>` : '') +
      `<div class="foot"><button class="btn ghost" id="engLog">Открыть журнал</button><button class="btn primary" id="engRetry">Повторить</button></div>`);
    $('#engRetry').onclick = async () => { closeModal('err'); await bridge.retryEngine(); schedule(100); };
    $('#engLog').onclick = () => bridge.showLog();
  } else if (modalKind === 'upd' || modalKind === 'err') closeModal();
}
function updEngine(root) {
  const e = S.engine;
  const pct = e.total ? 100 * e.done / e.total : 0;
  const t = $('#uT', root), x = $('#uX', root), b = $('#uB', root);
  if (!t) return;
  t.textContent = e.state === 'checking' ? 'Подготовка к первому запуску' : e.title;
  x.textContent = e.state === 'checking' ? 'Проверяем, что нужно загрузить…' : e.text;
  b.parentNode.classList.toggle('ind', e.state === 'checking' || !e.total);
  b.style.width = pct.toFixed(1) + '%';
  $('#uS', root).textContent = e.total ? `${fmtSize(e.done)} из ${fmtSize(e.total)}` : '';
  $('#uE', root).textContent = e.eta != null && e.total && e.done < e.total ? 'осталось ' + fmtEta(e.eta) : '';
}

// обновление самой программы: прогресс, затем установка и перезапуск
function updApp(root) {
  const u = S.update, inst = u.state !== 'downloading';
  $('#aX', root).textContent = inst ? 'Устанавливаем… EasyLoad сейчас откроется снова.'
    : `Вышла версия ${u.version}. Подождите немного — программа перезапустится сама.`;
  const b = $('#aB', root);
  b.parentNode.classList.toggle('ind', inst || !u.total);
  b.style.width = (u.total ? 100 * u.done / u.total : 0).toFixed(1) + '%';
  $('#aS', root).textContent = !inst && u.total ? `${fmtSize(u.done)} из ${fmtSize(u.total)}` : '';
  $('#aE', root).textContent = !inst && u.eta != null && u.done < u.total ? 'осталось ' + fmtEta(u.eta) : '';
}

function renderWelcome() {
  const m = showModal('welcome', `
    <h3>Добро пожаловать в EasyLoad</h3>
    <p>Куда сохранять скачанные видео и музыку? Это можно поменять позже в настройках.</p>
    <div class="field"><div class="row2"><input type="text" id="wFolder"><button class="btn ghost" id="wPick">Выбрать…</button></div></div>
    <div class="upd hidden" id="wUpd" style="margin-top:22px"><p id="uX" style="margin:0 0 4px"></p><div class="bar"><i id="uB"></i></div><div class="stats num"><span id="uS"></span><span id="uE"></span></div><span id="uT" hidden></span></div>
    <div class="foot"><button class="btn primary" id="wGo">Продолжить</button></div>`);
  const f = $('#wFolder', m);
  if (!f.dataset.init) { f.value = S.settings.folder; f.dataset.init = 1; }
  $('#wPick', m).onclick = async () => { const r = await bridge.pick('folder', f.value); if (r.path) f.value = r.path; };
  $('#wGo', m).onclick = async () => {
    const r = await bridge.saveSettings({ folder: f.value, welcomed: true });
    if (!r.ok) { toast(r.error); return; }
    S.settings = r.settings; closeModal('welcome'); S.ui && (S.ui.folder = S.settings.folder); renderEngine(); urlEl.focus();
  };
  const e = S.engine;
  const busy = e.state === 'updating' || e.state === 'checking';
  $('#wUpd', m).classList.toggle('hidden', !busy);
  if (busy) {
    updEngine(m);
    $('#uX', m).textContent = 'Пока загружаем компоненты программы — это нужно один раз.';
  }
}

$('#openSettings').onclick = openSettings;
function openSettings() {
  const st = S.settings; if (!st) return;
  const mac = st.platform === 'mac';
  const ck = [['none', 'Не использовать'], ['firefox', 'Из браузера Firefox']];
  if (mac) ck.push(['chrome', 'Из браузера Chrome'], ['safari', 'Из браузера Safari']);
  ck.push(['file', 'Из файла cookies.txt']);
  const m = showModal('settings', `
    <h3>Настройки</h3>
    <div class="field"><span class="k">Папка для загрузок</span>
      <div class="row2"><input type="text" id="sFolder"><button class="btn ghost" id="sPick">Выбрать…</button></div></div>
    <label class="check"><input type="checkbox" id="sSort"><span>Раскладывать по папкам «Видео» и «Аудио»</span></label>
    <label class="check"><input type="checkbox" id="sCompat"><span>Видео для старых плееров и телевизоров<small>Самый совместимый формат, не выше 1080p</small></span></label>
    <div class="field"><span class="k">Вход в YouTube</span>
      <select id="sCk">${ck.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>
      <div class="row2 hidden" id="sCkFile" style="margin-top:8px"><input type="text" id="sCkPath" placeholder="Файл cookies.txt"><button class="btn ghost" id="sCkPick">Выбрать…</button></div>
      <small id="sCkHint"></small></div>
    <div class="foot"><span class="ver">Загрузчик ${esc((st.versions && st.versions.ytdlp) || '—')}</span><button class="btn primary" id="sDone">Готово</button></div>`);
  $('#sFolder', m).value = st.folder;
  $('#sSort', m).checked = st.sort_by_type;
  $('#sCompat', m).checked = st.compat;
  $('#sCk', m).value = ck.some(c => c[0] === st.cookies) ? st.cookies : 'none';
  $('#sCkPath', m).value = st.cookies_file || '';
  const syncCk = () => {
    const v = $('#sCk', m).value;
    $('#sCkFile', m).classList.toggle('hidden', v !== 'file');
    $('#sCkHint', m).textContent = v === 'none' ? 'Нужен для видео 18+ и качества YouTube Premium.' :
      v === 'file' ? 'Файл можно сохранить расширением «Get cookies.txt LOCALLY» в браузере, где вы вошли в YouTube.' :
      'Войдите в YouTube в этом браузере. Если загрузка не пойдёт — закройте браузер и повторите.';
  };
  syncCk(); $('#sCk', m).onchange = syncCk;
  $('#sPick', m).onclick = async () => { const r = await bridge.pick('folder', $('#sFolder', m).value); if (r.path) $('#sFolder', m).value = r.path; };
  $('#sCkPick', m).onclick = async () => { const r = await bridge.pick('file', ''); if (r.path) $('#sCkPath', m).value = r.path; };
  $('#sDone', m).onclick = async () => {
    const r = await bridge.saveSettings({ folder: $('#sFolder', m).value, sort_by_type: $('#sSort', m).checked,
      compat: $('#sCompat', m).checked, cookies: $('#sCk', m).value, cookies_file: $('#sCkPath', m).value });
    if (!r.ok) { toast(r.error); return; }
    const folderChanged = S.settings.folder !== r.settings.folder;
    const compatChanged = S.settings.compat !== r.settings.compat;
    S.settings = r.settings; closeModal('settings');
    if (S.ui && folderChanged) { S.ui.folder = S.settings.folder; renderCard(true); }
    if (compatChanged && S.lastUrl) { const t = S.lastUrl; S.lastUrl = ''; analyze(t); }
  };
  m.addEventListener('click', ev => { if (ev.target === m) closeModal('settings'); });
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && modalKind === 'settings') closeModal('settings'); });

let toastTimer;
function toast(text, ms = 4000) {
  let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = text; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), ms);
}

// ---------- опрос программы ----------
let pollTimer;
function busy() {
  const e = S.engine;
  return (S.a && (S.a.video_status === 'loading' || S.a.playlist_status === 'loading' ||
          (S.ui && S.ui.perItem && S.a.playlist && S.a.playlist.entries.some(x => S.ui.detailsAsked.has(x.i) && !x.qs)))) ||
    S.jobs.some(j => j.items.some(it => ACTIVE.includes(it.state) || it.state === 'queued')) ||
    (e && e.state !== 'ready') || Boolean(S.update && S.update.show);
}
function schedule(ms) { clearTimeout(pollTimer); pollTimer = setTimeout(poll, ms); }
async function poll() {
  try {
    const s = await bridge.state(S.aid);
    S.engine = s.engine; S.jobs = s.jobs; S.update = s.update;
    if (s.analysis && s.analysis.id === S.aid) S.a = s.analysis;
    if (s.engine.state === 'ready' && S.settings && (!S.settings.versions || S.settings.versions.ytdlp !== s.engine.version) && s.engine.version) {
      S.settings = await bridge.getSettings();
    }
    renderEngine(); renderCard(); renderJobs();
  } catch (e) { console.error(e); }
  schedule(busy() ? 300 : 1500);
}
// картинка не загрузилась — убираем, остаётся серый фон
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.remove(); }, true);

(async function init() {
  try { S.settings = await bridge.getSettings(); } catch (e) {}
  S.ui = freshUi();
  urlEl.focus();
  idleHint();
  poll();
})();
