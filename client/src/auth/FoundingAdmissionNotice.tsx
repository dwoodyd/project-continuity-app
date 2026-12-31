export function FoundingAdmissionNotice({ status, onRetry }: {
  status: "idle" | "claiming" | "full" | "unavailable" | "granted";
  onRetry: () => void;
}) {
  if (status !== "full" && status !== "unavailable") return null;
  return (
    <aside role="status" aria-label="Founding availability" className="mx-4 my-3 rounded-xl border border-border bg-card px-4 py-3 text-sm text-foreground">
      <p className="leading-relaxed">{status === "full"
        ? "The first 100 founding places are full. You can continue on Free. The waitlist is optional."
        : "We could not confirm founding availability. You can continue on Free and check again when you choose."}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        {status === "full" && <a href="/waitlist" className="inline-flex min-h-[44px] items-center underline underline-offset-4">Optional founding waitlist</a>}
        {status === "unavailable" && <button type="button" onClick={onRetry} className="min-h-[44px] underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Check founding availability again</button>}
      </div>
    </aside>
  );
}
