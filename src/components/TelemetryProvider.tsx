'use client';

import React, { useState, useEffect } from 'react';
import Script from 'next/script';
import { Analytics } from '@vercel/analytics/next';
import { SpeedInsights } from '@vercel/speed-insights/next';
import {
  getTelemetryConsent,
  getGaMeasurementId,
  getClarityProjectId,
  getSentryLoaderUrl,
  TelemetryConsent,
  TELEMETRY_CONSENT_EVENT,
  scrubbedPageLocation,
  scrubTelemetryEventUrl,
  urlHasSensitiveAuthParams,
  isTelemetryExcludedPath,
  telemetryConsentAcceptedSnippet,
} from '@/lib/telemetry';
import { isNativeApp } from '@/lib/app-settings';
import TelemetryConsentBanner from './TelemetryConsentBanner';
import { installGlobalErrorHandlers } from '@/lib/error-report';

export default function TelemetryProvider() {
  const [consent, setConsent] = useState<TelemetryConsent>('unasked');
  const [mounted, setMounted] = useState(false);
  // Batch 17: while auth material (?code= / tokens) is in the
  // landing URL, no telemetry script mounts — Sentry/Clarity/
  // Vercel would capture the raw URL. The auth callback strips
  // it before any await; poll briefly until it is gone. If it
  // never goes (callback refused and stripped — it always
  // strips), telemetry simply stays off for this pageview,
  // the privacy-safe direction.
  const [authParamsPresent, setAuthParamsPresent] = useState(false);

  useEffect(() => {
    setMounted(true);
    setConsent(getTelemetryConsent());
    if (urlHasSensitiveAuthParams(window.location.href)) {
      setAuthParamsPresent(true);
      const timer = window.setInterval(() => {
        if (!urlHasSensitiveAuthParams(window.location.href)) {
          setAuthParamsPresent(false);
          window.clearInterval(timer);
        }
      }, 250);
      window.setTimeout(() => window.clearInterval(timer), 30000);
    }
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

  const isAccepted = consent === 'accepted' && !authParamsPresent;
  const gaId = getGaMeasurementId();
  const clarityId = getClarityProjectId();
  const sentryUrl = getSentryLoaderUrl();

  return (
    <>
      {/* ── Google Analytics 4 (Only activated upon verified consent) ────
          P4-M1R: the loader re-checks consent at EXECUTION time —
          a revoke landing between render and afterInteractive
          execution must not initialize GA (or even fetch gtag.js). */}
      {isAccepted && gaId && (
        <Script id="google-analytics" strategy="afterInteractive">
          {`
            if (${telemetryConsentAcceptedSnippet()}) {
              window.dataLayer = window.dataLayer || [];
              function gtag(){dataLayer.push(arguments);}
              window.gtag = gtag;
              gtag('js', new Date());
              gtag('consent', 'default', {
                'analytics_storage': 'granted',
                'ad_storage': 'denied'
              });
              gtag('config', ${JSON.stringify(gaId)}, {
                // P3-H6: origin+pathname only — never the raw URL,
                // whose query/fragment can carry auth tokens.
                page_location: ${JSON.stringify(scrubbedPageLocation(window.location.origin, window.location.pathname)).replace(/</g, '\\u003c')},
                page_path: window.location.pathname,
                anonymize_ip: true,
                send_page_view: true
              });
              var gaScript = document.createElement('script');
              gaScript.async = true;
              gaScript.src = ${JSON.stringify(`https://www.googletagmanager.com/gtag/js?id=${gaId}`)};
              document.head.appendChild(gaScript);
            }
          `}
        </Script>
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
            if (${telemetryConsentAcceptedSnippet()}) {
              (function(c,l,a,r,i,t,y){
                c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
                t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
                y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
              })(window, document, "clarity", "script", ${JSON.stringify(clarityId)});
            }
          `}
        </Script>
      )}

      {/* ── Sentry Error Monitoring (Only activated upon verified consent)
          P4-M1R: guarded inline injection instead of a bare src —
          the loader script auto-initializes on load, so consent
          must be re-checked BEFORE it is fetched at all. */}
      {isAccepted && sentryUrl && (
        <Script id="sentry-loader" strategy="afterInteractive">
          {`
            if (${telemetryConsentAcceptedSnippet()}) {
              var sentryScript = document.createElement('script');
              sentryScript.src = ${JSON.stringify(sentryUrl)};
              sentryScript.crossOrigin = 'anonymous';
              document.head.appendChild(sentryScript);
            }
          `}
        </Script>
      )}

      {/* ── Vercel Analytics + Speed Insights (consent-gated, WEB ONLY) ──── */}
      {/* Same consent gate as GA/Sentry: ASCEND's privacy promise is that
          NO telemetry of any kind loads before the user opts in. Both
          Vercel tools are cookieless, but they stay behind the banner so
          the promise has no exceptions. Requires Web Analytics / Speed
          Insights to be enabled in the Vercel project dashboard,
          otherwise each is a silent no-op. Speed Insights is what
          measures real-user p75/p95 latency + CLS (reel-audit gaps
          #15/#26). P3-G4: neither runs in the native shell — their
          script/beacon are same-origin /_vercel/* paths that don't
          exist in the bundled export and aren't in the native CSP — so
          both are explicitly gated off native and declared web-only in
          /privacy + PLAY_STORE_COMPLIANCE (no Android over-declaration).
          beforeSend scrubs query/fragment (auth tokens) from event URLs,
          same as GA's page_location. */}
      {isAccepted && !isNativeApp() && (
        <>
          <Analytics
            beforeSend={(event) => ({
              ...event,
              url: scrubTelemetryEventUrl(event.url),
            })}
          />
          <SpeedInsights
            beforeSend={(event) => ({
              ...event,
              url: scrubTelemetryEventUrl(event.url),
            })}
          />
        </>
      )}

      {/* Consent Gating UI Banner */}
      <TelemetryConsentBanner />
    </>
  );
}
