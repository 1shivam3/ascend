import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Bundled shell (Batch 2b, AND-1/SEC-4): the app ships inside the
 * AAB from out/ (npm run build:native). No server.url — no remote
 * code loads in the native app. API calls go cross-origin to the
 * production domain via NEXT_PUBLIC_API_BASE_URL (src/lib/api-client.ts).
 * androidScheme 'https' keeps the origin https://localhost, which
 * the API CORS allowlist and Supabase config expect.
 *
 * allowNavigation is deliberately absent: OAuth opens in the system
 * browser via @capacitor/browser and returns via the
 * com.ascend.training://auth-callback deep link, so the WebView
 * never needs to navigate to an external host.
 */
const config: CapacitorConfig = {
  appId: 'com.ascend.training',
  appName: 'ASCEND',
  webDir: 'out',
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  plugins: {
    // AND-14: branded notification small icon (white silhouette in
    // res/drawable/ic_stat_ascend.xml) instead of the plugin's
    // android.R.drawable.ic_dialog_info fallback.
    LocalNotifications: {
      smallIcon: 'ic_stat_ascend',
    },
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
};

export default config;
