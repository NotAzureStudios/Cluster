; Cluster Desktop: installs for the current Windows user, no administrator needed.
; makensis /DVERSION=2.5.14 /DSOURCE=<published app folder> /DICON=<cluster.ico> /DOUTFILE=<installer.exe> Cluster.nsi
; Run with /S for a quiet install; /RESTART reopens Cluster afterwards (the app's updater uses both).

Unicode true
!ifndef VERSION
  !error "Pass /DVERSION=<major.minor.patch>"
!endif
!ifndef SOURCE
  !error "Pass /DSOURCE=<folder holding Cluster.exe>"
!endif
!ifndef ICON
  !error "Pass /DICON=<cluster.ico>"
!endif
!ifndef OUTFILE
  !define OUTFILE "Cluster-Desktop-Installer.exe"
!endif

!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "Cluster"
OutFile "${OUTFILE}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\Cluster"
SetCompressor /SOLID lzma
BrandingText "Cluster ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Cluster"
VIAddVersionKey "FileDescription" "Cluster Desktop installer"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Cluster"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\Cluster.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Cluster"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClusterDesktop"

; Waits up to 20 seconds for this person's Cluster to close, then closes it; stops the Git
; engine either way so its files can be replaced. Other people's Cluster is left alone.
!macro StopCluster
  ReadEnvStr $4 USERNAME
  StrCpy $0 0
  cluster_wait:
    ; find exits 0 only when Cluster is still running.
    nsExec::Exec 'cmd /c tasklist /FI "IMAGENAME eq Cluster.exe" /FI "USERNAME eq $4" /NH | find /I "Cluster.exe"'
    Pop $1
    StrCmp $1 "0" 0 cluster_stopped
    IntOp $0 $0 + 1
    IntCmp $0 40 cluster_force 0 cluster_force
    Sleep 500
    Goto cluster_wait
  cluster_force:
    nsExec::Exec 'taskkill /F /IM Cluster.exe /FI "USERNAME eq $4"'
    Sleep 1000
  cluster_stopped:
    nsExec::Exec 'taskkill /F /IM cluster-workstation-service.exe /FI "USERNAME eq $4"'
    Sleep 500
!macroend

Section "Cluster"
  !insertmacro StopCluster
  SetOutPath "$INSTDIR"
  ; Bundled folders are replaced whole, so nothing from an older version lingers.
  RMDir /r "$INSTDIR\runtime"
  RMDir /r "$INSTDIR\unreal"
  File /r "${SOURCE}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall Cluster.exe"
  CreateShortcut "$SMPROGRAMS\Cluster.lnk" "$INSTDIR\Cluster.exe"

  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Cluster"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "Cluster"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\Cluster.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall Cluster.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall Cluster.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" $0

  ; An update reopens Cluster where you left it.
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/RESTART" $R1
  IfErrors done
    Exec '"$INSTDIR\Cluster.exe"'
  done:
SectionEnd

Section "Uninstall"
  !insertmacro StopCluster
  Delete "$SMPROGRAMS\Cluster.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  DeleteRegKey HKCU "Software\Classes\cluster"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ClusterDesktop"
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\NotAzureStudios.Cluster.Desktop"
SectionEnd
