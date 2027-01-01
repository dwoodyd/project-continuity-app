# Branded auth frontend tests

These tests render the actual compiled React app in local Chromium and mock every auth and tRPC API. The static-only server never imports Express, accesses a database, sends email, or starts managed Preview. External network requests and service workers are blocked in the browser.

Run from the repository root:

```sh
pnpm check
pnpm exec vite build --outDir /home/ubuntu/continuary-auth-verification/frontend-static-build
pnpm exec playwright test -c client/src/auth/tests/playwright.config.ts
```

The test browser uses the installed `/usr/bin/chromium`. Artifacts and JSON results are written to `/home/ubuntu/continuary-auth-verification/`. `CONTINUARY_AUTH_TEST_BUILD` can select another compiled-app folder for the static-only server.

Coverage includes email-first rendering with an explicit Yes/No gate before sending, linked Yes code-only sign-in, new signup intent, six-digit input and sixty-second resend, provider-neutral network/malformed/stale-provider errors, duplicate/unlinked guards, and explicit no-email original-account confirmation. Both proof orders, fresh browser-bound Manus proof distinct from a legacy session, exact confirmation copy, owner-only email-off, existing-only emergency entry, success-only destination cleanup and invitation/referral/PayPal/MCP internal destinations remain covered. Google is hard-off even if configuration advertises it, including an Instagram user-agent. Keyboard/mobile controls and rendered AppLayout full/failure/pending-link paths are retained.

These are frontend mocked-contract tests, not live-email deliveries, production authentication verification, physical iPhone/Android/Instagram/PWA tests, database exactly-once tests, or Safari/Chrome device certification. Backend integration tests remain separate.
