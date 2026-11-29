# Архитектура

## Файлы (3.0, Electron)
- `src/main/main.js` — окно, одна копия, меню на Mac, пути.
- `src/main/ipc.js` — обработчики всех запросов окна.
- `src/main/settings.js`, `paths.js`, `log.js` — настройки, папка данных, журнал; без Electron, покрыты тестами.
- `src/main/engine/` — движок, см. «Движок загрузки».
- `src/main/updater.js` — обновление самой программы, см. «Обновление программы». Без Electron, тесты `test/updater.test.js`.
- `scripts/release-manifest.mjs` — `latest.json` для выпуска.
- `src/preload/preload.js` — мост `window.easyload`.
- `src/renderer/` — `index.html`, `styles.css`, `app.js` (перенесено из `ui.html` 2.0).
- `assets/icon/` — логотип и значки (в сборку идут `icon.png`, `icon.ico`, `icon.icns`).
- `docs/` — страница скачивания (GitHub Pages): `index.html`, `style.css`, `page.js` (выбор системы). Значки — копии из `assets/icon/`. Тест `test/page.test.js`.
- `electron-builder.yml`, `build/installer.nsh`, `scripts/ci/`, `.github/workflows/build.yml` — см. «Сборка и выпуск».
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

## Обновление программы
- В каждом выпуске (не черновик и не pre-release, иначе `/releases/latest/` его не видит) лежит `latest.json`: `{version, files: {win-x64|mac|mac-arm64|mac-x64: {name, size, sha256}}}`. Собирает `node scripts/release-manifest.mjs <папка сборок>`, версия из `package.json`.
- Проверка: `GET github.com/easyload-app/easyload/releases/latest/download/latest.json` (без API и его лимитов), тег — из адреса перенаправления. Версии сравниваются по semver, `3.0.0-dev` старше `3.0.0`.
- Файл скачивается в `<данные>/update/`, сверяются размер и sha256, 3 попытки. Ошибки только в журнал, окно закрывается, программа работает дальше.
- Windows: `EasyLoad-Setup.exe /S --updated [--force-run]` отдельным процессом, затем выход. Ключи — как у NSIS из electron-builder (так же делает electron-updater).
- Mac: `EasyLoad-mac.zip` (`.app`, упакованная `ditto -c -k --keepParent`) распаковывается `ditto -x -k`; `/bin/sh update/apply.sh pid новая.app старая.app 1` ждёт выхода, меняет `.app`, при неудаче возвращает старую, снимает карантин, запускает. Не обновляется, если программа запущена с диска `/Volumes/` или из AppTranslocation (подсказка перенести в «Программы») или папка недоступна для записи (только журнал).
- Когда: при запуске — с окном прогресса и перезапуском, если нет загрузок (при первом запуске — без окна). Каждые 6 ч — в фоне; ставится, когда нет загрузок и 10 минут не было действий (`analyze`, `details`, `download`, `job`). Не успело — ставится при выходе без перезапуска.
- Не из сборки обновление выключено. `EASYLOAD_UPDATE_GITHUB=http://адрес` — проверка на поддельном выпуске: всё, кроме установки (на Linux ведёт себя как Windows).

## Сборка и выпуск
- `npm run dist:win` → `dist/EasyLoad-Setup.exe` (только на Windows: на Linux нужен wine). `npm run dist:mac` → `dist/EasyLoad.dmg` и `EasyLoad-mac.zip` (только на Mac).
- Windows: NSIS `oneClick`, для одного пользователя, без UAC, в `%LOCALAPPDATA%\Programs\EasyLoad`. Ярлыки на рабочем столе и в «Пуске». Размер около 100 МБ.
- Mac: универсальная сборка (arm64 и x64), подпись ad-hoc (`identity: "-"`, `hardenedRuntime: false`). Размер около 220 МБ. `appId` — `app.easyload.desktop`, как в 2.0.
- `build/installer.nsh`: убирает файлы и ключ реестра 2.0, не запуская её деинсталлятор (тот в тихом режиме удаляет настройки); при удалении спрашивает про настройки, кроме `/S` и обновления.
- CI (`build.yml`) идёт при пуше в `main`, кроме правок только в `dev/`, `docs/`, `legacy/`, `*.md`. Две системы: тесты, сборка, `scripts/ci/windows.mjs` и `mac.mjs`.
- Проверки в CI: настоящая программа (окно, компоненты, MP3 в папку с кириллицей), установка поверх поддельной 2.0, настоящее обновление на сборку 99.0.0 через поддельный выпуск на localhost.
- Выпуск: поставить в `package.json` версию без суффикса (и в `package-lock.json`: `npm version 3.0.0 --no-git-tag-version`) и отправить в `main`. Задание `release` соберёт `latest.json` и опубликует `v<версия>`, если его ещё нет. Тег руками не нужен.
- Пробные сборки: страница прогона в Actions → Artifacts (нужен вход в GitHub). Они обновятся сами, когда выйдет 3.0.0.

### Как Claude читает результаты CI
- Шаги: `gh api repos/easyload-app/easyload/actions/runs/<id>/jobs`. Итоги проверок: `.../check-runs/<job id>/annotations`. Журнал: `.../actions/jobs/<job id>/logs`.
- Артефакты из среды Claude не скачиваются (их хранилище не в списке разрешённых адресов).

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
| `state(analysisId)` → `{engine, jobs, analysis, update}` | `/api/state` | `engine.state`, `updater.state` |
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
- Проверка «программа запущена» у electron-builder не видит процесс, если он один: `.Count` одиночного объекта в Windows PowerShell 5.1 пуст. Поэтому 2.0 закрывает `installer.nsh`.
