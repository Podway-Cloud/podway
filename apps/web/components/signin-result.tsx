"use client";

import { useEffect } from "react";
import { reportSigninResult } from "@/lib/track";

/** After a Google/GitHub round trip the browser does a full page load; report how it ended (sign_in_result). */
export default function SigninResult(): null {
  useEffect(() => reportSigninResult(), []);
  return null;
}
