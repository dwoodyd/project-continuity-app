# Continuary app requirements

This document records the current app product rules alongside the detailed historical implementation tracker in `todo.md`.

## Continuity and protected behavior

Member-authored tasks remain in the durable task ledger until explicit member action; open work must not disappear after skipped days. Completed and archived tasks remain reachable, with member-controlled restore. Saved reflections and check-ins require visible retrieval and amendment. Confirm writes only after durable readback; verify persistence with uniquely tagged values, save, hard reload, and visible return.

Keep the confirmed standalone PWA, iOS media serving, Today rotating Wren videos, neutral Focus landing, active Focus/body-doubling/PiP, watermark-free official Wren mappings, mobile bottom navigation, PayPal-only checkout, and device-local dates intact. Resume Point stays compact by default; Decide for Me uses only displayed card threads, starts the chosen thread directly, and records factual outcomes without scores.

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
