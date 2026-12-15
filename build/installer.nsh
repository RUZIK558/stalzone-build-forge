!macro customInstall
  CreateShortcut "$DESKTOP\АртеФорж - Настроить 9Router.lnk" "$INSTDIR\resources\setup-9router.bat" "" "" "" "" "" "Авто-настройка 9Router для АртеФоржа"
!macroend

!macro customUnInstall
  Delete "$DESKTOP\АртеФорж - Настроить 9Router.lnk"
!macroend
