import { notFoundUnlessOwner } from "@/lib/pod-owner-gate";

/** Ownership gate ABOVE loading.tsx, so a non-owner gets a real HTTP 404 (see lib/pod-owner-gate.ts). */
export default async function OwnedPodLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  await notFoundUnlessOwner((await params).slug);
  return children;
}
