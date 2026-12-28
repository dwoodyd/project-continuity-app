# Continuary app requirements

This document records the current app product rules alongside the detailed historical implementation tracker in `todo.md`.

## Continuity and protected behavior

Member-authored tasks remain in the durable task ledger until explicit member action; open work must not disappear after skipped days. Completed and archived tasks remain reachable, with member-controlled restore. Saved reflections and check-ins require visible retrieval and amendment. Confirm writes only after durable readback; verify persistence with uniquely tagged values, save, hard reload, and visible return.

Keep the confirmed standalone PWA, iOS media serving, Today rotating Wren videos, neutral Focus landing, active Focus/body-doubling/PiP, watermark-free official Wren mappings, mobile bottom navigation, PayPal-only checkout, and device-local dates intact. Resume Point stays compact by default. Preserve working Manus authentication and existing member identities; the own-Google-client switch is on hold pending a proper account-linking migration.

## Project management

Existing project detail pages provide Archive, with a one-tap Undo toast restoring the prior status, and Delete, with a confirmation naming the project. Use the brief's permitted stronger archive action for soft-delete: remove it from the default All/Active lists while retaining the whole project, files, notes and history in Archived. Explain retention/recovery truthfully in the confirmation rather than claiming irreversible erasure. Do not delete member records or attachments during this build. Archived projects must be retrievable through the existing Archived filter and reopenable/restorable through status controls. All mutations are member-owned and acknowledge success only after database write/readback; errors leave the project/draft visible and retryable.

Only the Projects screen opts its list query into archived rows. Existing pickers, summaries and other list consumers continue to omit archived projects by default.

On Overview, always show Why this matters and Definition of good enough, including discoverable Add affordances for empty fields. Inline editors support explicit Save/Cancel, preserve unsaved drafts on refresh/failure, save either field independently and visibly return the persisted value after hard reload. Retain existing next-step edit, Re-Entry/context capture, files/upload, notes/chat, automatic timeline and clarity functionality. The six-tab strip sizes each tab to its full label using nonshrinking children and scrolls locally on narrow phones without label collision or whole-page overflow. Preserve all login, Wren/Focus/PiP, names, payments and continuity protections.

## Member name and Wren personalization

The name entered during onboarding is the member's durable display name throughout Continuary and the name Wren uses. Signing out, signing in, a provider-name change, hard reloads, and a different device must not replace a saved app name with an email or provider name. Provider identity may seed a new or genuinely unnamed account, but an existing nonblank name remains member-controlled. Keep the existing account ID, email, authentication, billing and saved data unchanged; this is a display-name setting, not a new login username or account migration.

Settings → Profile offers an accessible “Name Wren calls you” field and an explicit Save name action. Accept a trimmed nonblank name of up to 100 characters, including spaces and Unicode. Confirm success only after database write and readback, then update the shared authenticated-user cache so greetings, account labels and Wren-facing context use the saved name without another login. Preserve an unsaved draft on query refresh or save failure, show a retryable inline error, prevent duplicate saves, and keep phone controls at least 44px tall. Use the complete chosen name rather than silently splitting at the first space.

Verify a uniquely tagged onboarding name, save and hard-reload visible return, then sign out and exercise the real callback handler with a differing provider name in an isolated environment. Repeat after an explicit Settings rename, including another session/device and personal greetings. Prove other members cannot be renamed and that failed writes cannot show success. Do not attempt to reconstruct already-overwritten historical names or modify a real member's profile during testing.

## Persistent Decide for Me

Today's Return Brief shows “No catching up. Just pick it back up.” as a visible subtitle directly beneath “You came back. The work is still here.” on the same card. Mirror that short line beneath the reusable Resume Point heading. The Return Brief's default body uses “You do not need to rebuild context before you begin. One small next step is enough.” with no em dash; preserve the personalized active-thread body and existing Wren/media layout.

Each ordinary Resume Point thread row is a keyboard-accessible, full-row direct link to its own `/resume-point?thread=` destination, with a visible hover/pressed/focus treatment and at least a 44px touch target. Preserve compact/expanded rows and named/unnamed actions. Direct opening does not invoke Decide for Me or fabricate a random/reached-for start record. Keep Edit / All threads, Capture, Decide for Me, Yes/Actually and the durable decision-start paths unchanged. Missing legacy slugs safely fall back to the all-threads page rather than creating an invalid selected-thread URL.

On Today's Resume Point card, show “Can't pick? Decide for me.” whenever at least two member-owned open, unparked threads exist, including the calm “You came back” re-entry state without selecting Show full dashboard. Also offer the same chooser on `/resume-point` when viewing all open threads; keep it off the focused single-thread and editor views. A named next action is optional and must not gate the control or eligibility. Keep this control available in the default compact view, after a pick, after revealing alternatives, and on every return or reload. It is an in-card feature with no popup, permanent dismissal, automatic pick, or prerequisite expansion.

Every tap independently picks from all open threads, including multiple threads in the same category and threads with empty or whitespace-only next actions. A re-pick may select the same thread again and creates a fresh suggestion identity; it writes no evidence until the member actually starts a thread. Show “Start here:” with the real title and any named next action. For an action-less pick, invite the member to name a first action with one tap into the existing thread editor, or use “Yes, start this” to open that thread directly. Both openings use the existing durable start path. Preserve the actual empty next action in snapshots and evidence rather than inventing or writing an action. Exclude parked threads, tasks and other members' data. Preserve the usual compact named-action card and Focus context; when no compact named-action choices exist, show one real open thread on Today so the chooser remains reachable.

“Yes, start this” opens only the chosen thread and its next action after its factual start record is durably saved and read back. “Actually, I'd rather…” reveals the other eligible threads with “Which one did you reach for?”; selecting one saves reached-for evidence and opens that thread directly. Preserve stable thread identities, ownership checks, idempotent retries, dated Evidence Log retrieval, and the existing no-score policy. Disable competing choices while a start is saving, and preserve a failed choice for retry.

The naming editor initializes only after a successful fresh thread read. Every edit draft retains the version it was opened from, so an explicit Save cannot overwrite newer changes from another device by adopting a refreshed version. Preserve the member's draft when a save conflicts or fails.

The chooser and its responses have keyboard activation, clear accessible names, and at least 44px touch targets. Picks reveal immediately, including with reduced motion, with no spinning, dice-roll, timer, or animation. Verify zero/one/two/many-thread eligibility, same-category threads, mixed and all-unnamed actions, re-picking, navigation and revisits, stale choices, save failures, keyboard and phone layout, and tagged evidence save/hard-reload/readback in an isolated environment. Fold this eligibility change and the retained combination regression coverage into one production release to app.continuary.app; preserve working authentication and verify the live version.

## Optional six-card app tour

The existing `/tour` is an optional in-app introduction, not a marketing redesign or an authentication gate. Preserve navy and amber, the editorial serif wordmark, official previously reviewed Wren assets, and non-evaluative language. Keep its existing route accessible; signed-in members enter Today directly from Skip or Start.

Use exactly six cards in this order: Welcome and the one idea; Do one thing; Coming back is allowed; Wren remembers, she does not measure; Work with Wren; Start. Aim for roughly 40–60 words of body copy per card, excluding labels and user-entered practice text.

Welcome retains the idea that continuity is returning. Card two retains a real interactive Morning check-in simulation with editable focus, tasks, and energy; the separate Evening simulation is cut. Clearly distinguish practice from a saved member check-in. Retain practice in this browser tab across a reload, then clear it when leaving via Skip or Start; this does not write check-in records or use AI.

Re-entry keeps three short options. The remembers card uses three brief lines for Thread Strength, Evidence Log, and Threshold check, without enumerated sub-states. Work with Wren combines Focus Sessions and Single Focus Mode into one short description, without changing either feature. Start shows the founding monthly prices, Pro $4.99 and Keeper $9.99, with a primary entry into Today and secondary pricing/help links.

Provide a clear, persistent Skip link on every card, honest six-card progress, keyboard-usable direct card controls, and mobile-safe layout. Support reduced motion and scroll each newly selected card to its beginning. Do not require practice submission before continuing.

Every entry into `/tour`, including reloads and reopening, starts on card one, Welcome. Ignore saved position when initializing. Retained tab-only practice remains available by navigating to card two; dot controls and Back/Continue navigation keep their current behavior.

Keep tour copy declarative, with no em dashes or contrastive “X, not Y” phrasing. Preserve “She remembers. She does not measure.” Use a middot in the progress counter, name each direct control “Go to card N” with its card label, and use Continue on cards two through five. The first card’s Try one thing button must be visible without scrolling at a 390 × 844 phone viewport; constrain only its mobile illustration to make room. Practice copy must accurately describe tab-only retention and unchanged member check-ins.

Tour scenes match each card: document preparation for Do one thing, a golden thread for re-entry, journal reflection for Wren remembers, and quiet weaving for Work with Wren. Keep the approved Welcome letter and final hovering archway. Use distinct reviewed watermark-free optimized clips. Remove pre-play image overlays and native posters in the tour, preload current media, and retain full-frame content. Genuine media failure and reduced-motion preferences keep an accessible fallback. Keep all selection changes local to the tour; shared Wren mappings, Today and active Focus remain unchanged.

Keep Knowledge Vault, Knowledge Graph, the four problem concepts, fuller feature reference, and sub-state explanations outside the tour. Put them in the existing member orientation/help surface `/welcome#app-guide`, with direct links to their real app routes. No longer tour, tour expanders, new top-level navigation, schema changes, or unrelated feature changes.

## Verification and release

Add targeted real-rendered tour interaction tests, inspect the compiled app in Chromium at desktop and phone widths, and perform tagged practice submit/reload/readback/edit/reload. Confirm Skip from all six cards, direct Start, and separate guide retrieval. Physical-phone/PWA verification is distinct from responsive Chromium. Preserve all existing edits, save a managed checkpoint, and distinguish saved/auto-publication submission from verified live production.
