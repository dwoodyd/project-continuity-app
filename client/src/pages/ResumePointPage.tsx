import { ArrowDown, ArrowUp, Check, ChevronLeft, Pause, Pencil, Plus, Save } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useLocation, useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ResumePointCards, type ResumeContext } from "@/components/ResumePointCards";
import { useResumeDecisionStart } from "@/hooks/useResumeDecisionStart";
import notify from "@/lib/notify";
import { trpc } from "@/lib/trpc";

const categories = ["work", "home", "health", "money", "creative", "people", "other"] as const;
type Category = (typeof categories)[number];
type Draft = { title: string; state: string; nextAction: string; hardDate: string; hardDateLabel: string; category: Category };
const emptyDraft = (): Draft => ({ title: "", state: "", nextAction: "", hardDate: "", hardDateLabel: "", category: "other" });

function dateLabel(value: string | null, fallback: string | null) {
  if (!value) return null;
  return fallback || new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(`${value}T12:00:00`));
}

export default function ResumePointPage() {
  const [, navigate] = useLocation();
  const search = useSearch();
  const selectedSlug = new URLSearchParams(search).get("thread");
  const nameFirstAction = new URLSearchParams(search).get("nameAction") === "1";
  const openedActionEditor = useRef<string | null>(null);
  const utils = trpc.useUtils();
  const startResumeDecision = useResumeDecisionStart();
  const { data: threads, isLoading, isFetching, isFetchedAfterMount, error } = trpc.threads.list.useQuery(undefined, { refetchOnMount: "always" });
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(emptyDraft);
  const [editVersion, setEditVersion] = useState<number | null>(null);

  const refresh = () => Promise.all([
    utils.threads.list.invalidate(),
    utils.threads.getFocusContext.invalidate(),
  ]);
  const create = trpc.threads.create.useMutation({
    onSuccess: async () => { await refresh(); setDraft(emptyDraft()); setCreateOpen(false); notify.saved("Resume Point saved."); },
    onError: (error) => notify.error(error.message || "Couldn’t save that Resume Point."),
  });
  const update = trpc.threads.update.useMutation({
    onSuccess: async () => {
      await refresh();
      setEditingSlug(null);
      if (nameFirstAction && selectedSlug) navigate(`/resume-point?thread=${encodeURIComponent(selectedSlug)}`, { replace: true });
      notify.saved("Resume Point updated.");
    },
    onError: (error) => notify.error(error.message || "Couldn’t update that Resume Point."),
  });

  const visible = useMemo(() => threads?.filter((thread) => !thread.parked) ?? [], [threads]);
  const parked = useMemo(() => threads?.filter((thread) => thread.parked) ?? [], [threads]);
  const shownThreads = selectedSlug ? visible.filter(thread => thread.slug === selectedSlug) : visible;
  const resumeContext = useMemo<ResumeContext>(() => {
    const decisionChoices = visible.map(({ id, slug, category, title, nextAction }) => ({ id, slug, category, title, nextAction }));
    // Match the existing compact category projection, without narrowing the decision pool.
    const namedByCategory = new Map<string, (typeof decisionChoices)[number]>();
    for (const choice of decisionChoices) {
      if (choice.nextAction.trim() && !namedByCategory.has(choice.category)) namedByCategory.set(choice.category, choice);
    }
    const nearest = visible.filter(thread => thread.hardDate).sort((a, b) => a.hardDate!.localeCompare(b.hardDate!))[0];
    return {
      nearestHardDate: nearest ? { hardDate: nearest.hardDate!, hardDateLabel: nearest.hardDateLabel, title: nearest.title } : null,
      choices: Array.from(namedByCategory.values()),
      decisionChoices,
    };
  }, [visible]);
  useEffect(() => {
    if (!nameFirstAction || !selectedSlug || openedActionEditor.current === selectedSlug || isFetching || !isFetchedAfterMount || error) return;
    const thread = threads?.find(thread => thread.slug === selectedSlug && !thread.parked);
    if (!thread) return;
    openedActionEditor.current = selectedSlug;
    setEditingSlug(thread.slug);
    setEditVersion(thread.version);
    setEditDraft({ title: thread.title, state: thread.state, nextAction: thread.nextAction, hardDate: thread.hardDate ?? "", hardDateLabel: thread.hardDateLabel ?? "", category: thread.category as Category });
  }, [nameFirstAction, selectedSlug, threads, isFetching, isFetchedAfterMount, error]);
  const openEdit = (thread: NonNullable<typeof threads>[number]) => {
    setEditingSlug(thread.slug);
    setEditVersion(thread.version);
    setEditDraft({
      title: thread.title,
      state: thread.state,
      nextAction: thread.nextAction,
      hardDate: thread.hardDate ?? "",
      hardDateLabel: thread.hardDateLabel ?? "",
      category: thread.category as Category,
    });
  };
  const saveEdit = (thread: NonNullable<typeof threads>[number]) => {
    if (editingSlug !== thread.slug || editVersion === null) return;
    update.mutate({
      slug: thread.slug,
      expectedVersion: editVersion,
      changes: {
        title: editDraft.title,
        state: editDraft.state,
        nextAction: editDraft.nextAction,
        hardDate: editDraft.hardDate || null,
        hardDateLabel: editDraft.hardDateLabel || null,
        category: editDraft.category,
      },
    });
  };
  const move = (thread: NonNullable<typeof threads>[number], delta: -1 | 1) => update.mutate({
    slug: thread.slug,
    expectedVersion: thread.version,
    changes: { order: thread.order + delta },
  });

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6" id="main-content">
      <div className="flex items-center justify-between gap-3">
        <button onClick={() => navigate("/")} className="inline-flex min-h-9 items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"><ChevronLeft className="h-3.5 w-3.5" />Today</button>
        {selectedSlug && <a href="/resume-point" className="inline-flex min-h-9 items-center text-xs font-medium text-primary hover:underline">All threads</a>}
      </div>
      <header className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-[0.16em]" style={{ color: "var(--accent-tint-text)" }}>Reflect</p>
        <h1 className="font-brand text-3xl font-semibold text-foreground">Resume Point</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">A small, factual place to leave the thread: where it stands, the one next action, and any date that cannot move.</p>
      </header>

      {!selectedSlug && <div className="rounded-2xl border border-border bg-card p-4">
        <div className="flex items-center justify-between gap-3">
          <div><p className="font-medium text-foreground">Start a thread</p><p className="mt-1 text-xs text-muted-foreground">Keep the next action to one movable thing.</p></div>
          <Button size="sm" onClick={() => setCreateOpen((open) => !open)}><Plus className="mr-1.5 h-3.5 w-3.5" />{createOpen ? "Close" : "Add"}</Button>
        </div>
        {createOpen && <ThreadForm draft={draft} setDraft={setDraft} submitLabel="Save Resume Point" pending={create.isPending} onSubmit={() => create.mutate({ title: draft.title, state: draft.state, nextAction: draft.nextAction, category: draft.category, hardDate: draft.hardDate || null, hardDateLabel: draft.hardDateLabel || null })} />}
      </div>}

      {!selectedSlug && !createOpen && !editingSlug && !isFetching && isFetchedAfterMount && !error && visible.length >= 2 && <ResumePointCards
        context={resumeContext}
        onStartDecision={startResumeDecision}
        onMoveToCapture={() => {
          try { sessionStorage.setItem("continuary-resume-capture", JSON.stringify(resumeContext.choices)); } catch {}
          navigate("/capture");
        }}
      />}

      {isLoading ? <p className="text-sm text-muted-foreground">Opening your Resume Point…</p> : selectedSlug && shownThreads.length === 0 ? (
        <p className="rounded-xl border border-border p-4 text-sm text-muted-foreground">This thread is not currently open. It may be parked. <a href="/resume-point" className="text-primary hover:underline">Open all threads</a> to find it.</p>
      ) : visible.length === 0 && parked.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border p-6 text-sm leading-relaxed text-muted-foreground">Nothing is being held here yet. Add a thread when you want a clear place to come back to.</div>
      ) : (
        <section className="space-y-3" aria-label={selectedSlug ? "Selected Resume Point" : "Open Resume Points"} data-selected-thread={selectedSlug ?? undefined}>
          {shownThreads.map((thread, index) => (
            <ThreadCard key={thread.id} thread={thread} editing={editingSlug === thread.slug} focusNextAction={nameFirstAction && selectedSlug === thread.slug} draft={editDraft} setDraft={setEditDraft} onEdit={() => openEdit(thread)} onCancel={() => setEditingSlug(null)} onSave={() => saveEdit(thread)} pending={update.isPending} onPark={() => update.mutate({ slug: thread.slug, expectedVersion: thread.version, changes: { parked: true } })} onMoveUp={() => move(thread, -1)} onMoveDown={() => move(thread, 1)} first={index === 0} last={index === shownThreads.length - 1} />
          ))}
        </section>
      )}

      {!selectedSlug && parked.length > 0 && <section className="space-y-2"><h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Parked</h2>{parked.map((thread) => <div key={thread.id} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3"><div className="min-w-0"><p className="truncate text-sm font-medium text-foreground">{thread.title}</p><p className="truncate text-xs text-muted-foreground">{thread.nextAction || "No next action held"}</p></div><button onClick={() => update.mutate({ slug: thread.slug, expectedVersion: thread.version, changes: { parked: false } })} className="shrink-0 text-xs font-medium hover:underline" style={{ color: "var(--accent-tint-text)" }}>Unpark</button></div>)}</section>}
    </main>
  );
}

function ThreadCard({ thread, editing, focusNextAction, draft, setDraft, onEdit, onCancel, onSave, pending, onPark, onMoveUp, onMoveDown, first, last }: any) {
  const deadline = dateLabel(thread.hardDate, thread.hardDateLabel);
  return <article className="rounded-2xl border border-border bg-card p-4 space-y-3">
    {editing ? <ThreadForm draft={draft} setDraft={setDraft} submitLabel="Save changes" pending={pending} onSubmit={onSave} onCancel={onCancel} focusNextAction={focusNextAction} /> : <>
      <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{thread.category}</p><h2 className="mt-1 text-lg font-semibold text-foreground">{thread.title}</h2></div>{deadline && <span className="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold" style={{ color: "var(--destructive)", background: "color-mix(in srgb, var(--destructive) 9%, var(--card))" }}>{deadline}</span>}</div>
      {thread.state && <p className="text-sm leading-relaxed text-muted-foreground whitespace-pre-wrap">{thread.state}</p>}
      <div className="rounded-xl p-3" style={{ background: "color-mix(in srgb, var(--amber) 8%, var(--card))" }}><p className="text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--accent-tint-text)" }}>One next action</p><p className="mt-1 text-sm font-medium text-foreground">{thread.nextAction.trim() ? thread.nextAction : "Not named yet"}</p></div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><button onClick={onEdit} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><Pencil className="h-3.5 w-3.5" />Edit</button><button onClick={onPark} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><Pause className="h-3.5 w-3.5" />Park</button><span className="ml-auto flex items-center gap-1"><button disabled={first} onClick={onMoveUp} className="rounded p-1 text-muted-foreground hover:bg-muted disabled:opacity-30" aria-label="Move earlier"><ArrowUp className="h-3.5 w-3.5" /></button><button disabled={last} onClick={onMoveDown} className="rounded p-1 text-muted-foreground hover:bg-muted disabled:opacity-30" aria-label="Move later"><ArrowDown className="h-3.5 w-3.5" /></button></span></div>
    </>}
  </article>;
}

function ThreadForm({ draft, setDraft, submitLabel, pending, onSubmit, onCancel, focusNextAction = false }: { draft: Draft; setDraft: Dispatch<SetStateAction<Draft>>; submitLabel: string; pending: boolean; onSubmit: () => void; onCancel?: () => void; focusNextAction?: boolean }) {
  const set = (key: keyof Draft, value: string) => setDraft((current) => ({ ...current, [key]: value } as Draft));
  return <div className="mt-4 grid gap-3"><Input value={draft.title} onChange={(event) => set("title", event.target.value)} maxLength={80} placeholder="Thread title" /><Textarea value={draft.state} onChange={(event) => set("state", event.target.value)} maxLength={600} rows={2} placeholder="Where this stands — one or two sentences" /><Textarea value={draft.nextAction} onChange={(event) => set("nextAction", event.target.value)} maxLength={200} rows={2} placeholder="Exactly one next action" autoFocus={focusNextAction} /><div className="grid gap-3 sm:grid-cols-2"><input type="date" value={draft.hardDate} onChange={(event) => set("hardDate", event.target.value)} aria-label="Hard date" className="h-9 rounded-lg border border-border bg-background px-3 text-xs text-foreground" /><select value={draft.category} onChange={(event) => set("category", event.target.value)} className="h-9 rounded-lg border border-border bg-background px-3 text-xs text-foreground">{categories.map((category) => <option key={category} value={category}>{category[0].toUpperCase() + category.slice(1)}</option>)}</select></div><Input value={draft.hardDateLabel} onChange={(event) => set("hardDateLabel", event.target.value)} maxLength={80} placeholder="Optional label for the date" /><div className="flex gap-2"><Button size="sm" disabled={!draft.title.trim() || pending} onClick={onSubmit}><Save className="mr-1.5 h-3.5 w-3.5" />{pending ? "Saving…" : submitLabel}</Button>{onCancel && <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>}</div></div>;
}
