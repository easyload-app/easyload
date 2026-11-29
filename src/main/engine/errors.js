'use strict';
// Ошибки yt-dlp — понятными словами. Перенесено из ERR_RULES и ERR_TEXT версии 2.0.

const ERR_RULES = [
  ['ratelimit', /not a bot|HTTP Error 429|Too Many Requests|rate.?limit|been blocked/i],
  ['private', /Private video|private playlist|playlist does not exist|This playlist is private/i],
  ['age', /confirm your age|age.restricted|inappropriate for some users/i],
  ['members', /members.only|Join this channel|channel.s members/i],
  ['premium', /Premium members|requires a Premium|YouTube Premium|music premium/i],
  ['live', /is live|live event will begin|Premieres in|This live event|is_live|is_upcoming/i],
  ['cookies', /cookies database|could not find .* cookies|Failed to decrypt|cookies from browser/i],
  ['unsupported', /Unsupported URL|No video formats found|no suitable InfoExtractor|Unable to extract/i],
  ['unavailable', /Video unavailable|has been removed|no longer available|terminated|not available in your country|This video is not available|HTTP Error 404|HTTP Error 410|does not exist/i],
  ['network', /getaddrinfo|Failed to resolve|Name or service not known|Network is unreachable|timed out|Connection refused|Temporary failure|No address associated|ConnectionReset|Unable to connect|Remote end closed|urlopen error|Connection aborted|SSLError|EOF occurred/i],
  ['format', /Requested format is not available/i],
  ['expired', /HTTP Error 403/i],
  ['login', /Sign in|login required|--cookies|account/i],
];

const ERR_TEXT = {
  ratelimit: 'YouTube временно ограничил загрузки. Подождите несколько минут и попробуйте снова.',
  private: 'Это закрытое видео или плейлист.',
  age: 'Видео 18+. Нужен вход в YouTube — его можно включить в настройках.',
  members: 'Это видео только для спонсоров канала.',
  premium: 'Доступно только с YouTube Premium. Включите вход в YouTube в настройках.',
  live: 'Идёт прямой эфир. Скачать запись можно будет после окончания.',
  cookies: 'Не получилось взять вход из браузера. Закройте браузер и попробуйте снова.',
  unsupported: 'По этой ссылке не нашлось видео или музыки.',
  unavailable: 'Видео недоступно: удалено или скрыто.',
  network: 'Нет связи с сайтом. Проверьте интернет.',
  format: 'Такое качество недоступно.',
  expired: 'Сайт не дал скачать файл. Попробуйте ещё раз.',
  login: 'Сайт просит войти в аккаунт.',
  disk: 'Не удалось сохранить файл. Проверьте папку и свободное место.',
  unknown: 'Не удалось скачать.',
};

function errKind(text) {
  if (!text) return 'unknown';
  if (/No space left|Permission denied|Access is denied|Errno 28|Errno 13|ENOSPC|EACCES|EPERM/.test(text)) return 'disk';
  for (const [kind, rx] of ERR_RULES) if (rx.test(text)) return kind;
  return 'unknown';
}

function errView(text) {
  const kind = errKind(text);
  const view = { kind, text: ERR_TEXT[kind] };
  if (kind === 'unknown' && text) {
    const last = String(text).trim().split(/\r?\n/).pop() || '';
    view.detail = last.replace(/^ERROR:\s*/, '').replace(/\x1b\[[0-9;]*m/g, '').slice(0, 220);
  }
  return view;
}

module.exports = { errKind, errView, ERR_TEXT };
