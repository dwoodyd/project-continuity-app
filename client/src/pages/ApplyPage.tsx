import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import notify from "@/lib/notify";
import { Link } from "wouter";
import { ArrowLeft, CheckCircle2 } from "lucide-react";
import { PageMeta } from "@/components/PageMeta";

/** Public free entry. Seat availability never requires an application or code. */
export default function ApplyPage() {
  const { data: slots, isLoading: isLoadingSlots } = trpc.founding.slots.useQuery(undefined, {
    staleTime: 40_000,
    retry: false,
  });
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [reason, setReason] = useState("");
  const [joinedWaitlist, setJoinedWaitlist] = useState(false);
  const joinWaitlist = trpc.waitlist.join.useMutation({
    onSuccess: () => setJoinedWaitlist(true),
    onError: (err) => notify.error(err.message || "Something went wrong. Please try again."),
  });
  const seatsAreFull = slots?.remaining === 0;

  function handleWaitlistSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!email.trim()) {
      notify.error("Please enter your email address.");
      return;
    }
    joinWaitlist.mutate({ email: email.trim(), name: name.trim() || undefined, reason: reason.trim() || undefined });
  }

  return (
    <>
      <PageMeta title="Start free" description="First 100 members get 90 days of Pro, no card, and a locked founding rate. Your founding rate stays locked for as long as you stay subscribed." path="/apply" />
      <main id="main-content" className="min-h-screen flex flex-col items-center justify-center px-6 py-16" style={{ background: "oklch(0.09 0.015 240)", color: "oklch(0.97 0.01 80)" }}>
        <div className="max-w-md w-full space-y-8">
          <a href="https://continuary.app" className="inline-flex min-h-11 items-center gap-2 text-sm" style={{ color: "oklch(0.74 0.14 72)" }}><ArrowLeft className="w-4 h-4" /> Back to Continuary</a>
          <section className="space-y-4">
            <p className="text-xs font-semibold uppercase tracking-widest" style={{ color: "oklch(0.74 0.14 72)" }}>Continuary</p>
            <h1 className="font-brand text-4xl leading-tight" style={{ color: "oklch(0.97 0.01 80)" }}>Start free.</h1>
            <p className="text-base leading-relaxed" style={{ color: "oklch(0.80 0.01 240)" }}>First 100 members get 90 days of Pro, no card, and a locked founding rate.</p>
            <p className="text-sm leading-relaxed" style={{ color: "oklch(0.80 0.01 240)" }}>Your founding rate stays locked for as long as you stay subscribed.</p>
            <a href="/sign-in" className="inline-flex min-h-12 w-full items-center justify-center rounded-md text-base font-semibold" style={{ background: "oklch(0.74 0.14 72)", color: "oklch(0.12 0.02 240)" }}>Start free</a>
            <p className="text-sm leading-relaxed" style={{ color: "oklch(0.75 0.01 240)" }}>No application approval or invite code is required. If founding seats are full, you can still use Free.</p>
            <p className="text-sm leading-relaxed" aria-live="polite" style={{ color: "oklch(0.75 0.01 240)" }}>
              {isLoadingSlots ? "Checking founding-seat availability. You can Start free now." : seatsAreFull ? "Founding seats are full. The waitlist below is optional." : slots ? `${slots.remaining} of 100 founding seats remain.` : "Start free while founding-seat availability is checked."}
            </p>
          </section>
          {joinedWaitlist ? (
            <section className="space-y-3" aria-live="polite">
              <CheckCircle2 className="w-8 h-8" style={{ color: "oklch(0.74 0.14 72)" }} />
              <h2 className="text-xl font-semibold">You're on the list.</h2>
              <p className="text-sm leading-relaxed" style={{ color: "oklch(0.80 0.01 240)" }}>Your waitlist request is saved for {email}. You can Start free now; this request does not reserve a founding seat.</p>
            </section>
          ) : seatsAreFull && (
            <section className="space-y-4 border-t pt-6" style={{ borderColor: "oklch(0.25 0.015 240)" }}>
              <h2 className="text-xl font-semibold">Optional founding waitlist</h2>
              <p className="text-sm leading-relaxed" style={{ color: "oklch(0.80 0.01 240)" }}>Join if you would like to hear about future founding availability. Free access does not depend on joining.</p>
              <form onSubmit={handleWaitlistSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="waitlist-email" className="text-sm font-medium">Email address (required for the waitlist)</label>
                  <Input id="waitlist-email" type="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} required className="bg-white/5 border-white/10 text-white placeholder:text-white/50" />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="waitlist-name" className="text-sm font-medium">Name (optional)</label>
                  <Input id="waitlist-name" type="text" placeholder="Your name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} className="bg-white/5 border-white/10 text-white placeholder:text-white/50" />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="waitlist-reason" className="text-sm font-medium">What draws you to Continuary? (optional)</label>
                  <Textarea id="waitlist-reason" placeholder="A sentence or two is plenty." value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} rows={3} className="bg-white/5 border-white/10 text-white placeholder:text-white/50 resize-none" />
                </div>
                <Button type="submit" disabled={joinWaitlist.isPending || !email.trim()} className="w-full min-h-12 text-base font-semibold" style={{ background: "oklch(0.74 0.14 72)", color: "oklch(0.12 0.02 240)" }}>{joinWaitlist.isPending ? "Joining…" : "Join the waitlist (optional)"}</Button>
              </form>
            </section>
          )}
          <div className="border-t pt-5 text-center space-y-2" style={{ borderColor: "oklch(0.25 0.015 240)" }}>
            <p className="text-sm" style={{ color: "oklch(0.75 0.01 240)" }}>Have a personal invite? <Link href="/invite-gate" className="inline-flex min-h-11 items-center underline underline-offset-2" style={{ color: "oklch(0.74 0.14 72)" }}>Redeem your invite code</Link></p>
            <p className="text-sm" style={{ color: "oklch(0.75 0.01 240)" }}>Have a referral code from a founding member? <Link href="/redeem-referral" className="inline-flex min-h-11 items-center underline underline-offset-2" style={{ color: "oklch(0.74 0.14 72)" }}>Continue with your referral</Link></p>
          </div>
        </div>
      </main>
    </>
  );
}
