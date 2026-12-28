/**
 * The app pod landing's AI admin card (owner picked variant A, 2026-12-06): three jobs per app, quoted the way
 * the owner would ask the AI admin (their own Claude or ChatGPT plan), each with what they hand it. Keyed by
 * env slug. An app with no entry shows no card: a generic line sells nothing (owner: "prefer hide").
 *
 * Content rulebook (docs/runbooks/content-rulebook.md): plain words, no em dashes, no internal words, and
 * never a file upload (the agent cannot receive one from this page): "paste it, or a share link".
 * Facts: changedetection.io runs without a browser fetcher (environments/changedetection has none), so it
 * only sees pages that do not need JavaScript; OpenClaw's model key lives in the Secrets tab
 * (environments/openclaw/podway.yaml).
 */
export type AppJob = { ask: string; give: string };
export type AppJobs = { jobs: AppJob[]; note?: string };

const NOTHING = "Nothing else.";

export const APP_JOBS: Readonly<Record<string, AppJobs>> = {
  listmonk: {
    jobs: [
      { ask: "Set up sending with my SMTP details, then mail me a test.", give: "Your email service's SMTP login." },
      { ask: "Import my subscriber list and sort it into lists.", give: "Your list as a CSV: paste it, or a share link." },
      { ask: "I added my domain. Point every unsubscribe link at it.", give: NOTHING },
    ],
  },
  "uptime-kuma": {
    jobs: [
      { ask: "Watch these 5 sites and warn me if one goes down.", give: "The addresses." },
      { ask: "Send the alerts to my Telegram.", give: "A Telegram bot token." },
      { ask: "Warn me 14 days before any site's certificate runs out.", give: NOTHING },
    ],
  },
  ghost: {
    jobs: [
      { ask: "Bring my posts over from Substack.", give: "Your Substack address, or its export as a share link." },
      { ask: "Turn on newsletters with my Mailgun account.", give: "Your Mailgun key." },
      { ask: "I added my domain. Move the site to it.", give: NOTHING },
    ],
  },
  "paperless-ngx": {
    jobs: [
      { ask: "Set up tags and rules so my invoices file themselves.", give: "A few invoices, already uploaded." },
      { ask: "Pull in the PDFs people email me.", give: "An inbox's IMAP login, from your email provider." },
      { ask: "Find last year's tax papers and zip them for my accountant.", give: NOTHING },
    ],
  },
  "actual-budget": {
    jobs: [
      { ask: "Turn my bank's export into transactions, with rules for each shop.", give: "Your bank's CSV or OFX export: paste it, or a share link." },
      { ask: "Set up my monthly budget from these categories.", give: "Your categories and amounts." },
      { ask: "Show me where my money went last month.", give: NOTHING },
    ],
  },
  glance: {
    jobs: [
      { ask: "Add my news feeds and the weather for my city.", give: "The sites you read and your city." },
      { ask: "Show my own sites with a green or red light.", give: "The addresses." },
      { ask: "Track new releases of the tools I use.", give: "The tools' names." },
    ],
  },
  changedetection: {
    jobs: [
      { ask: "Watch these product pages and tell me when the price drops.", give: "The links. It works on pages that don't need JavaScript." },
      { ask: "Send the changes to my Telegram or Discord.", give: "A Telegram bot token or a Discord webhook link." },
      { ask: "Only tell me when ‘Apply now’ shows up on this page.", give: "The page's link." },
    ],
  },
  openclaw: {
    jobs: [
      { ask: "My bot doesn't answer. Find out why and fix it.", give: NOTHING },
      { ask: "Switch my assistant to my OpenAI key.", give: "Your OpenAI key, added in the Secrets tab." },
      { ask: "Check what my assistant can reach and tell me if anything is open.", give: NOTHING },
    ],
    note: "This plan is only for your AI admin. Your assistant's own replies still use its model key.",
  },
  "hermes-agent": {
    jobs: [
      { ask: "Hermes doesn't answer. Find out why and fix it.", give: NOTHING },
      { ask: "Connect Hermes to my Telegram.", give: "A bot token from @BotFather and your numeric Telegram ID, added in the Secrets tab." },
      { ask: "Check who can reach Hermes and tell me if anything is open.", give: NOTHING },
    ],
    note: "This plan is only for your AI admin. Hermes' own replies use its model key.",
  },
};
