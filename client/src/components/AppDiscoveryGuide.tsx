import React, { useEffect, useRef } from "react";
import { Link } from "wouter";
import { ArrowRight } from "lucide-react";

const FEATURES = [
  {
    title: "Knowledge Vault",
    description: "Save notes, links, drafts, research, and decisions with Add source, Clipboard, or a file upload. Find them by title, tag, or summary. Use the state filters to retrieve items in Quietly Waiting or Archived. Processing is a separate choice, not a requirement for saving.",
    href: "/vault",
    action: "Open Knowledge Vault",
  },
  {
    title: "Knowledge Graph",
    description: "Open the Graph tab in Knowledge Vault. Solid lines show saved project links; dashed lines show shared tags, not confirmed relationships. Open an item and use Link to projects to choose or remove its project links. Suggested projects remain suggestions until you confirm a link.",
    href: "/vault",
    action: "Open Vault, then Graph",
  },
  {
    title: "Check-in archive",
    description: "Morning names your focus and capacity. Midday records what moved and what comes next. Evening leaves a starting point for tomorrow. The archive lets you reopen your saved inputs and Wren’s response, and edit the check-in when needed.",
    href: "/check-ins",
    action: "Open check-in archive",
  },
  {
    title: "Evidence Log",
    description: "Choose a month to review recorded sessions, returns after gaps, and low-energy sessions. A monthly summary can hold an identity sentence. This is a record to revisit, not a target to meet. Check-in details live in the separate archive.",
    href: "/evidence",
    action: "Open Evidence Log",
  },
  {
    title: "Focus Sessions",
    description: "Name an intention and choose a duration. Work with Wren alongside the timer. At the close, record what moved and an optional note. Saved sessions contribute to your woven artifact. A session is a contained work block, not a commitment to finish everything.",
    href: "/focus",
    action: "Open Focus Sessions",
  },
  {
    title: "Single Focus Mode",
    description: "Choose one topic for a defined stretch of days. Use the daily log to record what you did, what moved, and the next action. Its settings let you change the topic, extend the timeline, pause, or end. This is distinct from a timed Focus Session.",
    href: "/study",
    action: "Open Single Focus",
  },
  {
    title: "Capture",
    description: "Save a thought as text, or use voice when available. Saving and sorting are separate: you can choose Sort it now or leave it for later. Capture history holds saved captures so you can return without deciding what each thought means at the moment it arrives.",
    href: "/capture",
    action: "Open Capture",
  },
  {
    title: "Re-entry in Today",
    description: "Return to Today after a gap. Available saved context, stopping points, and next actions give you a place to begin. You can resume work, choose a different next step, or simply check in. The context depends on what you have already saved; a gap does not require a catch-up session.",
    href: "/",
    action: "Return to Today",
  },
];

const PATTERNS = [
  { name: "Restart Tax", meaning: "Time spent reconstructing context before resuming work." },
  { name: "Burst Penalty", meaning: "The mismatch between working in bursts and plans that assume an even daily pace." },
  { name: "Open Tab Spiral", meaning: "Notes and unfinished work spread across tabs, making the next step harder to locate." },
  { name: "Lost Week", meaning: "The week’s original direction becoming less visible as plans and demands change." },
];

const THREAD_STATES = [
  { name: "Gathering", meaning: "A beginning or return; context is taking shape." },
  { name: "Weaving", meaning: "Returns and check-ins are connecting the work." },
  { name: "Holding", meaning: "There is context available to carry forward." },
];

const THRESHOLD_STATES = [
  { name: "Tired", meaning: "Energy is limited; rest or a smaller step may fit." },
  { name: "Stuck", meaning: "A specific block needs to be named before moving." },
  { name: "Overwhelmed", meaning: "Several demands compete; choose one small entry point." },
  { name: "Ready", meaning: "A next step is available to begin." },
];

const linkClassName = "inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-semibold text-primary underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/** Read-only reference on the existing member welcome route, outside the tour. */
export default function AppDiscoveryGuide() {
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let firstFrame = 0;
    let secondFrame = 0;
    const cancelScroll = () => {
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(secondFrame);
    };
    const scrollToGuide = () => {
      cancelScroll();
      if (window.location.hash !== "#app-guide") return;
      // AppLayout resets its internal scroller immediately and on the next frame.
      // Wait one more frame so lazy route entry and that reset cannot hide the guide.
      firstFrame = window.requestAnimationFrame(() => {
        secondFrame = window.requestAnimationFrame(() => {
          if (window.location.hash !== "#app-guide") return;
          sectionRef.current?.scrollIntoView({ block: "start", behavior: "auto" });
          sectionRef.current?.focus({ preventScroll: true });
        });
      });
    };
    scrollToGuide();
    window.addEventListener("hashchange", scrollToGuide);
    window.addEventListener("popstate", scrollToGuide);
    return () => {
      cancelScroll();
      window.removeEventListener("hashchange", scrollToGuide);
      window.removeEventListener("popstate", scrollToGuide);
    };
  }, []);

  return (
    <section
      ref={sectionRef}
      id="app-guide"
      aria-labelledby="app-guide-heading"
      tabIndex={-1}
      className="scroll-mt-6 bg-background px-6 py-16 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="mx-auto max-w-5xl space-y-8">
        <header className="max-w-2xl">
          <p className="mb-3 text-xs font-semibold uppercase tracking-widest text-primary">Keep this nearby</p>
          <h2 id="app-guide-heading" className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">Your app guide</h2>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">A reference, not another tour. Read the part you need and open that space. You can return here anytime.</p>
        </header>

        <div className="grid gap-4 md:grid-cols-2">
          {FEATURES.map(({ title, description, href, action }) => (
            <article key={title} className="rounded-2xl border border-border bg-card p-5 sm:p-6">
              <h3 className="text-base font-semibold text-foreground">{title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{description}</p>
              <Link href={href} className={`${linkClassName} mt-3`}>{action}<ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" /></Link>
              {title === "Capture" && (
                <Link href="/capture/history" className={`${linkClassName} block w-fit`}>Open Capture history</Link>
              )}
            </article>
          ))}
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <article className="rounded-2xl border border-border bg-muted/40 p-5 sm:p-6">
            <h3 className="text-base font-semibold text-foreground">Thread Strength: a read, not a grade</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">These named states describe continuity with your work. They are not a judgment of how much you did. They are not a requirement to return every day.</p>
            <dl className="mt-4 space-y-3">
              {THREAD_STATES.map(({ name, meaning }) => (
                <div key={name}><dt className="text-sm font-semibold text-foreground">{name}</dt><dd className="mt-1 text-sm leading-relaxed text-muted-foreground">{meaning}</dd></div>
              ))}
            </dl>
            <Link href="/" className={`${linkClassName} mt-3`}>Find your thread in Today<ArrowRight className="h-4 w-4" aria-hidden="true" /></Link>
          </article>
          <article className="rounded-2xl border border-border bg-muted/40 p-5 sm:p-6">
            <h3 className="text-base font-semibold text-foreground">Threshold: finding a way in</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">These words describe possible starting conditions, not clinical diagnoses. Use Clarity to explore what is in the way; they are not four automatic labels assigned to you.</p>
            <dl className="mt-4 space-y-3">
              {THRESHOLD_STATES.map(({ name, meaning }) => (
                <div key={name}><dt className="text-sm font-semibold text-foreground">{name}</dt><dd className="mt-1 text-sm leading-relaxed text-muted-foreground">{meaning}</dd></div>
              ))}
            </dl>
            <Link href="/clarity" className={`${linkClassName} mt-3`}>Explore a block in Clarity<ArrowRight className="h-4 w-4" aria-hidden="true" /></Link>
          </article>
        </div>

        <article className="rounded-2xl border border-border bg-card p-5 sm:p-6">
          <h3 className="text-base font-semibold text-foreground">Names for familiar interruptions</h3>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">These are descriptions of situations, not labels for you.</p>
          <dl className="mt-4 grid gap-4 sm:grid-cols-2">
            {PATTERNS.map(({ name, meaning }) => (
              <div key={name}><dt className="text-sm font-semibold text-foreground">{name}</dt><dd className="mt-1 text-sm leading-relaxed text-muted-foreground">{meaning}</dd></div>
            ))}
          </dl>
        </article>
      </div>
    </section>
  );
}
