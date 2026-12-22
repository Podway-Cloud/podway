"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Cloud, CloudOff, Copy, Loader2, Info, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { copyText } from "@/lib/clipboard";
import { listCustomDomains, addCustomDomain, removeCustomDomain, type CustomDomainView } from "@/lib/custom-domain-actions";
import { useConfirm } from "@/components/ui/use-confirm";
import { startCloudflareConnect, disconnectCloudflareAction, writeCloudflareRecordsNow } from "@/lib/cloudflare-connect-actions";
import { cloudflareBlockFromParams, cloudflareBlockMessage } from "@/lib/cloudflare-dns-copy";

/**
 * The custom-domain wizard (add-custom-domains). Enter a domain → we show the exact DNS records to
 * add (a CNAME, or an A record for a root/apex domain, plus a TXT ownership challenge) → we verify +
 * issue HTTPS automatically and reflect it here + on the Settings row. One address per pod; the field
 * prefills it, editable — saving a different one replaces it. A bare domain or a www name also offers
 * its partner (owner, 2026-10-18): both get HTTPS, and the partner sends visitors to the main name.
 */
export default function CustomDomainWizard({
  slug,
  cloudflareEnabled = false,
  cloudflareStatus = "none",
}: {
  slug: string;
  cloudflareEnabled?: boolean;
  /** cloudflare-stay-connected: the owner's stored Cloudflare connection (never the token). */
  cloudflareStatus?: "connected" | "expired" | "none";
}) {
  const qc = useQueryClient();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { data: domains, dataUpdatedAt } = useQuery({
    queryKey: ["custom-domains", slug],
    queryFn: () => listCustomDomains(slug),
    // Poll until the domain is live: each poll re-checks every record, so the per-record status moves on
    // its own as the owner fixes their DNS (owner, 2026-11-02: "Verifying" looked stuck).
    refetchInterval: (q) =>
      ((q.state.data as CustomDomainView[] | undefined) ?? []).some((d) => d.status !== "active") ? CHECK_EVERY_MS : false,
  });
  const checkedAgo = useSecondsSince(dataUpdatedAt);
  // The main name serves the pod; the second name of a bare domain + www pair only redirects to it.
  const existing = domains?.find((d) => !d.redirectTo) ?? domains?.[0];
  const alias = domains?.find((d) => d.redirectTo);
  const all = [existing, alias].filter((d): d is CustomDomainView => Boolean(d));
  const [host, setHost] = useState<string | null>(null);
  const value = host ?? existing?.hostname ?? "";
  const pair = partnerOf(value);
  const [alsoPair, setAlsoPair] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [cfConnected, setCfConnected] = useState(cloudflareStatus === "connected");
  const [notice, setNotice] = useState<string | null>(null);
  /** Why the last in-page Cloudflare write failed (Add records now / Save) — the one line the owner acts on. */
  const [cfFail, setCfFail] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  const refresh = () => qc.invalidateQueries({ queryKey: ["custom-domains", slug] });
  const showRecords = existing && value.trim().toLowerCase() === existing.hostname;

  // Message the "Connect Cloudflare" callback bounced back with (?cf=…). On success we refetch so the
  // records the flow just wrote start verifying without a manual re-check.
  const cf = searchParams.get("cf");
  useEffect(() => {
    if (cf === "ok") refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cf]);
  const cfMessage: { text: string; tone: "success" | "error" } | null =
    cf === "ok"
      ? { text: "Cloudflare records added — verifying now.", tone: "success" }
      : cf === "notzone"
        ? { text: "That domain isn't on the Cloudflare account you picked. Add the records below by hand.", tone: "error" }
        : cf === "blocked"
          ? {
              text: (() => {
                const b = cloudflareBlockFromParams(searchParams);
                return b ? cloudflareBlockMessage(b) : "Cloudflare wouldn't take the records. Add the records below by hand.";
              })(),
              tone: "error",
            }
        : cf === "error" && searchParams.get("cfmsg")
          ? {
              text: `Cloudflare refused the records: ${searchParams.get("cfmsg")}. Click Add records now to try again, or add them below by hand.`,
              tone: "error",
            }
        : cf === "scope"
          ? { text: "Cloudflare didn't grant DNS access. Try again, or add the records below by hand.", tone: "error" }
          : cf === "declined"
            ? { text: "Cloudflare connect was cancelled. You can add the records below by hand.", tone: "error" }
            : cf === "cferror"
              ? {
                  text: `Cloudflare refused the connection (${(searchParams.get("cfreason") || "unknown").replace(/_/g, " ")}). Add the records below by hand, or try again later.`,
                  tone: "error",
                }
            : cf === "badstate" || cf === "error"
              ? { text: "Cloudflare connect didn't complete. Add the records below by hand.", tone: "error" }
              : null;

  async function connectCloudflare() {
    if (!existing) return;
    setError(null);
    setConnecting(true);
    const r = await startCloudflareConnect(slug, existing.hostname, pathname);
    if ("url" in r) window.location.href = r.url; // leave the app for Cloudflare's consent screen
    else {
      setError(r.error);
      setConnecting(false);
    }
  }

  async function disconnectCf() {
    setBusy(true);
    try {
      await disconnectCloudflareAction();
      setCfConnected(false);
      setNotice(null);
      setCfFail(null);
    } finally {
      setBusy(false);
    }
  }
  async function writeCfNow() {
    setError(null);
    setBusy(true);
    try {
      const r = await writeCloudflareRecordsNow(slug);
      setCfFail(r.ok ? null : (r.error ?? "Cloudflare could not add the records. Add them by hand below."));
      setNotice(r.ok ? "Cloudflare records added. Verifying now." : null);
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setError(null);
    setBusy(true);
    try {
      // The action replaces whatever the pod had (one address per pod), and adds the partner name.
      const r = await addCustomDomain(slug, value, alsoPair && pair ? pair : undefined);
      setNotice(null);
      setCfFail(null);
      if (!r.ok) setError(r.error);
      else {
        setHost(null);
        if (r.aliasError) setError(`${pair}: ${r.aliasError}`);
        else if (r.cloudflare === "failed") setCfFail(r.cloudflareError ?? "Cloudflare could not update the records. Add them by hand below.");
        if (r.cloudflare === "done") setNotice("Cloudflare records updated. Verifying now.");
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!existing) return;
    const live = existing.status === "active";
    const ok = await confirm({
      title: live ? `Disconnect ${existing.hostname}?` : `Cancel the setup of ${existing.hostname}?`,
      message: live
        ? "Visitors to this address will no longer reach your pod."
        : "Podway stops checking this domain and forgets it.",
      warning: cfConnected
        ? "Podway also removes its records from your Cloudflare account."
        : "Your DNS records stay at your DNS provider. Delete them there if you no longer need them.",
      confirmLabel: live ? "Disconnect domain" : "Cancel setup",
      cancelLabel: live ? "Keep it" : "Keep setting up",
      destructive: live,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await removeCustomDomain(slug, existing.id);
      if (r.cloudflare === "failed") setError("Cloudflare could not remove the records. Delete them there by hand.");
      setHost("");
      await refresh();
    } finally {
      setBusy(false);
    }
  }


  // The pair is live when BOTH names are; it shows an error if either one has one.
  const overall = all.every((d) => d.status === "active") ? "active" : all.some((d) => d.status === "error") ? "error" : "verifying";
  const step = !existing ? 1 : overall === "active" ? 3 : 2;
  // ONE Cloudflare status (owner, 2026-12-02: "connected" and "didn't complete" showed together). A
  // failure — from this page or from the ?cf= bounce — replaces the "Connected" line in the box; a fresh
  // success notice clears it; once the domain is live there is nothing left to warn about.
  const cfFailure =
    overall === "active" ? null : (cfFail ?? (!notice && cfMessage?.tone === "error" ? cfMessage.text : null));
  const cfBox = cloudflareEnabled && cfConnected;

  return (
    <div className="flex max-w-xl flex-col gap-5">
      {dialog}
      {/* Step rail */}
      <div className="flex flex-wrap gap-x-6 gap-y-2 border-b border-border/60 pb-4 text-[12.5px] font-medium">
        {["Add domain", "DNS records", "Verify"].map((label, i) => {
          const n = i + 1;
          const state = n < step ? "done" : n === step ? "active" : "todo";
          return (
            <span key={label} className={`flex items-center gap-2 ${state === "todo" ? "text-muted-foreground/60" : state === "active" ? "text-foreground" : "text-foreground/80"}`}>
              <span className={`grid size-5 place-items-center rounded-full border text-[11px] ${state === "active" ? "border-primary text-primary" : state === "done" ? "border-success text-success" : "border-border text-muted-foreground"}`}>
                {state === "done" ? "✓" : n}
              </span>
              {label}
            </span>
          );
        })}
      </div>

      {/* Domain field */}
      <div className="flex flex-col gap-2">
        <label htmlFor="cd-host" className="text-sm font-medium">Your domain</label>
        <div className="flex gap-2">
          <Input
            id="cd-host"
            value={value}
            onChange={(e) => setHost(e.target.value)}
            placeholder="app.acme.com"
            className="font-mono"
            spellCheck={false}
          />
          <Button onClick={save} disabled={busy || !value.trim() || showRecords}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : existing ? "Save" : "Continue"}
          </Button>
        </div>
        {!showRecords && (
          <p className="flex items-start gap-2 text-[13px] text-muted-foreground" data-testid="domain-public-note">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            Your app becomes public: anyone who opens this address sees it.
          </p>
        )}
        {pair && !showRecords && (
          <label className="flex items-start gap-2 text-[13px] text-muted-foreground">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-[var(--primary)]"
              checked={alsoPair}
              onChange={(e) => setAlsoPair(e.target.checked)}
            />
            <span>
              Also use <span className="font-mono text-foreground">{pair}</span> — it sends visitors to{" "}
              <span className="font-mono text-foreground">{value.trim().toLowerCase()}</span>.
            </span>
          </label>
        )}
        {error && <p className="text-[13px] text-destructive">{error}</p>}
      </div>

      {/* DNS records — once a domain is saved */}
      {showRecords && existing && (
        // No box around the records (owner, 2026-10-18): they sit directly on the page, like the rows.
        <div className="flex flex-col gap-3">
          <p className="text-[13px] text-muted-foreground">
            {cfBox && cfFailure
              ? "These are the records Podway needs in your Cloudflare account. We verify & issue HTTPS automatically."
              : cfBox
              ? "These are the records Podway keeps in your Cloudflare account. We verify & issue HTTPS automatically."
              : "Add these records at your DNS provider. We verify & issue HTTPS automatically."}
          </p>

          {/* One status line: a fresh in-page notice replaces the ?cf= message it repeats (owner, 2026-11-30). */}
          {cfMessage && !notice && !cfFail && !(cfBox && cfMessage.tone === "error") && (
            <p className={`text-[13px] ${cfMessage.tone === "success" ? "text-success" : "text-destructive"}`}>
              {cfMessage.text}
            </p>
          )}

          {notice && <p className="text-[13px] text-success">{notice}</p>}

          {/* Stay connected (cloudflare-stay-connected): with a stored connection Podway adds, changes and
              removes these records itself; the records below stay visible so the owner can see them. */}
          {cfBox && (
            <div
              data-testid="cf-status"
              className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2.5 ${
                cfFailure ? "border-destructive/40 bg-destructive/[0.06]" : "border-success/40 bg-success/[0.06]"
              }`}
            >
              {cfFailure ? (
                <span role="alert" className="flex min-w-0 flex-1 basis-64 items-start gap-2 text-[13px] text-foreground/90">
                  <CloudOff className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                  {cfFailure}
                </span>
              ) : (
                <span className="flex items-center gap-2 text-[13px] text-foreground/90">
                  <Cloud className="size-3.5 text-success" />
                  Connected to Cloudflare. Podway adds and removes these records for you.
                </span>
              )}
              <span className="flex shrink-0 gap-2">
                {overall !== "active" && all.some((d) => d.checks && (!d.checks.pointer || !d.checks.txt)) && (
                  <Button variant="outline" size="sm" onClick={writeCfNow} disabled={busy}>
                    Add records now
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={disconnectCf}
                  disabled={busy}
                  className="border-warning/40 text-warning hover:bg-warning/10 hover:text-warning"
                >
                  Disconnect
                </Button>
              </span>
            </div>
          )}

          {/* One-click for the common case: the domain is on Cloudflare → we add the records after consent. */}
          {cloudflareEnabled && !cfConnected && overall !== "active" && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-sky-400/40 bg-sky-400/[0.06] px-3 py-2.5">
              <span className="text-[13px] text-foreground/90">
                {cloudflareStatus === "expired"
                  ? "Your Cloudflare connection has ended. Connect again and we add these records for you."
                  : "On Cloudflare? Connect it and we add these records for you."}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={connectCloudflare}
                disabled={connecting || busy}
                className="shrink-0 border-sky-400/50 bg-sky-400/[0.06] text-sky-300 hover:bg-sky-400/10"
              >
                {connecting ? <Loader2 className="size-3.5 animate-spin" /> : <Cloud className="size-3.5" />}
                Connect Cloudflare
              </Button>
            </div>
          )}

          {/* A real failure names its reason + fix; a new domain without its records yet is only WAITING. */}
          {overall === "error" ? (
            <div role="alert" data-testid="dns-error" className="flex flex-col gap-1 rounded-lg border border-destructive/40 bg-destructive/[0.06] px-3 py-2.5 text-[13px] text-foreground/90">
              {all.filter((d) => d.status === "error").map((d) => (
                <span key={d.id}>
                  {alias && <span className="font-mono">{d.hostname}: </span>}
                  {d.error ?? "We can't see your DNS records."}
                </span>
              ))}
            </div>
          ) : (
            all.some((d) => d.status === "pending") && (
              <p className="flex items-start gap-2 text-[13px] text-muted-foreground" data-testid="dns-waiting">
                <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin" />
                <span>
                  <span className="font-medium text-foreground">Waiting for DNS…</span> This usually takes a few minutes. We
                  check again automatically.
                </span>
              </p>
            )
          )}

          {overall !== "active" && <DomainSteps domains={all} />}

          {/* The certificate is stuck on something the owner can fix; still waiting, so amber and not red. */}
          {all.map((d) => {
            if (d.status !== "verifying" || !d.error) return null;
            const [reason, value] = d.error.split("\n");
            return (
              <div key={d.id} role="note" data-testid="cert-reason" className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-[13px] text-foreground/90">
                <span>
                  {alias && <span className="font-mono">{d.hostname}: </span>}
                  {reason}
                </span>
                {value && <Field label="CAA" value={value} />}
                <span className="text-muted-foreground">We keep trying. HTTPS turns on by itself once this is fixed.</span>
              </div>
            );
          })}

          <RecordKindNote domain={existing} />
          {existing.records.map((rec) => (
            <RecordCard key={rec.type + rec.name} rec={rec} apex={existing.zone} found={foundOf(existing, rec.type)} />
          ))}
          {alias && (
            <>
              <p className="mt-1 text-[13px] text-muted-foreground">
                For <span className="font-mono text-foreground">{alias.hostname}</span> (sends visitors to{" "}
                <span className="font-mono text-foreground">{existing.hostname}</span>):
              </p>
              {alias.records.map((rec) => (
                <RecordCard key={rec.type + rec.name} rec={rec} apex={alias.zone} found={foundOf(alias, rec.type)} />
              ))}
            </>
          )}
          <div className="mt-1 flex items-center justify-between">
            <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
              {overall === "active" ? (
                <span className="text-success">✓ Live — served over HTTPS.</span>
              ) : (
                <span>
                  Checked {checkedAgo < 5 ? "just now" : `${checkedAgo} seconds ago`} · we check again every{" "}
                  {CHECK_EVERY_MS / 1000} seconds
                </span>
              )}
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={remove}
                disabled={busy}
                className={overall === "active" ? "border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive" : ""}
              >
                {overall === "active" ? "Disconnect domain" : "Cancel setup"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** The partner of a bare domain (www.<it>) or of a www name (the bare domain); null for other names. */
export function partnerOf(raw: string): string | null {
  const h = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!h.includes(".")) return null;
  if (h.startsWith("www.") && h.split(".").length === 3) return h.slice(4);
  return h.split(".").length === 2 ? `www.${h}` : null;
}

/** The host (subdomain) a provider's Name field wants: the record name minus the zone, or "@" for root. */
function hostOf(name: string, apex: string): string {
  if (name === apex) return "@";
  return name.endsWith(`.${apex}`) ? name.slice(0, -(apex.length + 1)) : name;
}

const CHECK_EVERY_MS = 15_000;

/** Seconds since `t`, ticking every 5 s, for the "Checked … ago" line. */
function useSecondsSince(t: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);
  return t ? Math.max(0, Math.round((Math.max(now, t) - t) / 1000)) : 0;
}

/** A record's live state: found, missing (maybe at a wrong name), or unknown (no check yet). `failed`:
 *  missing on a domain in `error` (red); missing on a new domain is only waiting (neutral). */
type Found = { ok: boolean; at: string | null; failed: boolean } | null;
function foundOf(d: CustomDomainView, type: string): Found {
  if (d.status === "active") return { ok: true, at: null, failed: false };
  if (!d.checks) return null;
  const failed = d.status === "error";
  return type === "TXT" ? { ok: d.checks.txt, at: d.checks.txtAt, failed } : { ok: d.checks.pointer, at: null, failed };
}

/** Why THESE record types: a subdomain takes a CNAME, a root domain A (+ AAAA) records — owners mix them up. */
function RecordKindNote({ domain }: { domain: CustomDomainView }) {
  const name = <span className="font-mono text-foreground">{domain.hostname}</span>;
  return (
    <p className="text-[13px] text-muted-foreground">
      {domain.recordType === "cname" ? (
        <>
          {name} is a subdomain, so it needs a <span className="font-medium text-foreground">CNAME</span> record named{" "}
          <span className="font-mono text-foreground">{hostOf(domain.hostname, domain.zone)}</span>, not an A record.
        </>
      ) : (
        <>
          {name} is a root domain, so it needs{" "}
          <span className="font-medium text-foreground">
            {domain.records.some((r) => r.type === "AAAA") ? "A and AAAA records" : "an A record"}
          </span>{" "}
          named <span className="font-mono text-foreground">@</span>. A root domain can&apos;t use a CNAME.
        </>
      )}{" "}
      The TXT record proves the domain is yours.
    </p>
  );
}

type StepState = "done" | "now" | "wait" | "failed";
/** Address record → ownership → HTTPS, across the main name and its pair (owner pick B, 2026-11-02). */
function DomainSteps({ domains }: { domains: CustomDomainView[] }) {
  const pointer = domains.every((d) => d.status === "active" || d.checks?.pointer);
  const txt = domains.every((d) => d.status === "active" || d.checks?.txt);
  const certFailed = domains.some((d) => d.certStatus === "failed");
  const certStuck = domains.some((d) => d.status === "verifying" && d.error);
  const err = domains.some((d) => d.status === "error");
  const missing = (ok: boolean, found: string): [StepState, string] => (ok ? ["done", found] : err ? ["failed", "Not found"] : ["now", "Not found yet"]);
  const [pState, pText] = missing(pointer, "Found");
  const [tState, tText] = missing(txt, "TXT found");
  const steps: { title: string; state: StepState; text: string }[] = [
    { title: "Address record", state: pState, text: pText },
    { title: "Ownership", state: tState, text: tText },
    {
      title: "HTTPS certificate",
      state: certFailed ? "failed" : pointer && txt ? "now" : "wait",
      text: certFailed ? "Failed" : pointer && txt ? (certStuck ? "Waiting for a fix" : "Being issued · 1–5 min") : "After the records",
    },
  ];
  return (
    <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      {steps.map((s, i) => (
        <li
          key={s.title}
          className={`rounded-lg border p-2.5 ${
            s.state === "done" ? "border-success/40" : s.state === "failed" ? "border-destructive/40" : s.state === "now" ? "border-enable/50" : "border-border/60"
          }`}
        >
          <div className="text-[13px] font-medium text-foreground">
            {i + 1} · {s.title}
          </div>
          <StatusPill state={s.state} text={s.text} />
        </li>
      ))}
    </ol>
  );
}

function StatusPill({ state, text }: { state: StepState; text: string }) {
  const tone =
    state === "done"
      ? "border-success/40 bg-success/10 text-success"
      : state === "failed"
        ? "border-destructive/40 bg-destructive/10 text-destructive"
        : state === "now"
          ? "border-enable/50 bg-enable/[0.06] text-enable"
          : "border-border/60 text-muted-foreground";
  return (
    <span className={`mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${tone}`}>
      {state === "done" ? <Check className="size-3" /> : state === "failed" ? <X className="size-3" /> : state === "now" ? <Loader2 className="size-3 animate-spin" /> : null}
      {text}
    </span>
  );
}

function RecordCard({
  rec,
  apex,
  found,
}: {
  rec: { type: string; name: string; value: string; label: string };
  apex: string;
  found: Found;
}) {
  // Name is the host (subdomain) — what Cloudflare and most providers want in their Name field.
  const host = hostOf(rec.name, apex);
  const valueLabel = rec.type === "TXT" ? "Content" : rec.type === "CNAME" ? "Target" : "Value";
  return (
    <div className="rounded-lg border border-border/60 bg-muted/40 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="rounded bg-background px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground">
          {rec.type}
        </span>
        {found && (
          <span className="-mt-1">
            <StatusPill state={found.ok ? "done" : found.failed ? "failed" : "wait"} text={found.ok ? "Found" : found.failed ? "Not found" : "Not found yet"} />
          </span>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <Field label="Name" value={host} />
        <Field label={valueLabel} value={rec.value} />
      </div>
      {found && !found.ok && found.at && (
        <p className="mt-2 rounded-md bg-warning/10 px-2.5 py-2 text-[12px] text-warning">
          We found this record at <span className="font-mono text-foreground">{hostOf(found.at, apex)}</span>. Rename it to{" "}
          <span className="font-mono text-foreground">{host}</span>.
        </p>
      )}
      {rec.type === "CNAME" && (
        <p className="mt-2 text-[11px] text-muted-foreground">
          On Cloudflare, set <span className="font-medium">Proxy status</span> to{" "}
          <span className="font-medium">DNS only</span> (grey cloud).
        </p>
      )}
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <span className="w-12 shrink-0 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground/80">
        {label}
      </span>
      <code translate="no" className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-background px-2 py-1 font-mono text-[12px] text-foreground/90">
        {value}
      </code>
      <Button
        variant="outline"
        size="xs"
        className="shrink-0"
        aria-label={`Copy ${label}`}
        onClick={async () => {
          if (await copyText(value)) {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }
        }}
      >
        {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
      </Button>
    </div>
  );
}
