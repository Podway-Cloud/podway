import { redirect } from "next/navigation";

/** The old "waiting for approval" page. Sign-up is open (owner, 2026-11-02), so an old link goes on. */
export default function Pending() {
  redirect("/dashboard");
}
