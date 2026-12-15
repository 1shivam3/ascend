import type { Metadata, Viewport } from 'next';
import Script from 'next/script';
import { Inter, Barlow_Condensed, Noto_Sans_Devanagari } from 'next/font/google';
import './globals.css';
import { ToastProvider } from '@/components/ui/Toast';
import { NavigationProvider } from '@/lib/navigation';
import TelemetryProvider from '@/components/TelemetryProvider';
import LegalUpdateBanner from '@/components/LegalUpdateBanner';
import ServiceWorkerRegister from '@/components/ServiceWorkerRegister';
import SkipLink from '@/components/SkipLink';
import { buildNativeCsp } from '@/lib/native-csp';

const inter = Inter({ subsets: ['latin'], variable: '--font-sans', display: 'optional' });
// Devanagari fallback (Round 4, SIM-P2-02): Inter is Latin-only, so Hindi
// text previously fell back to whatever system font was present. Noto Sans
// Devanagari is subset to Devanagari glyphs and sits behind Inter in the
// font stack, so Latin text is untouched and only Devanagari glyphs use it.
// preload: false — English-mode users never download it.
const notoDevanagari = Noto_Sans_Devanagari({ subsets: ['devanagari'], variable: '--font-devanagari', display: 'swap', preload: false });
// PERF-13: Barlow Condensed is the display face for above-the-fold
// branding/headings. It was preload:false + display:swap, so first
// paint swapped it in late (FOUT, possible CLS on headings). Preload
// it (two latin weights, small woff2) so the swap lands before or
// with first paint. Real-device CLS remains UNVERIFIED — measure in
// Lighthouse before tuning further.
const barlowCondensed = Barlow_Condensed({
  subsets: ['latin'],
  weight: ['600', '700'],
  variable: '--font-display',
  display: 'swap',
  preload: true,
});

export const metadata: Metadata = {
  title: {
    default: 'ASCEND: Workout and Food Log',
    template: '%s | ASCEND',
  },
  description:
    'Log your workouts, see what to lift next, and track protein with Indian foods. Works offline. AI features need a connection.',
  keywords: [
    'gym tracker',
    'workout log',
    'training logbook',
    'progressive overload',
    'macro tracker',
    'indian foods protein',
    'strength standards',
    '1RM calculator',
    'offline fitness webapp',
    'PWA fitness app',
  ],
  authors: [{ name: 'Shivam Kumar' }],
  creator: 'Shivam Kumar',
  publisher: 'ASCEND',
  manifest: '/manifest.json',
  metadataBase: new URL('https://ascendtonext.vercel.app'),
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: 'https://ascendtonext.vercel.app',
    siteName: 'ASCEND',
    title: 'ASCEND: Workout and Food Log',
    description:
      'Log your workouts, see what to lift next, and track protein with Indian foods. Works offline. AI features need a connection.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ASCEND: Workout and Food Log',
    description:
      'Log your workouts, see what to lift next, and track protein with Indian foods. Works offline.',
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'ASCEND',
  },
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
  },
  verification: {
    google: 'DOQWeBS380XVv0mtya1LH8zKaVyjKrSuR_hE6bTVw9M',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Pinch zoom stays ENABLED: blocking it (maximumScale/userScalable)
  // locks out low-vision users entirely — a WCAG failure and the single
  // biggest accessibility blocker for senior users.
  viewportFit: 'cover',
  themeColor: '#171916',
  interactiveWidget: 'resizes-content',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // P2-S8: the bundled native shell (static export) gets no CSP
  // header — headers() are server-only — so native builds carry the
  // policy as a meta tag, first in <head> so it governs everything
  // after it. Web builds are untouched (header CSP in next.config.js;
  // a meta policy there would only duplicate/conflict). The env vars
  // are read at prerender/build time, which is when the native
  // export bakes them in.
  const nativeCsp =
    process.env.ASCEND_NATIVE_EXPORT === '1'
      ? buildNativeCsp({
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          apiBaseUrl: process.env.NEXT_PUBLIC_API_BASE_URL,
        })
      : null;
  return (
    <html lang="en" className="dark" data-theme="dark">
      <head>
        {nativeCsp ? (
          <meta httpEquiv="Content-Security-Policy" content={nativeCsp} />
        ) : null}
        {/* P2-4: the theme bootstrap used to be an inline script here
            (the app's only raw-HTML sink). It now lives in
            public/theme-init.js — same logic, same before-paint timing
            via beforeInteractive — so no app-authored inline script
            remains. See next.config.js for why script-src still lists
            'unsafe-inline' (Next 14's own flight-data scripts). */}
        <Script src="/theme-init.js" strategy="beforeInteractive" />
      </head>
      <body className={`${inter.variable} ${barlowCondensed.variable} ${notoDevanagari.variable} ${inter.className} font-sans`}>
        {/* Skip to main content for accessibility (re-audit UX-R4:
            label localized via the SkipLink client component) */}
        <SkipLink />

        {/* Environment-driven & consent-gated telemetry */}
        <TelemetryProvider />
        <LegalUpdateBanner />

        <ToastProvider>
          <NavigationProvider>{children}</NavigationProvider>
        </ToastProvider>

        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
