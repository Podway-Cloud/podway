import { redirect } from "next/navigation";

// The backoffice home used to be the approval queue. Sign-up is open (owner, 2026-11-02): start at Users.
export default function Admin() {
  redirect("/admin/users");
}
