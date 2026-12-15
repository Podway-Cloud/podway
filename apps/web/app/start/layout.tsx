// The <body> keeps the legacy navy background; the dashboard shell paints a themed one, and /start sits outside
// it. Under the light theme (the default since 2026-10-27) its light cards and dark text sat on navy: grey cards,
// a near-invisible "Apps" tab (owner screenshots, 2026-11-15). Paint the themed ground here too.
export default function StartLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-dvh bg-background text-foreground">{children}</div>;
}
