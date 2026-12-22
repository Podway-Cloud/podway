"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ago } from "@/components/incident-banner";
import { listCustomDomains, setUptimeCheck, type CustomDomainView } from "@/lib/custom-domain-actions";

/**
 * The "Custom domain" row in a pod's Settings, directly under Preview access (add-custom-domains).
 * One row carries the whole lifecycle: none → "Set up domain…"; verifying/active/error show the
 * hostname + a status tag and a single "Manage" button. Both open the wizard PAGE at ./domain.
 * Cloud-only — the parent passes `oss` and we render nothing on self-host.
 */
const STATUS: Record<string, { dot: string; tag: string; tagCls: string; desc: string }> = {
  // A new domain whose records aren't visible yet is WAITING, not an error (control-plane DNS_WAIT_MS).
  pending: { dot: "bg-muted-foreground/60 animate-pulse", tag: "Waiting for DNS", tagCls: "text-muted-foreground bg-muted", desc: "This usually takes a few minutes. We check again automatically." },
  verifying: { dot: "bg-warning animate-pulse", tag: "Verifying", tagCls: "text-warning bg-warning/12", desc: "Checking your DNS — this can take a few minutes." },
  active: { dot: "bg-success", tag: "Live", tagCls: "text-success bg-success/12", desc: "HTTPS on · certificate auto-renews · public." },
  error: { dot: "bg-destructive", tag: "Needs attention", tagCls: "text-destructive bg-destructive/12", desc: "We can't see your DNS records yet." },
  disabled: { dot: "bg-muted-foreground/60", tag: "Off", tagCls: "text-muted-foreground bg-muted", desc: "This domain is turned off." },
};

export default function CustomDomainRow({
  slug,
  oss = false,
  provisioned = false,
}: {
  slug: string;
  oss?: boolean;
  /** Whether the TLS edge exists. False hides the row entirely — see customDomainsProvisioned(). */
  provisioned?: boolean;
}) {
  const available = !oss && provisioned;
  const { data, isLoading } = useQuery({
    queryKey: ["custom-domains", slug],
    queryFn: () => listCustomDomains(slug),
    enabled: available,
  });

  if (!available) return null;

  // The main name (a bare domain + www pair's second name only redirects to it).
  const domain = data?.find((d) => !d.redirectTo) ?? data?.[0];
  const alias = data?.find((d) => d.redirectTo);
  const href = `/dashboard/pods/${slug}/domain`;

  return (
    <>
    <div className="border-t border-border/60 py-3.5 first:border-t-0">
      <div className="flex min-h-[54px] items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium">Custom domain</div>
          {isLoading ? (
            <Skeleton className="mt-1.5 h-3 w-56" />
          ) : domain ? (
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted-foreground">
              <span className={`inline-flex items-center gap-1.5`}>
                <span className={`size-1.5 rounded-full ${STATUS[domain.status]?.dot ?? "bg-muted-foreground/60"}`} aria-hidden />
                <span className="font-mono font-semibold text-foreground">{domain.hostname}</span>
              </span>
              {alias && <span>+ <span className="font-mono">{alias.hostname}</span></span>}
              <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${STATUS[domain.status]?.tagCls ?? ""}`}>
                {STATUS[domain.status]?.tag ?? domain.status}
              </span>
              <span className="w-full text-muted-foreground sm:w-auto">{((domain.status === "error" || domain.status === "verifying") && domain.error) || STATUS[domain.status]?.desc}</span>
            </div>
          ) : (
            <div className="text-[12.5px] text-muted-foreground">
              Serve this app on your own domain — e.g. <span className="font-mono">app.yourcompany.com</span>
            </div>
          )}
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href={href}>{domain ? "Manage" : "Set up domain…"}</Link>
        </Button>
      </div>
    </div>
    {domain?.status === "active" && <UptimeRow slug={slug} domain={domain} />}
    </>
  );
}

const TAG = "rounded-md px-1.5 py-0.5 text-[11px] font-semibold";
const ms = (n: number) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);

/**
 * The "Uptime" row (domain-uptime.ts), under a LIVE custom domain: Podway opens the domain from outside
 * every 5 minutes. Shows the last check (status, response time, when), the 24 h uptime %, an open
 * incident, and the path setting (a dialog). Times are relative and rendered after mount (no hydration
 * mismatch).
 */
function UptimeRow({ slug, domain }: { slug: string; domain: CustomDomainView }) {
  const [, tick] = useState(0);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  const u = domain.uptime;
  const target = `${domain.hostname}${domain.uptimePath ?? "/"}`;
  const state = !u ? null : u.downSince ? "down" : u.last.problem ? "failing" : "up";
  return (
    <div className="border-t border-border/60 py-3.5 first:border-t-0" data-testid="uptime-row">
      <div className="flex min-h-[54px] items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium">Uptime</div>
          {!u ? (
            <div className="text-[12.5px] text-muted-foreground">Podway opens your domain from outside every 5 minutes. The first check is due soon.</div>
          ) : (
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted-foreground">
              {state === "down" ? (
                <span className={`${TAG} text-destructive bg-destructive/12`} data-testid="uptime-state">Down</span>
              ) : state === "failing" ? (
                <span className={`${TAG} text-warning bg-warning/12`} data-testid="uptime-state">Last check failed</span>
              ) : (
                <span className={`${TAG} text-success bg-success/12`} data-testid="uptime-state">Up</span>
              )}
              <span>{u.last.status ?? "No answer"} · {ms(u.last.ms)}</span>
              {u.pct24h !== null && <span>· {u.pct24h}% in 24 h</span>}
              {mounted && <span>· checked {ago(u.last.at)}</span>}
              {u.last.problem && (
                <span className="w-full text-foreground">
                  {u.downSince && mounted ? `Since ${new Date(u.downSince).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}: ` : ""}
                  {u.last.problem.replace(/^it /, "It ")}.
                </span>
              )}
            </div>
          )}
          <div className="mt-0.5 truncate font-mono text-[11.5px] text-muted-foreground">
            {target}
            {domain.uptimeExpectStatus ? ` → ${domain.uptimeExpectStatus}` : ""}
          </div>
        </div>
        <UptimeCheckDialog slug={slug} domain={domain} />
      </div>
    </div>
  );
}

function UptimeCheckDialog({ slug, domain }: { slug: string; domain: CustomDomainView }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState(domain.uptimePath ?? "/");
  const [status, setStatus] = useState(domain.uptimeExpectStatus ? String(domain.uptimeExpectStatus) : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onOpenChange = (o: boolean) => {
    setOpen(o);
    if (o) {
      setPath(domain.uptimePath ?? "/");
      setStatus(domain.uptimeExpectStatus ? String(domain.uptimeExpectStatus) : "");
      setError(null);
    }
  };
  const save = async () => {
    setSaving(true);
    setError(null);
    const r = await setUptimeCheck(slug, path, status).catch(() => ({ ok: false as const, error: "Could not save. Try again." }));
    setSaving(false);
    if (!r.ok) return setError(r.error);
    await qc.invalidateQueries({ queryKey: ["custom-domains", slug] });
    setOpen(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">Check path…</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>Uptime check</DialogTitle>
          <DialogDescription>
            Podway opens this address from outside every 5 minutes. If it fails 2 times in a row (no answer in 10 seconds, an error, or slower than 5 seconds), Podway emails you.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="uptime-path">Path</Label>
            <Input id="uptime-path" className="font-mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/" />
            <p className="break-all text-[12px] text-muted-foreground">
              Podway opens <span className="font-mono">https://{domain.hostname}{path.trim() || "/"}</span>. Use a page or API that shows your app works.
            </p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="uptime-status">Expected status (optional)</Label>
            <Input id="uptime-status" inputMode="numeric" className="w-32" value={status} onChange={(e) => setStatus(e.target.value)} placeholder="2xx or 3xx" />
          </div>
          {error && <p className="text-[13px] text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
          <Button size="sm" onClick={save} pending={saving} pendingLabel={<><Loader2 className="h-3.5 w-3.5 animate-spin" />Saving…</>}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
