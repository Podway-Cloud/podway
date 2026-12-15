"use client";

import { useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { checkPublicGithubRepo } from "@/lib/actions";

/** "Any public GitHub project" launch field: paste a link, we check it is a public project. Calls
 * onSelect with "owner/name" once found, null while empty/invalid. launchPod checks it again. */
export function PublicRepoField({ initial, onSelect }: { initial: string | null; onSelect: (repo: string | null) => void }) {
  const [link, setLink] = useState(initial ? `https://github.com/${initial}` : "");
  const [state, setState] = useState<{ checking: boolean; repo: string | null; error: string | null }>({
    checking: false,
    repo: initial,
    error: null,
  });

  useEffect(() => {
    if (!link.trim()) {
      setState({ checking: false, repo: null, error: null });
      onSelect(null);
      return;
    }
    let alive = true;
    setState((s) => ({ ...s, checking: true, error: null }));
    const t = window.setTimeout(() => {
      void checkPublicGithubRepo(link).then((r) => {
        if (!alive) return;
        if ("error" in r) {
          setState({ checking: false, repo: null, error: r.error });
          onSelect(null);
        } else {
          setState({ checking: false, repo: r.repo, error: null });
          onSelect(r.repo);
        }
      });
    }, 500);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link]);

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="public-repo-link">Link to the GitHub project</Label>
      <Input
        id="public-repo-link"
        value={link}
        onChange={(e) => setLink(e.target.value)}
        placeholder="https://github.com/owner/project"
        autoComplete="off"
        spellCheck={false}
      />
      <p className="text-[13px] text-muted-foreground">Paste a link to any public project</p>
      {state.checking ? (
        <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Checking the link…
        </p>
      ) : state.error ? (
        <p role="alert" className="text-[13px] text-destructive">{state.error}</p>
      ) : state.repo ? (
        <p className="flex items-center gap-1.5 text-[13px] text-success">
          <Check className="size-3.5" /> {state.repo} — public project, found
        </p>
      ) : null}
    </div>
  );
}
