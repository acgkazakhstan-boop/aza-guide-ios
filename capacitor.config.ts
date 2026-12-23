import type { CapacitorConfig } from '@capacitor/cli';

// Aza Guide iOS wrapper. Live app: https://app.acg-kz.com (same server as the PWA and the Android TWA).
const config: CapacitorConfig = {
  appId: 'kz.acgkz.app',
  appName: 'Aza Guide',
  webDir: 'www',
  server: {
    url: 'https://app.acg-kz.com',
    cleartext: false,
    // Only the app host stays inside the app. Everything else (partner sites, Kaspi, Freedom Pay) opens outside.
    // 1.5: appleid.apple.com kept as a safe fallback for the web Apple flow (native Sign in with Apple does not navigate there).
    allowNavigation: ['app.acg-kz.com', 'appleid.apple.com'],
    // Bundled page shown when the very first load fails (no network, nothing cached yet).
    errorPath: 'offline.html',
  },
  ios: {
    contentInset: 'never',
    backgroundColor: '#ffffff',
    // Lets the live site use its service worker (offline shell) inside WKWebView.
    // Needs WKAppBoundDomains in Info.plist (already there).
    limitsNavigationsToAppBoundDomains: true,
    // The web app treats a WebKit UA without "Safari/" as an in-app browser and shows the
    // "Open in Safari" gate. This suffix prevents that and lets the server recognise the iOS app.
    appendUserAgent: 'Safari/604.1 AzaGuideiOS/2.0',
  },
  plugins: {
    // Push notifications: show banner, sound and badge also while the app is open.
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
    // No second splash. The native LaunchScreen (SplashLogo on white) is the only launch screen;
    // launchShowDuration 0 makes the plugin skip showOnLaunch entirely, so nothing is laid over the WebView.
    SplashScreen: {
      launchShowDuration: 0,
      launchAutoHide: true,
      backgroundColor: '#ffffff',
      showSpinner: false,
    },
  },
};

export default config;
