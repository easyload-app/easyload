// Показываем кнопку и инструкцию для системы посетителя.
// Без скриптов и на неизвестной системе видно всё сразу.
(() => {
  const ua = navigator.userAgent;
  // iPad с macOS в userAgent отличается сенсорным экраном
  const mobile = /Android|iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  let os = null;
  if (!mobile && /Windows/.test(ua)) os = 'win';
  else if (!mobile && /Macintosh/.test(ua)) os = 'mac';

  if (!os) {
    document.getElementById('unsupported').hidden = false;
    return;
  }

  const box = document.getElementById('switch');
  const button = box.querySelector('button');
  const show = (current) => {
    os = current;
    for (const el of document.querySelectorAll('[data-os]')) el.hidden = el.dataset.os !== os;
    button.textContent = os === 'win' ? 'Нужна версия для Mac?' : 'Нужна версия для Windows?';
  };
  button.addEventListener('click', () => show(os === 'win' ? 'mac' : 'win'));
  box.hidden = false;
  show(os);
})();
