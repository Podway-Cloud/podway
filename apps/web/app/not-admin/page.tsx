import Link from "next/link";
import { getCurrentUser } from "@/lib/session";
import { isAdmin } from "@/lib/access-rules";
import { Button } from "@/components/ui/button";

// Per-request: it names the signed-in account (prerendering it would always say "nobody").
export const dynamic = "force-dynamic";

export const metadata = { title: "Not an admin · Podway", robots: { index: false } };

/** Where /admin sends a signed-in account that is not on the admin list (owner, 2026-11-02): say which
 * account this is, so signing in with the wrong one (e.g. Google instead of GitHub) is obvious. */
export default async function NotAdmin() {
  const user = await getCurrentUser();
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-md flex-col justify-center gap-4 px-4">
      <h1 className="text-xl font-semibold">This account is not an admin</h1>
      <p className="text-[14px] text-muted-foreground">
        You are signed in as <span className="font-medium text-foreground">{user?.email ?? "nobody"}</span>. To open
        admin, sign out and sign in with the admin account.
      </p>
      {user && (
        <ul className="text-[13px] text-muted-foreground">
          <li>On the admin list: {isAdmin(user.email) ? "yes" : "no"}</li>
          <li>Email verified: {user.emailVerified ? "yes" : "no"}</li>
        </ul>
      )}
      <div className="flex gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href="/dashboard">Go to dashboard</Link>
        </Button>
      </div>
    </main>
  );
}
