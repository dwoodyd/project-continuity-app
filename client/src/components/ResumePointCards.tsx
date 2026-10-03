import { ArrowRight, CalendarDays, Inbox } from "lucide-react";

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
  if (!context) return null;
  const choices = context.choices.filter((choice) => choice.nextAction.trim()).slice(0, 4);
  if (!context.nearestHardDate && choices.length === 0) return null;

  return (
    <section className="space-y-3" aria-label="Resume Point">
      {context.nearestHardDate && (
        <div className="rounded-2xl border p-4" style={{ borderColor: "color-mix(in srgb, var(--destructive) 38%, var(--border))", background: "color-mix(in srgb, var(--destructive) 6%, var(--card))" }}>
          <div className="flex items-start gap-3">
            <CalendarDays className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--destructive)" }} />
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--destructive)" }}>Cannot move</p>
              <p className="mt-1 text-sm font-semibold text-foreground">{context.nearestHardDate.hardDateLabel || context.nearestHardDate.hardDate}</p>
              <p className="mt-1 text-sm leading-relaxed text-foreground">{context.nearestHardDate.title}</p>
            </div>
          </div>
        </div>
      )}

      {choices.length > 0 && (
        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--accent-tint-text)" }}>Resume Point</p>
              <h2 className="mt-1 font-brand text-xl font-semibold text-foreground">Pick one thread to hold.</h2>
            </div>
            <ArrowRight className="mt-1 h-4 w-4 shrink-0" style={{ color: "var(--amber)" }} />
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {choices.map((choice) => (
              <div key={`${choice.category}:${choice.title}`} className="rounded-xl border border-border bg-muted/35 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{categoryLabel[choice.category] ?? choice.category}</p>
                <p className="mt-1 truncate text-sm font-semibold text-foreground">{choice.title}</p>
                <p className="mt-1 text-sm leading-snug text-foreground/80">{choice.nextAction}</p>
              </div>
            ))}
          </div>
          <button onClick={onMoveToCapture} className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium hover:underline" style={{ color: "var(--accent-tint-text)" }}>
            <Inbox className="h-3.5 w-3.5" /> Take these to Capture
          </button>
        </div>
      )}
    </section>
  );
}
