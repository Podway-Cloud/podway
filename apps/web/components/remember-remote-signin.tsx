"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { remoteSigninFlag } from "@/lib/remote-signin-flag";

/** Remembers `?remote_signin=1` for the tab on whatever page the link lands (lib/remote-signin-flag). */
export default function RememberRemoteSignin() {
  const pathname = usePathname();
  useEffect(() => void remoteSigninFlag(), [pathname]);
  return null;
}
