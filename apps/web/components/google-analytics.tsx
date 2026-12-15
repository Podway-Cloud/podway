import Script from "next/script";
import { cookies } from "next/headers";
import { CONSENT_COOKIE, CONSENT_KEYS } from "@/lib/consent";

// GA4 measurement ID is PUBLIC by design (it ships in the client HTML on every page), so it is safe
// to keep here. It lives in CODE rather than a Fly secret on purpose: NEXT_PUBLIC_* is inlined at
// BUILD time, so a runtime secret would never reach the client bundle and analytics would silently
// stay on the old property. Override with NEXT_PUBLIC_GA_MEASUREMENT_ID only where it is set at build.
//
// 2026-09-06: repointed to the podway.io property. The previous value (G-5044P4GF1X) was the
// pre-rename property, so every visit since the domain flip was being recorded against the old one.
const GA_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || "G-MRFZY65HKR";
// Google Ads: public conversion ID. Its advertising storage is behind the same Accept as analytics
// (owner, 2026-11-23, reversing 2026-10-14's "ad cookies on every visit": _gcl_au and doubleclick's
// test_cookie were set before any choice, while the banner implied nothing non-essential runs).
const ADS_ID = "AW-18501280601";
const consentAll = (v: "granted" | "denied") => JSON.stringify(Object.fromEntries(CONSENT_KEYS.map((k) => [k, v])));

/**
 * Google Analytics 4, wired through the SAME cookie-consent gate as PostHog
 * (see instrumentation-client.ts + consent-banner.tsx) so the two can never disagree.
 *
 * We use GA **Consent Mode v2**: every storage type (CONSENT_KEYS) defaults to `denied`,
 * BEFORE gtag.js loads, so gtag sets NO analytics/ad cookies and sends only cookieless
 * signals until the visitor accepts. The inline script reads the first-party consent cookie
 * AT RUNTIME (not at SSR, which can't see it) and grants all of them for a returning visitor
 * who already accepted; the consent banner flips them live on Accept/Decline via `window.gtag`.
 *
 * Loaded only in production, so dev/preview traffic never pollutes the GA property.
 */
export default async function GoogleAnalytics() {
  // E2E ONLY: the dev server renders the tag for a context holding the pw_e2e_ga cookie (so no other spec
  // gets a gtag), with its script at PODWAY_E2E_GTAG_SRC, which e2e/consent.spec.ts routes to Google's.
  const e2eSrc = process.env.PODWAY_TEST_LOGIN === "1" ? process.env.PODWAY_E2E_GTAG_SRC : undefined;
  if (e2eSrc && !(await cookies()).get("pw_e2e_ga")) return null;
  if ((process.env.NODE_ENV !== "production" && !e2eSrc) || !GA_ID) return null;

  return (
    <>
      <Script id="ga-consent-init" strategy="afterInteractive">
        {`
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          window.gtag = gtag;
          gtag('consent', 'default', ${consentAll("denied")});
          try {
            var m = document.cookie.match(/(?:^|; )${CONSENT_COOKIE}=([^;]+)/);
            if (m && decodeURIComponent(m[1]) === 'granted') {
              gtag('consent', 'update', ${consentAll("granted")});
            }
          } catch (e) {}
          gtag('js', new Date());
          gtag('config', '${GA_ID}');
          gtag('config', '${ADS_ID}');
        `}
      </Script>
      <Script
        id="ga-gtag-src"
        strategy="afterInteractive"
        src={e2eSrc ?? `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`}
      />
    </>
  );
}
