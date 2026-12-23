import LegalDoc from "@/components/legal-doc";

export const metadata = { title: "Privacy Policy" };

export default function PrivacyPage() {
  return (
    <LegalDoc
      title="Privacy Policy"
      updated="December 23, 2026"
      intro="How Podway collects, uses, and protects your information — written in plain language, and shaped by a product that is deliberately privacy-forward."
    >
      <h2>1. Who we are</h2>
      <p>
        Podway (&ldquo;Podway&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;) provides cloud
        &ldquo;pods&rdquo; that run coding agents (such as Claude Code and Codex) you can reach from
        any browser. This policy covers <code>podway.io</code> and the Podway app. Podway is
        operated by <strong>Itzhak Lobak</strong> (an individual/sole proprietor), the data
        controller. A postal address is available on request at{" "}
        <a href="mailto:privacy@podway.io">privacy@podway.io</a>.
      </p>

      <h2>2. Information we collect</h2>
      <p>We keep this deliberately small. We collect:</p>
      <ul>
        <li>
          <strong>Account information</strong> — when you sign in with GitHub or Google: your email
          address, name, and that account&rsquo;s identifier.
        </li>
        <li>
          <strong>Pod &amp; usage metadata</strong> — pods you launch, their size and lifecycle
          (running/suspended), and coarse events (launched, updated, resized) so the product works
          and we can support you.
        </li>
        <li>
          <strong>Content you place in a pod</strong> — the code and files in your pod&rsquo;s
          workspace, and your conversations with the agent, live on the pod&rsquo;s persistent
          volume. We do <strong>not</strong> mine or train on them.
        </li>
        <li>
          <strong>Secrets</strong> — app secrets you set are stored <strong>encrypted</strong>. As
          the pod&rsquo;s owner you can reveal or copy a value in the dashboard, and each reveal is
          logged. We never write their values to our logs.
        </li>
        <li>
          <strong>What you ask the AI employee on our website</strong> — when you describe on our
          business page how an AI employee should help you, we keep what you wrote and the agreement we
          wrote back, for 90 days. It helps us improve that page, and if you sign up, your new pod
          starts from it. Your words are sent to an AI model (through OpenRouter) to write the agreement.
        </li>
        <li>
          <strong>Billing</strong> — if you add a card, Stripe collects and stores the card details. We
          keep your Stripe customer reference, your credit balance and what each pod is billed.
        </li>
        <li>
          <strong>Support conversations</strong> — messages you send us through the in-app support
          chat.
        </li>
        <li>
          <strong>Product analytics</strong> — with your consent, how you use the app (pages, clicks,
          performance), and, with the same consent, Google Ads measurement of which ads lead to a
          sign-up. Anything that looks like a password or key is removed from what we send, and the
          terminal and secret inputs are excluded from any session recording. When an AI agent on a pod
          reads a web page, Podway remembers only whether that website could be reached, by its name
          (like example.com): never the full address, the page&rsquo;s content, or who asked.
        </li>
      </ul>

      <h2>3. How we collect it</h2>
      <p>
        Directly from you (sign-in, launching pods, entering secrets, contacting support), and
        automatically through cookies/analytics <strong>only after you consent</strong> (see our{" "}
        <a href="/cookies">Cookie Policy</a>).
      </p>

      <h2>4. How we use it</h2>
      <ul>
        <li>To provide and operate your pods and the app.</li>
        <li>To authenticate you and keep your account secure.</li>
        <li>To provide support and respond to your requests.</li>
        <li>To understand usage and improve the product (with consent).</li>
        <li>To detect, prevent, and address abuse, security, and fraud.</li>
        <li>To comply with legal obligations.</li>
      </ul>

      <h2>5. Legal basis for processing (GDPR)</h2>
      <p>
        We process account and pod data to <strong>perform our contract</strong> with you (providing
        the service), analytics on the basis of your <strong>consent</strong>, and security/abuse
        prevention on the basis of our <strong>legitimate interests</strong>. Where required, consent
        can be withdrawn at any time.
      </p>

      <h2>6. Sharing &amp; third parties (sub-processors)</h2>
      <p>We don&rsquo;t sell your personal information. We share it only with the providers we need to run the service:</p>
      <ul>
        <li><a href="https://www.hetzner.com/legal/privacy-policy"><strong>Hetzner</strong></a> — the servers your pods run on, and the nightly backups of your pods&rsquo; files (Falkenstein, Germany).</li>
        <li><a href="https://fly.io/legal/privacy-policy"><strong>Fly.io</strong></a> — hosting for this website and the Podway app (Frankfurt, Germany).</li>
        <li><a href="https://neon.com/privacy-policy"><strong>Neon</strong></a> — the app&rsquo;s database: your account, pods and billing records (Frankfurt, Germany).</li>
        <li><a href="https://posthog.com/privacy"><strong>PostHog</strong></a> — product analytics (with your consent) and the support inbox (United States).</li>
        <li><a href="https://policies.google.com/privacy"><strong>Google</strong></a> — Google Analytics and Google Ads measurement (their cookies only with your consent, see the <a href="/cookies">Cookie Policy</a>), Google sign-in if you use it, and Google Workspace, which sends our account and billing emails (United States).</li>
        <li><a href="https://stripe.com/privacy"><strong>Stripe</strong></a> — card payments and billing, if you add a card (United States).</li>
        <li><a href="https://www.anthropic.com/legal/privacy"><strong>Anthropic</strong></a> and <a href="https://openai.com/policies/privacy-policy"><strong>OpenAI</strong></a> — the coding agents (Claude / Codex) you run, generally on your own subscription/login.</li>
        <li><a href="https://openrouter.ai/privacy"><strong>OpenRouter</strong></a> — routes the text you type on our business page to an AI model (Anthropic Claude) to write your employment agreement (United States).</li>
        <li><a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement"><strong>GitHub</strong></a> — sign-in (OAuth) and, if you connect a repo, cloning it into your pod.</li>
        <li><a href="https://www.cloudflare.com/privacypolicy/"><strong>Cloudflare</strong></a> — Turnstile, the bot check on the sign-in page: it sees your IP address and browser signals to tell people from bots (United States). It never stops you from signing in. We keep its result (passed, failed or not finished) with a new account, and use it to decide if a person should check a free pod before it starts. And if you connect your Cloudflare account for a custom domain, we add the domain&rsquo;s DNS records there.</li>
        <li><a href="https://jina.ai/legal/"><strong>Jina AI</strong></a> — when an AI agent on your pod reads a web page with Podway&rsquo;s fetch tool and the direct read fails, the page&rsquo;s address can be sent to Jina&rsquo;s reader service.</li>
        <li><a href="https://telegram.org/privacy"><strong>Telegram</strong></a> — our internal alerts: we get a message with a new account&rsquo;s name and email.</li>
      </ul>
      <p>
        Each processes data under its own terms and our agreements. When an agent runs on your own
        Anthropic/OpenAI login, your relationship with that provider is directly with them.
      </p>

      <h2>7. International data transfer</h2>
      <p>
        Pods run on servers in Falkenstein, Germany, and the website, app and database are in Frankfurt,
        Germany. Some processors (e.g. PostHog, Google, Stripe) are in the United States, so some data is
        transferred internationally. Where required, transfers rely on
        appropriate safeguards such as Standard Contractual Clauses.
      </p>

      <h2>8. Data retention</h2>
      <p>
        We keep account data while your account is active. To delete your account, email{" "}
        <a href="mailto:support@podway.io">support@podway.io</a> and we delete it, except data we must
        keep for legal reasons. Pod content lives on your pod&rsquo;s volume until you delete the pod.
        Nightly backups of a pod&rsquo;s files can remain after the pod or your account is deleted; email{" "}
        <a href="mailto:privacy@podway.io">privacy@podway.io</a> to have them removed. Operational
        logs are kept for up to 90 days. Coarse analytics are retained per our analytics
        provider&rsquo;s settings. We may retain limited data longer where we must for legal reasons.
      </p>

      <h2>9. Your rights</h2>
      <p>
        Depending on where you live (EU/UK GDPR, California CCPA/CPRA, and others), you may have the
        right to access, correct, delete, port, or restrict processing of your personal data, to
        object to certain processing, and to withdraw consent. California residents may request that
        we not &ldquo;sell&rdquo; or &ldquo;share&rdquo; personal information — we do not. To exercise
        any right, email <a href="mailto:privacy@podway.io">privacy@podway.io</a>. You may also
        complain to your local data-protection authority.
      </p>

      <h2>10. Cookies &amp; tracking</h2>
      <p>
        We set strictly-necessary cookies for the app to work (e.g. your session and your cookie
        choice). Non-essential cookies, for analytics and advertising, run <strong>only after you
        accept</strong> them in the consent banner. Details are in our <a href="/cookies">Cookie Policy</a>.
      </p>

      <h2>11. Security</h2>
      <p>
        We use encryption in transit, encrypted storage for secrets, access controls, and design the
        product to minimise what we collect (for example, the terminal and secret inputs are excluded
        from analytics recording, and anything that looks like a password or key is removed from
        analytics). No
        system is perfectly secure; we cannot guarantee absolute security.
      </p>

      <h2>12. Children&rsquo;s privacy</h2>
      <p>
        Podway is not directed to children and is not intended for anyone under 16 (or the age of
        digital consent in your country). We do not knowingly collect data from children.
      </p>

      <h2>13. Contact</h2>
      <p>
        Privacy questions or requests: <a href="mailto:privacy@podway.io">privacy@podway.io</a>.
        Security reports: <a href="mailto:security@podway.io">security@podway.io</a>.
      </p>

      <h2>14. Changes to this policy</h2>
      <p>
        We may update this policy; we&rsquo;ll change the &ldquo;last updated&rdquo; date and, for
        material changes, give reasonable notice. Continued use after changes take effect means you
        accept the updated policy.
      </p>

      <h2>15. Additional disclosures</h2>
      <p>
        We do not sell personal information. Third-party sites linked from Podway have their own
        policies. Governing law and jurisdiction are set out in our <a href="/terms">Terms</a>.
      </p>
    </LegalDoc>
  );
}
