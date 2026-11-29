; Дополнения к установщику electron-builder. Файл в UTF-8.

; Версия 2.0 (на Python) стояла в той же папке, но под своим ключом в реестре, поэтому
; electron-builder о ней не знает. Её файлы убираем сами. Деинсталлятор 2.0 не запускаем:
; в тихом режиме он удаляет и папку с настройками.
; Запущенную 2.0 закрываем сами: проверка electron-builder не замечает процесс, если он один
; (.Count у одиночного объекта в Windows PowerShell 5.1 пуст).
!macro customInstall
  ${if} ${FileExists} "$INSTDIR\app\easyload.py"
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith('$INSTDIR\python\', 'CurrentCultureIgnoreCase') } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force }"`
    Pop $0
    Sleep 700
    RMDir /r "$INSTDIR\python"
    RMDir /r "$INSTDIR\app"
    Delete "$INSTDIR\EasyLoad.ico"
    Delete "$INSTDIR\Uninstall.exe"
  ${endif}
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\EasyLoad"
!macroend

; Как в 2.0: при удалении спросить про настройки. Не при обновлении и не при удалении с ключом /S.
; Своя проверка /S нужна, потому что после «Да, удалить» установщик сам переходит в тихий режим.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "/S" $R1
    ${if} ${Errors}
      MessageBox MB_YESNO|MB_ICONQUESTION "Удалить также настройки и загруженные компоненты EasyLoad?$\r$\n$\r$\nСкачанные видео и музыка останутся на месте." IDNO keepData
      RMDir /r "$LOCALAPPDATA\EasyLoad"
      keepData:
    ${endif}
  ${endif}
!macroend
