import { useEffect, useRef, useState, type SyntheticEvent } from "react";

export type WrenMediaState = "loading" | "playing" | "paused" | "failed";

/** Only used by Today and Intro; the protected Focus player is independent. */
export function useWrenMediaPlayback(src: string) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [playback, setPlayback] = useState<{ src: string; attempt: number; state: WrenMediaState }>({ src, attempt, state: "loading" });
  const requestRef = useRef(0);
  const state = playback.src === src && playback.attempt === attempt ? playback.state : "loading";
  const videoKey = `${src}:${attempt}`;

  const update = (next: WrenMediaState) => {
    setPlayback({ src, attempt, state: next });
  };

  const fail = () => {
    requestRef.current += 1;
    update("failed");
  };

  const play = () => {
    const video = videoRef.current;
    if (!video) return;
    const request = ++requestRef.current;
    update("loading");
    const rejected = (error: unknown) => {
      if (request !== requestRef.current || videoRef.current !== video) return;
      // Browser policy/interruptions need a user gesture, not a network retry.
      const name = error instanceof Error || (typeof error === "object" && error !== null && "name" in error)
        ? (error as { name: string }).name : "";
      update(name === "NotAllowedError" || name === "AbortError" ? "paused" : "failed");
    };
    try {
      // Call synchronously from the Play button to retain the browser's user gesture.
      const result = video.play();
      result?.catch(rejected);
    } catch (error) {
      rejected(error);
    }
    // Only a real `playing` event clears the loading state, not loaded metadata
    // or a fulfilled play promise before a frame has been presented.
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    // key remounts select a fresh source even after the prior video failed.
    video.load();
    play();
    return () => { requestRef.current += 1; };
    // The source/retry identity, not each render, owns the playback attempt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, attempt]);

  useEffect(() => {
    if (state !== "loading") return;
    // A stalled network or never-settling play request must not leave a loader forever.
    const timeout = window.setTimeout(fail, 15_000);
    return () => window.clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, attempt, state]);

  const isCurrentMedia = (event: SyntheticEvent<HTMLVideoElement | HTMLSourceElement>) => {
    const video = videoRef.current;
    return video !== null && (event.currentTarget === video || event.currentTarget.parentElement === video);
  };

  return {
    state,
    videoRef,
    videoKey,
    play,
    retry: () => {
      requestRef.current += 1;
      setAttempt(value => value + 1);
    },
    onError: (event: SyntheticEvent<HTMLVideoElement | HTMLSourceElement>) => {
      if (isCurrentMedia(event)) fail();
    },
    onPlaying: (event: SyntheticEvent<HTMLVideoElement>) => {
      if (!isCurrentMedia(event)) return;
      requestRef.current += 1;
      update("playing");
    },
    onPause: (event: SyntheticEvent<HTMLVideoElement>) => {
      if (!isCurrentMedia(event)) return;
      if (state === "playing" || (state === "loading" && (videoRef.current?.readyState ?? 0) >= 2)) {
        requestRef.current += 1;
        update("paused");
      }
    },
    onWaiting: (event: SyntheticEvent<HTMLVideoElement>) => {
      if (isCurrentMedia(event) && state === "playing") update("loading");
    },
  };
}
