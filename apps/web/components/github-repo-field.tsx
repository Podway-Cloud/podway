"use client";

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { GithubDevicePanel } from "@/components/github-device-panel";
import { RepoPicker } from "@/components/repo-picker";
import {
  githubAccountStatus,
  startGithubAccountConnect,
  startGithubAccountWebConnect,
  completeGithubAccountConnect,
  githubAccountRepos,
} from "@/lib/github-connect-actions";
import type { Repo } from "@/lib/github-connect";

/**
 * "Work on your repo" field for the launch form of a BYO env. Drives the account
 * device-flow connect, then lets the user pick a repo. Reports the chosen repo
 * (or null) via onSelect. The token never touches this component — only the
 * login + repo names come back from the server. The repo is optional: a BYO pod
 * without one boots to an empty ~/work.
 */
export function GithubRepoField({ onSelect }: { onSelect: (repo: string | null) => void }) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [webFlow, setWebFlow] = useState(false);
  const [login, setLogin] = useState<string | null>(null);
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [selected, setSelected] = useState("");
  const [device, setDevice] = useState<{ userCode: string; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A failed request (network, 5xx, a blocked fetch) is NOT "GitHub isn't configured" — only the
  // server's explicit configured:false says that. A failure offers a retry instead.
  const [loadFailed, setLoadFailed] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function loadStatus() {
    setLoadFailed(false);
    githubAccountStatus()
      .then((s) => {
        setConfigured(s.configured);
        setWebFlow(s.webFlow);
        setLogin(s.login);
        if (s.connected) void loadRepos();
      })
      .catch(() => setLoadFailed(true));
  }

  useEffect(() => {
    loadStatus();
    // If we just came back from the GitHub authorize round-trip, surface a denial/error (the
    // connected case is already reflected by the status read above).
    const outcome = new URLSearchParams(window.location.search).get("github");
    if (outcome === "denied") setError("GitHub authorization was cancelled.");
    else if (outcome === "error") setError("Couldn't connect GitHub — please try again.");
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadRepos() {
    setRepos(null);
    try {
      setRepos(await githubAccountRepos());
    } catch {
      setLoadFailed(true);
    }
  }

  function pick(repo: string) {
    setSelected(repo);
    onSelect(repo || null);
  }

  // One-click web OAuth: navigate to GitHub's authorize page (returning to THIS wizard step, so the
  // saved draft restores). The device flow below is the fallback when the web flow isn't configured.
  async function connectWeb() {
    setError(null);
    setBusy(true);
    const r = await startGithubAccountWebConnect(window.location.pathname + window.location.search);
    if ("url" in r) window.location.href = r.url;
    else {
      setError(r.error);
      setBusy(false);
    }
  }

  async function connect() {
    setError(null);
    setBusy(true);
    const start = await startGithubAccountConnect();
    if ("error" in start) {
      setError(start.error);
      setBusy(false);
      return;
    }
    setDevice({ userCode: start.userCode, url: start.verificationUri });
    const deadline = Date.now() + start.expiresIn * 1000;
    const poll = async () => {
      const r = await completeGithubAccountConnect(start.deviceCode);
      if (r.status === "connected") {
        setDevice(null);
        setBusy(false);
        setLogin(r.login);
        void loadRepos();
        return;
      }
      if (r.status === "error") {
        setError(r.message);
        setDevice(null);
        setBusy(false);
        return;
      }
      if (Date.now() > deadline) {
        setError("Code expired — try connecting again.");
        setDevice(null);
        setBusy(false);
        return;
      }
      const wait = (r.status === "slow_down" ? r.interval : start.interval) * 1000;
      pollTimer.current = setTimeout(poll, wait);
    };
    pollTimer.current = setTimeout(poll, start.interval * 1000);
  }

  function cancelConnect() {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = null;
    setDevice(null);
    setBusy(false);
  }

  if (loadFailed)
    return (
      <div className="flex flex-col gap-2">
        <Label id="github-repository-label" htmlFor="github-repository-picker">
          Repository <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <p className="text-[13px] text-muted-foreground" role="status">
          Couldn&apos;t load your repositories. Try again, or continue without one.
        </p>
        <div>
          <Button variant="outline" size="sm" onClick={loadStatus}>
            Try again
          </Button>
        </div>
      </div>
    );
  if (configured === null) return null; // still loading status
  // No GitHub OAuth app configured: say so plainly (the repo is optional, so Create still works).
  if (!configured)
    return (
      <div className="flex flex-col gap-2">
        <Label id="github-repository-label" htmlFor="github-repository-picker">
          Repository <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <p className="text-[13px] text-muted-foreground">
          GitHub isn&apos;t configured on this deployment.
        </p>
      </div>
    );

  return (
    <div className="flex flex-col gap-3">
      {/* Label and the connected account share ONE row (owner, 2026-10-29): a separate account row
          pushed "Create my pod" below the fold on a phone. Disconnect/reconnect is account-wide, so it
          lives only in Settings — not linked from here. */}
      <div className="flex items-center justify-between gap-2">
        <Label id="github-repository-label" htmlFor="github-repository-picker">
          Repository <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        {login && (
          <span
            aria-label={`GitHub connected as @${login}`}
            className="inline-flex min-w-0 items-center gap-1.5 truncate text-[13px] font-medium text-foreground"
          >
            <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden /> @{login}
          </span>
        )}
      </div>

      {!login ? (
        <>
          <p className="text-[13px] text-muted-foreground">
            Connect GitHub to choose a repository — or skip it and add one later from the pod&apos;s Settings.
          </p>
          {device ? (
            <>
              <GithubDevicePanel userCode={device.userCode} verificationUri={device.url} />
              <div>
                <Button variant="outline" size="sm" onClick={cancelConnect}>
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <div>
              <Button
                pending={busy} pendingLabel="Connecting…"
                variant="outline"
                size="sm"
                onClick={webFlow ? connectWeb : connect}
                disabled={busy}
              >
                Connect GitHub
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          {repos === null ? (
            <p className="text-[13px] text-muted-foreground" role="status">
              Loading repositories…
            </p>
          ) : (
            <RepoPicker
              repos={repos}
              value={selected}
              onChange={pick}
              placeholder="Search repositories…"
              triggerId="github-repository-picker"
              labelledBy="github-repository-label"
              clearable
            />
          )}
          {repos !== null && repos.length === 0 && (
            <p className="text-[13px] text-muted-foreground">
              No repositories found. Reconnect and try again.
            </p>
          )}
        </>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
