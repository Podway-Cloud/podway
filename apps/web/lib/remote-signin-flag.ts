/**
 * The `?remote_signin=1` flag ("Sign in through your pod", agent-credentials). A create link can carry
 * it from the FIRST wizard screen, so it is remembered for this tab: the URL wins, and once seen it is
 * kept in sessionStorage — which survives the gallery click, the sign-in round trip and the redirect to
 * the new pod's page even where a hop drops the query. Client only; false on any storage error.
 */
const KEY = "podway.remote_signin";

export function remoteSigninFlag(): boolean {
  try {
    if (new URLSearchParams(window.location.search).get("remote_signin") === "1") {
      sessionStorage.setItem(KEY, "1");
      return true;
    }
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
