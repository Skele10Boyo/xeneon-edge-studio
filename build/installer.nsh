!macro customUnInstall
  ${ifNot} ${isUpdated}
    Delete "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\Edge Studio.cmd"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.edgestudio.app"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Edge Studio"
  ${endIf}
!macroend
