import { FREE_OFFER } from "./free-offer";
import { POD_TIERS } from "@podway/shared/tiers";

// Brief. Reader: a developer who wants Claude Code on a cloud machine, with Beam's coding-agent VMs already open
// in a tab. Question: "Why not just use Beam?" Modelled on: GTM's final text (owner-approved "Ship both",
// 2026-12-06), from beam.cloud/pricing, /use-cases/coding-agents, /blog/claude-code-cloud and docs.beam.cloud
// (VM overview, lifecycle, networking, storage), read 2026-12-06. Next step: start a pod and Connect Claude.
// Beam math: 2 vCPU x $0.011 + 4 GiB x $0.0055 = $0.044/h x 720 h = $31.68 (Beam's own blog shows $31.68).
// Podway facts from the repo: POD_TIERS.m (2 vCPU / 4 GB), mini (from), FREE_OFFER; Remote Control reconnects
// after a restart or network drop; login-expiry warnings 7/3/2/1 days ahead; nightly backups 7+4 restored by
// Podway on request. Rewritten to GTM's FINAL text 3/3 (2026-12-06): sections + steps, 5-row table, sources inline.
// GTM's ### headings ship as ## (the body renderer's only heading level).
// Never name our infrastructure provider.

const medium = POD_TIERS.m;
const mini = POD_TIERS.mini.monthlyUsd;

export const COMPARE_BEAM = {
  slug: "beam",
  title: "Beam vs Podway",
  metaTitle: "Beam vs Podway: Claude Code on a cloud VM or always-on",
  description:
    "Beam gives developers fast cloud VMs you drive from a terminal. Podway gives Claude Code a computer that stays on, run from the Claude app on your phone.",
  checked: "2026-12-06",
  body: `Beam and Podway both give Claude Code a cloud computer that stays on. On Beam, you set Claude up yourself over SSH, and 2 vCPU and 4 GiB cost [about $32 a month](https://www.beam.cloud/pricing); on Podway, you press Connect Claude, and the same size costs $${medium.monthlyUsd} a month.

## The first ten minutes

**On Beam** ([their own guide](https://www.beam.cloud/blog/claude-code-cloud)):

1. Install the \`beam\` CLI and create a VM. Pick the Shared tier; new accounts start on Performance.
2. Connect over SSH. You connect as root.
3. Start tmux, start Claude Code, and sign in to Claude.
4. For runs without permission prompts, create a normal user first. Claude Code refuses that mode as root.
5. To reach it from your phone, start Remote Control inside tmux.
6. Check the idle settings, so the VM does not pause in the middle of a task.

**On Podway:**

1. Sign in on the web and create a pod.
2. Press Connect Claude and sign in to Claude once.
3. Open the session in the Claude app.

## The next morning

Say last night you asked Claude to add a feature and keep the dev server running. On both, the machine and its files are still there. The difference is the connection. On Beam, if the VM restarted, you SSH in and start Claude and Remote Control again in tmux. On Podway, Remote Control reconnects by itself after a restart or a network drop. Podway also warns you days before your Claude login expires.

## Permission prompts

A Podway pod runs Claude with permission prompts off, so it does not stop to ask before each command. Claude runs on the pod, not on your laptop, so your laptop's files and browser are out of its reach. On Beam, you choose, and you need the normal user from step 4.

## Price

Beam bills per second while the VM runs. 2 vCPU and 4 GiB on the Shared tier, on 24/7, is about $32 a month. Plans start at $20 a month and include $20 of credit. A paused VM keeps its memory, and you pay no compute while it is paused.

Podway is a flat monthly price. ${medium.cpus} vCPU and ${medium.memoryGb} GB is $${medium.monthlyUsd} a month, and pods start at $${mini}. A suspended pod costs $1 a month: the disk is kept, and running programs stop. ${FREE_OFFER}

On both, the AI work uses your own Claude account.

| | Beam | Podway |
|---|---|---|
| 2 vCPU / 4 GB, on 24/7 | About $32/month, per second | $${medium.monthlyUsd}/month, flat |
| Setup | CLI, SSH, tmux, you sign in Claude | Connect Claude button |
| From your phone | You start Remote Control | Set up; reconnects after a restart or network drop |
| Pause | Memory saved, no compute charge | Suspend for $1/month; programs stop |
| Backups | Snapshots you take | Nightly; 7 daily and 4 weekly copies, restored by us on request |

## Which one I'd pick

If you already live in a terminal and want snapshots, forks or a [limit on which hosts the VM can reach](https://docs.beam.cloud/), Beam gives you more control, and it is a strong tool. If you want to give Claude a task from your phone and not look after the machine, Podway is less setup and costs less for the same size.`,
  ctaLine: `Want Claude Code on a computer that stays on? Press Connect Claude and sign in once. ${FREE_OFFER}`,
  cta: { label: "Start free", href: "/start?ref=compare-beam" },
} as const;
