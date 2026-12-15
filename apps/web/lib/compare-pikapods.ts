import { FREE_OFFER } from "./free-offer";
import { POD_TIERS } from "@podway/shared/tiers";

// Brief. Reader: someone pricing managed hosting for one open-source app, with PikaPods already open in a tab.
// Question: "Why pay more than PikaPods?" Modelled on: GTM's v2 draft (owner-approved 2026-12-03) from
// pikapods.com (home, /apps) and help.pikapods.com (faq/apps, faq/account, faq/technical, manage/backup,
// manage/debug), fetched 2026-12-03; 132 apps counted on their list, said as "100+". Next step: start the same app.
// Podway facts from the repo: POD_TIERS (Mini $4, Small $7), the app counts from the live catalog (42 offered,
// 16 with minSize s on 2026-12-03; v2 said 49/17, which counts the 7 hidden manifests), the weekly safe
// update + rollback + email and app watch (openspec control-plane: Automatic app updates), nightly backups 7+4
// restored by Podway on request, one custom domain per pod with HTTPS. Never name our infrastructure provider.
// Dev fact-check edits to v2: the lead names what Podway itself does (the AI admin is optional, on the user's
// own plan); "most apps $4 or $7" → the exact split plus the free pod; majors "never automatic" (as /host pages).

const mini = POD_TIERS.mini.monthlyUsd;
const small = POD_TIERS.s.monthlyUsd;

export const COMPARE_PIKAPODS = {
  slug: "pikapods",
  title: "PikaPods vs Podway",
  metaTitle: "PikaPods vs Podway: cheaper host or handled upkeep",
  description:
    "PikaPods is the cheaper host, from $1.80 a month. Podway updates your app safely every week, restarts it if it goes down, and adds an optional AI admin.",
  checked: "2026-12-03",
  /** Counts come from the catalog the create page shows, so the table never drifts from it. */
  body: ({ apps, smallApps }: { apps: number; smallApps: number }) => `**PikaPods is the cheaper host. Podway handles updates and outages for you, and an optional AI admin helps you fix the app.**

PikaPods is a good, honest host. It runs more than 100 open-source apps from $1.80 a month, bills by the hour and gives you $5 of credit to start. Updates are managed for you: they test each release in staging and roll it out within about a week.

The difference shows up on a bad day. On PikaPods, if an update breaks your app, you read the logs, restart the pod, or open a support ticket. Their help pages say replies come "within a few hours on working days", and questions about how the app itself works are not covered. Backups go to S3 storage you set up, and a restore is done from the command line with Restic.

On Podway, updates are safe by default. Once a week Podway takes a snapshot, installs a settled new version, and puts the old one back if the health check fails. It checks your app every 5 minutes, restarts it if it goes down and emails you. If you connect Claude or ChatGPT on your own plan, your AI admin reads the logs and finds the cause with you, at any hour.

| | PikaPods | Podway |
|---|---|---|
| Starting price | $1.80/month, $5 credit | From $${mini}/month, $${small} for ${smallApps} of the ${apps} apps. ${FREE_OFFER} |
| App catalog | 100+ apps | ${apps} apps |
| Updates | Managed, staged, about a week after release | Weekly safe update, snapshot first; new major versions are never automatic |
| Roll back a bad update | Not described in their help pages | Automatic if the health check fails |
| Backups | Nightly to your own S3, restore by command line | Nightly encrypted, 7 daily + 4 weekly, snapshot before every update; restores on request |
| Down alerts | Not described as a current feature | Check every 5 min, restart + email |
| Help with app problems | Email/ticket, working days; app features not covered | AI admin on your own Claude or ChatGPT plan, any hour |
| Custom domain | Yes | Yes, one per pod, automatic HTTPS |

**Pick PikaPods if** you want the lowest price and you are happy to fix problems yourself. **Pick Podway if** you want upgrades and outages handled for you.`,
  sources: [
    { label: "pikapods.com", href: "https://www.pikapods.com/" },
    { label: "PikaPods apps", href: "https://www.pikapods.com/apps" },
    { label: "PikaPods help", href: "https://help.pikapods.com/" },
  ],
  ctaLine: "Pick the app you would run on PikaPods. Podway sets it up for you.",
  cta: { label: "Start free with the same app", href: "/start?tab=apps&ref=compare-pikapods" },
} as const;
