# Архитектура

## Файлы (3.0, Electron)
- `src/main/main.js` — окно, одна копия, меню на Mac, пути.
- `src/main/ipc.js` — обработчики всех запросов окна.
- `src/main/settings.js`, `paths.js`, `log.js` — настройки, папка данных, журнал; без Electron, покрыты тестами.
- `src/main/engine/` — движок, см. «Движок загрузки».
- `src/preload/preload.js` — мост `window.easyload`.
- `src/renderer/` — `index.html`, `styles.css`, `app.js` (перенесено из `ui.html` 2.0).
- `assets/` — временные иконки из 2.0.
- `test/` — `node --test`. `fake-ytdlp.js` — поддельный yt-dlp для тестов очереди; `real-ytdlp.test.js` идёт, только если есть `python3 -m yt_dlp` и ffmpeg.

## Движок загрузки
| Файл | Что делает | Откуда в 2.0 |
|---|---|---|
| `index.js` | анализ ссылок, кеш сведений, очередь, прогресс, пауза, `downloaded.json` | `api_*`, `run_item`, `_download_once` |
| `components.js` | yt-dlp, Deno, ffmpeg, ffprobe с GitHub: проверка, загрузка, установка | `engine_check`, `_install` |
| `ytdlp.js` | запуск процессов без консоли, отмена всего дерева | `make_ydl`, `base_args` |
| `links.js`, `errors.js`, `media.js` | распознавание, тексты ошибок, качества, имена файлов | одноимённые функции |
| `zip.js` | распаковка zip без библиотек | `zipfile` |

- yt-dlp — отдельная программа. Сведения берутся `-J`, кешируются на 2,5 ч и передаются в загрузку через `--load-info-json`.
- Прогресс приходит строками `EL_PRE`, `EL_DL`, `EL_PP`, `EL_FILE` (JSON, кириллица в виде `\u…`). `EL_PP` yt-dlp пишет в stderr, остальное в stdout.
- Сборки yt-dlp: Windows — `yt-dlp_win.zip` (папкой, быстрый запуск), Mac — `yt-dlp_macos`. Каждая версия в своей папке `engine/yt-dlp-<версия>`, старая удаляется после переключения.
- Каждый запуск программы идёт под `use()`: пока он работает, обновление не подменяет файлы.
- Ограничение YouTube ставит общую паузу на 10 минут. Следующий пункт очереди показывает отсчёт, повторное ограничение даёт ошибку только этому пункту.
- `EASYLOAD_DEV_YTDLP='["python3","-m","yt_dlp"]'` — запуск без скачивания компонентов (для проверок).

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
- В `versions.json` у yt-dlp есть поле `build`. `.pyz` из 2.0 его не имеет и считается отсутствующим: при переходе с 2.0 скачается только yt-dlp.
- На Mac скачанные программы подписываются «для себя» (`codesign -s -`), только если их подпись не проходит проверку.
- Закрытие окна при идущих загрузках спрашивает подтверждение (`main.js`). При выходе `engine.shutdown()` завершает процессы и удаляет недокачанное.

## Версия 2.0 (для справки)
- Python 3.12 из python-build-standalone со своим сервером `ThreadingHTTPServer`. yt-dlp подключается как библиотека из zipapp `.pyz`.
- Windows: установщик NSIS в `%LOCALAPPDATA%\Programs\EasyLoad`, ярлык запускает `pythonw.exe app\easyload.py`.
- Mac: `EasyLoad.app` с универсальным python3.12. `sitecustomize.py` запускает сервер отдельным процессом и сразу завершается.
