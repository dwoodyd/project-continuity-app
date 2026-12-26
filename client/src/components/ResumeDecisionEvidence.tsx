import { useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";

export function ResumeDecisionEvidence() {
  const [expanded, setExpanded] = useState(false);
  const { data: records, isLoading, error, refetch } = trpc.threads.getDecisionHistory.useQuery({ limit: 50 });
  if (isLoading) return <p className="text-xs text-muted-foreground">Opening your thread-start record…</p>;
  if (error) return <section className="rounded-xl border border-border p-4 text-sm text-muted-foreground" aria-label="Thread-start record"><p>Your thread-start record could not be opened.</p><button type="button" onClick={() => refetch()} className="mt-2 min-h-9 text-sm text-primary hover:underline">Retry thread-start record</button></section>;
  if (!records?.length) return null;
  const visible = expanded ? records : records.slice(0, 5);
  return (
    <section className="space-y-3" aria-label="Thread-start record" data-testid="resume-decision-evidence">
      <div>
        <h2 className="text-sm font-medium uppercase tracking-wide text-muted-foreground">Thread starts</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Recent starts after “Decide for me,” each with its own date. Just a record of what you chose, not a score.</p>
      </div>
      <div className="space-y-2">
        {visible.map(record => <article key={record.eventId} data-decision-event={record.decisionId} className="rounded-xl border border-border bg-card/60 p-4">
          <time dateTime={new Date(record.startedAt).toISOString()} className="text-xs text-muted-foreground">{new Date(record.startedAt).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>
          <Link href={`/resume-point?thread=${encodeURIComponent(record.slug)}`} className="mt-1 block text-sm font-medium text-primary hover:underline">{record.title}</Link>
          <p className="mt-1 text-sm text-foreground/80 whitespace-pre-wrap">{record.nextAction.trim() ? record.nextAction : "No next action named at the time."}</p>
          <p className="mt-2 text-xs text-muted-foreground">{record.path === "random_pick" ? "Took the random pick" : "Chose the thread you reached for"} · {record.category}</p>
        </article>)}
      </div>
      {records.length > 5 && <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} className="min-h-10 text-sm text-primary hover:underline">{expanded ? "Show fewer starts" : `Show recent starts (${records.length})`}</button>}
      {records.length === 50 && <p className="text-xs text-muted-foreground">Showing the 50 most recent starts.</p>}
    </section>
  );
}
