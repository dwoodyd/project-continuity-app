import React from "react";
import { Play, RotateCcw } from "lucide-react";
import type { WrenMediaState } from "@/hooks/useWrenMediaPlayback";

type WrenMediaStatusProps = {
  state: WrenMediaState;
  onPlay: () => void;
  onRetry: () => void;
  compact?: boolean;
};

/** Absolute, media-only controls: never add height or cover the scene's actions. */
export function WrenMediaStatus({ state, onPlay, onRetry, compact = false }: WrenMediaStatusProps) {
  if (state === "playing") return null;

  return (
    <div className={compact
      ? "pointer-events-none absolute inset-0 flex items-center justify-center"
      : "pointer-events-none absolute right-4 top-4 z-20 sm:right-6 sm:top-6"}>
      {state === "loading" ? (
        <div role="status" aria-live="polite" className={`flex items-center gap-2 text-[#F3BF68] ${compact ? "flex-col text-center text-[10px] leading-tight" : "rounded-md bg-[#161815]/85 px-3 py-2 text-xs"}`}>
          <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full border border-[#F3BF68]/40 border-t-[#F3BF68]" />
          <span><span className="font-semibold">Wren</span><span className={compact ? "block" : "ml-2"}>Loading video</span></span>
        </div>
      ) : (
        <button
          type="button"
          aria-label={state === "failed" ? "Retry video" : "Play Wren video"}
          onClick={state === "failed" ? onRetry : onPlay}
          className={`pointer-events-auto flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#161815]/95 text-[#F5EEE2] shadow-sm transition-transform duration-150 active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F3BF68] ${compact ? "max-w-[94px] px-2 py-1 text-[11px]" : "px-3 py-2 text-xs"}`}
        >
          {state === "failed" ? (
            <>{!compact && <RotateCcw aria-hidden="true" className="h-4 w-4" />}<span>Retry video</span></>
          ) : (
            <><Play aria-hidden="true" className={compact ? "h-5 w-5" : "h-4 w-4"} /><span>Play</span></>
          )}
        </button>
      )}
    </div>
  );
}
