'use client';

import React, { useState, useEffect } from 'react';
import Script from 'next/script';
import { Analytics } from '@vercel/analytics/next';
import {
  getTelemetryConsent,
  getGaMeasurementId,
  getClarityProjectId,
  getSentryLoaderUrl,
  TelemetryConsent,
  TELEMETRY_CONSENT_EVENT,
  scrubbedPageLocation,
  isTelemetryExcludedPath,
} from '@/lib/telemetry';
import { isNativeApp } from '@/lib/app-settings';
import TelemetryConsentBanner from './TelemetryConsentBanner';
import { installGlobalErrorHandlers } from '@/lib/error-report';

export default function TelemetryProvider() {
  const [consent, setConsent] = useState<TelemetryConsent>('unasked');
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    setConsent(getTelemetryConsent());
    // REL-5: unhandledrejection/window-error capture. Installed
    // unconditionally; reporting gates on consent per event.
    installGlobalErrorHandlers();

    const handleConsentChange = (e: any) => {
      setConsent(e?.detail?.consent ?? getTelemetryConsent());
    };

    window.addEventListener(TELEMETRY_CONSENT_EVENT, handleConsentChange);
    return () => window.removeEventListener(TELEMETRY_CONSENT_EVENT, handleConsentChange);
  }, []);

  if (!mounted) return null;

  // P3-H6: no telemetry and no consent banner on /delete-account —
  // its URLs carry single-use deletion tokens and the page must
  // not race a token scrub against script load.
  if (isTelemetryExcludedPath(window.location.pathname)) return null;

  const isAccepted = consent === 'accepted';
  const gaId = getGaMeasurementId();
  const clarityId = getClarityProjectId();
  const sentryUrl = getSentryLoaderUrl();

  return (
    <>
      {/* ── Google Analytics 4 (Only activated upon verified consent) ──── */}
      {isAccepted && gaId && (
        <>
          <Script
            src={`https://www.googletagmanager.com/gtag/js?id=${gaId}`}
            strategy="afterInteractive"
          />
          <Script id="google-analytics" strategy="afterInteractive">
            {`
              window.dataLayer = window.dataLayer || [];
              function gtag(){dataLayer.push(arguments);}
              gtag('js', new Date());
              gtag('consent', 'default', {
                'analytics_storage': 'granted',
                'ad_storage': 'denied'
              });
              gtag('config', '${gaId}', {
                // P3-H6: origin+pathname only — never the raw URL,
                // whose query/fragment can carry auth tokens.
                page_location: ${JSON.stringify(scrubbedPageLocation(window.location.origin, window.location.pathname)).replace(/</g, '\\u003c')},
                page_path: window.location.pathname,
                anonymize_ip: true,
                send_page_view: true
              });
            `}
          </Script>
        </>
      )}

      {/* ── Microsoft Clarity (Only activated upon verified consent) ────
          SEC-7: Clarity is NOT configured in production and must not be
          declared in Data Safety. Its hosts were removed from the CSP
          (next.config.js), so even if NEXT_PUBLIC_CLARITY_ID is set by
          mistake the script cannot load until Clarity is deliberately
          adopted, disclosed in /privacy + Data Safety, and re-allowlisted. */}
      {isAccepted && clarityId && (
        <Script id="microsoft-clarity" strategy="afterInteractive">
          {`
            (function(c,l,a,r,i,t,y){
              c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
              t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
              y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
            })(window, document, "clarity", "script", "${clarityId}");
          `}
        </Script>
      )}

      {/* ── Sentry Error Monitoring (Only activated upon verified consent) */}
      {isAccepted && sentryUrl && (
        <Script
          src={sentryUrl}
          crossOrigin="anonymous"
          strategy="afterInteractive"
        />
      )}

      {/* ── Vercel Analytics (consent-gated, WEB ONLY) ──── */}
      {/* Same consent gate as GA/Sentry: ASCEND's privacy promise is that
          NO telemetry of any kind loads before the user opts in. Vercel
          Analytics is cookieless, but it stays behind the banner so the
          promise has no exceptions. Requires Web Analytics to be enabled
          in the Vercel project dashboard, otherwise it is a silent no-op.
          P3-G4: it does NOT run in the native shell — its script/beacon
          are same-origin /_vercel/insights/* paths that don't exist in
          the bundled export and aren't in the native CSP — so it is
          explicitly gated off native and declared web-only in
          /privacy + PLAY_STORE_COMPLIANCE (no Android over-declaration). */}
      {isAccepted && !isNativeApp() && <Analytics />}

      {/* Consent Gating UI Banner */}
      <TelemetryConsentBanner />
    </>
  );
}
