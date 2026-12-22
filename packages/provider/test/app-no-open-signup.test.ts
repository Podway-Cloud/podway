import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Vaultwarden must not let anyone register once its address is public (custom domain). Sign-up is off;
 * the owner invites their own email from /admin with the generated ADMIN_TOKEN (Argon2-hashed in .env). */
const ENV = join(__dirname, "../../../environments/vaultwarden");

describe("vaultwarden has no open sign-up", () => {
  it("compose turns sign-up off and wires the hashed admin token", () => {
    const compose = readFileSync(join(ENV, "compose.yaml"), "utf8");
    expect(compose).toMatch(/^\s+SIGNUPS_ALLOWED:\s*"false"\s*$/m);
    expect(compose).toMatch(/^\s+ADMIN_TOKEN:\s*\$\{ADMIN_TOKEN_HASH:-\}\s*$/m);
  });

  it("limiters key on X-Real-IP, which podway-gateway sets to the trusted visitor (client copies dropped)", () => {
    expect(readFileSync(join(ENV, "compose.yaml"), "utf8")).toMatch(/^\s+IP_HEADER:\s*X-Real-IP\s*$/m);
  });

  it("podway.yaml generates ADMIN_TOKEN and setup writes only its hash", () => {
    const spec = readFileSync(join(ENV, "podway.yaml"), "utf8");
    expect(spec).toMatch(/- key: ADMIN_TOKEN\n\s+description: .*\n\s+generate: true/);
    expect(spec).toContain("argon2Sync");
    expect(spec).toContain("ADMIN_TOKEN_HASH='%s'");
  });
});

/** Firefly III (Laravel) trusts the proxy in front; the gateway sends a single-address X-Forwarded-For. */
describe("firefly-iii trusts the gateway's X-Forwarded-For", () => {
  it("compose trusts the proxy (the gateway's one-address chain makes leftmost the visitor)", () => {
    const compose = readFileSync(join(__dirname, "../../../environments/firefly-iii/compose.yaml"), "utf8");
    expect(compose).toMatch(/^\s+- TRUSTED_PROXIES=\*\*\s*$/m);
  });
});

/** Open WebUI makes the FIRST person who signs up the admin, even with ENABLE_SIGNUP=false. The env
 * creates the admin at startup (WEBUI_ADMIN_EMAIL + WEBUI_ADMIN_PASSWORD from the generated
 * ADMIN_PASSWORD) so that first sign-up never exists, and compose refuses to start without it. */
const OWUI = join(__dirname, "../../../environments/open-webui");

describe("open-webui has no open sign-up or first-visitor admin", () => {
  it("compose seeds the admin, turns sign-up off and refuses an empty admin password", () => {
    const compose = readFileSync(join(OWUI, "compose.yaml"), "utf8");
    expect(compose).toMatch(/^\s+ENABLE_SIGNUP:\s*"false"\s*$/m);
    expect(compose).toMatch(/^\s+DEFAULT_USER_ROLE:\s*"pending"\s*$/m);
    expect(compose).toMatch(/^\s+WEBUI_ADMIN_EMAIL:\s*"\S+@\S+"\s*$/m);
    expect(compose).toMatch(/^\s+WEBUI_ADMIN_PASSWORD:\s*\$\{ADMIN_PASSWORD:\?[^}]*\}\s*$/m);
    expect(compose).toMatch(/^\s+WEBUI_SECRET_KEY:\s*\$\{WEBUI_SECRET_KEY:\?[^}]*\}\s*$/m);
  });

  it("podway.yaml generates ADMIN_PASSWORD and setup always writes one plus a secret key", () => {
    const spec = readFileSync(join(OWUI, "podway.yaml"), "utf8");
    expect(spec).toMatch(/- key: ADMIN_PASSWORD\n\s+description: .*\n\s+generate: true/);
    expect(spec).toContain('"${ADMIN_PASSWORD:-$(openssl rand -hex 12)}"');
    expect(spec).toMatch(/WEBUI_SECRET_KEY=%s[\s\S]*"\$\(openssl rand -hex 32\)"/);
  });
});

/** No catalog app lets the FIRST visitor become admin (or sign in with a default). Each env below declares
 * a generated ADMIN_PASSWORD (Secrets tab), setup always writes one to .env (local random fallback), and
 * the app's own lock uses it. API bootstraps run right after the first deploy and STOP the app if they
 * fail, so the open setup screen / default login never serves (wallabag's pattern). */
const env = (app: string, file: string) =>
  readFileSync(join(__dirname, "../../../environments", app, file), "utf8");

const LOCKED = ["umami", "glance", "uptime-kuma", "metabase", "ghost", "actual-budget", "listmonk", "password-pusher", "checkmate", "dolibarr", "headscale", "kener", "docuseal", "heyform", "dify", "discourse", "signoz"];

describe.each(LOCKED)("%s: generated admin password", (app) => {
  it("declares a generated ADMIN_PASSWORD secret and setup always writes one", () => {
    const spec = env(app, "podway.yaml");
    expect(spec).toMatch(/- key: ADMIN_PASSWORD\n\s+description: .*\n\s+generate: true/);
    expect(spec).toMatch(/ADMIN_PASSWORD=%s[^\n]*"\$\{ADMIN_PASSWORD:-\$\(openssl rand -hex 12\)\}"/);
  });
  it("kickoff tells the owner where the password lives", () => {
    expect(env(app, "podway.yaml")).toMatch(/password is the\s+ADMIN_PASSWORD\s+secret/);
  });
});

/** Bootstraps that call the app's own API after deploy: [app, the call that locks it]. */
const API_LOCKS: [string, RegExp][] = [
  // Umami seeds admin/umami: sign in with the default and change it.
  ["umami", /"password":"umami"[\s\S]*currentPassword:"umami",newPassword:\$p[\s\S]*\/api\/me\/password/],
  // Uptime Kuma: the socket `setup` event creates the first (and only) admin.
  ["uptime-kuma", /s\.emit\("setup","admin",process\.env\.PW/],
  // Metabase: /api/setup with the setup-token.
  ["metabase", /"setup-token"[\s\S]*email:"admin@example\.com",password:\$p[\s\S]*\/api\/setup/],
  // Ghost: the owner via the setup API.
  ["ghost", /email:"admin@example\.com",password:\$p[\s\S]*\/ghost\/api\/admin\/authentication\/setup\//],
  // Actual: the server password via bootstrap.
  ["actual-budget", /\{password:\$p\}[\s\S]*\/account\/bootstrap/],
  // Password Pusher: a rails runner makes admin@example.com an admin (password on stdin), before its
  // first-run page (which makes the first account admin) can be reached.
  ["password-pusher", /printf '%s\\n' "\$PW" \| docker compose -p password-pusher exec -T password-pusher bundle exec rails runner\s+'exit if User\.any\?; pw=\$stdin\.gets[^']*email:"admin@example\.com"[^']*admin:true/],  // Checkmate: whoever registers FIRST is superadmin. The register API (body nested as {user:{…}}) makes the
  // owner's superadmin, the stored hash is set to ADMIN_PASSWORD (its password rule refuses the generated
  // hex), and a superadmin sign-in with ADMIN_PASSWORD must succeed — else someone else got there first.
  ["checkmate", /printf '%s\\n' "\$PW" \| docker compose -p checkmate exec -T checkmate node[\s\S]*call\("\/register", \{ user: \{[^}]*email[^}]*\} \}\)[\s\S]*bcrypt\.hashSync\(pw, 10\)[\s\S]*call\("\/login", \{ email, password: pw \}\)[\s\S]*includes\("superadmin"\)/],
  // Kener: the sign-in page's "signup" action makes the FIRST account the owner. Setup posts it with a throwaway
  // password (Kener's rule refuses the generated hex), sets the stored hash to ADMIN_PASSWORD with the app's
  // bcrypt, and passes only with one user who is the owner and a real sign-in that lands in /manage/.
  ["kener", /printf '%s\\n' "\$PW" \| docker compose -p kener exec -T kener node[\s\S]*if \(count\(\) === 0\)[\s\S]*post\("signup"[\s\S]*bcrypt\.hash\(pw, 10\)[\s\S]*post\("login", \{ email, password: pw \}\)[\s\S]*count\(\) !== 1 \|\| u\?\.is_owner !== "YES" \|\| login\.type !== "redirect"/],
  // HeyForm: registration is closed from the first start, so setup makes the owner's user with the app's own
  // schema (only while there are no users) and proves a GraphQL sign-in with ADMIN_PASSWORD and one user.
  ["heyform", /printf '%s\\n' "\$PW" \| docker compose -p heyform exec -T heyform node[\s\S]*if \(\(await User\.countDocuments\(\)\) === 0\) await User\.create\(\{[^}]*email, password: await bcrypt\.hash\(pw, 10\)[\s\S]*query login[\s\S]*n !== 1 \|\| res\.data\?\.login !== true/],
  // Discourse: the first admin would confirm by email (none on the pod), so a rails runner makes it directly
  // (password via env, script on stdin) and locks the forum invite-only; then a real CSRF + session sign-in.
  ["discourse", /PW="\$PW" docker compose -p discourse exec -T -u discourse -w \/var\/www\/discourse -e PW discourse\s+bundle exec rails runner - < admin\.rb[^\n]*grep -qx 'users=1 admins=1'[\s\S]*"\$B\/session"[\s\S]*current_user\.admin\)" = true \]/],
  // SigNoz: whoever registers first owns the only organisation. Register with a throwaway password (its rule
  // refuses the hex), set the hash to ADMIN_PASSWORD, and prove a sign-in that reads the signed-in user.
  ["signoz", /\/api\/v1\/register"[\s\S]*PW="\$PW" docker compose -p signoz exec -T -e PW metastore psql[^\n]*< config\/admin-password\.sql \| grep -qx 'updated=1'[\s\S]*\/api\/v2\/sessions\/email_password[\s\S]*\/api\/v2\/users\/me[^\n]*\.data\.email == "admin@example\.com"/],
];

describe.each(API_LOCKS)("%s: admin created at setup, app stopped if that fails", (app, call) => {
  it("the last setup step makes the admin with ADMIN_PASSWORD and stops the app on failure", () => {
    const spec = env(app, "podway.yaml");
    const setup = spec.slice(spec.indexOf("\nsetup:\n"), spec.indexOf("\nkickoff:"));
    const steps = setup.split(/\n  - /);
    const last = steps[steps.length - 1];
    expect(steps[steps.length - 2]).toContain("bin/app-admin.sh deploy");
    expect(last).toContain("PW=\"$(sed -n 's/^ADMIN_PASSWORD=//p' .env)\"");
    expect(last).toMatch(call);
    expect(last).toMatch(new RegExp(`\\|\\| \\{ docker compose -p ${app} stop ${app};[^}]*false; \\}\\s*$`));
  });
});

describe("ghost: the owner can sign in without mail", () => {
  it("turns off the emailed new-device code (no mail on the pod)", () => {
    expect(env("ghost", "compose.yaml")).toMatch(/^\s+- security__staffDeviceVerification=false\s*$/m);
  });
});

describe("glance: the dashboard needs a sign-in", () => {
  it("glance.yml sets auth from .env and compose refuses to start without the values", () => {
    const cfg = env("glance", "glance.yml");
    expect(cfg).toMatch(/^auth:\n\s+secret-key: \$\{GLANCE_SECRET_KEY\}\n\s+users:\n\s+admin:\n\s+password: \$\{ADMIN_PASSWORD\}\s*$/m);
    const compose = env("glance", "compose.yaml");
    expect(compose).toMatch(/^\s+ADMIN_PASSWORD:\s*\$\{ADMIN_PASSWORD:\?[^}]*\}\s*$/m);
    expect(compose).toMatch(/^\s+GLANCE_SECRET_KEY:\s*\$\{GLANCE_SECRET_KEY:\?[^}]*\}\s*$/m);
    expect(env("glance", "podway.yaml")).toContain('"$(openssl rand -base64 64 | tr -d \'\\n\')"');
  });
});

describe("listmonk: the Super Admin exists before the server answers", () => {
  it("compose passes the admin to --install and refuses an empty password", () => {
    const compose = env("listmonk", "compose.yaml");
    expect(compose).toContain("--install --idempotent");
    expect(compose).toMatch(/^\s+- LISTMONK_ADMIN_USER=admin\s*$/m);
    expect(compose).toMatch(/^\s+- LISTMONK_ADMIN_PASSWORD=\$\{ADMIN_PASSWORD:\?[^}]*\}\s*$/m);
  });
});

/** listmonk installs Root URL as http://localhost:9000, so every email's confirm/unsubscribe/archive link
 * pointed at localhost. Setup sets it to the preview URL, only while it is still that default. */
describe("listmonk: setup sets Root URL to the pod's address", () => {
  it("updates app.root_url from podway preview, guarded on the localhost default, then restarts", () => {
    const setup = env("listmonk", "podway.yaml");
    expect(setup).toContain("podway preview");
    expect(setup).toMatch(/UPDATE settings SET value=to_jsonb\('\$URL'::text\) WHERE key='app\.root_url' AND value=to_jsonb\('http:\/\/localhost:9000'::text\)/);
    expect(setup).toContain('URL="${URL%/}"');
    expect(setup).toContain("docker compose -p listmonk exec -T postgres psql");
    expect(setup).toContain("docker compose -p listmonk restart listmonk");
  });
});

/** Without a default, Open WebUI's chat picker starts on the first model OpenRouter lists (a random small
 * one). The env sets a current, cheap general model; with no key there are no models and it is ignored. */
describe("open-webui defaults the chat picker to a chosen OpenRouter model", () => {
  it("compose sets DEFAULT_MODELS to one provider/model id", () => {
    const compose = readFileSync(join(OWUI, "compose.yaml"), "utf8");
    expect(compose).toMatch(/^\s+DEFAULT_MODELS:\s*"[a-z0-9-]+\/[a-z0-9.:-]+"\s*$/m);
  });
});

/** LibreChat makes the FIRST account ADMIN and ships with registration open. Registration is off from the
 * first start, setup creates admin@example.com from the generated ADMIN_PASSWORD, and the secrets that
 * sign sessions and encrypt saved keys are generated per pod (compose refuses to start without them). */
const LC = join(__dirname, "../../../environments/librechat");

describe("librechat has no open sign-up or first-visitor admin", () => {
  it("compose closes registration and refuses empty secrets", () => {
    const compose = readFileSync(join(LC, "compose.yaml"), "utf8");
    expect(compose).toMatch(/^\s+ALLOW_REGISTRATION:\s*"false"\s*$/m);
    expect(compose).toMatch(/^\s+ALLOW_SOCIAL_REGISTRATION:\s*"false"\s*$/m);
    for (const k of ["CREDS_KEY", "CREDS_IV", "JWT_SECRET", "JWT_REFRESH_SECRET", "MEILI_MASTER_KEY"]) {
      expect(compose).toMatch(new RegExp(`^\\s+${k}:\\s*\\$\\{${k}:\\?[^}]*\\}\\s*$`, "m"));
    }
    expect(readFileSync(join(LC, "app.manifest"), "utf8")).toMatch(/^KEYGUARD_VAR=CREDS_KEY$/m);
  });

  it("trusts exactly one proxy (podway-gateway), so the login limiter keys on the visitor", () => {
    // The gateway replaces X-Forwarded-For with the single trusted visitor address (gateway.test.ts
    // "never passes a client-sent X-Forwarded-For"); the app's socket peer is the gateway. 1 hop reads
    // that address; more would walk past it into nothing (or, with the old chain, a client-sent value).
    const compose = readFileSync(join(LC, "compose.yaml"), "utf8");
    expect(compose).toMatch(/^\s+TRUST_PROXY:\s*"1"\s*$/m);
  });

  it("podway.yaml generates ADMIN_PASSWORD and setup creates the admin from it after the deploy", () => {
    const spec = readFileSync(join(LC, "podway.yaml"), "utf8");
    expect(spec).toMatch(/- key: ADMIN_PASSWORD\n\s+description: .*\n\s+generate: true/);
    expect(spec).toContain('"${ADMIN_PASSWORD:-$(openssl rand -hex 12)}"');
    const deploy = spec.indexOf("bin/app-admin.sh deploy");
    const create = spec.indexOf("npm run --silent create-user -- admin@example.com");
    expect(deploy).toBeGreaterThan(0);
    expect(create).toBeGreaterThan(deploy);
    expect(spec).toMatch(/printf '%s\\n' "\$PW" \| docker compose -p librechat exec -T api npm run/);
  });
});

/** AnythingLLM has NO password by default: every visitor is admin. Setup writes the generated
 * ADMIN_PASSWORD as AUTH_TOKEN (+ JWT_SECRET) into the app's own settings file BEFORE the first start,
 * refuses to deploy without it, and compose never sets AUTH_TOKEN (it would override the UI). */
const ALLM = join(__dirname, "../../../environments/anythingllm");

describe("anythingllm is never open", () => {
  it("setup writes AUTH_TOKEN + JWT_SECRET from ADMIN_PASSWORD and refuses to deploy without them", () => {
    const spec = readFileSync(join(ALLM, "podway.yaml"), "utf8");
    expect(spec).toMatch(/- key: ADMIN_PASSWORD\n\s+description: .*\n\s+generate: true/);
    expect(spec).toMatch(/AUTH_TOKEN='%s'\\nJWT_SECRET='%s'[^"]*"\s*\n\s*"\$\{ADMIN_PASSWORD:-\$\(openssl rand -hex 12\)\}" "\$\(openssl rand -hex 32\)"/);
    const guard = spec.indexOf(`grep -q "^AUTH_TOKEN='..*'" anythingllm/server.env || {`);
    expect(guard).toBeGreaterThan(0);
    expect(spec.indexOf("bin/app-admin.sh deploy")).toBeGreaterThan(guard);
  });

  it("compose keeps the settings file and storage, and never sets AUTH_TOKEN itself", () => {
    const compose = readFileSync(join(ALLM, "compose.yaml"), "utf8");
    expect(compose).toMatch(/^\s+- \.\/anythingllm\/server\.env:\/app\/server\/\.env\s*$/m);
    expect(compose).toMatch(/^\s+- \.\/anythingllm\/storage:\/app\/server\/storage\s*$/m);
    expect(compose).not.toMatch(/^\s+(AUTH_TOKEN|JWT_SECRET):/m);
  });
});

/** Password Pusher: nobody signs up, only a signed-in user creates a push (opening a link needs no account),
 * and the push encryption key is generated per pod — upstream falls back to a PUBLIC default key. */
describe("password-pusher is locked to its owner", () => {
  it("compose turns sign-up and anonymous pushes off and refuses empty keys", () => {
    const compose = env("password-pusher", "compose.yaml");
    expect(compose).toMatch(/^\s+PWP__DISABLE_SIGNUPS:\s*"true"\s*$/m);
    expect(compose).toMatch(/^\s+PWP__ALLOW_ANONYMOUS:\s*"false"\s*$/m);
    // 2.17.3 (#5091): ALLOW_ANONYMOUS=false misses URL and QR pushes, so both are off (owner, 2026-11-22).
    expect(compose).toMatch(/^\s+PWP__ENABLE_URL_PUSHES:\s*"false"\s*$/m);
    expect(compose).toMatch(/^\s+PWP__ENABLE_QR_PUSHES:\s*"false"\s*$/m);
    for (const k of ["PWPUSH_MASTER_KEY", "SECRET_KEY_BASE"]) {
      expect(compose).toMatch(new RegExp(`^\\s+${k}:\\s*\\$\\{${k}:\\?[^}]*\\}\\s*$`, "m"));
    }
    expect(env("password-pusher", "app.manifest")).toMatch(/^KEYGUARD_VAR=PWPUSH_MASTER_KEY$/m);
    expect(env("password-pusher", "podway.yaml")).toMatch(/PWPUSH_MASTER_KEY=%s[^\n]*"\$\(openssl rand -hex 32\)"/);
  });
});

/** Checkmate: sessions and stored Docker TLS keys depend on per-pod secrets, never upstream's empty or
 * shared defaults; compose refuses to start without them and the key guard pins ENCRYPTION_KEY. */
describe("checkmate is locked to its owner", () => {
  it("compose refuses empty secrets and setup generates them", () => {
    const compose = env("checkmate", "compose.yaml");
    for (const k of ["JWT_SECRET", "ENCRYPTION_KEY"]) {
      expect(compose).toMatch(new RegExp(`^\\s+${k}:\\s*\\$\\{${k}:\\?[^}]*\\}\\s*$`, "m"));
    }
    expect(env("checkmate", "app.manifest")).toMatch(/^KEYGUARD_VAR=ENCRYPTION_KEY$/m);
    expect(env("checkmate", "podway.yaml")).toMatch(/JWT_SECRET=%s\\nENCRYPTION_KEY=%s[^\n]*"\$\(openssl rand -hex 32\)" "\$\(openssl rand -base64 32\)"/);
  });
  it("does not send upstream's daily usage report (owner, 2026-11-19)", () => {
    expect(env("checkmate", "compose.yaml")).toMatch(/^\s+TELEMETRY_ENABLED:\s*"false"\s*$/m);
  });
});

/** Kroki has NO login, accounts or access token (upstream: only the /services registration API takes a
 * token, and it is off). So the pod stays owner-only, Kroki stays in SECURE mode (no file reads or URL
 * fetches from a diagram), and the card and kickoff say so — plus that Mermaid is not included. */
describe("kroki is never an open rendering service by default", () => {
  const spec = env("kroki", "podway.yaml");
  const compose = env("kroki", "compose.yaml");
  it("keeps the preview private and Kroki in SECURE mode with discovery off", () => {
    expect(spec).toMatch(/^preview: private$/m);
    expect(compose).toMatch(/^\s+KROKI_SAFE_MODE:\s*secure\s*$/m);
    expect(compose).not.toMatch(/KROKI_ENABLE_COMPANION_DISCOVERY|KROKI_SAFE_MODE:\s*(safe|unsafe)\b/i);
  });
  it("runs the BPMN and Excalidraw companions at the gateway's tag, and no Mermaid", () => {
    const tag = spec.match(/"yuzutech\/kroki:([\w.-]+)"/)?.[1];
    expect(tag).toBeTruthy();
    expect(compose).toContain(`image: yuzutech/kroki-bpmn:${tag}`);
    expect(compose).toContain(`image: yuzutech/kroki-excalidraw:${tag}`);
    expect(compose).not.toMatch(/kroki-mermaid|KROKI_MERMAID_HOST/);
  });
  it("the card and the kickoff say there is no login and no Mermaid", () => {
    expect(spec).toMatch(/descriptionLong:[^\n]*\n[^\n]*Mermaid is not included[^\n]*Kroki has no login/);
    expect(spec).toMatch(/Kroki has NO login, user accounts or access token\. The preview is PRIVATE/);
    expect(spec).toMatch(/If the owner asks to make it public, explain first/);
    expect(spec).toMatch(/Mermaid and diagrams\.net are NOT installed/);
  });
});

/** Dolibarr: its web installer (install.php) would let anyone set up the database and the admin. The image
 * installs at first start BEFORE Apache serves (admin from ADMIN_PASSWORD, compose refuses a missing one —
 * upstream defaults to admin/admin) and writes documents/install.lock; start.sh refuses to start Apache
 * without the lock; setup's last step stores the password as Dolibarr's installer would and proves the lock
 * and a real sign-in, or stops the app. */
describe("dolibarr: the installer is locked and the admin is the owner's", () => {
  const spec = env("dolibarr", "podway.yaml");
  const compose = env("dolibarr", "compose.yaml");
  it("compose refuses empty secrets, installs at first start and wraps the entrypoint", () => {
    for (const [k, v] of [["DOLI_ADMIN_PASSWORD", "ADMIN_PASSWORD"], ["DOLI_DB_PASSWORD", "DB_PASSWORD"],
      ["DOLI_INSTANCE_UNIQUE_ID", "DOLI_INSTANCE_UNIQUE_ID"], ["DOLI_CRON_KEY", "DOLI_CRON_KEY"], ["DOLI_URL_ROOT", "DOLI_URL_ROOT"]]) {
      expect(compose).toMatch(new RegExp(`^\\s+${k}:\\s*\\$\\{${v}:\\?[^}]*\\}\\s*$`, "m"));
    }
    expect(compose).toMatch(/^\s+DOLI_INSTALL_AUTO:\s*"1"\s*$/m);
    expect(compose).toMatch(/^\s+DOLI_INIT_DEMO:\s*"0"\s*$/m);
    expect(compose).toMatch(/^\s+entrypoint: \[ "\/podway-start\.sh" \]\s*$/m);
    expect(compose).toContain("./start.sh:/podway-start.sh:ro");
    expect(env("dolibarr", "app.manifest")).toMatch(/^KEYGUARD_VAR=DOLI_INSTANCE_UNIQUE_ID$/m);
    expect(spec).toMatch(/DOLI_INSTANCE_UNIQUE_ID=%s[^\n]*"\$\(openssl rand -hex 32\)"/);
  });
  it("start.sh never starts Apache without install.lock", () => {
    const start = env("dolibarr", "start.sh");
    expect(start).toMatch(/\[ -f \/var\/www\/documents\/install\.lock \] \|\| \{[^}]*exit 1; \}\n\s+echo "\$DOLI_VERSION" > \/var\/www\/documents\/\.podway-version\n\s+exec apache2-foreground'/);
    // The lock is dropped only on a version change, before docker-run.sh (Apache is not up yet).
    expect(start.indexOf('rm -f "$D/install.lock"')).toBeLessThan(start.indexOf("exec docker-run.sh"));
    expect(start).toContain('!= "$DOLI_VERSION" ]; then');
  });
  it("the last setup step hardens the password, proves the lock and a sign-in, or stops the app", () => {
    const setup = spec.slice(spec.indexOf("\nsetup:\n"), spec.indexOf("\nkickoff:"));
    const steps = setup.split(/\n  - /);
    const last = steps[steps.length - 1];
    expect(steps[steps.length - 2]).toContain("bin/app-admin.sh deploy");
    expect(last).toContain("PW=\"$(sed -n 's/^ADMIN_PASSWORD=//p' .env)\"");
    expect(last).toMatch(/printf '%s\\n' "\$PW" \| docker compose -p dolibarr exec -T dolibarr php -r/);
    expect(last).toContain('"DATABASE_PWD_ENCRYPTED", "1"');
    expect(last).toContain('"MAIN_SECURITY_HASH_ALGO", "password_hash"');
    expect(last).toMatch(/\$r->n != 1 \|\| \$r->clear !== null \|\| !password_verify\(\$pw, \$r->h\)/);
    expect(last).toContain("exec -T dolibarr test -f /var/www/documents/install.lock");
    expect(last).toContain('install/index.php | grep -q "disabled for security"');
    expect(last).toMatch(/printf '%s' "\$PW" \| curl [^\n]*username=admin" --data-urlencode password@-/);
    expect(last).toContain('user/list.php | grep -q "logout.php"');
    expect(last).toMatch(/\|\| \{ rm -f "\$J"; docker compose -p dolibarr stop dolibarr cron;[^}]*false; \}\s*$/);
  });
  it("links use the pod's address, never localhost when there is a preview", () => {
    expect(spec).toMatch(/DOLI_URL_ROOT=%s[^\n]*podway preview[^\n]*\$\{U:-http:\/\/localhost:3000\}/);
  });
});

/** Headscale: a Tailscale control server for the owner's OWN devices (Terms section 4). /admin (Headplane)
 * sits behind Caddy's sign-in with ADMIN_PASSWORD; Headplane trusts only the Remote-User header Caddy sets.
 * The policy lets no traffic reach the internet (no exit node), nothing is auto-approved, caps.sh withdraws
 * exit routes and enforces the device/user caps, and there is no embedded DERP (a pod takes no UDP). */
describe("headscale: owner-only admin, no exit nodes, capped", () => {
  const spec = env("headscale", "podway.yaml");
  const compose = env("headscale", "compose.yaml");
  it("/admin needs the password and Headplane trusts only Caddy's checked header", () => {
    const caddy = env("headscale", "Caddyfile");
    expect(caddy).toMatch(/handle \/admin\* \{\n\s+basic_auth \{\n\s+admin \{\$ADMIN_HASH\}/);
    expect(caddy).toContain("header_up Remote-User {http.auth.user.id}");
    expect(compose).toMatch(/^\s+ADMIN_HASH:\s*\$\{ADMIN_HASH:\?[^}]*\}\s*$/m);
    // Only Caddy publishes a port; Headplane and Headscale are reachable only on the stack network.
    expect(compose.match(/^\s+ports:/gm)).toHaveLength(1);
    expect(compose).toMatch(/caddy:[\s\S]*ports: \[ "3000:80" \]/);
    expect(env("headscale", "headplane.yaml")).toMatch(/proxy_auth:\n\s+enabled: true\n\s+user_header: "Remote-User"/);
    expect(spec).toMatch(/^preview: public$/m); // devices must reach it; the gates above stay
  });
  it("the dashboard's Add device command names the pod's address, not the internal one", () => {
    expect(compose).toMatch(/^\s+HEADPLANE_HEADSCALE__PUBLIC_URL:\s*\$\{SERVER_URL:\?[^}]*\}\s*$/m);
  });
  it("the policy reaches no internet and auto-approves nothing; no embedded DERP", () => {
    const policy = env("headscale", "policy.hujson").replace(/^\s*\/\/.*$/gm, "");
    expect(policy).not.toMatch(/autogroup:internet|autoApprovers|"\*:\*"|"\*:|0\.0\.0\.0\/0|::\/0/);
    const cfg = env("headscale", "config.yaml");
    expect(cfg).toMatch(/^policy:\n\s+mode: file\n\s+path: \/etc\/headscale\/policy\.hujson$/m);
    expect(cfg).toMatch(/^derp:\n\s+server:\n\s+enabled: false$/m);
    expect(compose).toContain("./policy.hujson:/etc/headscale/policy.hujson:ro");
  });
  it("caps.sh exits cleanly when Headscale is not running (no JSON crash)", () => {
    const dir = mkdtempSync(join(tmpdir(), "caps-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    // A fake docker: `compose … ps` lists nothing (stopped), anything else would print non-JSON.
    writeFileSync(join(bin, "docker"), '#!/bin/sh\ncase "$*" in *" ps "*) exit 0;; *) echo "service headscale is not running"; exit 1;; esac\n', { mode: 0o755 });
    copyFileSync(new URL("../../../environments/headscale/caps.sh", import.meta.url), join(dir, "caps.sh"));
    writeFileSync(join(dir, ".env"), "MAX_NODES=20\nMAX_USERS=5\n");
    const r = spawnSync("bash", [join(dir, "caps.sh")], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("not running");
    expect(r.stderr).not.toMatch(/JSONDecodeError/);
  });

  it("caps.sh withdraws exit routes and removes devices/users over the caps, scheduled at setup", () => {
    const caps = env("headscale", "caps.sh");
    expect(caps).toContain('not in ("0.0.0.0/0", "::/0")');
    expect(caps).toContain('hs nodes delete -i "$id" --force');
    expect(caps).toContain('hs users destroy -i "$id" --force');
    expect(caps).toMatch(/hs\(\) \{[^}]*<\/dev\/null; \}/); // exec must not eat the action list
    expect(spec).toMatch(/MAX_NODES=20\\nMAX_USERS=5/);
    expect(spec).toContain('podway schedule add --name "Headscale caps" --every 5 --exec "$PWD/caps.sh"');
  });
  it("the last setup step proves the sign-in gate and the policy, or stops the app", () => {
    const setup = spec.slice(spec.indexOf("\nsetup:\n"), spec.indexOf("\nkickoff:"));
    const steps = setup.split(/\n  - /);
    const last = steps[steps.length - 1];
    expect(steps[steps.length - 2]).toContain("bin/app-admin.sh deploy");
    expect(last).toContain("PW=\"$(sed -n 's/^ADMIN_PASSWORD=//p' .env)\"");
    expect(last).toContain("headscale policy check -f /etc/headscale/policy.hujson");
    expect(last).toContain(`[ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/admin/)" = 401 ]`);
    // The signed-in machine list, not Headplane's API-key login (checked after the wait loop, not only in it).
    expect(last).toMatch(/^\s+&& \[ "\$U" = "200 http:\/\/localhost:3000\/admin\/machines" \]$/m);
    expect(last).toMatch(/\|\| \{ docker compose -p headscale stop headscale headplane caddy;[^}]*false; \}\s*$/);
  });
  it("the card and kickoff say it is for the owner's own devices and point at the Terms", () => {
    expect(spec).toMatch(/description: "[^"]*for your own access to your own devices and pods\."/);
    expect(spec).toContain("(Podway's Terms, section 4)");
    expect(spec).toMatch(/Exit nodes are OFF/);
  });
});

/** Kener: KENER_SECRET_KEY signs sessions and API keys (upstream refuses auth without one) and ORIGIN must be
 * the pod's address or SvelteKit refuses every form post; both generated/written per pod, compose refuses to
 * start without them, and the key guard pins the secret key. */
describe("kener is locked to its owner", () => {
  it("compose refuses empty secrets and setup generates them from the pod's address", () => {
    const compose = env("kener", "compose.yaml");
    for (const k of ["KENER_SECRET_KEY", "ORIGIN"]) {
      expect(compose).toMatch(new RegExp(`^\\s+${k}:\\s*\\$\\{${k}:\\?[^}]*\\}\\s*$`, "m"));
    }
    expect(env("kener", "app.manifest")).toMatch(/^KEYGUARD_VAR=KENER_SECRET_KEY$/m);
    const spec = env("kener", "podway.yaml");
    expect(spec).toMatch(/KENER_SECRET_KEY=%s\\nORIGIN=%s[^\n]*"\$\(openssl rand -hex 32\)" "\$\(U=\$\(podway preview/);
    expect(spec).toMatch(/^preview: private$/m);
  });
});

/** DocuSeal: its /setup page gives the account and admin to whoever opens it first. Setup's last step fills it
 * in through the app's own form (CSRF token, password on stdin) only while there are no users, then passes only
 * with exactly one user and a real sign-in that reaches a signed-in page; otherwise it stops the app.
 * SECRET_KEY_BASE (it derives the key that encrypts the signing certificate) is generated per pod. */
describe("docuseal: the admin is the owner's before /setup can serve", () => {
  const spec = env("docuseal", "podway.yaml");
  it("compose refuses empty secrets, the key guard pins SECRET_KEY_BASE", () => {
    const compose = env("docuseal", "compose.yaml");
    for (const k of ["SECRET_KEY_BASE", "DB_PASSWORD"]) {
      expect(compose).toMatch(new RegExp(`^\\s+(${k}|POSTGRES_PASSWORD):\\s*\\$\\{${k}:\\?[^}]*\\}\\s*$`, "m"));
    }
    expect(env("docuseal", "app.manifest")).toMatch(/^KEYGUARD_VAR=SECRET_KEY_BASE$/m);
    expect(spec).toMatch(/SECRET_KEY_BASE=%s[^\n]*"\$\(openssl rand -hex 64\)"/);
  });
  it("the last setup step makes the admin through /setup, proves a sign-in, or stops the app", () => {
    const setup = spec.slice(spec.indexOf("\nsetup:\n"), spec.indexOf("\nkickoff:"));
    const steps = setup.split(/\n  - /);
    const last = steps[steps.length - 1];
    expect(steps[steps.length - 2]).toContain("bin/app-admin.sh deploy");
    expect(last).toContain("PW=\"$(sed -n 's/^ADMIN_PASSWORD=//p' .env)\"");
    expect(last).toContain(`[ "$(users)" != 0 ] || { T="$(token /setup)"`);
    expect(last).toMatch(/printf '%s' "\$PW" \| curl [^\n]*authenticity_token=\$T"/);
    expect(last).toContain('--data-urlencode "user[password]@-" http://localhost:3000/setup');
    expect(last).toContain('&& [ "$(users)" = 1 ]');
    expect(last).toContain("http://localhost:3000/sign_in | grep -q '^30[23] '");
    expect(last).toContain(`[ "$(curl -s -b "$J" -o /dev/null -w '%{http_code}' http://localhost:3000/settings/profile)" = 200 ]`);
    expect(last).toMatch(/\|\| \{ rm -f "\$J"; docker compose -p docuseal stop docuseal;[^}]*false; \}\s*$/);
  });
  it("links use the pod's address, never localhost when there is a preview", () => {
    expect(spec).toMatch(/MAIN_URL=%s[^\n]*podway preview[^\n]*\$\{U:-http:\/\/localhost:3000\}/);
  });
});

/** HeyForm: registration is OFF from the first start (others join only by a workspace invite), no emailed code
 * is needed (no mail on a pod), the rate limiter trusts only the gateway, and the session/encryption keys are
 * generated per pod; compose refuses to start without them, and the key guard pins the integration key. */
describe("heyform has no open sign-up", () => {
  it("compose closes registration and refuses empty secrets", () => {
    const compose = env("heyform", "compose.yaml");
    expect(compose).toMatch(/^\s+APP_DISABLE_REGISTRATION:\s*"true"\s*$/m);
    expect(compose).toMatch(/^\s+VERIFY_USER_EMAIL:\s*"false"\s*$/m);
    expect(compose).toMatch(/^\s+TRUST_PROXY:\s*"1"\s*$/m);
    for (const k of ["SESSION_KEY", "FORM_ENCRYPTION_KEY", "INTEGRATION_ENCRYPTION_KEY", "APP_HOMEPAGE_URL"]) {
      expect(compose).toMatch(new RegExp(`^\\s+${k}:\\s*\\$\\{${k}:\\?[^}]*\\}\\s*$`, "m"));
    }
    expect(compose).not.toMatch(/DISABLE_LOGIN_WITH_PASSWORD|OIDC_ALLOW_PROVISIONING/);
    expect(env("heyform", "app.manifest")).toMatch(/^KEYGUARD_VAR=INTEGRATION_ENCRYPTION_KEY$/m);
    expect(env("heyform", "podway.yaml")).toMatch(/SESSION_KEY=%s\\nFORM_ENCRYPTION_KEY=%s\\nINTEGRATION_ENCRYPTION_KEY=%s[^\n]*("\$\(openssl rand -hex 32\)" ){3}/);
  });
});

/** Dify's /install page gives the admin account to whoever finishes it first. Setup unlocks it with the
 * generated INIT_PASSWORD, makes admin@example.com, proves a sign-in, and stops the api if any of that
 * fails; registration and new workspaces stay off; the shared keys upstream ships as fixed defaults are
 * generated per pod; nothing phones home. */
describe("dify: the admin is the owner's before /install can serve", () => {
  const spec = env("dify", "podway.yaml");
  const compose = env("dify", "compose.yaml");
  it("compose refuses missing secrets, keeps sign-up off and calls home off", () => {
    for (const k of ["SECRET_KEY", "INIT_PASSWORD", "DB_PASSWORD", "REDIS_PASSWORD", "SANDBOX_API_KEY", "PLUGIN_DAEMON_KEY", "PLUGIN_INNER_API_KEY"]) {
      expect(compose).toMatch(new RegExp(`\\$\\{${k}:\\?[^}]*\\}`));
    }
    expect(compose).toMatch(/^\s+ALLOW_REGISTER:\s*"false"\s*$/m);
    expect(compose).toMatch(/^\s+ALLOW_CREATE_WORKSPACE:\s*"false"\s*$/m);
    expect(compose).toMatch(/^\s+CHECK_UPDATE_URL:\s*""\s*$/m);
    expect(compose).toMatch(/^\s+NEXT_TELEMETRY_DISABLED:\s*"1"\s*$/m);
    // upstream's published defaults must never appear
    expect(compose).not.toMatch(/lYkiYYT6owG|QaHbTe77CtuXms|difyai123456|dify-sandbox"/);
    // the code sandbox has no way out but the SSRF proxy
    expect(compose).toMatch(/ssrf_proxy_network:\n\s+driver: bridge\n\s+internal: true/);
    expect(env("dify", "app.manifest")).toMatch(/^KEYGUARD_VAR=SECRET_KEY$/m);
  });
  it("the last setup step unlocks /install, makes the admin, proves a sign-in, or stops the api", () => {
    const setup = spec.slice(spec.indexOf("\nsetup:\n"), spec.indexOf("\nkickoff:"));
    const steps = setup.split(/\n  - /);
    const last = steps[steps.length - 1];
    expect(steps[steps.length - 2]).toContain("bin/app-admin.sh deploy");
    expect(last).toContain("PW=\"$(sed -n 's/^ADMIN_PASSWORD=//p' .env)\"");
    expect(last).toMatch(/printf '%s' "\$IP" \| jq -Rs '\{password: \.\}' \| post init\)" = 201 \]/);
    expect(last).toMatch(/printf '%s' "\$PW" \| jq -Rs '\{email: "admin@example\.com"[^']*\}' \| post setup\)" = 201 \]/);
    expect(last).toMatch(/printf '%s' "\$PW" \| base64 -w0 \| jq -Rs[^|]*\| post login\)" = 200 \]/);
    expect(last).toMatch(/\|\| \{ rm -f "\$J"; docker compose -p dify stop api;[^}]*false; \}\s*$/);
  });
});

/** Discourse starts invite-only with approval, and its admin needs no email (the pod has none). */
describe("discourse: invite-only, no calls home, admin without email", () => {
  it("admin.rb makes one active admin and locks sign-ups", () => {
    const rb = env("discourse", "admin.rb");
    expect(rb).toContain('pw = ENV.fetch("PW")');
    expect(rb).toMatch(/active: true, approved: true/);
    expect(rb).toContain("u.grant_admin!");
    expect(rb).toContain("SiteSetting.invite_only = true");
    expect(rb).toContain("SiteSetting.must_approve_users = true");
    expect(rb).toContain("SiteSetting.share_anonymized_statistics = false");
    expect(rb).toContain("SiteSetting.version_checks = false");
  });
  it("compose refuses missing secrets and the key guard pins SECRET_KEY_BASE", () => {
    const compose = env("discourse", "compose.yaml");
    expect(compose).toMatch(/^\s+DISCOURSE_SECRET_KEY_BASE:\s*\$\{SECRET_KEY_BASE:\?[^}]*\}\s*$/m);
    expect(compose).toMatch(/^\s+POSTGRES_PASSWORD:\s*\$\{DB_PASSWORD:\?[^}]*\}\s*$/m);
    expect(env("discourse", "app.manifest")).toMatch(/^KEYGUARD_VAR=SECRET_KEY_BASE$/m);
  });
});

/** SigNoz: OTLP into the pod needs the generated INGEST_TOKEN (nginx refuses without it); the collector
 * ports are never published; the stats reporter and analytics are off; the JWT secret is per pod. */
describe("signoz: ingestion needs the token, nothing phones home", () => {
  const compose = env("signoz", "compose.yaml");
  it("nginx gates /v1/{traces,metrics,logs} on INGEST_TOKEN and only :3000 is published", () => {
    const ng = env("signoz", "config/nginx.conf.template");
    expect(ng).toMatch(/map \$http_authorization \$bearer_ok \{ default 0; "Bearer \$\{INGEST_TOKEN\}" 1; \}/);
    expect(ng).toMatch(/map \$http_signoz_ingestion_key \$key_ok \{ default 0; "\$\{INGEST_TOKEN\}" 1; \}/);
    expect(ng).toMatch(/location ~ \^\/v1\/\(traces\|metrics\|logs\)\$ \{\n\s+if \(\$ingest_ok = 0\) \{ return 401; \}/);
    expect(compose).toMatch(/^\s+INGEST_TOKEN:\s*\$\{INGEST_TOKEN:\?[^}]*\}\s*$/m);
    expect([...compose.matchAll(/^\s+ports:/gm)]).toHaveLength(1);
    expect(compose).toMatch(/ports: \[ "3000:80" \]/);
  });
  it("stats reporter and analytics are off, the JWT secret is generated", () => {
    expect(compose).toMatch(/^\s+SIGNOZ_STATSREPORTER_ENABLED:\s*"false"\s*$/m);
    expect(compose).toMatch(/^\s+SIGNOZ_ANALYTICS_ENABLED:\s*"false"\s*$/m);
    expect(compose).toMatch(/^\s+SIGNOZ_TOKENIZER_JWT_SECRET:\s*\$\{JWT_SECRET:\?[^}]*\}\s*$/m);
    expect(env("signoz", "podway.yaml")).toMatch(/- key: INGEST_TOKEN\n\s+description: .*\n\s+generate: true/);
  });
});

/** Formbricks 6 gives the first admin to whoever signs up on a fresh instance unless SETUP_TOKEN is set. Compose
 * refuses to start without it (and without the other generated keys), and setup's last step uses it at once to
 * make the owner, then proves a sign-in with ADMIN_PASSWORD, or stops the app. Telemetry and mail checks off. */
describe("formbricks: the first admin is the owner's, never a stranger's", () => {
  const spec = env("formbricks", "podway.yaml");
  const compose = env("formbricks", "compose.yaml");
  it("compose refuses empty secrets and a missing SETUP_TOKEN; telemetry off; key guard pins ENCRYPTION_KEY", () => {
    for (const k of ["SETUP_TOKEN", "BETTER_AUTH_SECRET", "ENCRYPTION_KEY", "CRON_SECRET", "HUB_API_KEY", "CUBEJS_API_SECRET", "AUTHZED_TOKEN", "WEBAPP_URL"]) {
      expect(compose).toMatch(new RegExp(`^\\s+${k}:\\s*\\$\\{${k}:\\?[^}]*\\}\\s*$`, "m"));
    }
    expect(compose).toMatch(/^\s+TELEMETRY_DISABLED:\s*"1"\s*$/m);
    expect(compose).toMatch(/^\s+SPICEDB_TELEMETRY_ENDPOINT:\s*""\s*$/m);
    expect(compose).toMatch(/^\s+CUBEJS_TELEMETRY:\s*"false"\s*$/m);
    expect(compose).not.toMatch(/ENTERPRISE_LICENSE_KEY|AUTH_SKIP_INVITE_FOR_SSO/);
    const manifest = env("formbricks", "app.manifest");
    expect(manifest).toMatch(/^KEYGUARD_VAR=ENCRYPTION_KEY$/m);
    expect(manifest).toMatch(/^DB_EXTRA_NAMES=spicedb$/m);
    expect(spec).toMatch(/SETUP_TOKEN=%s\\nWEBAPP_URL=%s[^\n]*"\$\(openssl rand -hex 24\)" "\$\(U=\$\(podway preview/);
  });
  it("the last setup step makes the owner with SETUP_TOKEN, proves a sign-in, or stops the app", () => {
    const setup = spec.slice(spec.indexOf("\nsetup:\n"), spec.indexOf("\nkickoff:"));
    const steps = setup.split(/\n  - /);
    const last = steps[steps.length - 1];
    expect(steps[steps.length - 2]).toContain("bin/app-admin.sh deploy");
    expect(last).toContain(`[ "$(users)" != 0 ] || {`);
    expect(last).toContain("setupToken:$t");
    expect(last).toContain("subscribeToSecurityUpdates:false,subscribeToProductUpdates:false");
    expect(last).toContain("http://localhost:3000/api/internal/signups | grep -q '^200$'");
    expect(last).toContain(`printf "create extension if not exists pgcrypto; select crypt('%s', gen_salt('bf', 10));" "$PW" | sql -d postgres`);
    expect(last).toContain('&& [ "$(users)" = 1 ]');
    expect(last).toContain(`printf '%s' "$PW" | jq -Rs`);
    expect(last).toContain("http://localhost:3000/api/auth/sign-in/email | grep -q '^200$'");
    expect(last).toMatch(/\|\| \{ docker compose -p formbricks stop formbricks;[^}]*false; \}\s*$/);
  });
});

/** changedetection.io has no accounts, only an optional password (off upstream): anyone reaching it could make the
 * pod fetch any URL. Setup writes SALTED_PASS (the app's own salted PBKDF2 of ADMIN_PASSWORD) and compose passes it. */
describe("changedetection: the password is on from the first start", () => {
  it("compose passes SALTED_PASS and setup derives it from ADMIN_PASSWORD in the app's format", () => {
    expect(env("changedetection", "compose.yaml")).toMatch(/^\s+SALTED_PASS:\s*\$\{SALTED_PASS:-\}\s*$/m);
    const spec = env("changedetection", "podway.yaml");
    expect(spec).toMatch(/- key: ADMIN_PASSWORD\n\s+description: .*\n\s+generate: true\n\s+signIn: \{\}/);
    expect(spec).toContain('PW="${ADMIN_PASSWORD:-$(openssl rand -hex 12)}"');
    expect(spec).toContain('printf \'%s\' "$PW" | python3 -c');
    expect(spec).toContain('hashlib.pbkdf2_hmac("sha256", sys.stdin.read().encode(), s, 100000)');
    expect(spec).toContain("base64.b64encode(s + ");
  });
});
