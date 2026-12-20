import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createElement, useEffect, useRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import AppDiscoveryGuide from "../client/src/components/AppDiscoveryGuide";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useEffect: vi.fn(actual.useEffect), useRef: vi.fn(actual.useRef) };
});

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const renderGuide = () => renderToStaticMarkup(createElement(Router, { ssrPath: "/welcome", children: createElement(AppDiscoveryGuide) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("member app discovery guide", () => {
  it("renders an accessible, visible reference outside the tour", () => {
    const html = renderGuide();
    expect(html).toContain('id="app-guide"');
    expect(html).toContain('aria-labelledby="app-guide-heading"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('<h2 id="app-guide-heading"');
    expect(html).toContain("A reference, not another tour.");
    expect(html).not.toContain("<details");
    expect(html).not.toContain("<video");
    expect(html).not.toContain("welcome-fade");
    const welcome = read("client/src/pages/WelcomePage.tsx");
    expect(welcome).toContain("<AppDiscoveryGuide />");
    expect(welcome).toContain('href="#app-guide"');
  });

  it("links each feature to an existing destination", () => {
    const html = renderGuide();
    const app = read("client/src/App.tsx");
    for (const href of ["/", "/vault", "/check-ins", "/evidence", "/focus", "/study", "/capture", "/capture/history", "/clarity"]) {
      expect(html).toContain(`href="${href}"`);
      expect(app).toContain(`<Route path="${href}"`);
    }
    for (const heading of ["Knowledge Vault", "Knowledge Graph", "Check-in archive", "Evidence Log", "Focus Sessions", "Single Focus Mode", "Capture", "Re-entry in Today"]) {
      expect(html).toMatch(new RegExp(`<h3[^>]*>${heading}</h3>`));
    }
  });

  it("explains saves, retrieval, and user-confirmed graph links without automatic AI promises", () => {
    const html = renderGuide();
    expect(html).toContain("Find them by title, tag, or summary.");
    expect(html).toContain("Quietly Waiting or Archived");
    expect(html).toContain("Processing is a separate choice");
    expect(html).toContain("Solid lines show saved project links");
    expect(html).toContain("dashed lines show shared tags, not confirmed relationships");
    expect(html).toContain("use Link to projects to choose or remove");
    expect(html).toContain("remain suggestions until you confirm a link");
    expect(html).not.toMatch(/automatically (tagged|linked|surfaced)|hidden links|AI-powered/i);
  });

  it("keeps the four problem concepts and named substates as non-evaluative reference material", () => {
    const html = renderGuide();
    for (const term of ["Restart Tax", "Burst Penalty", "Open Tab Spiral", "Lost Week", "Gathering", "Weaving", "Holding", "Tired", "Stuck", "Overwhelmed", "Ready"]) {
      expect(html).toMatch(new RegExp(`<dt[^>]*>${term}</dt>`));
    }
    expect(html).toContain("a read, not a grade");
    expect(html).toContain("not a requirement to return every day");
    expect(html).toContain("not clinical diagnoses");
    expect(html).toContain("not four automatic labels assigned to you");
    expect(html).not.toMatch(/score \d|streak|failure|punish/i);
  });

  it("has no data requests, persistence changes, pricing, or media dependencies", () => {
    const source = read("client/src/components/AppDiscoveryGuide.tsx");
    expect(source).not.toMatch(/trpc|useMutation|localStorage|sessionStorage|fetch\(|WrenPlayer|wrenClips|\$4\.99|\$9\.99/);
    expect(renderGuide()).toContain("Saving and sorting are separate");
  });

  function mountAnchorEffect(hash: string) {
    renderGuide();
    const ref = vi.mocked(useRef).mock.results[0].value as { current: unknown };
    const target = { scrollIntoView: vi.fn(), focus: vi.fn() };
    ref.current = target;
    const frames = new Map<number, FrameRequestCallback>();
    const listeners = new Map<string, () => void>();
    let nextFrame = 0;
    const windowMock = {
      location: { hash },
      requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => {
        frames.set(++nextFrame, callback);
        return nextFrame;
      }),
      cancelAnimationFrame: vi.fn((id: number) => frames.delete(id)),
      addEventListener: vi.fn((event: string, callback: () => void) => listeners.set(event, callback)),
      removeEventListener: vi.fn((event: string) => listeners.delete(event)),
    };
    vi.stubGlobal("window", windowMock);
    const cleanup = vi.mocked(useEffect).mock.calls[0][0]() as () => void;
    const advanceFrame = () => {
      const current = [...frames.values()];
      frames.clear();
      current.forEach((callback) => callback(0));
    };
    return { target, frames, listeners, windowMock, cleanup, advanceFrame };
  }

  it("scrolls and focuses a hash deep-link after both app-shell reset frames", () => {
    const { target, advanceFrame, cleanup, listeners } = mountAnchorEffect("#app-guide");
    expect(target.scrollIntoView).not.toHaveBeenCalled();
    advanceFrame();
    expect(target.scrollIntoView).not.toHaveBeenCalled();
    advanceFrame();
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "auto" });
    expect(target.focus).toHaveBeenCalledWith({ preventScroll: true });
    cleanup();
    expect(listeners.size).toBe(0);
  });

  it("leaves normal welcome entry alone and supports local hash navigation with cleanup", () => {
    const { target, frames, listeners, windowMock, cleanup, advanceFrame } = mountAnchorEffect("");
    expect(frames.size).toBe(0);
    windowMock.location.hash = "#app-guide";
    listeners.get("hashchange")?.();
    advanceFrame();
    advanceFrame();
    expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
    listeners.get("popstate")?.();
    expect(frames.size).toBe(1);
    cleanup();
    expect(frames.size).toBe(0);
    expect(listeners.size).toBe(0);
  });
});
