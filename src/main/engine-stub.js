'use strict';
// Заглушка движка. На этапе 3 заменяется настоящим: тот же набор функций и те же формы ответов
// (см. dev/ARCHITECTURE.md, «Связь окна и программы»).
const crypto = require('node:crypto');

const STUB_TEXT = 'Скачивание в этой сборке пока не работает.';

function looksLikeUrl(text) {
  return /^(https?:\/\/|www\.|[\w-]+(\.[\w-]+)+\/)\S+$/i.test(String(text || '').trim());
}

function createEngine() {
  return {
    analyze(text) {
      if (!looksLikeUrl(text)) return { kind: 'invalid' };
      return {
        id: crypto.randomBytes(5).toString('hex'), kind: 'video', preview: {},
        video: null, playlist: null, playlist_status: null,
        // kind 'channel' — карточка с одним сообщением, без кнопки «Ещё раз»
        video_status: 'error', video_error: { kind: 'channel', text: STUB_TEXT },
      };
    },
    details: () => ({ ok: true }),
    download: () => ({ ok: false, error: STUB_TEXT }),
    jobAction: () => ({ ok: true }),
    retry: () => ({ ok: true }),
    state: () => ({ engine: { state: 'ready', version: '' }, jobs: [], analysis: null }),
    versions: () => ({}),
  };
}

module.exports = { createEngine, looksLikeUrl };
