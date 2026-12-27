"use client";

import { useRef, useState, useTransition } from "react";
import { REVEAL_FAILED } from "@/lib/pod-copy";
import { Eye, EyeOff, Copy, Check, Download, X, FileUp, Loader2, MoreHorizontal, Share2, Trash2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { qk } from "@/lib/query-keys";
import {
  setPodSecret,
  clearPodSecret,
  revealPodSecret,
  revealAllPodSecrets,
  dismissSecretRequest,
} from "@/lib/actions";
import { apiGet } from "@/lib/api-fetch";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { copyText } from "@/lib/clipboard";
import { toEnvFile } from "@/lib/env-file";
import { useConfirm } from "@/components/ui/use-confirm";
import { Input } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/secret-input";
import { Badge } from "@/components/ui/badge";
import { type EnvPair, parsePastedEnv } from "@/lib/env-paste";
import type { ShareTarget } from "@/lib/secret-share";
import { ShareSecretDialog } from "@/components/share-secret-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type Secret = {
  key: string;
  description: string | null;
  required: boolean;
  set: boolean;
  url: string | null;
  /** Declared by the env (→ "Clear") vs an arbitrary added var (→ "Delete"). */
  declared: boolean;
};

/**
 * Write-only secrets panel for a pod, rendered inline as the cockpit's Secrets tab.
 * Loads the env's declared secrets and whether each is set — never a value. The owner
 * can set a new value, clear it, add an arbitrary variable, or paste a whole `.env`
 * blob into any value field to set many at once.
 */
type Request = { key: string; description: string; at: string };

const KEY_RE = /^[A-Z][A-Z0-9_]*$/;

export default function SecretsPanel({
  slug,
  appRestart,
}: {
  slug: string;
  /** App pods only: an app reads its keys when it starts, so a new key needs "Restart app". */
  appRestart?: { run: () => void; busy: boolean; done: boolean; disabled: boolean };
}) {
  const queryClient = useQueryClient();
  // Secrets + requests via react-query: cached (re-opening Secrets is instant), bounded retry (a
  // rejected fetch shows an error, never sticks on "Loading…"), and one query for both.
  const { data, isLoading } = useQuery({
    queryKey: qk.secrets(slug),
    // A Route Handler (GET), not a server action — so the tab load runs on the parallel HTTP lane and
    // isn't starved by the live poll. The endpoint returns both secrets and ALL still-open requests; a
    // request for a key already listed below marks that row instead of the callout. The cockpit's tab
    // dot reads this same query, so every invalidate() here refreshes the dot too.
    queryFn: () => apiGet<{ secrets: Secret[]; requests: Request[] }>(`/api/pods/${slug}/secrets`),
  });
  // The owner's OTHER pods (names, status, set key NAMES — never values) for "Share with pod…".
  const { data: shareData } = useQuery({
    queryKey: qk.shareTargets(slug),
    queryFn: () => apiGet<{ targets: ShareTarget[] }>(`/api/pods/${slug}/share-targets`),
  });
  const shareTargets = shareData?.targets ?? [];
  const [sharing, setSharing] = useState<string | null>(null);
  const secrets = data?.secrets ?? null;
  const allRequests = data?.requests ?? [];
  const listed = new Set((secrets ?? []).map((s) => s.key));
  // Asks for a key with no row yet → the callout. Asks for a listed key (e.g. a declared, unset one) → that row.
  const requests = allRequests.filter((r) => !listed.has(r.key));
  const askedFor = new Map(allRequests.filter((r) => listed.has(r.key)).map((r) => [r.key, r]));
  const fileRef = useRef<HTMLInputElement>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: qk.secrets(slug) });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // Values fetched on an explicit reveal — kept in memory only, dropped on hide.
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  // Keys whose value is being fetched: the eye spins, so nobody presses it again and again (2026-12-25).
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  // Keys currently in "replace" (edit) mode, showing the typed-value input.
  const [editing, setEditing] = useState<Record<string, true>>({});
  // Edits started while the value was SHOWN: prefilled and kept visible (owner, 2026-10-04).
  const [editVisible, setEditVisible] = useState<Record<string, true>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");
  // Pasted .env pairs awaiting REVIEW — shown as editable rows the owner saves one by one (or all),
  // never auto-committed (velsa's call: a paste shouldn't silently write secrets).
  const [staged, setStaged] = useState<EnvPair[]>([]);
  const [exporting, setExporting] = useState(false);
  const [exportCopied, setExportCopied] = useState(false);
  const [pending, start] = useTransition();
  const { confirm, dialog: confirmDialog } = useConfirm();

  // Export EVERY set secret as a .env — download (a file, the default, doesn't linger in the
  // clipboard) or copy. Behind a confirm because it exposes all values at once; server logs it.
  const exportAll = async (mode: "download" | "copy") => {
    const setCount = secrets?.filter((s) => s.set).length ?? 0;
    if (setCount === 0) {
      setNotice("No secrets are set yet.");
      return;
    }
    const ok = await confirm({
      title: `Export ${setCount} secret${setCount === 1 ? "" : "s"} as .env?`,
      message: "This reveals every value at once. The action is logged.",
      confirmLabel: mode === "copy" ? "Copy .env" : "Download .env",
    });
    if (!ok) return;
    setExporting(true);
    void revealAllPodSecrets(slug).then(async (r) => {
      setExporting(false);
      if ("error" in r) {
        setError(r.error);
        return;
      }
      const body = toEnvFile(r.env);
      if (mode === "copy") {
        if (await copyText(body)) {
          setExportCopied(true);
          window.setTimeout(() => setExportCopied(false), 1500);
        }
        return;
      }
      const url = URL.createObjectURL(new Blob([body], { type: "text/plain;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${slug}.env`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  };


  const addArbitrary = () => {
    const key = newKey.trim();
    if (!KEY_RE.test(key) || !newVal) return;
    start(async () => {
      const r = await setPodSecret(slug, key, newVal);
      if (r?.error) setError(r.error);
      else {
        setNewKey("");
        setNewVal("");
        await invalidate();
      }
    });
  };

  const save = (key: string) => {
    const value = drafts[key] ?? "";
    if (!value) return;
    start(async () => {
      const r = await setPodSecret(slug, key, value);
      if (r?.error) setError(r.error);
      else {
        setDrafts((d) => ({ ...d, [key]: "" }));
        hide(key); // a revealed value is now stale
        stopEdit(key);
        await invalidate();
      }
    });
  };

  // Dismiss an agent secret-request the owner won't fill. Low-stakes and reversible (the
  // agent can re-request), so no confirm — a plain click that clears it on the pod, then
  // refreshes. Mirrors the agent's own `podway secrets withdraw`.
  const dismissRequest = (key: string) => {
    setError(null);
    start(async () => {
      const r = await dismissSecretRequest(slug, key);
      if (r?.error) setError(r.error);
      else await invalidate();
    });
  };

  const clear = async (key: string, declared: boolean) => {
    const verb = declared ? "Clear" : "Delete";
    const ok = await confirm({
      title: `${verb} ${key}?`,
      message: `${
        declared ? "The pod loses this value (the variable stays declared)." : "This removes the variable from the pod."
      } This can't be undone.`,
      confirmLabel: verb,
      destructive: true,
    });
    if (!ok) return;
    start(async () => {
      const r = await clearPodSecret(slug, key);
      if (r?.error) setError(r.error);
      else {
        hide(key);
        await invalidate();
      }
    });
  };

  const hide = (key: string) =>
    setRevealed((m) => {
      const { [key]: _drop, ...rest } = m;
      return rest;
    });

  const startEdit = (key: string) => {
    // Shown → open the edit with that value, selected and visible (the owner already chose to see it).
    // Hidden → an empty, masked field, as before.
    if (key in revealed) {
      setDrafts((d) => ({ ...d, [key]: revealed[key] }));
      setEditVisible((v) => ({ ...v, [key]: true }));
    }
    hide(key);
    setEditing((e) => ({ ...e, [key]: true }));
  };
  const stopEdit = (key: string) => {
    setEditVisible((v) => {
      const { [key]: _drop, ...rest } = v;
      return rest;
    });
    setDrafts((d) => ({ ...d, [key]: "" }));
    setEditing((e) => {
      const { [key]: _drop, ...rest } = e;
      return rest;
    });
  };

  // Fetch and show one value in-place (server-side owner-gated + audited). A plain
  // async fetch — NOT a transition — so it never flips the panel-wide `pending` flag
  // (that made every disabled={pending} control flash on an eye/copy click).
  const fetchSecret = (key: string) => {
    setError(null);
    setLoading((l) => ({ ...l, [key]: true }));
    return revealPodSecret(slug, key)
      .catch(() => ({ error: REVEAL_FAILED }))
      .finally(() => setLoading((l) => ({ ...l, [key]: false })));
  };
  const reveal = (key: string) => {
    void fetchSecret(key).then((r) => {
      if ("error" in r) setError(r.error);
      else setRevealed((m) => ({ ...m, [key]: r.value }));
    });
  };

  // Copy the value without necessarily showing it on screen — fetches if needed
  // (each fetch is audited server-side, same as a reveal). Also fetch-not-transition.
  const copy = (key: string) => {
    const put = async (v: string) => {
      if (!(await copyText(v))) return; // HTTP-safe copy; no lying "copied" state on failure
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1500);
    };
    if (key in revealed) return put(revealed[key]);
    void fetchSecret(key).then((r) => {
      if ("error" in r) setError(r.error);
      else put(r.value);
    });
  };

  // Pasting a `.env` blob STAGES its pairs for review (below) — it does NOT auto-save. The owner
  // edits/removes and saves the ones they want. Merges into any already-staged set (last value wins).
  const applyPaste = (pairs: EnvPair[]) => {
    const valid = pairs.filter((p) => KEY_RE.test(p.key) && p.value.length > 0);
    const invalid = pairs.length - valid.length;
    if (valid.length === 0) {
      setNotice(invalid > 0 ? `Nothing to review — ${invalid} line(s) weren’t valid KEY=VALUE.` : null);
      return;
    }
    setError(null);
    // A SINGLE pasted variable fills the add-a-variable form's Name + Value directly, so it's
    // reviewed and saved with the normal single-secret Add — no bulk "Save all" block for one var
    // (owner call). Two or more still stage for review below.
    if (valid.length === 1) {
      const { key, value } = valid[0]!;
      setNewKey(key);
      setNewVal(value);
      setNotice(
        `Filled the form with ${key} — review and Add` +
          (invalid > 0 ? ` (${invalid} invalid line${invalid === 1 ? "" : "s"} skipped)` : "") +
          ".",
      );
      return;
    }
    setStaged((cur) => {
      const byKey = new Map(cur.map((p) => [p.key, p.value]));
      for (const p of valid) byKey.set(p.key, p.value);
      return [...byKey.entries()].map(([key, value]) => ({ key, value }));
    });
    setNotice(
      `${valid.length} variable${valid.length === 1 ? "" : "s"} ready to review below — save the ones you want` +
        (invalid > 0 ? ` (${invalid} invalid line${invalid === 1 ? "" : "s"} skipped)` : "") +
        ".",
    );
  };

  // A dropped or chosen `.env`/`.json` export, read in the browser and fed to the SAME review rows as a
  // paste — the file itself is never uploaded.
  const importFile = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 1_000_000) {
      setError(`${file.name} is too large to be a .env or JSON export.`);
      return;
    }
    void file.text().then((text) => applyPaste(parsePastedEnv(text)));
  };

  const editStaged = (key: string, value: string) =>
    setStaged((s) => s.map((p) => (p.key === key ? { key, value } : p)));
  const removeStaged = (key: string) => setStaged((s) => s.filter((p) => p.key !== key));

  const saveStaged = (key: string) => {
    const pair = staged.find((p) => p.key === key);
    if (!pair || !pair.value) return;
    start(async () => {
      const r = await setPodSecret(slug, pair.key, pair.value);
      if (r?.error) setError(r.error);
      else {
        removeStaged(key);
        await invalidate();
      }
    });
  };

  const saveAllStaged = () => {
    if (staged.length === 0) return;
    setError(null);
    start(async () => {
      let saved = 0;
      for (const p of staged) {
        if (!p.value) continue;
        const r = await setPodSecret(slug, p.key, p.value);
        if (r?.error) {
          setError(r.error);
          return;
        }
        saved += 1;
      }
      setStaged([]);
      await invalidate();
      setNotice(`Saved ${saved} variable${saved === 1 ? "" : "s"}.`);
    });
  };

  return (
    <div className="flex flex-col gap-4">
      {confirmDialog}
      <ShareSecretDialog
        slug={slug}
        secretKey={sharing}
        targets={shareTargets}
        onClose={() => setSharing(null)}
        onShared={(msg) => {
          setSharing(null);
          setNotice(msg);
          void queryClient.invalidateQueries({ queryKey: qk.shareTargets(slug) });
          for (const t of shareTargets) void queryClient.invalidateQueries({ queryKey: qk.secrets(t.slug) });
        }}
      />
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Secrets</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            Your secrets stay encrypted until you reveal or copy them. Each action is logged.
          </p>
        </div>
        {secrets && secrets.some((s) => s.set) && (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button pending={exporting} pendingLabel="Exporting…" size="sm" variant="outline" disabled={exporting} onClick={() => exportAll("download")}>
              <Download className="mr-1.5 size-3.5" />
              Export .env
            </Button>
            <Button size="sm" variant="ghost" disabled={exporting} onClick={() => exportAll("copy")} title="Copy all as .env" aria-label="Copy all secrets as .env">
              {exportCopied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
            </Button>
          </div>
        )}
      </div>

      {appRestart && secrets && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {appRestart.done
              ? "App restarted. Give it a minute to come back."
              : "Added or changed a key? Restart the app so it can use it."}
          </p>
          <Button pending={appRestart.busy} pendingLabel="Restarting…" size="sm" variant="outline" disabled={appRestart.disabled || appRestart.busy} onClick={appRestart.run}>
            Restart app
          </Button>
        </div>
      )}
      {error && (
        <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-sm text-success">
          {notice}
        </p>
      )}
      {isLoading && secrets === null && !error && (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-11 w-full rounded-lg" />
          <Skeleton className="h-11 w-full rounded-lg" />
          <Skeleton className="h-11 w-full rounded-lg" />
        </div>
      )}

      {requests.length > 0 && (
        <div className="rounded-xl border border-warning/40 bg-warning/5 p-4">
          <p className="text-[13px] font-semibold text-warning">The agent is asking for these</p>
          <ul className="mt-3 flex flex-col gap-4">
            {requests.map((req) => (
              <li key={req.key}>
                <code className="font-mono text-sm font-semibold">{req.key}</code>
                {req.description && (
                  <p className="mt-1 text-[13px] text-muted-foreground">{req.description}</p>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <SecretInput
                    className="flex-1"
                    placeholder="Enter value…"
                    value={drafts[req.key] ?? ""}
                    disabled={pending}
                    onChange={(v) => setDrafts((d) => ({ ...d, [req.key]: v }))}
                    onEnter={() => save(req.key)}
                    onPasteEnv={applyPaste}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending || !(drafts[req.key] ?? "").length}
                    onClick={() => save(req.key)}
                  >
                    Save
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    aria-label={`Dismiss request for ${req.key}`}
                    title="Dismiss — the agent can re-request"
                    onClick={() => dismissRequest(req.key)}
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* MOBILE: no box. A dashed card inside an already-framed tab panel is a second border that
          eats horizontal padding on a narrow screen (owner call, 2026-09-07). The section still has
          to read as separate from the variables below it, so it keeps a darker fill and a rule —
          separation by SURFACE rather than by outline. The dashed card returns at sm+. */}
      <div
        className="-mx-4 border-y border-border/60 bg-white/[0.02] px-4 py-4 sm:mx-0 sm:rounded-xl sm:border sm:border-dashed sm:border-border sm:bg-transparent sm:p-4"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          importFile(e.dataTransfer.files[0]);
        }}
      >
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          data-testid="secrets-file-input"
          onChange={(e) => {
            importFile(e.target.files?.[0]);
            e.target.value = ""; // choosing the same file again still fires
          }}
        />
        <div className="flex items-start justify-between gap-2">
          <p className="text-[13px] font-semibold">Add a variable</p>
          <Button variant="outline" size="sm" className="-mt-1" disabled={pending} onClick={() => fileRef.current?.click()}>
            <FileUp className="mr-1.5 size-3.5" />
            Import file…
          </Button>
        </div>
        <p className="mt-0.5 text-[12px] text-muted-foreground">
          Or paste a whole <code className="rounded bg-muted px-1 py-0.5 text-[11px]">.env</code> (or
          several <code className="rounded bg-muted px-1 py-0.5 text-[11px]">KEY=VALUE</code> lines, or a JSON
          export) into either box — or drop the file here — to <span className="font-medium">review and add</span>{" "}
          several at once. Nothing is saved until you confirm.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Input
            className="w-full font-mono text-sm sm:w-48"
            placeholder="Name"
            value={newKey}
            disabled={pending}
            onChange={(e) => setNewKey(e.target.value.toUpperCase())}
            // Any KEY=VALUE pasted into the NAME box — even a single line like NOTION_SECRET="x" —
            // is a secret to add, not a name, so stage it for review. A bare key (no '=') still just
            // fills the name normally.
            onPaste={(e) => {
              const pairs = parsePastedEnv(e.clipboardData.getData("text"));
              if (pairs.length >= 1) {
                e.preventDefault();
                setNewKey("");
                applyPaste(pairs);
              }
            }}
          />
          <SecretInput
            className="flex-1"
            placeholder="Enter value…"
            value={newVal}
            disabled={pending}
            onChange={setNewVal}
            onEnter={addArbitrary}
            onPasteEnv={applyPaste}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={pending || !KEY_RE.test(newKey.trim()) || !newVal}
            onClick={addArbitrary}
          >
            Add
          </Button>
        </div>
        {newKey.trim() && !KEY_RE.test(newKey.trim()) && (
          <p className="mt-1.5 text-[12px] text-destructive">
            Name must be UPPER_SNAKE_CASE and start with a letter (e.g. OPENAI_API_KEY).
          </p>
        )}
      </div>

      {staged.length > 0 && (
        <div className="rounded-xl border border-primary/40 bg-primary/5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] font-semibold">
              Review {staged.length} pasted variable{staged.length === 1 ? "" : "s"} — save the ones you want
            </p>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => setStaged([])}>
                Discard
              </Button>
              <Button size="sm" disabled={pending} onClick={saveAllStaged}>
                Save all
              </Button>
            </div>
          </div>
          <ul className="mt-3 flex flex-col gap-2">
            {staged.map((p) => {
              const overwrites = secrets?.some((s) => s.key === p.key && s.set);
              return (
                <li key={p.key} className="flex flex-wrap items-center gap-2">
                  <code className="w-full font-mono text-[12px] sm:w-56">
                    {p.key}
                    {overwrites && <span className="ml-1 font-sans text-warning">overwrites</span>}
                  </code>
                  <Input
                    className="min-w-0 flex-1 font-mono text-xs"
                    value={p.value}
                    disabled={pending}
                    onChange={(e) => editStaged(p.key, e.target.value)}
                  />
                  <Button size="sm" variant="outline" disabled={pending || !p.value} onClick={() => saveStaged(p.key)}>
                    Save
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    aria-label={`Remove ${p.key}`}
                    onClick={() => removeStaged(p.key)}
                  >
                    ✕
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <ul className="flex flex-col">
        {secrets?.map((s) => {
          const shown = s.key in revealed;
          const isEditing = s.key in editing;
          const ask = askedFor.get(s.key);
          return (
            <li key={s.key} className="border-t border-border/60 py-3.5 first:border-t-0" data-requested={ask ? "" : undefined}>
              <div className="flex flex-wrap items-center gap-2">
                <code className="font-mono text-sm font-semibold">{s.key}</code>
                {/* No pill for a set secret — the filled field already says so. Only an
                    unset secret needs a status (is it required?). */}
                {!s.set && (
                  <Badge
                    variant="outline"
                    className={s.required ? "border-warning/40 text-warning" : "text-muted-foreground"}
                  >
                    {s.required ? "required" : "not set"}
                  </Badge>
                )}
                {s.url && !s.set && (
                  <a
                    className="text-xs font-medium text-[var(--link-accent)] hover:underline"
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Get it&nbsp;↗
                  </a>
                )}
              </div>
              {s.description && (
                <p className="mt-1.5 text-[13px] text-muted-foreground">{s.description}</p>
              )}
              {ask && (
                <div className="mt-1.5 flex items-start gap-1">
                  <p className="flex-1 text-[13px] text-warning">
                    <span className="font-semibold">The agent is asking for this</span>
                    {ask.description ? ` — ${ask.description}` : ""}
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    aria-label={`Dismiss request for ${s.key}`}
                    title="Dismiss — the agent can re-request"
                    onClick={() => dismissRequest(s.key)}
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              )}

              {s.set && !isEditing ? (
                // Stored value: masked read-only field with an inline eye + copy.
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <div className="relative min-w-0 flex-1 ph-no-capture">
                    <Input
                      readOnly
                      tabIndex={-1}
                      // A fixed mask (not the real length) so dots never leak how long it is.
                      value={shown ? revealed[s.key] : "••••••••••••"}
                      type="text"
                      // Clearly read-only (muted, no text cursor) — it's a display, not an
                      // input; use Edit to change the value.
                      className={`pr-16 font-mono cursor-default ${shown ? "select-all" : "select-none bg-muted/40 text-muted-foreground"}`}
                      aria-label={`${s.key} value`}
                      onFocus={(e) => shown && e.currentTarget.select()}
                    />
                    <div className="absolute inset-y-0 right-0 flex items-center">
                      <button
                        type="button"
                        aria-label={shown ? "Hide value" : "Show value"}
                        disabled={loading[s.key]}
                        aria-busy={!!loading[s.key]}
                        onClick={() => (shown ? hide(s.key) : reveal(s.key))}
                        className="flex h-full items-center px-2 text-muted-foreground transition-colors hover:text-foreground"
                      >
                        {loading[s.key] ? <Loader2 className="h-4 w-4 animate-spin" /> : shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                      <button
                        type="button"
                        aria-label="Copy value"
                        disabled={loading[s.key]}
                        onClick={() => copy(s.key)}
                        className="flex h-full items-center pl-1 pr-2.5 text-muted-foreground transition-colors hover:text-foreground"
                      >
                        {copiedKey === s.key ? (
                          <Check className="h-4 w-4 text-success" />
                        ) : (
                          <Copy className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                  <Button variant="outline" size="sm" disabled={pending} onClick={() => startEdit(s.key)}>
                    Edit
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      disabled={pending}
                      aria-label={`More actions for ${s.key}`}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground disabled:opacity-50"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      {shareTargets.length > 0 && (
                        <>
                          <DropdownMenuItem onClick={() => setSharing(s.key)}>
                            <Share2 />
                            Share with pod…
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                        </>
                      )}
                      <DropdownMenuItem variant="destructive" onClick={() => clear(s.key, s.declared)}>
                        <Trash2 />
                        {s.declared ? "Clear" : "Delete"}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              ) : (
                // Unset, or replacing: type a new value.
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <SecretInput
                    className="flex-1"
                    placeholder={s.set ? "New value…" : "Enter value…"}
                    value={drafts[s.key] ?? ""}
                    disabled={pending}
                    autoFocus={isEditing}
                    defaultShow={s.key in editVisible}
                    onChange={(v) => setDrafts((d) => ({ ...d, [s.key]: v }))}
                    onEnter={() => save(s.key)}
                    onPasteEnv={applyPaste}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending || !(drafts[s.key] ?? "").length}
                    onClick={() => save(s.key)}
                  >
                    Save
                  </Button>
                  {isEditing && (
                    <Button variant="ghost" size="sm" disabled={pending} onClick={() => stopEdit(s.key)}>
                      Cancel
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

    </div>
  );
}
