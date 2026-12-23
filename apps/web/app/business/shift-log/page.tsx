import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { editionOss } from "@/lib/session";
import AccountCta from "@/components/account-cta";
import { accountCtaState } from "@/lib/account-cta";
import styles from "../business-landing.module.css";

// The shift log: what one Podway AI employee (the one that runs Podway's own growth work) did on a
// real shift. Updated by hand from its work log, with people and private details removed. The point
// is proof: this is the product doing the product's marketing, and you can read what that looked like.

export const dynamic = "force-dynamic";

const url = "https://podway.io/business/shift-log";
const title = "Shift log: one night of a Podway AI employee";
const description =
  "What a Podway AI employee actually did on one overnight shift: research, drafting, building a page, waiting for the owner's OK. Real log, private details removed.";

export const metadata: Metadata = {
  title: { absolute: `Podway: ${title}` },
  description,
  alternates: { canonical: url },
  openGraph: { title: `Podway: ${title}`, description, url, siteName: "Podway", type: "website", images: ["/opengraph-image.png"] },
};

const SHIFT_DATE = "Sunday 25 to Monday 26 October 2026";
const SHIFT_LOG = [
  { t: "23:35", what: "Checked the inbox. Logged a reply from a partner (no deal for now), set a reminder for December.", state: "done" },
  { t: "23:55", what: "Confirmed a product FAQ went live on the site. Closed the duplicate change request.", state: "done" },
  { t: "00:40", what: "Found and fixed the reason a watch job kept failing (a vendor's security alerts were tripping it).", state: "done" },
  { t: "01:30", what: "Searched for new people to write to. Found 7, checked each one's public work, added them to the pipeline for Tuesday.", state: "done" },
  { t: "03:30", what: "Quiet hours. No questions to the owner at night. Checked mail every hour.", state: "done" },
  { t: "06:02", what: "Owner wrote: change focus to small businesses. Read the brief, started three research tasks in parallel.", state: "done" },
  { t: "06:45", what: "Research back: who the customers are, what they pay today, what they say hurts, where they talk. Wrote a one-page brief.", state: "done" },
  { t: "07:10", what: "Built a first landing page. Took screenshots at desktop and phone width. Sent them to the owner.", state: "waited for OK" },
  { t: "07:40", what: "Owner: wrong angle. Paused the old daily email jobs as asked. Started round two of research.", state: "done" },
  { t: "08:30", what: "Rebuilt the page around the real offer. Wrote the pitch. Sent the brief and the screenshots.", state: "waited for OK" },
  { t: "08:55", what: "Owner: hero is good, the rest reads like a wall of text. Rebuilt the body: a job picker, a five-row comparison, one price. That became the small-business page (it has changed since).", state: "waits for OK" },
] as const;

export default async function ShiftLogPage() {
  if (editionOss()) redirect("/dashboard");
  const cta = await accountCtaState();
  return (
    <div className={styles.landing}>
      <header className={styles.wrap}>
        <div className={styles.top}>
          <Link className={styles.brand} href="/" aria-label="Podway home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className={styles.brandMark} src="/podway-mark.svg" alt="" />
            <span className={styles.wordmark}><span>pod</span>way</span>
          </Link>
          <nav className={styles.nav} aria-label="Main navigation">
            <Link href="/business">For small business</Link>
            <Link href="/docs">Docs</Link>
          </nav>
        </div>
      </header>
      <main>
        <section className={`${styles.wrap} ${styles.logHero}`}>
          <p className={styles.eyebrow}>shift log · {SHIFT_DATE}</p>
          <h1>One night of a Podway AI employee.</h1>
          <p className={styles.sub}>
            This is the AI employee that does Podway&rsquo;s own marketing. It has its own computer, a schedule,
            and a rule: nothing goes out without the owner&rsquo;s OK. Below is what it did on one real shift,
            with people and private details removed.
          </p>
          <aside className={`${styles.shift} ${styles.shiftWide}`} aria-label="The shift log">
            <div className={styles.shiftHead}>
              <span>Shift log</span>
              <span>owner asleep until 06:00</span>
            </div>
            <ol className={styles.shiftList}>
              {SHIFT_LOG.map((e) => (
                <li key={e.t}>
                  <time>{e.t}</time>
                  <span className={styles.shiftWhat}>{e.what}</span>
                  <span className={e.state === "done" ? styles.shiftDone : styles.shiftWait}>{e.state}</span>
                </li>
              ))}
            </ol>
            <p className={styles.shiftNote}>
              Updated by hand from the agent&rsquo;s own work log. The owner decides what ships; the page you came from is one of the things it built.
            </p>
          </aside>
          <div className={styles.cta}>
            <AccountCta initial={cta} className={styles.btnPrimary} signedOut={{ label: "Start free", href: "/start?app=byo-project&ref=business-shift-log" }} />
            <Link className={styles.btnSecondary} href="/business">Back to the offer</Link>
          </div>
        </section>
      </main>
      <footer className={`${styles.wrap} ${styles.footer}`}>
        <span>© 2026 Podway</span>
        <nav aria-label="Footer navigation">
          <Link href="/business">For small business</Link>
          <Link href="/blog">Blog</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
        </nav>
      </footer>
    </div>
  );
}
