# Архитектура

## Файлы (3.0, Electron)
- `src/main/main.js` — окно, одна копия, меню на Mac, пути.
- `src/main/ipc.js` — обработчики всех запросов окна.
- `src/main/settings.js`, `paths.js`, `log.js` — настройки, папка данных, журнал; без Electron, покрыты тестами.
- `src/main/engine-stub.js` — заглушка движка (этап 3 заменяет).
- `src/preload/preload.js` — мост `window.easyload`.
- `src/renderer/` — `index.html`, `styles.css`, `app.js` (перенесено из `ui.html` 2.0).
- `assets/` — временные иконки из 2.0.
- `test/` — `node --test`.

## Связь окна и программы
Сервера, порта и токена нет. Окно вызывает `window.easyload.*`, каждый вызов идёт по каналу `el:*`.
Формы запросов и ответов — как у `/api/*` в `legacy/v2-python/easyload.py`.

| Метод окна | Было в 2.0 | Кто отвечает |
|---|---|---|
| `getSettings`, `saveSettings` | `/api/settings` | `settings.js` |
| `analyze(url)` | `/api/analyze` | `engine.analyze` |
| `details({aid, items})` | `/api/details` | `engine.details` |
| `download({aid, source, folder, items})` | `/api/download` | `engine.download` |
| `job(action, id)`: cancel, retry, remove, clear | `/api/job/*` | `engine.jobAction` |
| `retryEngine` | `/api/engine/retry` | `engine.retry` |
| `state(analysisId)` → `{engine, jobs, analysis}` | `/api/state` | `engine.state` |
| `pick`, `reveal`, `showLog`, `readClipboard` | `/api/pick`, `/api/reveal`, `/api/log` | `ipc.js` |

`engine.versions()` → `{ytdlp: …}` попадает в настройки. Окно опрашивает `state` раз в 0,3 с при работе и 1,5 с в покое.

## Подводные камни
- Папка данных та же, что в 2.0 (`EASYLOAD_DATA` переопределяет). Служебные файлы Electron — в подпапке `electron/`, иначе его `Cache` смешается с `cache/`.
- На Windows это `%LOCALAPPDATA%`, а не `%APPDATA%`, который Electron берёт по умолчанию.
- CSP запрещает встроенные скрипты и `onclick=` в разметке; обработчики только из `app.js`.
- Окно изолировано (`sandbox`, `contextIsolation`), IPC отвечает только своей странице.
- `reveal` открывает только папки, файлы лишь показывает.
- Electron 45 скачивает свой бинарник не при `npm install`, а при первом запуске или `node node_modules/electron/install.js`.

## Версия 2.0 (для справки)
- Python 3.12 из python-build-standalone со своим сервером `ThreadingHTTPServer`. yt-dlp подключается как библиотека из zipapp `.pyz`.
- Windows: установщик NSIS в `%LOCALAPPDATA%\Programs\EasyLoad`, ярлык запускает `pythonw.exe app\easyload.py`.
- Mac: `EasyLoad.app` с универсальным python3.12. `sitecustomize.py` запускает сервер отдельным процессом и сразу завершается.
