import React, { useState } from "react";
import { CalendarDays, ChevronDown, ChevronUp, Inbox } from "lucide-react";

type ResumeContext = {
  nearestHardDate: { hardDate: string; hardDateLabel: string | null; title: string } | null;
  choices: Array<{ category: string; title: string; nextAction: string }>;
};
const categoryLabel: Record<string, string> = {
  work: "Work", home: "Home", health: "Health", money: "Money", creative: "Creative", people: "People", other: "Other",
};

export function ResumePointCards({ context, onMoveToCapture }: {
  context: ResumeContext | undefined;
  onMoveToCapture: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const choices = (context?.choices ?? []).filter(choice => choice.nextAction.trim()).slice(0, 4);
  const visibleChoices = expanded ? choices : choices.slice(0, 1);
  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4" aria-label="Resume Point" style={{ order: -7 }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--accent-tint-text)" }}>Resume Point</h2>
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
          <div className="space-y-3">
            {visibleChoices.map(choice => <div key={`${choice.category}:${choice.title}`}>
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{categoryLabel[choice.category] ?? choice.category}</p>
              <p className="mt-1 text-sm font-semibold text-foreground">{choice.title}</p>
              <p className="mt-1 text-sm leading-relaxed text-foreground/80">{choice.nextAction}</p>
            </div>)}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {choices.length > 1 && <button onClick={() => setExpanded(!expanded)} aria-expanded={expanded} className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">{expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}{expanded ? "Show one thread" : `More threads (${choices.length - 1})`}</button>}
            <button onClick={onMoveToCapture} className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-primary hover:underline"><Inbox className="h-3.5 w-3.5" /> Take these to Capture</button>
          </div>
        </>
      )}
    </section>
  );
}
