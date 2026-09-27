import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { WREN_CLIPS, VERIFIED_WREN_CLIP_KEYS } from "../client/src/lib/wrenClips";

const root = resolve(import.meta.dirname, "..");
const source = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("optimized Wren media delivery", () => {
  it("maps every reviewed autoplay and protected Focus clip to mobile MP4 media", () => {
    const protectedFocus = ["weaving", "reading", "lookingup"] as const;
    for (const clip of [...VERIFIED_WREN_CLIP_KEYS, ...protectedFocus]) {
      expect(WREN_CLIPS[clip]).toMatch(/^\/api\/media\/continuary-wren-mobile-.+\.mp4$/);
    }
  });

  it("keeps optimized media behind the same-origin range-aware proxy", () => {
    const proxy = source("server/_core/storageProxy.ts");
    expect(proxy).toContain("PUBLIC_OPTIMIZED_WREN_KEY");
    expect(proxy).toContain("PUBLIC_PROJECT_MEDIA_ORIGIN");
    expect(proxy).toContain('res.set("Accept-Ranges", "bytes")');
    expect(proxy).not.toMatch(/res\.set\(\s*[`'"]Access-Control-Allow-Origin/);
  });

  it("preloads only the next onboarding scene and prioritizes current playback", () => {
    const onboarding = source("client/src/pages/OnboardingPage.tsx");
    const intro = source("client/src/components/WrenIntroMoment.tsx");
    expect(onboarding).toContain("NEXT_ONBOARDING_VIDEO");
    expect(onboarding).toContain("useNextOnboardingVideoPreload(step)");
    expect(onboarding).toContain('video.preload = "auto"');
    expect(onboarding).toContain('preload="auto"');
    expect(intro).toContain('preload="auto"');
  });
});
