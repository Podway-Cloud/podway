import { notFound } from "next/navigation";
import { getChatChannel } from "@/lib/chat-actions";
import { CharterDocument } from "@/components/charter-document";

export const dynamic = "force-dynamic";
export const metadata = { title: "Charter" };

/** The charter as a document the owner reads in full (owner, 2026-11-06). */
export default async function CharterPage({ params }: { params: Promise<{ channel: string }> }) {
  const { channel } = await params;
  const d = await getChatChannel(channel); // requireUser + owner scope inside
  if (!d || !d.charter) notFound();
  return <CharterDocument channelId={d.channel.id} name={d.channel.name} goal={d.channel.goal} charter={d.charter} />;
}
