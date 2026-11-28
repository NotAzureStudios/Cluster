# Cluster mobile (Android)

A native Android shell (Capacitor) for Cluster. It opens a small connect
screen, checks the address is a Cluster server (`/health/live`), remembers it,
then loads that server's web app full screen. The web app detects the shell
(`data-native-shell="mobile"`) and switches to phone navigation; **Switch
server** in the account menu returns to the connect screen.

iOS is a fully native SwiftUI app in `apps/ios`.

## Build

```
cd apps/mobile
npm install
npx cap sync android
npx cap open android   # Android Studio: Run, or Build › Build APK
```

Servers on a LAN address or plain `http://` work: the app allows cleartext.
The app ID is `dev.azurestudios.cluster`. Updates to Cluster's UI arrive from
your server; the shell only needs rebuilding for native changes.
