import React, { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronDown, ChevronUp, Inbox, Shuffle } from "lucide-react";

export type ResumeChoice = { id?: string; slug?: string; category: string; title: string; nextAction: string };
export type ResumeDecisionInput = {
  decisionId: string;
  offeredSlugs: string[];
  randomSlug: string;
  startedSlug: string;
  path: "random_pick" | "reached_for";
  startedSnapshot?: { id: string; title: string; category: string; nextAction: string };
  nameFirstAction?: boolean;
};
export type ResumeContext = {
  nearestHardDate: { hardDate: string; hardDateLabel: string | null; title: string } | null;
  choices: ResumeChoice[];
  decisionChoices?: ResumeChoice[];
};
type IdentifiedChoice = ResumeChoice & { id: string; slug: string };
type Decision = { id: string; pool: IdentifiedChoice[]; picked: IdentifiedChoice; alternatives: boolean };
const categoryLabel: Record<string, string> = {
  work: "Work", home: "Home", health: "Health", money: "Money", creative: "Creative", people: "People", other: "Other",
};

const hasDecisionIdentity = (choice: ResumeChoice): choice is IdentifiedChoice =>
  Boolean(choice.id?.trim() && choice.slug?.trim() && choice.title.trim());

export function ResumePointCards({ context, onMoveToCapture, onStartDecision }: {
  context: ResumeContext | undefined;
  onMoveToCapture: () => void;
  onStartDecision?: (input: ResumeDecisionInput) => Promise<unknown>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startLock = useRef(false);

  // The compact projection is intentionally unchanged; the decision pool is independent of it.
  const compactChoices = (context?.choices ?? []).filter(choice => choice.nextAction.trim()).slice(0, 4);
  const decisionPool = useMemo(
    () => (context?.decisionChoices ?? context?.choices ?? []).filter(hasDecisionIdentity),
    [context?.decisionChoices, context?.choices],
  );
  const choices = compactChoices.length ? compactChoices : decisionPool.slice(0, 4);
  const visibleChoices = expanded ? choices : choices.slice(0, 1);
  const signature = decisionPool.map(choice => `${choice.id}:${choice.slug}:${choice.category}:${choice.title}:${choice.nextAction}`).join("\n");
  const canDecide = !!onStartDecision && decisionPool.length >= 2;

  useEffect(() => {
    setDecision(null);
    setError(null);
  }, [signature]);

  const pick = () => {
    if (!canDecide || startLock.current) return;
    const pool = decisionPool.map(choice => ({ ...choice }));
    const picked = pool[Math.floor(Math.random() * pool.length)];
    setError(null);
    setDecision({ id: crypto.randomUUID(), pool, picked, alternatives: false });
  };

  const start = async (choice: IdentifiedChoice, path: ResumeDecisionInput["path"], nameFirstAction = false) => {
    if (!decision || !onStartDecision || startLock.current) return;
    startLock.current = true;
    setStarting(true);
    setError(null);
    try {
      await onStartDecision({ decisionId: decision.id, offeredSlugs: decision.pool.map(thread => thread.slug), randomSlug: decision.picked.slug, startedSlug: choice.slug, path, startedSnapshot: { id: choice.id, title: choice.title, category: choice.category, nextAction: choice.nextAction }, ...(nameFirstAction ? { nameFirstAction: true } : {}) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t open and record that thread. Tap your choice to try again.");
    } finally {
      startLock.current = false;
      setStarting(false);
    }
  };

  const toggleExpanded = () => {
    if (startLock.current) return;
    setExpanded(value => !value);
    setDecision(null);
    setError(null);
  };

  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4" aria-label="Resume Point" style={{ order: -7 }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--accent-tint-text)" }}>Resume Point</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">No catching up. Just pick it back up.</p>
        </div>
        <a href="/resume-point" className="inline-flex min-h-8 items-center text-xs font-medium text-primary hover:underline">Edit / All threads</a>
      </div>
      {context?.nearestHardDate && (
        <div className="flex items-start gap-2 border-l-2 pl-3 text-sm" style={{ borderColor: "var(--destructive)" }}>
          <CalendarDays className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--destructive)" }} />
          <p className="min-w-0 text-foreground"><span className="font-medium">{context.nearestHardDate.hardDateLabel || context.nearestHardDate.hardDate}</span><span className="text-muted-foreground"> · {context.nearestHardDate.title}</span></p>
        </div>
      )}
      {choices.length === 0 ? <p className="text-sm text-muted-foreground">{context ? "Keep a stopping point and one next action here." : "Opening your saved threads…"} <a href="/resume-point" className="text-primary hover:underline">Open Resume Point</a></p> : (
        <>
          {!decision ? <div className="space-y-3" data-resume-choices>
            {visibleChoices.map(choice => <a key={choice.id ?? `${choice.category}:${choice.title}`} data-resume-thread={choice.slug} href={choice.slug?.trim() ? `/resume-point?thread=${encodeURIComponent(choice.slug)}` : "/resume-point"} className="block min-h-11 rounded-xl border border-transparent px-3 py-2 hover:border-primary/30 hover:bg-muted/50 active:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{categoryLabel[choice.category] ?? choice.category}</p>
              <p className="mt-1 text-sm font-semibold text-foreground">{choice.title}</p>
              <p className="mt-1 text-sm leading-relaxed text-foreground/80">{choice.nextAction.trim() ? choice.nextAction : "No next action named yet."}</p>
            </a>)}
          </div> : (
            <div className="space-y-3" data-resume-decision data-decision-id={decision.id}>
              <div className="rounded-xl border border-border bg-muted/20 p-3" role="status" aria-live="polite" data-resume-pick={decision.picked.slug}>
                <p className="text-xs text-muted-foreground">Start here:</p>
                <p className="mt-1 text-sm font-semibold text-foreground">{decision.picked.title}</p>
                <p className="mt-1 text-sm leading-relaxed text-foreground/80">{decision.picked.nextAction.trim() ? decision.picked.nextAction : "Name a first action, or open this thread."}</p>
              </div>
              {!decision.alternatives ? <div className="flex flex-wrap gap-2">
                <button type="button" disabled={starting} aria-label="Yes, start this" onClick={() => start(decision.picked, "random_pick")} className="inline-flex min-h-11 items-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50">Yes, start this</button>
                <button type="button" disabled={starting} aria-label="Actually, I'd rather choose another open thread" onClick={() => setDecision({ ...decision, alternatives: true })} className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50">Actually, I'd rather…</button>
                {!decision.picked.nextAction.trim() && <button type="button" disabled={starting} aria-label="Name the first action" onClick={() => start(decision.picked, "random_pick", true)} style={{ minHeight: 44, minWidth: 44 }} className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 text-sm font-medium text-primary hover:bg-muted disabled:opacity-50">Name the first action</button>}
              </div> : <div className="space-y-2" aria-label="Other open threads">
                <p className="text-xs text-muted-foreground">Which one did you reach for?</p>
                {decision.pool.filter(choice => choice.id !== decision.picked.id).map(choice => <button type="button" key={choice.id} disabled={starting} onClick={() => start(choice, "reached_for")} data-resume-alternative={choice.slug} aria-label={`Start ${choice.title}: ${choice.nextAction.trim() ? choice.nextAction : "Open this thread"}`} className="block min-h-11 w-full rounded-xl border border-border p-3 text-left hover:bg-muted disabled:opacity-50">
                  <span className="block text-sm font-semibold text-foreground">{choice.title}</span>
                  <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">{choice.nextAction.trim() ? choice.nextAction : "Open this thread."}</span>
                </button>)}
              </div>}
              {starting && <p role="status" className="text-xs text-muted-foreground">Opening your thread…</p>}
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {choices.length > 1 && <button type="button" disabled={starting} onClick={toggleExpanded} aria-expanded={expanded} className="inline-flex min-h-11 items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-50">{expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}{expanded ? "Show one thread" : `More threads (${choices.length - 1})`}</button>}
            <button type="button" onClick={onMoveToCapture} disabled={starting} className="inline-flex min-h-11 items-center gap-1.5 text-xs font-medium text-primary hover:underline disabled:opacity-50"><Inbox className="h-3.5 w-3.5" /> Take these to Capture</button>
            {canDecide && <button type="button" disabled={starting} onClick={pick} aria-label="Can't pick? Decide for me." className="inline-flex min-h-11 min-w-[44px] items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"><Shuffle className="h-3.5 w-3.5" />Can't pick? Decide for me.</button>}
          </div>
        </>
      )}
    </section>
  );
}
