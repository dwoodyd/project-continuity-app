# Continuary architecture

## Existing application

Continuary uses React 19, Vite, Tailwind 4, and Wouter in `client/`, with Express/tRPC 11 and Drizzle/MySQL in `server/` and `drizzle/`. Durable member data lives in the managed database; task history uses `member_tasks` and append-only `task_events`, and Resume Point outcomes reuse `continuity_events`. Retain the existing framework, dependencies, repository, domains, auth, and serving behavior.

The development entry is `pnpm dev`, running `server/_core/index.ts` on port 3000. It is declared as the managed `web` development command. The existing production command is `pnpm build` followed by `pnpm start`. `client/public/manus-routes.json` projects the actual existing page routes for Preview without adding navigation.

## Persistent Resume Point decision

`ResumePointCards.tsx` retains the compact one-thread default and adds an always-available, repeatable in-card chooser when at least two open actionable threads exist. The decision pool is independent of card expansion and the compact category projection. Keep existing Focus/PiP selection and Capture handoff unchanged; expose a separate member-owned decision projection alongside the existing card context rather than altering shared Focus behavior.

`threads.startFromDecision` service saves only actual starts in `continuity_events`, using stable IDs/slugs, member transaction serialization, retry idempotency, and commit/readback before navigation. Widen its eligibility from the old three/four-card rule to two or more open actionable threads, while retaining ownership, parked/blank-action rejection and accurate offered-pool validation. Existing dated decision evidence remains readable. No schema migration or authentication change is part of this build.

Today refetches the decision context on every mount; Resume Point edits invalidate that context. Current clients submit the displayed selected thread's ID, title, category and next action, which the service compares with the current row before recording a start. Conflicts refresh Today's context so an obsolete suggestion can be replaced. Snapshot validation remains optional for earlier-client compatibility, and idempotent retries verify it against the saved start metadata when supplied.

## Tour and discovery

`TourPage.tsx` renders six optional cards with local assignments to existing official clips. Welcome and Start retain `WREN_TOUR_MEDIA` selections; Do one thing uses perchedDoc, re-entry hoversThread, Wren remembers hoversJournal, and Work with Wren weaving. The shared registry and Wren player are not rewritten. Tour instances suppress initial still overlays and native posters, preload current clips, and preserve full-frame content. Existing genuine-failure and reduced-motion fallbacks remain. A small tour model owns ordered cards, short copy, and safe tab-session practice read/write. Practice is deliberately separate from member check-in persistence, is clearly labeled, and is removed on Skip or Start.

The Welcome card passes a phone-only viewport-height size constraint through WrenPlayer’s existing wrapperClassName prop. Desktop media sizing and every other player stay unchanged. Direct card controls carry explicit accessible action names, and the progress counter uses a middot separator.

The fuller reference material belongs in a separate `AppDiscoveryGuide` section of the existing `/welcome` member orientation page, at `#app-guide`. Existing route/navigation definitions and active Focus layouts remain unchanged.

## Existing design

Keep the app's editorial navy-and-amber identity, serif brand wordmark, quiet secondary controls, official Wren, and declarative non-evaluative copy. Stack media and copy on phones, retain symmetric gutters, make all controls keyboard-accessible, and honor reduced-motion preferences. This is a content/flow reduction, not a new visual design.

## Release

Use managed diagnostics, TypeScript, production build, targeted behavior tests, and empirical compiled-app readback. Save via canonical `origin/main` without rewriting history; mirror the accepted checkpoint to the existing connected GitHub mirror. Automatic publication follows the project setting; do not infer successful production publication solely from the checkpoint.
