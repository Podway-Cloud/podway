"use client";

import { useEffect, useRef, useState } from "react";
import { Caveat, Source_Serif_4 } from "next/font/google";
import { TrackedLink } from "../landing-examples";
import AccountCta, { type AccountCtaState } from "@/components/account-cta";
import { OWNER_ASKS, PLACEHOLDER_ASKS, startHref } from "@/lib/landing-owner-asks";
import type { Agreement } from "@/lib/landing-agreement-presets";
import styles from "./business-landing.module.css";
import { FREE_OFFER } from "@/lib/free-offer";

const pen = Caveat({ subsets: ["latin"], weight: "600", display: "swap" });
const serif = Source_Serif_4({ subsets: ["latin"], weight: ["400", "600"], display: "swap" });

/** The top of /business (landing-agreement spec): the promise and one button, nothing to work out first. */
export default function BusinessHero({ cta }: { cta: AccountCtaState }) {
  return (
    <section className={`${styles.wrap} ${styles.heroLead}`}>
      <p className={styles.eyebrow}>a 24/7 AI employee · for teams of 1 to 20</p>
      <h1>Hire an AI that works while you sleep.</h1>
      <p className={styles.sub}>
        It works on its own cloud computer, day and night, and keeps working when your laptop is closed. You check in from the Claude app; it asks before anything goes out.
      </p>
      <div className={styles.cta}>
        <AccountCta initial={cta} className={styles.btnPrimary} signedOut={{ label: "Start free", href: startHref("business-hero") }} item="business-hero" />
      </div>
      <p className={styles.fine}>
        {FREE_OFFER} Then from <b>$4/month</b>. Runs on your Claude Pro or Max plan (from $20/month).
      </p>
    </section>
  );
}

/** Types real owner asks into the empty box as placeholder text. It never touches the value or the agreement. */
function useAskPlaceholder(active: boolean) {
  const [placeholder, setPlaceholder] = useState(PLACEHOLDER_ASKS[0]!);
  useEffect(() => {
    if (!active) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let alive = true;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      for (let k = 0; alive; k = (k + 1) % PLACEHOLDER_ASKS.length) {
        const ask = PLACEHOLDER_ASKS[k]!;
        for (let i = 1; i <= ask.length && alive; i++) {
          setPlaceholder(ask.slice(0, i));
          await sleep(38);
        }
        await sleep(2200);
      }
    })();
    return () => {
      alive = false;
    };
  }, [active]);
  return placeholder;
}

/**
 * Real asks, then the box. The agreement is hidden until the visitor presses "Write my agreement"
 * (owner, 2026-11-01: an agreement that changed by itself was too confusing).
 */
export function OwnerAsks() {
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [agreement, setAgreement] = useState<{ agreement: Agreement; parts: number; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const paper = useRef<HTMLElement>(null);
  /** Bumped when the request changes or a new write starts, so a late answer to an old request is dropped. */
  const writeId = useRef(0);
  const placeholder = useAskPlaceholder(!focused && !text);

  /** A changed request must never keep, or later receive, the old agreement and its id. */
  const changeText = (value: string) => {
    writeId.current++;
    setText(value);
    setAgreement(null);
    setBusy(false);
    setError(null);
  };

  const write = async () => {
    const t = text.trim();
    if (!t) {
      box.current?.focus();
      return;
    }
    if (busy) return;
    const id = ++writeId.current;
    setBusy(true);
    setError(null);
    setAgreement(null);
    try {
      const res = await fetch("/api/landing/agreement", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: t }) });
      const j = (await res.json()) as { id?: string; agreement?: Agreement; error?: string };
      if (id !== writeId.current) return;
      if (!res.ok || !j.agreement || !j.id) throw new Error(j.error ?? "We could not write your job description just now. Please try again.");
      for (let part = 1; part <= 3 && id === writeId.current; part++) {
        setAgreement({ agreement: j.agreement, parts: part, id: j.id });
        if (part === 1) requestAnimationFrame(() => paper.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
        if (part < 3) await new Promise((r) => setTimeout(r, 380));
      }
    } catch (e) {
      if (id === writeId.current) setError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
    } finally {
      if (id === writeId.current) setBusy(false);
    }
  };

  return (
    <section id="hire" className={`${styles.band} ${styles.tint}`}>
      <div className={styles.wrap}>
        <h2 className={styles.secH}>What owners want off their desk.</h2>
        <p className={styles.secP}>From real 2026 job posts by small businesses.</p>
        <div className={styles.marquee} aria-label="Quotes from job posts">
          <ul className={styles.marqueeTrack}>
            {[...OWNER_ASKS, ...OWNER_ASKS].map((a, i) => (
              <li key={`${a.id}-${i}`} className={styles.askCard} aria-hidden={i >= OWNER_ASKS.length || undefined}>
                <blockquote>&ldquo;{a.quote}&rdquo;</blockquote>
                <p className={styles.askWho}>— {a.who}</p>
              </li>
            ))}
          </ul>
        </div>

        <div className={styles.askPanel}>
          <label htmlFor="hire-ask" className={styles.askLabel}>What would you hand over first? Say it in your own words.</label>
          <textarea
            id="hire-ask"
            ref={box}
            rows={3}
            maxLength={600}
            aria-describedby="hire-ask-privacy"
            className={styles.askBox}
            placeholder={placeholder}
            value={text}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(e) => changeText(e.target.value)}
          />
          <button type="button" className={styles.btnPrimary} onClick={write} disabled={busy}>
            {busy ? "Writing your job description…" : "Write job description →"}
          </button>
          <p id="hire-ask-privacy" className={styles.askNote}>
            We keep what you write for 90 days and send it to an AI service. <a href="/privacy">Privacy Policy</a>
          </p>
          {error && <p className={styles.askError} role="alert">{error}</p>}
          {agreement && (
            <aside ref={paper} className={`${styles.paper} ${serif.className}`} aria-live="polite" aria-label="Job description">
              <div className={styles.paperKicker}>Job description<br />for your new AI employee</div>
              <h3 className={styles.paperRole}>{agreement.agreement.title}</h3>
              <AgreementText a={agreement.agreement} parts={agreement.parts} />
              {agreement.parts >= 3 && (
                <>
                  <p className={styles.paperNeeds}>Needs a Claude Pro or Max plan (from $20/month, paid to Anthropic).</p>
                  <div className={styles.signRow}>
                    <span>Signed, the owner</span>
                    <TrackedLink
                      className={`${styles.signBtn} ${pen.className}`}
                      href={`${startHref("business-hero")}&agreement=${agreement.id}`}
                      eventName="landing_primary_cta"
                      item="business-hero-sign"
                    >
                      Sign &amp; hire
                    </TrackedLink>
                  </div>
                </>
              )}
            </aside>
          )}
        </div>
      </div>
    </section>
  );
}

function AgreementText({ a, parts }: { a: Agreement; parts: number }) {
  const show = (n: number) => ({ opacity: parts >= n ? 1 : 0, transition: "opacity .35s ease" });
  const clauses: [number, string, string][] = [
    [1, "The job.", a.job],
    [2, "How the AI works.", a.how_it_works],
    [3, "What the AI needs from you.", a.needs],
    [3, "Pay.", `$4 a month for the AI's computer (a pod). ${FREE_OFFER}`],
  ];
  return (
    <ol className={styles.paperClauses}>
      {clauses.map(([n, head, body], i) => (
        <li key={head} className={styles.clause} style={show(n)}>
          <span className={styles.clauseNo}>{i + 1}</span>
          <p><b>{head}</b> {body}</p>
        </li>
      ))}
    </ol>
  );
}
