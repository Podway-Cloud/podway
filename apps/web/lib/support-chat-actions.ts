"use server";

import { requireUser } from "./session";
import { getPodService } from "./pod-service";
import { chatwootConfig, chatwootIdentifierHash } from "./support-identity";

export interface SupportChatSession {
  url: string;
  websiteToken: string;
  user: { id: string; email: string; name: string; identifierHash: string };
  pods: number;
}

/** What the Support item needs to open the chat for the signed-in user (null: support chat is off —
 * self-host, or not configured). Called on the click, so no page pays for it. */
export async function supportChatSession(): Promise<SupportChatSession | null> {
  const user = await requireUser();
  const cfg = chatwootConfig();
  if (!cfg) return null;
  const pods = (await getPodService().listPods(user.id).catch(() => [])).length;
  return {
    url: cfg.url,
    websiteToken: cfg.websiteToken,
    user: { id: user.id, email: user.email, name: user.name, identifierHash: chatwootIdentifierHash(user.id, cfg.secret) },
    pods,
  };
}
