# Cluster Desktop

The Windows app for Cluster: native source control, Library as a drive, server profiles, transfers, notifications and global shortcuts, with the web workspaces in a WebView2 pane.

## Install

Download the [latest installer](https://github.com/NotAzureStudios/Cluster/releases/latest/download/Cluster-Desktop-Installer.exe) or [portable ZIP](https://github.com/NotAzureStudios/Cluster/releases/latest/download/Cluster-Desktop-Portable.zip). The installer is per user and needs no admin rights. Desktop connects to a running Cluster Server.

Installed copies update themselves from the signed `cluster-desktop-stable.json` feed. Manifests are checked by `cluster-update-helper` against the server publisher key before anything is downloaded.

## Build

.NET 10 SDK, Go and NSIS on Windows:

```powershell
pwsh tools/scripts/build-desktop-windows.ps1 -Out out -Version 2.5.0 -Packages
```

The [Desktop CI workflow](../../.github/workflows/desktop-app.yml) builds the app and renders its screens on every change.
