# Архитектура

Заполняется с этапа 2 (каркас Electron).

## Версия 2.0 (для справки)
- Python 3.12 из python-build-standalone со своим сервером `ThreadingHTTPServer`. yt-dlp подключается как библиотека из zipapp `.pyz`.
- Windows: установщик NSIS в `%LOCALAPPDATA%\Programs\EasyLoad`, ярлык запускает `pythonw.exe app\easyload.py`.
- Mac: `EasyLoad.app` с универсальным python3.12. `sitecustomize.py` запускает сервер отдельным процессом и сразу завершается.
