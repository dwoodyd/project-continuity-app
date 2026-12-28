# Continuary architecture

## Existing application

Continuary uses React 19, Vite, Tailwind 4, and Wouter in `client/`, with Express/tRPC 11 and Drizzle/MySQL in `server/` and `drizzle/`. Durable member data lives in the managed database; task history uses `member_tasks` and append-only `task_events`, and Resume Point outcomes reuse `continuity_events`. Retain the existing framework, dependencies, repository, domains, auth, and serving behavior.

The development entry is `pnpm dev`, running `server/_core/index.ts` on port 3000. It is declared as the managed `web` development command. The existing production command is `pnpm build` followed by `pnpm start`. `client/public/manus-routes.json` projects the actual existing page routes for Preview without adding navigation.

## Project management lifecycle

Reuse projects.status = archived for both Archive and the confirmed stronger Delete action; no schema migration or child-data deletion. Preserve getProjects and projects.list default nonarchived behavior for other callers. Add optional includeArchived query input; only ProjectsPage requests true so its existing Archived filter works without repopulating unrelated pickers. Project mutations verify ownership before writes and read back changed fields before acknowledging success; retain existing return shapes where possible. Detail controls invalidate project/list/active/paused/cold caches, preserve prior status for Archive Undo, and use a named soft-delete confirmation. Overview context editing is scoped client state with separate mutation lifecycles and durable server readback. Six tabs use shrink-0 within the existing local overflow-x-auto strip. Existing workspace children, auth, Wren/media and Focus remain unchanged. Validate via targeted router/rendered tests and actual compiled-app tagged save/reload/archive/undo/delete/filter checks in an empty isolated database; never mutate real member projects for verification.

## Canonical member name

Reuse `users.name` as the durable member-controlled display name consumed by `auth.me`, app labels, greetings and Wren context. The existing provider upsert seeds new/unnamed accounts but atomically preserves every existing nonblank name on duplicate identity synchronization. Explicit onboarding and protected `settings.updateName` writes share one database helper that updates only the authenticated member and verifies the saved name by readback. No schema, account-identity, provider, session-cookie, OAuth callback, payment or media changes are required.

The Profile name editor uses the existing tRPC/React Query cache; successful durable save updates `auth.me` immediately and invalidates it for a fresh read. Drafts stay local and survive background reads and retryable failures. Names never enter localStorage or session tokens as a new source of truth. Personal greetings and onboarding prefill use the full canonical name. Isolated verification substitutes only the external provider exchange, exercising the real callback and application authentication against disposable member rows.

## Persistent Resume Point decision

`IntroWrenScene` has an optional subtitle rendered immediately after its heading and before its body. Only Today's Return Brief supplies the new re-entry line, so existing scene callers and media behavior remain unchanged. The shared Resume Point card mirrors the line beneath its heading and renders ordinary thread rows as native anchors using an encoded slug, with all-threads fallback for a missing legacy slug. These read-only links reuse the existing selected-thread route without invoking or modifying `useResumeDecisionStart` or evidence writes.

`ResumePointCards.tsx` retains the compact one-thread default and adds an always-available, repeatable in-card chooser when at least two open, unparked threads exist, whether or not they have named next actions. Today renders the same card in both its normal dashboard and early-return re-entry branch, without requiring Show full dashboard. The all-threads Resume Point page also reuses that card with its fresh open-thread list; focused single-thread/editor views remain distraction-free. A shared `useResumeDecisionStart` hook owns durable start, history invalidation, conflict refresh and navigation, including the client-only first-action intent. The decision pool is independent of card expansion and the compact category projection. Keep existing Focus/PiP selection and Capture handoff unchanged; expose a separate member-owned full open-thread decision projection alongside the existing card context rather than altering shared Focus behavior. When compact named-action choices are empty, Today displays one real open thread from that pool. “Open this thread.” is display-only guidance for unnamed actions.

`threads.startFromDecision` service saves only actual starts in `continuity_events`, using stable IDs/slugs, member transaction serialization, retry idempotency, and commit/readback before navigation. Eligibility is two or more open threads, with ownership, parked-thread rejection and accurate offered-pool validation. Input and historical metadata allow empty next actions while preserving their actual value; the Evidence Log displays “No next action named at the time.” when appropriate. Existing dated decision evidence remains readable. No thread mutation, schema migration or authentication change is part of this build.

Today refetches the decision context on every mount; Resume Point edits invalidate that context. Current clients submit the displayed selected thread's ID, title, category and next action, which the service compares with the current row before recording a start. Conflicts refresh Today's context so an obsolete suggestion can be replaced. Snapshot validation remains optional for earlier-client compatibility, and idempotent retries verify it against the saved start metadata when supplied.

An action-less suggestion offers “Name the first action” alongside the existing two responses. It records the same random-pick start, then opens `/resume-point?thread=slug&nameAction=1` with the existing editor and next-action field focused. That flag is a client-only navigation intent, stripped before the strict start mutation. The thread list refetches on mount, and automatic naming waits for a successful fresh read. Both automatic and manual editor drafts retain their source version for optimistic concurrency rather than adopting any later refreshed version. Only the member's later explicit Save changes the thread; the original start evidence remains factual.

## Tour and discovery

`TourPage.tsx` renders six optional cards with local assignments to existing official clips. Welcome and Start retain `WREN_TOUR_MEDIA` selections; Do one thing uses perchedDoc, re-entry hoversThread, Wren remembers hoversJournal, and Work with Wren weaving. The shared registry and Wren player are not rewritten. Tour instances suppress initial still overlays and native posters, preload current clips, and preserve full-frame content. Existing genuine-failure and reduced-motion fallbacks remain. A small tour model owns ordered cards, short copy, and safe tab-session practice read/write. Practice is deliberately separate from member check-in persistence, is clearly labeled, and is removed on Skip or Start.

The Welcome card passes a phone-only viewport-height size constraint through WrenPlayer’s existing wrapperClassName prop. Desktop media sizing and every other player stay unchanged. Direct card controls carry explicit accessible action names, and the progress counter uses a middot separator.

The fuller reference material belongs in a separate `AppDiscoveryGuide` section of the existing `/welcome` member orientation page, at `#app-guide`. Existing route/navigation definitions and active Focus layouts remain unchanged.

## Existing design

Keep the app's editorial navy-and-amber identity, serif brand wordmark, quiet secondary controls, official Wren, and declarative non-evaluative copy. Stack media and copy on phones, retain symmetric gutters, make all controls keyboard-accessible, and honor reduced-motion preferences. This is a content/flow reduction, not a new visual design.

## Release

Use managed diagnostics, TypeScript, production build, targeted behavior tests, and empirical compiled-app readback. Save via canonical `origin/main` without rewriting history; mirror the accepted checkpoint to the existing connected GitHub mirror. Automatic publication follows the project setting; do not infer successful production publication solely from the checkpoint.
