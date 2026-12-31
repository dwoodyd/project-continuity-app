# Branded auth frontend tests

These tests render the actual compiled React app in local Chromium and mock every auth and tRPC API. The static-only server never imports Express, accesses a database, sends email, or starts managed Preview. External network requests and service workers are blocked in the browser.

Run from the repository root:

```sh
pnpm check
pnpm exec vite build --outDir /home/ubuntu/continuary-auth-verification/frontend-static-build
pnpm exec playwright test -c client/src/auth/tests/playwright.config.ts
```

The test browser uses the installed `/usr/bin/chromium`. Artifacts and JSON results are written to `/home/ubuntu/continuary-auth-verification/`. `CONTINUARY_AUTH_TEST_BUILD` can select another compiled-app folder for the static-only server.

Coverage includes explicit member selection, linked-member-only sign-in intent, new signup intent, six-digit code input, expiry/attempt-limit copy, sixty-second resend behavior, generic failures, duplicate/unlinked guard, fresh Manus proof distinct from a legacy authenticated session, both linking orders, explicit pending-link completion, owner-only one-step email-off, success-only destination cleanup, invitation/referral/PayPal/MCP internal destinations, disabled Google, first-party Google routing, Instagram user-agent guidance, keyboard/mobile-width controls, and actual rendered AppLayout full/failure/pending-link paths.

These are frontend mocked-contract tests, not live-email deliveries, production authentication verification, physical iPhone/Android/Instagram/PWA tests, database exactly-once tests, or Safari/Chrome device certification. Backend integration tests remain separate.
