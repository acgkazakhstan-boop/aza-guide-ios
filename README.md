# Aza Guide iOS wrapper (Capacitor 9, SwiftPM)

Native shell around the live app https://app.acg-kz.com. Bundle ID `kz.acgkz.app`, iPhone only, iOS 16+, Xcode 26+.

- `capacitor.config.ts` — live URL, app-bound domains, UA suffix, splash
- `www/native-bridge.js` — native layer injected into the live site (hides Google/Apple login buttons, share sheet, in-app Safari sheet, haptics, offline cache of public guides). Edit here, then `npm run sync`.
- `www/offline.html`, `www/index.html` — bundled fallback screens
- `ios/App/App/CapacitorView.swift` — injects the bridge at document start
- `ios/App/App/Info.plist`, `PrivacyInfo.xcprivacy` — permissions (camera, microphone), app-bound domains, no tracking
- `.github/workflows/ios-build.yml` — build + TestFlight upload on GitHub's macOS runner (manual start)
- `codemagic.yaml` — backup CI
- `assets/` — 1024 icon (approved Latin AG) and 2732 splash source

Local dev on a Mac: `npm ci && npx cap sync ios && open ios/App/App.xcodeproj`.
Needs Node 24+. `npm audit` reports node-tar issues in the Capacitor CLI: build-time only, not shipped in the app.


## Push-уведомления (v2.34)
Плагин `@capacitor/push-notifications`, `App.entitlements` (`aps-environment`), форвардинг токена в `AppDelegate.swift`, API `window.AzaNative.push` в `www/native-bridge.js`. Сервер принимает токены на `/api/push/apns/register`, пока нет ключа Apple, отправка выключена. Настройка после оплаты: `../docs/04_push_apns_setup.md`.

## Офлайн
Публичные справочники (гайды, каталоги) и «свои» экраны вошедшего пользователя (профиль, поездки, статус) читаются из локального кэша, если нет сети. Кэш «своих» экранов хранится только в приложении и стирается при выходе, входе и удалении аккаунта. Документы, фото, переписка, оплаты, служебные экраны не кэшируются. Тест: `../tools/test_native_local.py` (против локальной копии приложения).
