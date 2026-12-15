import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import ConsentBanner from "@/components/consent-banner";
import RememberRemoteSignin from "@/components/remember-remote-signin";
import KeyboardHandoff from "@/components/keyboard-handoff";
import DeploymentWatch from "@/components/deployment-watch";
import SigninResult from "@/components/signin-result";
import { editionOss } from "@/lib/session";
import { socialTitle as SITE_TITLE } from "@/lib/selfhost-landing-metadata";
import GoogleAnalytics from "@/components/google-analytics";
import { QueryProvider } from "@/app/providers";
import ThemeProvider from "@/components/theme-provider";

// Self-hosted by next/font (no external request, no layout shift). Exposed as
// the --font-inter CSS var that --font-ui builds on (see globals.css).
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  metadataBase: new URL("https://podway.io"),
  // A template so every page reads "<Page> · Podway" in the tab / app switcher; the
  // default (marketing title) stands only where a page sets none (e.g. the landing,
  // which also sets its own).
  title: {
    // The homepage's own title (QA F06: /start and the 404 still carried a retired tagline).
    default: SITE_TITLE,
    template: "%s · Podway",
  },
  description:
    "Give Claude Code a persistent cloud workspace with your project, tools, services, and automation. It is available from the official Claude apps.",
  openGraph: {
    title: SITE_TITLE,
    description:
      "A persistent cloud workspace for Claude Code, available from the official Claude apps on desktop and mobile.",
    siteName: "Podway",
    type: "website",
  },
};

export const viewport: Viewport = {
  themeColor: "#0b1220",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const oss = editionOss();
  return (
    // suppressHydrationWarning: next-themes sets data-theme on <html> before React
    // hydrates, so the server/client attribute differ by design — this silences the
    // expected mismatch warning (it does NOT hide real ones on descendants).
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <body>
        {/* React Query lives at the ROOT so EVERY route tree that renders a react-query component has
            a client, not just /dashboard. The cockpit at /pods/[slug] has no layout of its own and
            inherits only this root, so scoping the provider to the dashboard layout crashed the cockpit
            with "No QueryClient set" (2026-08-23). App-wide is the correct scope. */}
        <ThemeProvider>
          <QueryProvider>{children}</QueryProvider>
        </ThemeProvider>
        <RememberRemoteSignin />
        <KeyboardHandoff />
        <DeploymentWatch />
        <SigninResult />
        {/* Cookie consent + analytics are cloud-only. A single-tenant self-host install sets no
            third-party cookies and ships no analytics, so there's nothing to consent to. */}
        {!oss && (
          <>
            <ConsentBanner />
            <GoogleAnalytics />
          </>
        )}
      </body>
    </html>
  );
}
