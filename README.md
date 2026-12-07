# Aza Guide iOS wrapper (Capacitor 9, SwiftPM)

Native shell around the live app https://app.acg-kz.com. Bundle ID `kz.acgkz.app`, iPhone only, iOS 16+, Xcode 26+.

- `capacitor.config.ts` — live URL, app-bound domains, UA suffix, splash
- `www/native-bridge.js` — native layer injected into the live site (hides Google/Apple login buttons, share sheet, in-app Safari sheet, haptics, offline cache of public guides). Edit here, then `npm run sync`.
- `www/offline.html`, `www/index.html` — bundled fallback screens
- `ios/App/App/CapacitorView.swift` — injects the bridge at document start
- `ios/App/App/Info.plist`, `PrivacyInfo.xcprivacy` — permissions (camera only), app-bound domains, no tracking
- `.github/workflows/ios-build.yml` — build + TestFlight upload on GitHub's macOS runner (manual start)
- `codemagic.yaml` — backup CI
- `assets/` — 1024 icon (approved Latin AG) and 2732 splash source

Local dev on a Mac: `npm ci && npx cap sync ios && open ios/App/App.xcodeproj`.
Needs Node 24+. `npm audit` reports node-tar issues in the Capacitor CLI: build-time only, not shipped in the app.
