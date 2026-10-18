import { ChevronLeft, Copy, KeyRound } from "lucide-react";
import { useLocation } from "wouter";
import notify from "@/lib/notify";

const protocol = `You maintain my Threads in Continuary. A thread has a slug, a title, one or two sentences on where it stands, exactly one next action, and optionally a date that cannot move. At the end of a working session, or when I say "update my threads," do this: GET my threads; for each thread we touched, PUT only the fields that changed; if I finished the next action, POST to /done with the new one; if I started something new and ongoing, PUT a new slug. Never write more than one action into nextAction. Never add streaks, counts, or the word overdue. Do not change parked threads unless I mention them. Then tell me the nearest hard date and the single most urgent next action, in two lines.`;

export default function AssistantProtocolPage() {
  const [, navigate] = useLocation();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(protocol);
      notify.saved("Assistant instructions copied.");
    } catch {
      notify.error("Couldn’t copy that. Select the text and copy it instead.");
    }
  };

  return (
    <main className="w-full max-w-2xl mx-auto px-4 py-6 space-y-6" id="main-content">
      <button onClick={() => navigate("/settings")} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
        <ChevronLeft className="w-3.5 h-3.5" /> Settings
      </button>
      <header className="space-y-2">
        <div className="flex items-center gap-2" style={{ color: "var(--accent-tint-text)" }}>
          <KeyRound className="w-4 h-4" />
          <span className="text-xs font-semibold uppercase tracking-[0.16em]">Connected assistants</span>
        </div>
        <h1 className="font-brand text-3xl text-foreground">Assistant instructions</h1>
        <p className="text-sm leading-relaxed text-muted-foreground max-w-xl">
          Create a personal token in Settings, then paste these instructions into any assistant you trust with your Resume Point.
        </p>
      </header>
      <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
        <div className="rounded-xl border border-border bg-muted/30 p-4">
          <p className="text-sm font-semibold text-foreground">Connect with one click (recommended).</p>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">In Claude, ChatGPT or any assistant that supports MCP connectors, add this URL as a custom connector: <code className="rounded bg-background px-1.5 py-0.5 text-xs text-foreground">https://app.continuary.app/mcp</code>. Sign in to Continuary when prompted. That is the whole setup.</p>
        </div>
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium text-foreground">Copy-ready protocol</p>
          <button onClick={copy} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs font-medium text-foreground hover:bg-accent">
            <Copy className="w-3.5 h-3.5" /> Copy
          </button>
        </div>
        <pre className="whitespace-pre-wrap rounded-xl bg-muted p-4 text-sm leading-6 text-foreground font-sans">{protocol}</pre>
      </section>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Tokens are personal. The raw value appears once when you create it; revoke it from Settings whenever an assistant no longer needs access.
      </p>
    </main>
  );
}
