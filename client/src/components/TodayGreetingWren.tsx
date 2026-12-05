import React, { useState } from "react";
import { WREN_CLIPS, WREN_STILLS, type WrenClipKey, type WrenStillKey } from "@/lib/wrenClips";
import { useWrenMediaPlayback } from "@/hooks/useWrenMediaPlayback";
import { WrenMediaStatus } from "@/components/WrenMediaStatus";

type TodayGreetingWrenProps = {
  clip: WrenClipKey;
  fallbackStill?: WrenStillKey;
};

/**
 * The non-negotiable Today greeting treatment: same fixed 102px placement,
 * but no card surface, stage, border, or radius. It deliberately owns its
 * playback path so the locked Focus Sessions renderer remains untouched.
 */
export function TodayGreetingWren({ clip, fallbackStill = "siliconeNeutral" }: TodayGreetingWrenProps) {
  const media = useWrenMediaPlayback(WREN_CLIPS[clip]);
  const [failedPoster, setFailedPoster] = useState<string | null>(null);
  const posterKey = `${media.videoKey}:${fallbackStill}`;
  const videoFailed = media.state === "failed";

  const sceneStyle = {
    WebkitMaskImage: "radial-gradient(ellipse 76% 82% at 50% 50%, black 45%, transparent 100%)",
    maskImage: "radial-gradient(ellipse 76% 82% at 50% 50%, black 45%, transparent 100%)",
  };

  return (
    <div className="relative h-full w-full" data-wren-media-state={media.state}>
      {videoFailed ? (
        failedPoster !== posterKey && (
          <img
            key={posterKey}
            src={WREN_STILLS[fallbackStill]}
            alt=""
            aria-hidden="true"
            onError={() => setFailedPoster(posterKey)}
            className="h-full w-full object-cover mix-blend-screen"
            style={sceneStyle}
          />
        )
      ) : (
        <video
          key={media.videoKey}
          ref={media.videoRef}
          poster={WREN_STILLS[fallbackStill]}
          autoPlay
          loop
          muted
          playsInline
          preload="metadata"
          aria-hidden="true"
          onError={media.onError}
          onPlaying={media.onPlaying}
          onPause={media.onPause}
          onWaiting={media.onWaiting}
          onEnded={media.onPause}
          className="h-full w-full object-cover mix-blend-screen"
          style={sceneStyle}
        >
          <source src={WREN_CLIPS[clip]} type="video/mp4" onError={media.onError} />
        </video>
      )}
      <WrenMediaStatus state={media.state} onPlay={media.play} onRetry={media.retry} compact />
    </div>
  );
}
