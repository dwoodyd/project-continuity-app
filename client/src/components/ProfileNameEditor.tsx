import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { trpc } from "@/lib/trpc";
import { Loader2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

/** Edits the canonical member-controlled users.name, never a login identifier. */
export function ProfileNameEditor() {
  const { user, loading, error: authError, refresh } = useAuth();
  const utils = trpc.useUtils();
  const updateName = trpc.settings.updateName.useMutation();
  const inputId = useId();
  const descriptionId = `${inputId}-description`;
  const errorId = `${inputId}-error`;
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty = useRef(false);
  const saving = useRef(false);

  useEffect(() => {
    // Background auth reads may update an untouched field, but never an edit
    // (including a failed save). The draft stays in component memory only.
    if (user && !loading && !dirty.current && !saving.current) {
      setDraft(user.name ?? "");
    }
  }, [user?.id, user?.name, loading]);

  const name = (draft ?? "").trim();
  const tooLong = name.length > 100;
  const unavailable = loading || !user || draft === null;
  const canSave = !unavailable && !updateName.isPending && !saving.current
    && name.length > 0 && !tooLong && name !== (user?.name ?? "");

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave || saving.current || !user) return;
    // A ref also guards multiple submissions before the pending render commits.
    saving.current = true;
    setError(null);
    setSaved(false);
    const memberId = user.id;
    try {
      const acknowledged = await updateName.mutateAsync({ name });
      // An older in-flight auth read must not undo the acknowledged name.
      await utils.auth.me.cancel();
      utils.auth.me.setData(undefined, current =>
        current?.id === memberId ? { ...current, name: acknowledged.name } : current
      );
      dirty.current = false;
      setDraft(acknowledged.name);
      setSaved(true);
      // The write has already been verified by the endpoint. A subsequent read
      // failure is not a failed save and must not erase the acknowledged cache.
      void utils.auth.me.invalidate().catch(() => undefined);
    } catch {
      setError("Couldn’t save your name. Your draft is still here. Try Save name again.");
    } finally {
      saving.current = false;
    }
  };

  return (
    <form onSubmit={handleSave} className="min-w-0 space-y-3 border-t border-border py-4" aria-busy={updateName.isPending}>
      <div className="min-w-0 space-y-1">
        <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
          Name Wren calls you
        </label>
        <p id={descriptionId} className="text-xs leading-relaxed text-muted-foreground">
          Wren uses this name throughout the app. Spaces and Unicode are welcome, up to 100 characters.
        </p>
      </div>
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start">
        <Input
          id={inputId}
          name="memberName"
          type="text"
          autoComplete="name"
          maxLength={100}
          value={draft ?? ""}
          disabled={unavailable || updateName.isPending}
          aria-describedby={`${descriptionId}${error || tooLong ? ` ${errorId}` : ""}`}
          aria-invalid={Boolean(error || tooLong)}
          className="h-11 min-h-[44px] min-w-0 flex-1 text-base"
          onChange={event => {
            dirty.current = true;
            setDraft(event.target.value);
            setSaved(false);
            setError(null);
          }}
          onKeyDown={event => {
            // Enter confirms IME composition rather than submitting a name.
            if (event.key === "Enter" && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
              event.preventDefault();
            }
          }}
        />
        <Button type="submit" disabled={!canSave} className="min-h-[44px] w-full sm:w-auto">
          {updateName.isPending ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Saving…</> : "Save name"}
        </Button>
      </div>
      {loading && <p role="status" className="text-xs text-muted-foreground">Loading your name…</p>}
      {!loading && !user && authError && (
        <div className="space-y-2">
          <p role="alert" className="text-xs text-destructive">Couldn’t load your name. Please try again.</p>
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => { void refresh(); }}>
            Retry loading name
          </Button>
        </div>
      )}
      {(error || tooLong) && (
        <p id={errorId} role="alert" className="break-words text-xs leading-relaxed text-destructive">
          {error ?? "Use up to 100 characters for your name."}
        </p>
      )}
      {saved && <p role="status" className="text-xs text-muted-foreground">Name saved. Wren will use it throughout the app.</p>}
    </form>
  );
}
