"use client";
import { createAuthClient } from "better-auth/react";
import { passkeyClient } from "@better-auth/passkey/client";

/** Browser auth client. Talks to /api/auth on the same origin. The passkey plugin is always on the
 * client; the server only serves its routes when passkeys are enabled (isPasskeyEnabled). */
export const authClient = createAuthClient({ plugins: [passkeyClient()] });
