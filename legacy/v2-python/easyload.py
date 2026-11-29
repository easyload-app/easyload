#!/usr/bin/env python3
"""
EasyLoad — загрузка видео и музыки.

Локальное веб-приложение: небольшой сервер на 127.0.0.1 и интерфейс в окне браузера.
Работает на Windows и macOS. Нужен Python 3.10+.

Компоненты (yt-dlp, Deno, FFmpeg) программа скачивает и обновляет сама —
в папку данных пользователя:
  Windows: %LOCALAPPDATA%\\EasyLoad
  macOS:   ~/Library/Application Support/EasyLoad
"""
import os
import sys

# В Windows программа запускается без консоли (pythonw) — там нет stdout/stderr.
# Направим их в «никуда», чтобы случайный вывод не ронял программу.
for _name in ('stdout', 'stderr'):
    if getattr(sys, _name) is None:
        setattr(sys, _name, open(os.devnull, 'w', encoding='utf-8'))

if sys.version_info < (3, 10):
    sys.stderr.write('EasyLoad: нужен Python 3.10 или новее\n')
    sys.exit(3)

import copy
import gzip
import http.server
import importlib
import json
import os
import platform
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
import zipfile
from pathlib import Path

APP_NAME = 'EasyLoad'
APP_VERSION = '2.0'
APP_DIR = Path(__file__).resolve().parent
IS_WIN = os.name == 'nt'
IS_MAC = sys.platform == 'darwin'
EXE = '.exe' if IS_WIN else ''
DEFAULT_PORT = 47811
IDLE_EXIT_SEC = 240          # без окна и без загрузок — выходим через 4 минуты
INFO_TTL_SEC = 2.5 * 3600    # ссылки на потоки YouTube живут около 6 часов
RATE_LIMIT_WAIT_SEC = 600


def _data_dir():
    if IS_WIN:
        base = Path(os.environ.get('LOCALAPPDATA') or Path.home() / 'AppData' / 'Local')
    elif IS_MAC:
        base = Path.home() / 'Library' / 'Application Support'
    else:
        base = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local' / 'share')
    return base / APP_NAME


DATA = Path(os.environ.get('EASYLOAD_DATA') or _data_dir())
ENGINE = DATA / 'engine'
CACHE = DATA / 'cache'
for _d in (DATA, ENGINE, CACHE):
    _d.mkdir(parents=True, exist_ok=True)

# Сертификаты для защищённых соединений. В Windows встроенный Python берёт их из хранилища
# системы, а там на редко используемых компьютерах может не быть нужного корневого сертификата.
# Поэтому добавляем свой список (Mozilla, как в браузерах): Windows-хранилище + этот файл.
_CA = APP_DIR / 'cacert.pem'
if 'SSL_CERT_FILE' not in os.environ:
    if _CA.exists():
        os.environ['SSL_CERT_FILE'] = str(_CA)
    elif IS_MAC and os.path.exists('/etc/ssl/cert.pem'):
        os.environ['SSL_CERT_FILE'] = '/etc/ssl/cert.pem'

# =====================================================================
#  Журнал
# =====================================================================

_LOG_LOCK = threading.Lock()
LOG_FILE = DATA / 'log.txt'


def log(*parts):
    line = time.strftime('%Y-%m-%d %H:%M:%S ') + ' '.join(str(p) for p in parts)
    with _LOG_LOCK:
        try:
            if LOG_FILE.exists() and LOG_FILE.stat().st_size > 2_000_000:
                LOG_FILE.replace(DATA / 'log.old.txt')
            with open(LOG_FILE, 'a', encoding='utf-8') as f:
                f.write(line + '\n')
        except OSError:
            pass
    if os.environ.get('EASYLOAD_DEBUG') and sys.stdout:
        try:
            print(line, flush=True)
        except Exception:
            pass


# =====================================================================
#  Настройки и список скачанного
# =====================================================================

SETTINGS_FILE = DATA / 'settings.json'
ARCHIVE_FILE = DATA / 'downloaded.json'
_SAVE_LOCK = threading.Lock()


def default_folder():
    dl = Path.home() / 'Downloads'
    return str((dl if dl.is_dir() else Path.home()) / APP_NAME)


SETTINGS = {
    'folder': default_folder(),
    'sort_by_type': True,      # раскладывать по папкам «Видео» и «Аудио»
    'compat': False,           # видео для старых плееров: MP4 H.264, до 1080p
    'cookies': 'none',         # none | firefox | chrome | edge | safari | file
    'cookies_file': '',
    'welcomed': False,
}
ARCHIVE = {'video': set(), 'audio': set()}


def _write_json(path, obj):
    with _SAVE_LOCK:
        tmp = path.with_suffix('.tmp')
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(obj, f, ensure_ascii=False, indent=1)
        os.replace(tmp, path)


def _read_json(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def load_settings():
    data = _read_json(SETTINGS_FILE, {})
    for k in SETTINGS:
        if k in data and type(data[k]) is type(SETTINGS[k]):
            SETTINGS[k] = data[k]
    a = _read_json(ARCHIVE_FILE, {})
    for k in ARCHIVE:
        ARCHIVE[k] = set(a.get(k) or [])


def save_settings():
    _write_json(SETTINGS_FILE, SETTINGS)


def save_archive():
    _write_json(ARCHIVE_FILE, {k: sorted(v) for k, v in ARCHIVE.items()})


# =====================================================================
#  Сеть
# =====================================================================

UA = f'{APP_NAME}/{APP_VERSION}'


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


_NOREDIR = urllib.request.build_opener(_NoRedirect)


def http_json(url, timeout=6):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def latest_tag(repo, asset, timeout=8):
    """Номер последней версии на GitHub — по адресу перенаправления, без API и лимитов."""
    url = f'https://github.com/{repo}/releases/latest/download/{asset}'
    req = urllib.request.Request(url, method='HEAD', headers={'User-Agent': UA})
    loc = None
    try:
        resp = _NOREDIR.open(req, timeout=timeout)
        loc = resp.headers.get('Location')
        resp.close()
    except urllib.error.HTTPError as e:
        loc = e.headers.get('Location')
    m = re.search(r'/releases/download/([^/]+)/', loc or '')
    return urllib.parse.unquote(m.group(1)) if m else None


def remote_size(url, timeout=8):
    req = urllib.request.Request(url, method='HEAD', headers={'User-Agent': UA})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            n = r.headers.get('Content-Length')
            return int(n) if n else None
    except Exception:
        return None


def run_parallel(funcs, timeout=15):
    """Выполнить функции параллельно, вернуть список результатов (None при ошибке)."""
    results = [None] * len(funcs)

    def runner(i, f):
        try:
            results[i] = f()
        except Exception as e:
            log('parallel error:', e)

    threads = [threading.Thread(target=runner, args=(i, f), daemon=True) for i, f in enumerate(funcs)]
    for t in threads:
        t.start()
    end = time.time() + timeout
    for t in threads:
        t.join(max(0, end - time.time()))
    return results


# =====================================================================
#  Компоненты: yt-dlp, Deno, FFmpeg — установка и обновление
# =====================================================================

def _platform_key():
    arm = platform.machine().lower() in ('arm64', 'aarch64')
    if IS_WIN:
        return 'win-x64'
    if IS_MAC:
        return 'mac-arm64' if arm else 'mac-x64'
    return 'linux-arm64' if arm else 'linux-x64'


PLAT = _platform_key()
_DENO = {
    'win-x64': 'deno-x86_64-pc-windows-msvc.zip',
    'mac-arm64': 'deno-aarch64-apple-darwin.zip',
    'mac-x64': 'deno-x86_64-apple-darwin.zip',
    'linux-x64': 'deno-x86_64-unknown-linux-gnu.zip',
    'linux-arm64': 'deno-aarch64-unknown-linux-gnu.zip',
}[PLAT]
_FF = {'win-x64': 'win32-x64', 'mac-arm64': 'darwin-arm64', 'mac-x64': 'darwin-x64',
       'linux-x64': 'linux-x64', 'linux-arm64': 'linux-arm64'}[PLAT]

COMPONENTS = {
    # every — как часто проверять новую версию (сек)
    'ytdlp': dict(repo='yt-dlp/yt-dlp', asset='yt-dlp', kind='pyz', every=6 * 3600, size=3_100_000,
                  name='загрузчик'),
    'deno': dict(repo='denoland/deno', asset=_DENO, kind='zip', member='deno' + EXE, every=7 * 86400,
                 size=45_000_000, name='Deno'),
    'ffmpeg': dict(repo='eugeneware/ffmpeg-static', asset=f'ffmpeg-{_FF}.gz', kind='gz', target='ffmpeg' + EXE,
                   every=30 * 86400, size=29_000_000, name='FFmpeg'),
    'ffprobe': dict(repo='eugeneware/ffmpeg-static', asset=f'ffprobe-{_FF}.gz', kind='gz', target='ffprobe' + EXE,
                    every=30 * 86400, size=29_000_000, name='FFprobe'),
}
VERSIONS_FILE = ENGINE / 'versions.json'
VERS = {}


def comp_path(key):
    c = COMPONENTS[key]
    if key == 'ytdlp':
        f = (VERS.get('ytdlp') or {}).get('file')
        return ENGINE / f if f else None
    return ENGINE / (c.get('target') or c.get('member'))


def comp_present(key):
    p = comp_path(key)
    return bool(p and p.exists() and key in VERS)


ENG = {'state': 'checking', 'mode': None, 'title': '', 'text': '', 'done': 0, 'total': 0,
       'speed': 0, 'eta': None, 'error': '', 'detail': '', 'version': ''}
ENG_LOCK = threading.Lock()
ENG_READY = threading.Event()
_UPDATE_LOCK = threading.Lock()
_LAST_REPAIR = [0.0]


class RWLock:
    """Пока идут загрузки (чтение), обновление (запись) ждёт — и наоборот."""

    def __init__(self):
        self._c = threading.Condition()
        self._readers = 0
        self._writer = False

    def acquire_read(self):
        with self._c:
            while self._writer:
                self._c.wait()
            self._readers += 1

    def release_read(self):
        with self._c:
            self._readers -= 1
            if not self._readers:
                self._c.notify_all()

    def acquire_write(self, timeout):
        with self._c:
            self._writer = True
            end = time.time() + timeout
            while self._readers:
                left = end - time.time()
                if left <= 0:
                    self._writer = False
                    self._c.notify_all()
                    return False
                self._c.wait(left)
            return True

    def release_write(self):
        with self._c:
            self._writer = False
            self._c.notify_all()

    def busy(self):
        with self._c:
            return self._readers > 0

    class _R:
        def __init__(self, lk):
            self.lk = lk

        def __enter__(self):
            self.lk.acquire_read()

        def __exit__(self, *a):
            self.lk.release_read()

    def reading(self):
        return RWLock._R(self)


RW = RWLock()


def _retry_fs(func, *args, tries=20):
    """В Windows антивирус ненадолго блокирует только что скачанные .exe — подождём и повторим."""
    for i in range(tries):
        try:
            return func(*args)
        except PermissionError:
            if i == tries - 1:
                raise
            time.sleep(0.5)


def eng_set(**kw):
    with ENG_LOCK:
        ENG.update(kw)


def _install(key, tmp, tag):
    c = COMPONENTS[key]
    if c['kind'] == 'pyz':
        safe = re.sub(r'[^\w.-]', '_', tag or time.strftime('%Y%m%d%H%M%S'))
        dest = ENGINE / f'yt-dlp-{safe}.pyz'
        _retry_fs(os.replace, tmp, dest)
        old = (VERS.get('ytdlp') or {}).get('file')
        VERS['ytdlp'] = {'version': tag or '', 'file': dest.name, 'checked': time.time()}
        if old and old != dest.name:
            _unload_ytdlp()
            try:
                (ENGINE / old).unlink()
            except OSError:
                pass
        return
    target = comp_path(key)
    new = target.with_name(target.name + '.new')
    if c['kind'] == 'zip':
        with zipfile.ZipFile(tmp) as z:
            member = next((n for n in z.namelist() if n.rsplit('/', 1)[-1] == c['member']), None)
            if not member:
                raise RuntimeError(f'в архиве нет {c["member"]}')
            with z.open(member) as src, open(new, 'wb') as dst:
                shutil.copyfileobj(src, dst, 1 << 20)
    else:  # gz
        with gzip.open(tmp) as src, open(new, 'wb') as dst:
            shutil.copyfileobj(src, dst, 1 << 20)
    os.chmod(new, 0o755)
    _retry_fs(os.replace, new, target)
    try:
        _retry_fs(os.unlink, tmp, tries=4)
    except OSError:
        pass
    if IS_MAC:
        # программы без подписи macOS на Apple Silicon не запускает — подпишем «для себя»
        subprocess.run(['codesign', '--force', '--sign', '-', str(target)], capture_output=True)
    VERS[key] = {'version': tag or '', 'checked': time.time()}


def engine_check(reason='launch'):
    """Проверить компоненты и при необходимости скачать новые версии.
    reason: launch | periodic | repair | retry. Возвращает True, если что-то обновилось."""
    with _UPDATE_LOCK:
        try:
            return _engine_check(reason)
        except Exception as e:
            log('engine_check failed:', e, traceback.format_exc())
            missing = [k for k in COMPONENTS if not comp_present(k)]
            if missing:
                text = str(e)
                if re.search(r'CERTIFICATE|SSL', text, re.I):
                    msg = 'Не удалось установить защищённое соединение с сервером загрузки.'
                elif re.search(r'getaddrinfo|resolve|timed out|unreachable|refused|urlopen error', text, re.I):
                    msg = 'Нет связи с сервером загрузки. Проверьте интернет и нажмите «Повторить».'
                elif re.search(r'Permission|Access is denied|WinError 5|WinError 32', text, re.I):
                    msg = 'Не удалось сохранить файлы программы — возможно, их блокирует антивирус.'
                else:
                    msg = 'Не удалось загрузить компоненты. Нажмите «Повторить».'
                eng_set(state='error', error=msg, detail=f'{type(e).__name__}: {text}'[:300])
                ENG_READY.clear()
            else:
                eng_set(state='ready', mode=None)
                ENG_READY.set()
            return False


def _engine_check(reason):
    VERS.update(_read_json(VERSIONS_FILE, {}))
    now = time.time()
    missing = [k for k in COMPONENTS if not comp_present(k)]
    first_run = len(missing) == len(COMPONENTS)
    if missing:
        ENG_READY.clear()
    if missing or reason != 'periodic':
        eng_set(state='checking', error='')

    to_check = []
    for k in COMPONENTS:
        if k in missing:
            continue
        if reason == 'repair' and k in ('ytdlp', 'deno'):
            to_check.append(k)
        elif k == 'ytdlp' and reason in ('launch', 'retry'):
            to_check.append(k)
        elif now - (VERS.get(k) or {}).get('checked', 0) >= COMPONENTS[k]['every']:
            to_check.append(k)

    keys = missing + to_check
    tags = dict(zip(keys, run_parallel(
        [lambda k=k: latest_tag(COMPONENTS[k]['repo'], COMPONENTS[k]['asset']) for k in keys], timeout=12)))

    plan = list(missing)
    for k in to_check:
        if tags.get(k):
            VERS[k]['checked'] = now
            if tags[k] != VERS[k].get('version'):
                plan.append(k)
    _write_json(VERSIONS_FILE, VERS)
    log('engine check', reason, 'missing:', missing, 'tags:', tags, 'plan:', plan)

    if not plan:
        eng_set(state='ready', mode=None, version=(VERS.get('ytdlp') or {}).get('version', ''))
        ENG_READY.set()
        return False

    urls = {}
    for k in plan:
        c = COMPONENTS[k]
        tag = tags.get(k)
        urls[k] = (f'https://github.com/{c["repo"]}/releases/download/{urllib.parse.quote(tag)}/{c["asset"]}'
                   if tag else f'https://github.com/{c["repo"]}/releases/latest/download/{c["asset"]}')
    sizes = dict(zip(plan, run_parallel([lambda u=urls[k]: remote_size(u) for k in plan], timeout=10)))
    for k in plan:
        sizes[k] = sizes.get(k) or COMPONENTS[k]['size']

    if first_run:
        title, text = 'Подготовка к первому запуску', 'Загружаем компоненты программы. Это нужно сделать один раз.'
    elif reason == 'repair':
        title, text = 'Обновляем загрузчик', 'Скачать не получилось — пробуем исправить обновлением. Подождите немного.'
    elif missing:
        title, text = 'Восстанавливаем программу', 'Не хватает некоторых файлов — загружаем их заново.'
    else:
        title, text = 'Обновляем загрузчик', 'Вышла новая версия. Подождите немного — это ненадолго.'
    total = sum(sizes.values())
    eng_set(state='updating', mode='first' if first_run else 'update', title=title, text=text,
            done=0, total=total, speed=0, eta=None)

    tmpdir = ENGINE / '.download'
    tmpdir.mkdir(exist_ok=True)
    done_base = 0
    t0 = time.time()
    samples = []  # (время, байты) для скорости
    files = {}
    for k in plan:
        dest = tmpdir / COMPONENTS[k]['asset']
        req = urllib.request.Request(urls[k], headers={'User-Agent': UA})
        got = 0
        for attempt in range(3):
            try:
                got = 0
                with urllib.request.urlopen(req, timeout=30) as r, open(dest, 'wb') as f:
                    real = r.headers.get('Content-Length')
                    if real and int(real) != sizes[k]:
                        total += int(real) - sizes[k]
                        sizes[k] = int(real)
                    while True:
                        chunk = r.read(256 * 1024)
                        if not chunk:
                            break
                        f.write(chunk)
                        got += len(chunk)
                        now2 = time.time()
                        samples.append((now2, done_base + got))
                        while samples and now2 - samples[0][0] > 4:
                            samples.pop(0)
                        speed = 0
                        if len(samples) > 1 and samples[-1][0] > samples[0][0]:
                            speed = (samples[-1][1] - samples[0][1]) / (samples[-1][0] - samples[0][0])
                        done = done_base + got
                        eng_set(done=done, total=max(total, done), speed=speed,
                                eta=(total - done) / speed if speed > 0 else None)
                break
            except Exception as e:
                log('download', k, 'attempt', attempt + 1, 'failed:', e)
                if attempt == 2:
                    raise
                time.sleep(2)
        files[k] = dest
        done_base += got
    log('engine downloads done in', round(time.time() - t0, 1), 's')

    # подмена файлов — только когда загрузчиком никто не пользуется
    eng_set(text='Устанавливаем…', eta=0)
    if not RW.acquire_write(timeout=300):
        raise RuntimeError('компоненты заняты')
    try:
        for k in plan:
            _install(k, files[k], tags.get(k))
        _write_json(VERSIONS_FILE, VERS)
    finally:
        RW.release_write()
    shutil.rmtree(tmpdir, ignore_errors=True)
    eng_set(state='ready', mode=None, version=(VERS.get('ytdlp') or {}).get('version', ''))
    ENG_READY.set()
    return True


def periodic_checker():
    while True:
        time.sleep(1800)
        last = (VERS.get('ytdlp') or {}).get('checked', 0)
        if time.time() - last >= COMPONENTS['ytdlp']['every'] and not RW.busy() and not _busy_jobs():
            engine_check('periodic')


# =====================================================================
#  yt-dlp как библиотека (быстро: не запускаем программу каждый раз)
# =====================================================================

_YT = [None]
_YT_LOCK = threading.Lock()


def _unload_ytdlp():
    with _YT_LOCK:
        for name in list(sys.modules):
            if name.split('.')[0] in ('yt_dlp', 'yt_dlp_ejs'):
                del sys.modules[name]
        sys.path[:] = [p for p in sys.path if not (p.endswith('.pyz') and Path(p).parent == ENGINE)]
        importlib.invalidate_caches()
        _YT[0] = None


def yt():
    with _YT_LOCK:
        if _YT[0] is None:
            p = str(comp_path('ytdlp'))
            if p not in sys.path:
                sys.path.insert(0, p)
            mod = importlib.import_module('yt_dlp')
            importlib.import_module('yt_dlp.utils')
            _YT[0] = mod
            log('yt-dlp loaded', mod.version.__version__)
        return _YT[0]


class Cancelled(Exception):
    pass


class YLog:
    def __init__(self):
        self.errors = []

    def debug(self, msg):
        pass

    def info(self, msg):
        pass

    def warning(self, msg):
        log('yt-dlp WARN', msg)

    def error(self, msg):
        self.errors.append(msg)
        log('yt-dlp ERR', msg)


def base_args():
    a = ['--ignore-config', '--color', 'never', '--socket-timeout', '20',
         '--cache-dir', str(CACHE), '--ffmpeg-location', str(ENGINE),
         '--js-runtimes', f'deno:{ENGINE / ("deno" + EXE)}',
         '--no-mtime', '--concurrent-fragments', '4', '--retries', '5', '--fragment-retries', '10']
    ck = SETTINGS.get('cookies')
    if ck == 'file':
        if SETTINGS.get('cookies_file') and os.path.exists(SETTINGS['cookies_file']):
            a += ['--cookies', SETTINGS['cookies_file']]
    elif ck in ('firefox', 'chrome', 'edge', 'safari', 'brave'):
        a += ['--cookies-from-browser', ck]
    return a


def make_ydl(args=(), logger=None, **params):
    Y = yt()
    opts = Y.parse_options(base_args() + list(args)).ydl_opts
    opts.update({'quiet': True, 'noprogress': True, 'ignoreerrors': False, 'logger': logger or YLog()})
    opts.update(params)
    return Y.YoutubeDL(opts)


# =====================================================================
#  Ошибки — понятными словами
# =====================================================================

ERR_RULES = [
    ('ratelimit', r'not a bot|HTTP Error 429|Too Many Requests|rate.?limit|been blocked'),
    ('private', r'Private video|private playlist|playlist does not exist|This playlist is private'),
    ('age', r'confirm your age|age.restricted|inappropriate for some users'),
    ('members', r'members.only|Join this channel|channel.s members'),
    ('premium', r'Premium members|requires a Premium|YouTube Premium|music premium'),
    ('live', r'is live|live event will begin|Premieres in|This live event|is_live|is_upcoming'),
    ('cookies', r'cookies database|could not find .* cookies|Failed to decrypt|cookies from browser'),
    ('unsupported', r'Unsupported URL|No video formats found|no suitable InfoExtractor|Unable to extract'),
    ('unavailable', r'Video unavailable|has been removed|no longer available|terminated|not available in your country|'
                    r'This video is not available|HTTP Error 404|HTTP Error 410|does not exist'),
    ('network', r'getaddrinfo|Failed to resolve|Name or service not known|Network is unreachable|timed out|'
                r'Connection refused|Temporary failure|No address associated|ConnectionReset|Unable to connect|'
                r'Remote end closed|urlopen error|Connection aborted|SSLError|EOF occurred'),
    ('format', r'Requested format is not available'),
    ('expired', r'HTTP Error 403'),
    ('login', r'Sign in|login required|--cookies|account'),
]
ERR_TEXT = {
    'ratelimit': 'YouTube временно ограничил загрузки. Подождите несколько минут и попробуйте снова.',
    'private': 'Это закрытое видео или плейлист.',
    'age': 'Видео 18+. Нужен вход в YouTube — его можно включить в настройках.',
    'members': 'Это видео только для спонсоров канала.',
    'premium': 'Доступно только с YouTube Premium. Включите вход в YouTube в настройках.',
    'live': 'Идёт прямой эфир. Скачать запись можно будет после окончания.',
    'cookies': 'Не получилось взять вход из браузера. Закройте браузер и попробуйте снова.',
    'unsupported': 'По этой ссылке не нашлось видео или музыки.',
    'unavailable': 'Видео недоступно: удалено или скрыто.',
    'network': 'Нет связи с сайтом. Проверьте интернет.',
    'format': 'Такое качество недоступно.',
    'expired': 'Сайт не дал скачать файл. Попробуйте ещё раз.',
    'login': 'Сайт просит войти в аккаунт.',
    'disk': 'Не удалось сохранить файл. Проверьте папку и свободное место.',
    'unknown': 'Не удалось скачать.',
}


def err_kind(text):
    if not text:
        return 'unknown'
    if re.search(r'No space left|Permission denied|Access is denied|Errno 28|Errno 13', text):
        return 'disk'
    for kind, rx in ERR_RULES:
        if re.search(rx, text, re.I):
            return kind
    return 'unknown'


def err_view(exc_text):
    kind = err_kind(exc_text)
    view = {'kind': kind, 'text': ERR_TEXT[kind]}
    if kind == 'unknown' and exc_text:
        detail = re.sub(r'^ERROR:\s*', '', exc_text.strip().splitlines()[-1])
        detail = re.sub(r'\x1b\[[0-9;]*m', '', detail)
        view['detail'] = detail[:220]
    return view


# =====================================================================
#  Распознавание ссылки (мгновенно, без обращения к сайту)
# =====================================================================

AUDIO_SITES = ('soundcloud.com', 'bandcamp.com', 'mixcloud.com', 'audiomack.com', 'deezer.com')


def resolve_link(text):
    t = (text or '').strip().split()
    t = t[0] if t else ''
    t = t.strip('"\'<>«»')
    if not t:
        return None
    if not re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*://', t):
        if re.match(r'^[\w-]+(\.[\w-]+)+(/|$|\?)', t):
            t = 'https://' + t
        else:
            return None
    try:
        u = urllib.parse.urlsplit(t)
    except ValueError:
        return None
    if u.scheme not in ('http', 'https') or not u.hostname or '.' not in u.hostname:
        return None
    return t


def classify(url):
    u = urllib.parse.urlsplit(url)
    host = (u.hostname or '').lower()
    host = re.sub(r'^(www|m)\.', '', host)
    q = urllib.parse.parse_qs(u.query)
    path = u.path or '/'
    r = {'host': host, 'youtube': False, 'music': False, 'audio_site': False, 'kind': 'other',
         'video_id': None, 'list': None}
    if host == 'music.youtube.com':
        r['youtube'] = r['music'] = True
    elif host in ('youtube.com', 'youtu.be', 'youtube-nocookie.com'):
        r['youtube'] = True
    if any(host == s or host.endswith('.' + s) for s in AUDIO_SITES):
        r['audio_site'] = True
    if not r['youtube']:
        if r['audio_site']:
            # SoundCloud sets / Bandcamp albums — это альбомы
            if re.search(r'/sets/|/album/|/playlist', path):
                r['kind'] = 'album'
            else:
                r['kind'] = 'track'
        return r

    v = (q.get('v') or [None])[0]
    if not v and host == 'youtu.be':
        m = re.match(r'^/([\w-]{6,})', path)
        v = m.group(1) if m else None
    if not v:
        m = re.match(r'^/(shorts|live|embed|v)/([\w-]{6,})', path)
        v = m.group(2) if m else None
    lst = (q.get('list') or [None])[0]
    if lst and lst.startswith('RD'):   # «Миксы» — бесконечные подборки, качаем только само видео
        lst = None
    r['video_id'] = v
    r['list'] = lst
    if v and lst:
        r['kind'] = 'video_in_playlist'
    elif v:
        r['kind'] = 'track' if r['music'] else 'video'
    elif lst or path.startswith('/browse/'):
        r['kind'] = 'album' if r['music'] else 'playlist'
    elif re.match(r'^/(@|channel/|c/|user/)', path):
        r['kind'] = 'channel'
    return r


def video_url(vid, music=False):
    return f'https://{"music" if music else "www"}.youtube.com/watch?v={vid}'


def playlist_url(lst, music=False):
    return f'https://{"music" if music else "www"}.youtube.com/playlist?list={lst}'


# =====================================================================
#  Сведения о видео: кэш, качества, размеры
# =====================================================================

_INFO = {}            # url -> (время, сырые сведения)
_INFLIGHT = {}        # url -> Event (кто-то уже получает эти сведения)
_INFO_LOCK = threading.Lock()


def _info_key(info):
    ie = (info.get('extractor_key') or info.get('ie_key') or info.get('extractor') or '').lower()
    return f'{ie}:{info.get("id")}' if info.get('id') else None


def get_raw(url, refresh=False):
    """Сырые сведения о видео (без выбора формата). Один запрос на ссылку, даже если просят сразу несколько."""
    while True:
        with _INFO_LOCK:
            hit = _INFO.get(url)
            if hit and not refresh and time.time() - hit[0] < INFO_TTL_SEC:
                return hit[1]
            ev = _INFLIGHT.get(url)
            if ev is None:
                ev = threading.Event()
                _INFLIGHT[url] = ev
                mine = True
            else:
                mine = False
        if not mine:
            ev.wait(180)
            refresh = False
            with _INFO_LOCK:
                if url in _INFO:
                    return _INFO[url][1]
            continue   # у другого не получилось — попробуем сами
        try:
            raw = _extract_single(url)
            with _INFO_LOCK:
                _INFO[url] = (time.time(), raw)
                for k in list(_INFO)[:-300]:
                    _INFO.pop(k, None)
            return raw
        finally:
            with _INFO_LOCK:
                _INFLIGHT.pop(url, None)
            ev.set()


def _extract_single(url):
    lg = YLog()
    ydl = make_ydl(['--no-playlist', '--flat-playlist'], logger=lg)
    info = ydl.extract_info(url, download=False, process=False)
    for _ in range(3):
        t = info.get('_type')
        if t in ('url', 'url_transparent'):
            info = ydl.extract_info(info['url'], download=False, process=False, ie_key=info.get('ie_key'))
            continue
        break
    if info.get('_type') == 'playlist':
        raise PlaylistResult(info)
    return info


class PlaylistResult(Exception):
    def __init__(self, info):
        super().__init__('playlist')
        self.info = info


def _res(f):
    w, h = f.get('width'), f.get('height')
    if w and h:
        return min(w, h)
    return h


def _fsize(f, dur):
    s = f.get('filesize')
    if s:
        return int(s), True
    s = f.get('filesize_approx')
    if s:
        return int(s), False
    tbr = f.get('tbr') or ((f.get('vbr') or 0) + (f.get('abr') or 0)) or None
    if tbr and dur:
        return int(tbr * 1000 / 8 * dur), False
    return None, False


def _is_h264(f):
    return (f.get('vcodec') or '').startswith(('avc1', 'h264', 'avc'))


def qlabel(r):
    if r >= 2100:
        return '4K'
    if r >= 1400:
        return '2K'
    return f'{r}p'


MP3_BPS = 192_000   # MP3 192 кбит/с: качество выше, чем у звука на YouTube, и предсказуемый размер
AUDIO_EXTS = ('mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'weba')


def describe_video(info, compat):
    """Качества с размерами для выбора в интерфейсе."""
    dur = info.get('duration')
    fmts = info.get('formats') or []
    video = [f for f in fmts
             if f.get('vcodec') != 'none' and _res(f) and f.get('ext') != 'mhtml'
             and 'storyboard' not in (f.get('format_note') or '').lower()]
    audio = [f for f in fmts if f.get('vcodec') == 'none' and f.get('acodec') not in (None, 'none')]
    best_audio = None
    if audio:
        best_audio = max(audio, key=lambda f: (1 if (f.get('acodec') or '').startswith('mp4a') else 0,
                                               f.get('abr') or f.get('tbr') or 0))
    if compat:
        c = [f for f in video if _is_h264(f) and _res(f) <= 1080]
        video = c or [f for f in video if _res(f) <= 1080] or video

    by_res = {}
    for f in video:
        by_res.setdefault(_res(f), []).append(f)
    out = []
    a_size, a_exact = _fsize(best_audio, dur) if best_audio else (None, False)
    for r in sorted(by_res, reverse=True):
        f = max(by_res[r], key=lambda f: (f.get('fps') or 0, 1 if _is_h264(f) else 0, f.get('tbr') or 0))
        vs, exact = _fsize(f, dur)
        total, both_exact = vs, exact
        has_audio = f.get('acodec') not in (None, 'none')
        if vs is not None and not has_audio and best_audio:
            total = vs + (a_size or 0)
            both_exact = exact and a_exact
        out.append({'q': r, 'label': qlabel(r), 'size': total, 'exact': bool(both_exact), 'vsize': vs})
    if fmts:
        only_audio = all(f.get('vcodec') == 'none' for f in fmts)
    else:
        only_audio = info.get('vcodec') == 'none' or (info.get('ext') or '') in AUDIO_EXTS
    return {
        'qualities': out,
        'audio_size': int(dur * MP3_BPS / 8) if dur else None,
        'only_audio': only_audio,
    }


def _abs(url, base):
    if url and base and not re.match(r'^[a-z]+://', url):
        return urllib.parse.urljoin(base, url)
    return url


def _thumb(info, prefer_w=480):
    return _abs(_thumb0(info, prefer_w), info.get('webpage_url') or info.get('original_url'))


def _thumb0(info, prefer_w=480):
    th = [t for t in (info.get('thumbnails') or []) if t.get('url')]
    if th:
        sized = [t for t in th if t.get('width')]
        if sized:
            bigger = [t for t in sized if t['width'] >= 240]
            pick = min(bigger, key=lambda t: abs(t['width'] - prefer_w)) if bigger else max(sized, key=lambda t: t['width'])
            return pick['url']
        return th[-1]['url']
    return info.get('thumbnail')


def _is_music(info, hint):
    if hint:
        return True
    ch = info.get('channel') or info.get('uploader') or ''
    return bool(info.get('track') and (info.get('artists') or info.get('artist'))) and ch.endswith(' - Topic')


def _artist(info):
    for k in ('artists', 'creators'):
        v = info.get(k)
        if v:
            return v[0]
    for k in ('artist', 'creator'):
        if info.get(k):
            return str(info[k]).split(',')[0].strip()
    ch = info.get('channel') or info.get('uploader') or ''
    return re.sub(r'\s*-\s*Topic$', '', ch) or None


def video_view(info, music_hint):
    music = _is_music(info, music_hint)
    d = describe_video(info, SETTINGS['compat'])
    vid = info.get('id')
    thumb = _thumb(info)
    if (info.get('extractor_key') or '').lower() == 'youtube' and vid:
        thumb = f'https://i.ytimg.com/vi/{vid}/mqdefault.jpg'
    return {
        'id': vid,
        'key': _info_key(info),
        'url': info.get('webpage_url') or info.get('original_url'),
        'title': info.get('track') if music and info.get('track') else info.get('title'),
        'channel': (_artist(info) if music else None) or info.get('channel') or info.get('uploader'),
        'duration': info.get('duration'),
        'thumb': thumb,
        'live': info.get('live_status') if info.get('live_status') in ('is_live', 'is_upcoming', 'post_live') else None,
        'music': music,
        'suggest': 'audio' if music else 'video',
        **d,
    }


def entry_view(e, i, music):
    vid = e.get('id')
    ie = (e.get('ie_key') or e.get('extractor_key') or '').lower()
    thumb = None
    if ie == 'youtube' and vid:
        thumb = f'https://i.ytimg.com/vi/{vid}/mqdefault.jpg'
    else:
        thumb = _thumb(e, 240)
    title = e.get('title') or vid or '—'
    off = title in ('[Private video]', '[Deleted video]', '[Unavailable video]') or \
        e.get('availability') in ('private', 'subscriber_only')
    key = f'{ie}:{vid}' if vid else None
    url = e.get('url') or e.get('webpage_url')
    if ie == 'youtube' and vid:
        url = video_url(vid, music)
    ch = e.get('channel') or e.get('uploader') or ''
    if music:
        ch = re.sub(r'\s*-\s*Topic$', '', ch)
    return {
        'i': i, 'id': vid, 'key': key, 'url': url, 'title': title, 'channel': ch or None,
        'duration': e.get('duration'), 'thumb': thumb, 'off': bool(off),
        'dv': bool(key and key in ARCHIVE['video']), 'da': bool(key and key in ARCHIVE['audio']),
    }


# =====================================================================
#  Анализ ссылки
# =====================================================================

ANALYSES = {}
_A_LOCK = threading.Lock()


def _a_set(a, **kw):
    with _A_LOCK:
        a.update(kw)


def api_analyze(text):
    url = resolve_link(text)
    if not url:
        return {'kind': 'invalid'}
    c = classify(url)
    a = {
        'id': uuid.uuid4().hex[:10], 'url': url, 'kind': c['kind'], 'host': c['host'],
        'youtube': c['youtube'], 'music': c['music'] or c['audio_site'], 'started': time.time(),
        'preview': {'title': None, 'channel': None, 'thumb': None},
        'video': None, 'video_status': None, 'video_error': None,
        'playlist': None, 'playlist_status': None, 'playlist_error': None,
        'video_url': None, 'playlist_url': None,
    }
    if c['kind'] == 'channel':
        a['video_status'] = 'error'
        a['video_error'] = {'kind': 'channel',
                            'text': 'Это ссылка на канал. Откройте нужное видео или плейлист и скопируйте ссылку на него.'}
    else:
        if c['video_id']:
            a['video_url'] = video_url(c['video_id'], c['music'])
            a['preview']['thumb'] = f'https://i.ytimg.com/vi/{c["video_id"]}/mqdefault.jpg'
        if c['list']:
            a['playlist_url'] = playlist_url(c['list'], c['music'])
        elif c['kind'] in ('playlist', 'album'):
            a['playlist_url'] = url
        if c['kind'] in ('video', 'track', 'video_in_playlist', 'other') and c['kind'] != 'album':
            a['video_status'] = 'loading'
            a['video_url'] = a['video_url'] or url
        if a['playlist_url']:
            a['playlist_status'] = 'loading'

    with _A_LOCK:
        ANALYSES[a['id']] = a
        for k in list(ANALYSES)[:-30]:
            ANALYSES.pop(k, None)

    if a['video_status'] == 'loading':
        threading.Thread(target=_load_video, args=(a,), daemon=True).start()
    if a['playlist_status'] == 'loading':
        threading.Thread(target=_load_playlist, args=(a,), daemon=True).start()
    if c['youtube'] and c['kind'] != 'channel':
        threading.Thread(target=_load_oembed, args=(a, a['video_url'] or a['playlist_url']), daemon=True).start()
    return analysis_view(a)


def _load_oembed(a, url):
    try:
        j = http_json('https://www.youtube.com/oembed?format=json&url=' + urllib.parse.quote(url, safe=''), timeout=5)
        with _A_LOCK:
            p = a['preview']
            p['title'] = p['title'] or j.get('title')
            p['channel'] = p['channel'] or re.sub(r'\s*-\s*Topic$', '', j.get('author_name') or '') or None
            p['thumb'] = p['thumb'] or j.get('thumbnail_url')
    except Exception as e:
        log('oembed failed:', e)


def _load_video(a):
    url = a['video_url']
    try:
        ENG_READY.wait()
        with RW.reading():
            try:
                raw = get_raw(url)
            except PlaylistResult as pr:
                # страница с несколькими видео — показываем как плейлист
                _a_set(a, video_status=None)
                _fill_playlist(a, pr.info, process=True)
                return
            view = video_view(raw, a['music'])
        if a['kind'] == 'other':
            _a_set(a, kind='track' if view['only_audio'] else 'video')
        if view['only_audio'] and a['kind'] == 'video':
            _a_set(a, kind='track')
        _a_set(a, video=view, video_status='ready')
    except Exception as e:
        txt = str(e)
        log('analyze video failed:', url, txt)
        _a_set(a, video_status='error', video_error=err_view(txt))


def _load_playlist(a):
    url = a['playlist_url']
    try:
        ENG_READY.wait()
        with RW.reading():
            ydl = make_ydl(['--yes-playlist', '--flat-playlist'])
            info = ydl.extract_info(url, download=False, process=False)
            _fill_playlist(a, info, process=True, ydl=ydl)
    except Exception as e:
        txt = str(e)
        log('analyze playlist failed:', url, txt)
        _a_set(a, playlist_status='error', playlist_error=err_view(txt))


def _fill_playlist(a, info, process=True, ydl=None):
    # Полные сведения о роликах (бывает на обычных сайтах) сохраним до обработки —
    # чтобы потом скачать их без повторного запроса.
    raw_entries = None
    if isinstance(info.get('entries'), list):
        raw_entries = [copy.deepcopy(e) if isinstance(e, dict) else None for e in info['entries']]
    if process:
        ydl = ydl or make_ydl(['--yes-playlist', '--flat-playlist'])
        info = ydl.process_ie_result(info, download=False)
    entries = [e for e in (info.get('entries') or []) if e]
    if raw_entries and len(raw_entries) == len(entries):
        for i, (e, raw) in enumerate(zip(entries, raw_entries)):
            if raw and raw.get('_type') not in ('url', 'url_transparent', 'playlist') and (raw.get('formats') or raw.get('url')):
                for k in ('webpage_url', 'original_url', 'extractor', 'extractor_key'):
                    raw.setdefault(k, info.get(k))
                key = f'entry://{a["id"]}/{i}'
                with _INFO_LOCK:
                    _INFO[key] = (time.time(), raw)
                e['url'] = key
    music = a['music'] or a['kind'] == 'album'
    if not music and entries and all(_is_audio_entry(e) for e in entries):
        music = True
    items = [entry_view(e, i, music) for i, e in enumerate(entries)]
    title = info.get('title') or 'Плейлист'
    title = re.sub(r'^Album - ', '', title)
    pl = {
        'title': title,
        'channel': re.sub(r'\s*-\s*Topic$', '', info.get('channel') or info.get('uploader') or '') or None,
        'count': len(items),
        'duration': sum(e['duration'] or 0 for e in items) or None,
        'entries': items,
        'music': music,
    }
    kind = a['kind']
    if kind == 'other':
        kind = 'album' if music else 'playlist'
    elif kind == 'track' and len(items) > 1:
        kind = 'album'
    _a_set(a, playlist=pl, playlist_status='ready', kind=kind, playlist_url=a['playlist_url'] or a['url'])


def _is_audio_entry(e):
    return (e.get('vcodec') == 'none') or (e.get('ie_key') in ('Soundcloud', 'Bandcamp'))


def api_details(body):
    """Подробности (качества и размеры) для отдельных видео плейлиста — по одному, по очереди."""
    a = ANALYSES.get(body.get('aid'))
    if not a or not a.get('playlist'):
        return {'ok': False}
    idx = [int(i) for i in body.get('items') or []][:60]

    def run():
        ENG_READY.wait()
        for i in idx:
            with _A_LOCK:
                if a['id'] not in ANALYSES:
                    return
                e = a['playlist']['entries'][i]
                if e.get('qs') is not None or e.get('off') or e.get('_loading'):
                    continue
                e['_loading'] = True
            try:
                with RW.reading():
                    raw = get_raw(e['url'])
                d = describe_video(raw, SETTINGS['compat'])
                _a_set(e, qs=d['qualities'], asz=d['audio_size'], _loading=False)
            except Exception as ex:
                log('details failed:', e.get('url'), ex)
                _a_set(e, qs=[], _loading=False)
    threading.Thread(target=run, daemon=True).start()
    return {'ok': True}


def _clean(obj):
    if isinstance(obj, dict):
        return {k: _clean(v) for k, v in obj.items() if not k.startswith('_')}
    if isinstance(obj, list):
        return [_clean(v) for v in obj]
    return obj


def analysis_view(a):
    with _A_LOCK:
        v = _clean(a)
    v['elapsed'] = round(time.time() - a['started'], 1)
    return v


# =====================================================================
#  Загрузки
# =====================================================================

JOBS = []
_J_LOCK = threading.RLock()
_WORK = threading.Event()

PP_TEXT = {
    'Merger': 'Склеиваем видео и звук',
    'ExtractAudio': 'Делаем MP3',
    'EmbedThumbnail': 'Добавляем обложку',
    'ThumbnailsConvertor': 'Готовим обложку',
    'Metadata': 'Записываем название',
    'FFmpegMetadata': 'Записываем название',
    'VideoConvertor': 'Перекодируем видео',
    'VideoRemuxer': 'Упаковываем видео',
    'FixupM3u8': 'Проверяем файл',
    'FixupM4a': 'Проверяем файл',
    'FixupStretched': 'Проверяем файл',
    'FixupDuplicateMoov': 'Проверяем файл',
    'FixupTimestamp': 'Проверяем файл',
}


def _busy_jobs():
    with _J_LOCK:
        return any(it['state'] in ('queued', 'active', 'post', 'waiting', 'prepare')
                   for j in JOBS for it in j['items'])


def _safe_name(s, limit=110):
    Y = yt()
    s = Y.utils.sanitize_filename(s or 'video', restricted=False).strip()
    s = re.sub(r'\s+', ' ', s)
    if len(s) > limit:
        s = s[:limit].rstrip(' .-_')
    s = s.rstrip('. ')
    return s or 'video'


def api_download(body):
    a = ANALYSES.get(body.get('aid'))
    if not a:
        return {'ok': False, 'error': 'Ссылка устарела — вставьте её ещё раз.'}
    folder = (body.get('folder') or SETTINGS['folder']).strip()
    src = body.get('source')
    specs = body.get('items') or []
    if not specs:
        return {'ok': False, 'error': 'Ничего не выбрано.'}
    with _A_LOCK:
        if src == 'playlist' and a.get('playlist'):
            pl = a['playlist']
            n = len(pl['entries'])
            width = 3 if n >= 100 else 2
            items = []
            for s in specs:
                e = pl['entries'][int(s['i'])]
                items.append(_new_item(e['url'], e['title'], e['thumb'], s.get('mode', 'video'), s.get('q', 'best'),
                                       music=pl['music'], key=e.get('key'),
                                       prefix=f'{e["i"] + 1:0{width}d} - '))
            job = _new_job(pl['title'], items[0]['thumb'] if items else None, folder,
                           playlist=_safe_name(pl['title'], 80), music=pl['music'])
        else:
            v = a.get('video') or {}
            p = a.get('preview') or {}
            s = specs[0]
            title = v.get('title') or p.get('title') or a['url']
            thumb = v.get('thumb') or p.get('thumb')
            music = bool(v.get('music') if v else a['music'])
            it = _new_item(v.get('url') or a['video_url'] or a['url'], title, thumb, s.get('mode', 'video'),
                           s.get('q', 'best'), music=music, key=v.get('key'), raw_url=a['video_url'])
            job = _new_job(title, thumb, folder, playlist=None, music=music)
            items = [it]
        job['items'] = items
    with _J_LOCK:
        JOBS.insert(0, job)
    _WORK.set()
    return {'ok': True, 'job': job['id']}


def _new_job(title, thumb, folder, playlist, music):
    return {'id': uuid.uuid4().hex[:10], 'title': title, 'thumb': thumb, 'folder': folder,
            'playlist': playlist, 'music': music, 'created': time.time(), 'items': []}


def _new_item(url, title, thumb, mode, q, music=False, key=None, prefix='', raw_url=None):
    if mode not in ('video', 'audio', 'noaudio'):
        mode = 'video'
    if q != 'best':
        try:
            q = int(q)
        except (TypeError, ValueError):
            q = 'best'
    return {'id': uuid.uuid4().hex[:8], 'url': url, 'raw_url': raw_url or url, 'title': title, 'thumb': thumb,
            'mode': mode, 'q': q, 'music': music, 'key': key, 'prefix': prefix,
            'state': 'queued', 'stage': None, 'note': None, 'done': 0, 'total': None, 'speed': None, 'eta': None,
            'pct': 0, 'file': None, 'error': None, 'stage_started': None, 'wait_until': None, 'wait_total': None,
            'size': None, 'post_pct': None, 'post_eta': None, '_cancel': False}


def _format_args(it, compat):
    mode, q = it['mode'], it['q']
    if mode == 'audio':
        a = ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '192K',
             '--embed-thumbnail', '--embed-metadata']
        if it['music']:
            a += ['--convert-thumbnails', 'jpg',
                  '--ppa', 'ThumbnailsConvertor+FFmpeg_o:-c:v mjpeg -vf crop=ih:ih']
        return a
    if compat:
        cap = 1080 if q == 'best' else min(int(q), 1080)
        sort = f'vcodec:h264,res:{cap},fps,acodec:aac'
    elif q == 'best':
        sort = 'res,fps,vcodec:h264,acodec:aac'
    else:
        sort = f'res:{q},fps,vcodec:h264,acodec:aac'
    if mode == 'noaudio':
        return ['-f', 'bv*/b', '-S', sort]
    return ['-f', 'bv*+ba/b', '-S', sort, '--merge-output-format', 'mp4', '--embed-metadata']


def _target(job, it, raw):
    base = Path(job['folder']).expanduser()
    if SETTINGS['sort_by_type']:
        base = base / ('Аудио' if it['mode'] == 'audio' else 'Видео')
    if job['playlist']:
        base = base / job['playlist']
    if it['mode'] == 'audio' and it['music'] and raw.get('track'):
        artist = _artist(raw)
        name = f'{artist} - {raw["track"]}' if artist else raw['track']
    else:
        name = raw.get('title') or it['title']
    name = it['prefix'] + _safe_name(name)
    if it['mode'] != 'audio' and it['q'] != 'best':
        name += f' [{qlabel(it["q"])}]'
    if it['mode'] == 'noaudio':
        name += ' (без звука)'
    return base, name


def _expected(pre, dur):
    reqs = pre.get('requested_formats') or [pre]
    out = []
    for f in reqs:
        s, _ = _fsize(f, dur)
        out.append((f.get('format_id') or '?', s))
    return out


def worker():
    while True:
        _WORK.wait()
        nxt = None
        with _J_LOCK:
            for job in reversed(JOBS):              # самые старые — первыми
                for it in job['items']:
                    if it['state'] == 'queued':
                        nxt = (job, it)
                        break
                if nxt:
                    break
            if not nxt:
                _WORK.clear()
                continue
        try:
            run_item(*nxt)
        except Exception as e:
            log('worker crash:', e, traceback.format_exc())
            nxt[1].update(state='error', error=err_view(str(e)))


def _prefetch_next(current):
    """Пока качается текущий файл, заранее получим сведения о следующем — в плейлисте не будет пауз."""
    with _J_LOCK:
        nxt = None
        for job in reversed(JOBS):
            for it in job['items']:
                if it['state'] == 'queued' and it is not current:
                    nxt = it
                    break
            if nxt:
                break
    if not nxt:
        return

    def run():
        try:
            ENG_READY.wait()
            with RW.reading():
                get_raw(nxt['raw_url'])
        except Exception:
            pass   # ошибку покажет сама загрузка
    threading.Thread(target=run, daemon=True).start()


def run_item(job, it):
    it.update(state='prepare', stage='info', stage_started=time.time(), note=None, error=None)
    _prefetch_next(it)
    refetched = repaired = waited = net_retry = False
    while True:
        if it['_cancel']:
            it['state'] = 'cancelled'
            return
        try:
            ENG_READY.wait()
            with RW.reading():
                _download_once(job, it, refresh=refetched)
            return
        except Cancelled:
            it.update(state='cancelled', stage=None, speed=None, eta=None)
            _cleanup_partial(it)
            return
        except Exception as e:
            text = str(e)
            kind = err_kind(text)
            log('item failed', it['url'], kind, text)
            if kind == 'live':
                it.update(state='error', error=err_view(text))
                return
            if kind == 'expired' and not refetched:
                refetched = True
                continue
            if kind in ('unknown', 'format', 'ratelimit', 'login', 'expired', 'unsupported') and not repaired \
                    and time.time() - _LAST_REPAIR[0] > 1800:
                repaired = True
                _LAST_REPAIR[0] = time.time()
                it.update(state='prepare', stage='update', note='Обновляем загрузчик', stage_started=time.time())
                if engine_check('repair'):
                    with _INFO_LOCK:
                        _INFO.clear()
                    refetched = True
                    continue
            if kind == 'ratelimit' and not waited:
                waited = True
                it.update(state='waiting', stage=None, note=None, wait_until=time.time() + RATE_LIMIT_WAIT_SEC,
                          wait_total=RATE_LIMIT_WAIT_SEC, speed=None, eta=None)
                while time.time() < it['wait_until']:
                    if it['_cancel']:
                        it['state'] = 'cancelled'
                        return
                    time.sleep(0.5)
                refetched = True
                it.update(state='prepare', stage='info', stage_started=time.time(), note=None)
                continue
            if kind == 'network' and not net_retry:
                net_retry = True
                time.sleep(4)
                continue
            it.update(state='error', stage=None, speed=None, eta=None, error=err_view(text))
            _cleanup_partial(it)
            return


def _download_once(job, it, refresh=False):
    it.update(state='prepare', stage='info', stage_started=time.time(), note=None, pct=0, done=0)
    try:
        raw = get_raw(it['raw_url'], refresh=refresh)
    except PlaylistResult:
        raise RuntimeError('Unsupported URL: ожидалось одно видео')
    if raw.get('live_status') in ('is_live', 'is_upcoming'):
        raise RuntimeError('is_live')
    if it['_cancel']:
        raise Cancelled()

    folder, name = _target(job, it, raw)
    folder.mkdir(parents=True, exist_ok=True)
    it['_folder'], it['_name'] = folder, name
    dur = raw.get('duration')

    per, totals = {}, {}
    seen = {'dl': False}
    lg = YLog()

    def ph(d):
        if it['_cancel']:
            raise Cancelled()
        st = d.get('status')
        fid = (d.get('info_dict') or {}).get('format_id') or d.get('filename')
        if st == 'downloading':
            seen['dl'] = True
            per[fid] = d.get('downloaded_bytes') or 0
            cur_total = d.get('total_bytes') or d.get('total_bytes_estimate')
            if cur_total:
                totals[fid] = cur_total
            done = sum(per.values())
            total = sum(v for v in totals.values() if v) or None
            if total and done > total:
                total = done
            speed = d.get('speed')
            eta = (total - done) / speed if (total and speed) else d.get('eta')
            pct = None
            if total:
                # оценка размера по ходу уточняется — полоска не должна прыгать назад
                pct = min(99.5, max(it.get('pct') or 0, done / total * 100))
            it.update(state='active', stage='download', done=done, total=total, speed=speed, eta=eta, pct=pct, note=None)
        elif st == 'finished':
            got = d.get('total_bytes') or d.get('downloaded_bytes')
            if got:
                per[fid] = got
                totals[fid] = max(totals.get(fid) or 0, got)

    def pph(d):
        st, pp = d.get('status'), d.get('postprocessor')
        if st == 'started':
            if it['_cancel']:
                raise Cancelled()
            text = PP_TEXT.get(pp)
            if text:
                it.update(state='post', stage='post', note=text, stage_started=time.time(), speed=None, eta=None,
                          post_pct=None, post_eta=None)
                if pp == 'ExtractAudio':
                    length = dur or _probe_duration((d.get('info_dict') or {}).get('filepath'))
                    if length:
                        _watch_mp3(it, folder, name, length)
        elif st == 'finished' and pp == 'MoveFiles':
            fp = (d.get('info_dict') or {}).get('filepath')
            if fp:
                it['file'] = fp

    tmpl = name.replace('%', '%%') + '.%(ext)s'
    args = _format_args(it, SETTINGS['compat']) + ['-P', str(folder), '-o', tmpl, '--no-playlist']
    ydl = make_ydl(args, logger=lg, progress_hooks=[ph], postprocessor_hooks=[pph])

    pre = ydl.process_ie_result(copy.deepcopy(raw), download=False)
    exp = _expected(pre, dur)
    for fid, s in exp:
        totals[fid] = s
    total0 = sum(s for _, s in exp if s) or None
    it.update(total=total0, size=total0)
    if it['mode'] == 'audio' and dur:
        it['size'] = int(dur * MP3_BPS / 8)

    it.update(state='active', stage='download', stage_started=time.time())
    res = ydl.process_ie_result(copy.deepcopy(raw), download=True)
    if lg.errors and not it.get('file'):
        raise RuntimeError(lg.errors[-1])
    if it['_cancel']:
        raise Cancelled()

    fp = it.get('file')
    if not fp:
        rd = (res or {}).get('requested_downloads') or []
        fp = rd[0].get('filepath') if rd else None
    if not fp or not os.path.exists(fp):
        # уже было скачано раньше: найдём файл по имени
        cands = sorted(folder.glob(_glob_escape(name) + '.*'), key=lambda p: p.stat().st_mtime, reverse=True)
        cands = [c for c in cands if not re.search(r'\.(part|ytdl|temp|f\d+\.\w+)$', c.name)]
        fp = str(cands[0]) if cands else None
    if not fp:
        raise RuntimeError(lg.errors[-1] if lg.errors else 'Файл не найден после загрузки')

    if it['mode'] == 'noaudio':
        it.update(state='post', stage='post', note='Убираем звук', stage_started=time.time())
        fp = _strip_audio(fp)

    it['file'] = fp
    try:
        it['size'] = os.path.getsize(fp)
    except OSError:
        pass
    it.update(state='done' if seen['dl'] else 'exists', stage=None, pct=100, speed=None, eta=None, note=None)
    key = it.get('key') or _info_key(raw)
    if key:
        ARCHIVE['audio' if it['mode'] == 'audio' else 'video'].add(key)
        save_archive()


def _probe_duration(path):
    """Длительность файла через ffprobe (когда сайт её не сообщил)."""
    if not path or not os.path.exists(path):
        return None
    try:
        r = subprocess.run([str(ENGINE / ('ffprobe' + EXE)), '-v', 'error', '-show_entries', 'format=duration',
                            '-of', 'default=noprint_wrappers=1:nokey=1', path],
                           capture_output=True, text=True, timeout=20, **_no_window())
        return float(r.stdout.strip())
    except (ValueError, OSError, subprocess.SubprocessError):
        return None


def _watch_mp3(it, folder, name, dur):
    """FFmpeg не сообщает, сколько осталось. Следим за ростом MP3-файла: при 192 кбит/с
    его итоговый размер известен заранее — отсюда проценты и оставшееся время."""
    expected = dur * MP3_BPS / 8
    paths = [Path(folder) / (name + '.mp3'), Path(folder) / (name + '.temp.mp3')]
    started = time.time()

    def run():
        while it['state'] == 'post' and it.get('note') == PP_TEXT['ExtractAudio'] and not it['_cancel']:
            size = 0
            for p in paths:
                try:
                    size = max(size, p.stat().st_size)
                except OSError:
                    pass
            if size:
                pct = min(99.0, size / expected * 100)
                spent = time.time() - started
                eta = spent * (100 - pct) / pct if pct > 1 else None
                it.update(post_pct=pct, post_eta=eta)
            time.sleep(0.5)
    threading.Thread(target=run, daemon=True).start()


def _glob_escape(s):
    return re.sub(r'([\[\]*?])', r'[\1]', s)


def _strip_audio(fp):
    p = Path(fp)
    tmp = p.with_name(p.stem + '.noaudio' + p.suffix)
    cmd = [str(ENGINE / ('ffmpeg' + EXE)), '-y', '-v', 'error', '-i', str(p), '-map', '0:v', '-c', 'copy', str(tmp)]
    r = subprocess.run(cmd, capture_output=True, **_no_window())
    if r.returncode != 0 or not tmp.exists():
        log('strip audio failed:', r.stderr[-500:])
        try:
            tmp.unlink()
        except OSError:
            pass
        return fp
    os.replace(tmp, p)
    return str(p)


def _cleanup_partial(it):
    folder, name = it.get('_folder'), it.get('_name')
    if not folder or not name:
        return
    for f in Path(folder).glob(_glob_escape(name) + '*'):
        if re.search(r'\.(part|ytdl|temp)$|\.part-Frag\d+|\.f\d+\.\w+$|\.temp\.\w+$', f.name):
            try:
                f.unlink()
            except OSError:
                pass


def _no_window():
    if IS_WIN:
        return {'creationflags': 0x08000000}   # CREATE_NO_WINDOW
    return {}


def jobs_view():
    now = time.time()
    out = []
    with _J_LOCK:
        for j in JOBS:
            items = []
            for it in j['items']:
                v = _clean(it)
                if it['stage_started']:
                    v['stage_sec'] = int(now - it['stage_started'])
                if it['state'] == 'waiting' and it['wait_until']:
                    v['wait_left'] = max(0, int(it['wait_until'] - now))
                items.append(v)
            out.append({**_clean({k: v for k, v in j.items() if k != 'items'}), 'items': items})
    return out


def api_job_action(body, action):
    jid = body.get('job')
    with _J_LOCK:
        job = next((j for j in JOBS if j['id'] == jid), None)
        if action == 'clear':
            JOBS[:] = [j for j in JOBS if any(it['state'] in ('queued', 'active', 'post', 'waiting', 'prepare')
                                              for it in j['items'])]
            return {'ok': True}
        if not job:
            return {'ok': False}
        if action == 'cancel':
            for it in job['items']:
                if it['state'] in ('queued',):
                    it['state'] = 'cancelled'
                elif it['state'] in ('active', 'post', 'waiting', 'prepare'):
                    it['_cancel'] = True
        elif action == 'retry':
            for it in job['items']:
                if it['state'] in ('error', 'cancelled'):
                    it.update(state='queued', error=None, _cancel=False, pct=0, done=0, speed=None, eta=None)
            _WORK.set()
        elif action == 'remove':
            if not any(it['state'] in ('active', 'post', 'waiting', 'prepare') for it in job['items']):
                JOBS.remove(job)
    return {'ok': True}


# =====================================================================
#  Системные окна: выбор папки/файла, показать в папке
# =====================================================================

_TK_FOLDER = r'''
import sys, tkinter as tk
from tkinter import filedialog
r = tk.Tk(); r.withdraw(); r.attributes('-topmost', True)
p = filedialog.askdirectory(initialdir=sys.argv[1], title=sys.argv[2], mustexist=False)
open(sys.argv[3], 'w', encoding='utf-8').write(p or '')
'''
_TK_FILE = r'''
import sys, tkinter as tk
from tkinter import filedialog
r = tk.Tk(); r.withdraw(); r.attributes('-topmost', True)
p = filedialog.askopenfilename(initialdir=sys.argv[1], title=sys.argv[2], filetypes=[('cookies.txt', '*.txt'), ('*', '*')])
open(sys.argv[3], 'w', encoding='utf-8').write(p or '')
'''
_PS_FOLDER = r'''
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = $args[1]; $d.SelectedPath = $args[0]; $d.ShowNewFolderButton = $true
$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true
if ($d.ShowDialog($f) -eq 'OK') { [IO.File]::WriteAllText($args[2], $d.SelectedPath) }
'''


def _py_gui_exe():
    exe = sys.executable
    if IS_WIN and exe.lower().endswith('python.exe'):
        w = exe[:-10] + 'pythonw.exe'
        if os.path.exists(w):
            return w
    return exe


def _ask_via(cmd, out):
    try:
        subprocess.run(cmd, timeout=600, **_no_window())
    except Exception as e:
        log('dialog failed:', e)
        return None
    try:
        return Path(out).read_text(encoding='utf-8').strip()
    except OSError:
        return None


def pick_path(kind, initial):
    initial = initial if initial and os.path.isdir(initial) else str(Path.home())
    title = 'Куда сохранять файлы' if kind == 'folder' else 'Выберите файл cookies.txt'
    if IS_MAC:
        if kind == 'folder':
            script = f'POSIX path of (choose folder with prompt "{title}" default location POSIX file "{initial}")'
        else:
            script = f'POSIX path of (choose file with prompt "{title}" default location POSIX file "{initial}")'
        r = subprocess.run(['osascript', '-e', script], capture_output=True, text=True)
        p = r.stdout.strip()
        return p.rstrip('/') if p and kind == 'folder' and p != '/' else (p or None)
    fd, out = tempfile.mkstemp(suffix='.txt')
    os.close(fd)
    try:
        code = _TK_FOLDER if kind == 'folder' else _TK_FILE
        p = _ask_via([_py_gui_exe(), '-c', code, initial, title, out], out)
        if p is None and IS_WIN and kind == 'folder':
            p = _ask_via(['powershell', '-NoProfile', '-STA', '-Command', _PS_FOLDER, initial, title, out], out)
        if p is None and not IS_WIN and shutil.which('zenity'):
            r = subprocess.run(['zenity', '--file-selection', '--title', title, '--filename', initial + '/']
                               + (['--directory'] if kind == 'folder' else []), capture_output=True, text=True)
            p = r.stdout.strip()
        if p and IS_WIN:
            p = p.replace('/', '\\')
        return p or None
    finally:
        try:
            os.unlink(out)
        except OSError:
            pass


def reveal(path):
    p = Path(path)
    try:
        if IS_WIN:
            if p.is_file():
                subprocess.Popen(f'explorer /select,"{p}"')
            else:
                os.startfile(str(p if p.exists() else p.parent))
        elif IS_MAC:
            subprocess.Popen(['open', '-R', str(p)] if p.is_file() else ['open', str(p)])
        else:
            subprocess.Popen(['xdg-open', str(p if p.is_dir() else p.parent)])
        return True
    except Exception as e:
        log('reveal failed:', e)
        return False


# =====================================================================
#  HTTP-сервер
# =====================================================================

TOKEN = secrets.token_urlsafe(18)
ALLOWED_HOSTS = set()
LAST_SEEN = [time.time()]
SERVER = [None]


def state_view(aid=None):
    with ENG_LOCK:
        eng = dict(ENG)
    out = {'engine': eng, 'jobs': jobs_view()}
    if aid and aid in ANALYSES:
        out['analysis'] = analysis_view(ANALYSES[aid])
    return out


def settings_view():
    return {**SETTINGS, 'platform': 'win' if IS_WIN else 'mac' if IS_MAC else 'linux',
            'versions': {k: (VERS.get(k) or {}).get('version') for k in COMPONENTS}, 'app': APP_VERSION,
            'home': str(Path.home())}


def api_settings_save(body):
    for k in ('folder', 'cookies', 'cookies_file'):
        if k in body and isinstance(body[k], str):
            SETTINGS[k] = body[k].strip()
    for k in ('sort_by_type', 'compat', 'welcomed'):
        if k in body:
            SETTINGS[k] = bool(body[k])
    if SETTINGS['cookies'] not in ('none', 'firefox', 'chrome', 'edge', 'safari', 'file'):
        SETTINGS['cookies'] = 'none'
    try:
        Path(SETTINGS['folder']).expanduser().mkdir(parents=True, exist_ok=True)
    except OSError as e:
        return {'ok': False, 'error': 'Не удалось создать папку: ' + str(e.strerror or e)}
    save_settings()
    return {'ok': True, 'settings': settings_view()}


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = 'EasyLoad'
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def _send(self, code, body=b'', ctype='application/json; charset=utf-8', extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode('utf-8')
        elif isinstance(body, str):
            body = body.encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def _ok_host(self):
        return self.headers.get('Host', '') in ALLOWED_HOSTS

    def _ok_token(self):
        if self.headers.get('X-Token') == TOKEN:
            return True
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        return (q.get('t') or [None])[0] == TOKEN

    def do_GET(self):
        if not self._ok_host():
            return self._send(403, {'error': 'host'})
        LAST_SEEN[0] = time.time()
        u = urllib.parse.urlsplit(self.path)
        path = u.path
        if path == '/':
            html = (APP_DIR / 'ui.html').read_text(encoding='utf-8').replace('__TOKEN__', TOKEN)
            return self._send(200, html, 'text/html; charset=utf-8',
                              {'Content-Security-Policy': "default-src 'self'; img-src * data:; "
                                                          "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'"})
        if path in ('/icon.png', '/favicon.png'):
            f = APP_DIR / 'icon.png'
            if f.exists():
                return self._send(200, f.read_bytes(), 'image/png', {'Cache-Control': 'max-age=86400'})
            return self._send(404, {})
        if path == '/api/hello':
            return self._send(200, {'app': APP_NAME})
        if not self._ok_token():
            return self._send(403, {'error': 'token'})
        q = urllib.parse.parse_qs(u.query)
        if path == '/api/state':
            return self._send(200, state_view((q.get('a') or [None])[0]))
        if path == '/api/settings':
            return self._send(200, settings_view())
        return self._send(404, {'error': 'not found'})

    def do_POST(self):
        if not self._ok_host() or not self._ok_token():
            return self._send(403, {'error': 'forbidden'})
        LAST_SEEN[0] = time.time()
        n = int(self.headers.get('Content-Length') or 0)
        try:
            body = json.loads(self.rfile.read(n).decode('utf-8') or '{}') if n else {}
        except ValueError:
            body = {}
        path = urllib.parse.urlsplit(self.path).path
        try:
            if path == '/api/analyze':
                return self._send(200, api_analyze(body.get('url', '')))
            if path == '/api/details':
                return self._send(200, api_details(body))
            if path == '/api/download':
                return self._send(200, api_download(body))
            if path in ('/api/job/cancel', '/api/job/retry', '/api/job/remove', '/api/jobs/clear'):
                return self._send(200, api_job_action(body, path.rsplit('/', 1)[-1]))
            if path == '/api/settings':
                return self._send(200, api_settings_save(body))
            if path == '/api/pick':
                p = pick_path(body.get('kind', 'folder'), body.get('initial') or SETTINGS['folder'])
                return self._send(200, {'path': p})
            if path == '/api/log':
                return self._send(200, {'ok': reveal(str(LOG_FILE))})
            if path == '/api/reveal':
                target = os.path.expanduser(body.get('path') or SETTINGS['folder'])
                if not os.path.exists(target) and not os.path.splitext(target)[1]:
                    Path(target).mkdir(parents=True, exist_ok=True)
                return self._send(200, {'ok': reveal(target)})
            if path == '/api/engine/retry':
                threading.Thread(target=engine_check, args=('retry',), daemon=True).start()
                return self._send(200, {'ok': True})
            if path == '/api/bye':
                LAST_SEEN[0] = time.time() - IDLE_EXIT_SEC + 10
                return self._send(200, {'ok': True})
        except Exception as e:
            log('api error', path, e, traceback.format_exc())
            return self._send(500, {'error': str(e)})
        return self._send(404, {'error': 'not found'})


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = not IS_WIN


def _instance_running(port):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f'http://127.0.0.1:{port}/api/hello', timeout=1.5) as r:
            return json.loads(r.read()).get('app') == APP_NAME
    except Exception:
        return False


# ---------------------------------------------------------------------
#  Windows: своя кнопка на панели задач
#  Окно открывает Edge, поэтому Windows по умолчанию группирует его с Edge и показывает
#  значок Edge. Присвоим окну свой идентификатор приложения (AppUserModelID), значок
#  и команду запуска — так же Chrome делает для установленных веб-приложений.
# ---------------------------------------------------------------------

def _win_set_identity(hwnd):
    import ctypes
    from ctypes import wintypes as wt

    class GUID(ctypes.Structure):
        _fields_ = [('d1', ctypes.c_ulong), ('d2', ctypes.c_ushort), ('d3', ctypes.c_ushort), ('d4', ctypes.c_ubyte * 8)]

    class PROPERTYKEY(ctypes.Structure):
        _fields_ = [('fmtid', GUID), ('pid', wt.DWORD)]

    class PROPVARIANT(ctypes.Structure):   # VT_LPWSTR; 24 байта в 64-битной Windows
        _fields_ = [('vt', ctypes.c_ushort), ('r1', ctypes.c_ushort), ('r2', ctypes.c_ushort), ('r3', ctypes.c_ushort),
                    ('val', ctypes.c_wchar_p), ('pad', ctypes.c_void_p)]

    ole32, shell32 = ctypes.oledll.ole32, ctypes.windll.shell32

    def guid(s):
        g = GUID()
        ole32.CLSIDFromString(ctypes.c_wchar_p(s), ctypes.byref(g))
        return g

    iid = guid('{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}')          # IPropertyStore
    fmt = '{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}'                  # AppUserModel
    store = ctypes.c_void_p()
    shell32.SHGetPropertyStoreForWindow.argtypes = [wt.HWND, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)]
    hr = shell32.SHGetPropertyStoreForWindow(hwnd, ctypes.byref(iid), ctypes.byref(store))
    if hr != 0 or not store:
        return False
    vtbl = ctypes.cast(store, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0]
    HRESULT = ctypes.c_long
    set_value = ctypes.WINFUNCTYPE(HRESULT, ctypes.c_void_p, ctypes.POINTER(PROPERTYKEY), ctypes.POINTER(PROPVARIANT))(vtbl[6])
    commit = ctypes.WINFUNCTYPE(HRESULT, ctypes.c_void_p)(vtbl[7])
    release = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(vtbl[2])

    exe = sys.executable
    root = APP_DIR.parent
    ico = root / 'EasyLoad.ico'
    values = [   # команда, значок и имя — до идентификатора, иначе Windows их не подхватит
        (2, f'"{exe}" "{APP_DIR / "easyload.py"}"'),
        (3, str(ico) if ico.exists() else f'{exe},0'),
        (4, 'EasyLoad'),
        (5, 'EasyLoad.App'),
    ]
    try:
        for pid, val in values:
            key = PROPERTYKEY(guid(fmt), pid)
            pv = PROPVARIANT(31, 0, 0, 0, val, None)   # 31 = VT_LPWSTR
            set_value(store, ctypes.byref(key), ctypes.byref(pv))
        commit(store)
    finally:
        release(store)
    return True


def win_taskbar_watch(seconds=25):
    """Несколько секунд ищем открывшееся окно EasyLoad и даём ему свой значок на панели задач."""
    if not IS_WIN:
        return

    def run():
        import ctypes
        from ctypes import wintypes as wt
        try:
            ctypes.oledll.ole32.CoInitializeEx(None, 2)
        except OSError:
            pass
        user32 = ctypes.windll.user32
        done = set()
        proc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)

        def check(hwnd, _):
            if hwnd in done or not user32.IsWindowVisible(hwnd):
                return True
            cls = ctypes.create_unicode_buffer(64)
            user32.GetClassNameW(hwnd, cls, 64)
            if not cls.value.startswith('Chrome_WidgetWin'):
                return True
            title = ctypes.create_unicode_buffer(128)
            user32.GetWindowTextW(hwnd, title, 128)
            # в режиме приложения заголовок окна — ровно заголовок страницы;
            # обычное окно браузера называется иначе («… — Microsoft Edge»), его не трогаем
            if title.value == 'EasyLoad':
                try:
                    if _win_set_identity(hwnd):
                        done.add(hwnd)
                        log('taskbar identity set')
                except Exception as e:
                    log('taskbar identity failed:', e)
            return True

        cb = proc(check)
        end = time.time() + seconds
        while time.time() < end:
            user32.EnumWindows(cb, 0)
            time.sleep(0.4)
    th = threading.Thread(target=run, daemon=True)
    th.start()
    return th


def open_window(url):
    if os.environ.get('EASYLOAD_NO_BROWSER'):
        return
    size = '--window-size=1000,880'
    try:
        if IS_WIN:
            pf86 = os.environ.get('ProgramFiles(x86)', r'C:\Program Files (x86)')
            pf = os.environ.get('ProgramFiles', r'C:\Program Files')
            la = os.environ.get('LOCALAPPDATA', '')
            for exe in (rf'{pf86}\Microsoft\Edge\Application\msedge.exe', rf'{pf}\Microsoft\Edge\Application\msedge.exe',
                        rf'{pf}\Google\Chrome\Application\chrome.exe', rf'{la}\Google\Chrome\Application\chrome.exe'):
                if os.path.exists(exe):
                    subprocess.Popen([exe, f'--app={url}', size])
                    return win_taskbar_watch()
        elif IS_MAC:
            for app in ('Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'):
                if os.path.exists(f'/Applications/{app}.app'):
                    subprocess.Popen(['open', '-na', app, '--args', f'--app={url}', size])
                    return
    except Exception as e:
        log('app window failed:', e)
    webbrowser.open(url)


def idle_watchdog():
    while True:
        time.sleep(5)
        with ENG_LOCK:
            updating = ENG['state'] == 'updating'
        if time.time() - LAST_SEEN[0] > IDLE_EXIT_SEC and not _busy_jobs() and not updating:
            log('idle — exit')
            srv = SERVER[0]
            if srv:
                threading.Thread(target=srv.shutdown, daemon=True).start()
            return


def main():
    load_settings()
    VERS.update(_read_json(VERSIONS_FILE, {}))
    if all(comp_present(k) for k in COMPONENTS):
        # всё на месте — можно работать сразу, проверка обновлений идёт в фоне
        eng_set(state='ready', version=(VERS.get('ytdlp') or {}).get('version', ''))
        ENG_READY.set()
    port = int(os.environ.get('EASYLOAD_PORT') or DEFAULT_PORT)
    if _instance_running(port):
        th = open_window(f'http://127.0.0.1:{port}/')
        if th:
            th.join(15)   # программа уже запущена: только откроем окно и подпишем его значок
        return
    try:
        srv = Server(('127.0.0.1', port), Handler)
    except OSError:
        srv = Server(('127.0.0.1', 0), Handler)
    port = srv.server_address[1]
    ALLOWED_HOSTS.update({f'127.0.0.1:{port}', f'localhost:{port}'})
    SERVER[0] = srv
    log(f'start v{APP_VERSION} port {port} python {sys.version.split()[0]} {PLAT}')

    for target, args in ((worker, ()), (idle_watchdog, ()), (engine_check, ('launch',)), (periodic_checker, ())):
        threading.Thread(target=target, args=args, daemon=True).start()
    url = f'http://127.0.0.1:{port}/'
    if os.environ.get('EASYLOAD_DEBUG') and sys.stdout:
        print('EasyLoad:', url, flush=True)
    open_window(url)
    try:
        srv.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    log('stop')


if __name__ == '__main__':
    main()
