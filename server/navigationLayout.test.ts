import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import {
  activeNavigationGroup,
  jsonObject,
  mergeNavigationLayout,
  navigationGroupExpanded,
  normalizeNavigationLayout,
} from "../shared/navigationLayout";

vi.mock("./db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./db")>();
  return {
    ...actual,
    getUserProfile: vi.fn(),
    updateUserProfile: vi.fn(),
    upsertUserProfile: vi.fn(),
  };
});
import * as db from "./db";
import { settingsRouter } from "./routers/settings";

type Profile = { userId: number; dashboardLayout: string | null; [key: string]: unknown };
const profiles = new Map<number, Profile>();
const caller = (memberId: number | null) => settingsRouter.createCaller({
  user: memberId === null ? null : { id: memberId, role: "user" },
  req: {}, res: {}, sessionJti: null, sessionExp: null,
} as TrpcContext);
const seed = (memberId: number, layout: unknown) => profiles.set(memberId, {
  userId: memberId, dashboardLayout: layout === null ? null : JSON.stringify(layout),
});
const stored = (memberId: number) => jsonObject(profiles.get(memberId)?.dashboardLayout);

beforeEach(() => {
  vi.clearAllMocks();
  profiles.clear();
  vi.mocked(db.getUserProfile).mockImplementation(async (memberId) => {
    const profile = profiles.get(memberId);
    return profile ? { ...profile } as any : undefined;
  });
  vi.mocked(db.updateUserProfile).mockImplementation(async (memberId, patch) => {
    const current = profiles.get(memberId);
    if (current) profiles.set(memberId, { ...current, ...patch } as Profile);
  });
  vi.mocked(db.upsertUserProfile).mockImplementation(async (profile) => {
    profiles.set(profile.userId, {
      dashboardLayout: null, ...profiles.get(profile.userId), ...profile,
    } as Profile);
  });
});

describe("desktop navigation presentation", () => {
  it("collapses every secondary group for new or invalid preferences", () => {
    const expected = { expanded: { work: false, reflect: false, vault: false, more: false, admin: false } };
    for (const input of [null, undefined, [], "broken", { expanded: { work: "yes" } }]) {
      expect(normalizeNavigationLayout(input)).toEqual(expected);
    }
    expect(normalizeNavigationLayout({ expanded: { work: true, more: false, unknown: true } }).expanded)
      .toEqual({ ...expected.expanded, work: true });
  });

  it("reveals an active nested route, but manual collapse remains usable", () => {
    const layout = normalizeNavigationLayout(null);
    expect(navigationGroupExpanded("work", layout)).toBe(false);
    expect(navigationGroupExpanded("work", layout, "work")).toBe(true);
    expect(navigationGroupExpanded("work", layout, "work", { work: false })).toBe(false);
    expect(navigationGroupExpanded("work", layout, "work", { work: true })).toBe(true);
    expect(navigationGroupExpanded("admin", layout, "admin", { admin: false })).toBe(false);
  });

  it("matches route boundaries and chooses the most specific group", () => {
    const items = [
      { href: "/", group: "today" },
      { href: "/capture", group: "today" },
      { href: "/capture/history", group: "vault" },
      { href: "/projects", group: "work" },
      { href: "/admin/invites", group: "admin" },
    ];
    expect(activeNavigationGroup("/", items)).toBeUndefined();
    expect(activeNavigationGroup("/capture/history/42?x=1", items)).toBe("vault");
    expect(activeNavigationGroup("/projects/42", items)).toBe("work");
    expect(activeNavigationGroup("/projects-old", items)).toBeUndefined();
    expect(activeNavigationGroup("/admin/invites", items)).toBe("admin");
  });

  it("merges navigation fields without mutating or discarding other properties", () => {
    const original = { hidden: ["mode"], order: ["tasks"], future: { enabled: true }, navigation: { density: "quiet", expanded: { reflect: true, futureGroup: true } } };
    expect(mergeNavigationLayout(original, { work: true })).toEqual({
      ...original, navigation: { density: "quiet", expanded: { reflect: true, futureGroup: true, work: true } },
    });
    expect(original.navigation.expanded).toEqual({ reflect: true, futureGroup: true });
  });

  it("keeps PRIMARY_TABS and first-day navigation exactly unchanged", () => {
    const layout = readFileSync(resolve("client/src/components/AppLayout.tsx"), "utf8");
    expect(layout.match(/const PRIMARY_TABS = \[[\s\S]*?\] as const;/)?.[0]).toBe(`const PRIMARY_TABS = [
  { href: "/",         label: "Today",   icon: Brain },
  { href: "/capture",  label: "Capture", icon: Mic },
  { href: "/focus",    label: "Focus",   icon: Users },
  { href: "__more__",  label: "More",    icon: MoreHorizontal },
] as const;`);
    expect(layout.match(/const DAY_ONE_NAV_HREFS[\s\S]*?const DAY_ONE_DURATION_MS =[^;]+;/)?.[0]).toBe(`const DAY_ONE_NAV_HREFS = ["/", "/capture", "/projects", "/focus"] as const;
const DAY_ONE_TABS = [
  { href: "/",         label: "Today",   icon: Brain },
  { href: "/capture",  label: "Capture", icon: Mic },
  { href: "/projects", label: "Projects", icon: Archive },
  { href: "/focus",    label: "Focus",   icon: Users },
] as const;
const DAY_ONE_NAV_ITEMS = DAY_ONE_NAV_HREFS.map((href) =>
  ALL_NAV_ITEMS.find((item) => item.href === href)!,
);
const DAY_ONE_DURATION_MS = 24 * 60 * 60 * 1000;`);
  });

  it("makes desktop groups keyboard-reachable at md and lg, and does not hide mobile drawer links", () => {
    const layout = readFileSync(resolve("client/src/components/AppLayout.tsx"), "utf8");
    const desktop = layout.slice(layout.indexOf("{/* Grouped navigation"), layout.indexOf("{/* Sidebar footer"));
    expect(desktop).not.toContain('className="hidden lg:flex');
    expect(desktop).toContain('aria-controls={`nav-group-${group.key}`}');
    expect(desktop).toContain('aria-controls="nav-group-admin"');
    expect(desktop).toContain('hidden={!expanded}');
    expect(desktop).toContain('hidden={!isGroupExpanded("admin")}');
    expect(desktop).toContain('const expanded = groupKey ? isGroupExpanded(groupKey) : true');
    const mobile = layout.slice(layout.indexOf("{/* Vaul gives"), layout.indexOf("{/* FAB — speed-dial", layout.indexOf("{/* Vaul gives")));
    expect(mobile).not.toContain("isGroupExpanded");
    expect(mobile).not.toMatch(/\s+hidden=/);
    expect(mobile).toContain("items: ADMIN_NAV_ITEMS");
    expect(mobile).toContain("group.items.map");
    expect(layout).toContain("getNavigationLayout.useQuery(navigationInput");
    expect(layout).toContain("savedNavigation.memberId === user?.id");
    expect(layout).not.toContain('localStorage.setItem("continuary-navigation');
  });
});

describe("member-scoped navigation settings with mock database", () => {
  it("returns collapsed defaults without creating a new profile on a read", async () => {
    expect(await caller(71).getNavigationLayout({ memberId: 71 })).toEqual({
      memberId: 71, navigation: normalizeNavigationLayout(null),
    });
    expect(db.upsertUserProfile).not.toHaveBeenCalled();
  });

  it("durably saves and reads back one member without exposing another member's choices", async () => {
    seed(71, { hidden: ["mode"], order: ["tasks"], future: { keep: true } });
    seed(72, { hidden: [], order: ["projects"], navigation: { expanded: { vault: true } } });
    const memberTwoBefore = profiles.get(72)?.dashboardLayout;
    const result = await caller(71).updateNavigationLayout({ memberId: 71, expanded: { work: true, admin: true } });
    expect(result).toEqual({ memberId: 71, navigation: normalizeNavigationLayout({ expanded: { work: true, admin: true } }) });
    expect(await caller(71).getNavigationLayout({ memberId: 71 })).toEqual(result);
    expect((await caller(72).getNavigationLayout({ memberId: 72 })).navigation.expanded).toEqual({
      work: false, reflect: false, vault: true, more: false, admin: false,
    });
    expect(profiles.get(72)?.dashboardLayout).toBe(memberTwoBefore);
    expect(stored(71)).toMatchObject({ hidden: ["mode"], order: ["tasks"], future: { keep: true } });
    expect(db.updateUserProfile).toHaveBeenCalledWith(71, { dashboardLayout: expect.any(String) });
  });

  it("rejects cross-member read and update requests before querying the database", async () => {
    await expect(caller(71).getNavigationLayout({ memberId: 72 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(71).updateNavigationLayout({ memberId: 72, expanded: { work: true } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.getUserProfile).not.toHaveBeenCalled();
    expect(db.updateUserProfile).not.toHaveBeenCalled();
  });

  it("requires authentication", async () => {
    await expect(caller(null).getNavigationLayout({ memberId: 71 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller(null).updateNavigationLayout({ memberId: 71, expanded: { work: true } })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(db.getUserProfile).not.toHaveBeenCalled();
  });

  it("strictly validates member IDs, groups, booleans and extra input fields", async () => {
    for (const payload of [
      { memberId: 71, expanded: { work: "yes" } },
      { memberId: 71, expanded: { today: false } },
      { memberId: 71, expanded: {} },
      { memberId: 71, expanded: { work: undefined } },
      { memberId: 0, expanded: { work: true } },
      { memberId: 71.5, expanded: { work: true } },
      { memberId: 71, expanded: { work: true }, userId: 72 },
    ]) {
      await expect(caller(71).updateNavigationLayout(payload as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(caller(71).getNavigationLayout({ memberId: 71, userId: 72 } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.getUserProfile).not.toHaveBeenCalled();
  });

  it("upserts a missing member profile and retains successive partial group choices", async () => {
    await caller(71).updateNavigationLayout({ memberId: 71, expanded: { work: true } });
    await caller(71).updateNavigationLayout({ memberId: 71, expanded: { more: true } });
    expect(db.upsertUserProfile).toHaveBeenCalledTimes(1);
    expect(db.upsertUserProfile).toHaveBeenCalledWith({ userId: 71, dashboardLayout: expect.any(String) });
    expect((await caller(71).getNavigationLayout({ memberId: 71 })).navigation.expanded).toMatchObject({ work: true, more: true });
  });

  it("does not turn a navigation-only preference into an all-visible dashboard preference", async () => {
    seed(71, null);
    expect(await caller(71).getDashboardLayout()).toBeNull();
    await caller(71).updateNavigationLayout({ memberId: 71, expanded: { work: true } });
    expect(await caller(71).getDashboardLayout()).toBeNull();
    await caller(71).updateDashboardLayout({ hidden: [], order: [] });
    expect(await caller(71).getDashboardLayout()).toEqual({ hidden: [], order: [] });
    expect((await caller(71).getNavigationLayout({ memberId: 71 })).navigation.expanded.work).toBe(true);
  });

  it("preserves navigation and arbitrary fields when existing dashboard settings are updated", async () => {
    const navigation = { expanded: { reflect: true }, density: "quiet", future: { keep: true } };
    seed(71, { hidden: ["mode"], order: ["tasks"], navigation, unknown: 42 });
    expect(await caller(71).updateDashboardLayout({ hidden: ["projects"], order: ["tasks", "projects"] })).toEqual({ success: true });
    expect(stored(71)).toEqual({ hidden: ["projects"], order: ["tasks", "projects"], navigation, unknown: 42 });
    expect(await caller(71).getDashboardLayout()).toEqual({ hidden: ["projects"], order: ["tasks", "projects"] });
  });

  it("retains unknown navigation fields and all existing dashboard properties during a sidebar write", async () => {
    seed(71, { hidden: ["mode"], order: ["tasks"], unknown: [1, 2], navigation: { expanded: { reflect: true, futureGroup: true }, density: "quiet" } });
    await caller(71).updateNavigationLayout({ memberId: 71, expanded: { work: true } });
    expect(stored(71)).toEqual({ hidden: ["mode"], order: ["tasks"], unknown: [1, 2], navigation: { expanded: { reflect: true, futureGroup: true, work: true }, density: "quiet" } });
  });

  it("serializes simultaneous dashboard and navigation saves without clobbering properties", async () => {
    seed(71, { hidden: [], order: [], unknown: "keep" });
    await Promise.all([
      caller(71).updateNavigationLayout({ memberId: 71, expanded: { work: true } }),
      caller(71).updateDashboardLayout({ hidden: ["mode"], order: ["tasks"] }),
      caller(71).updateNavigationLayout({ memberId: 71, expanded: { vault: true } }),
    ]);
    expect(stored(71)).toEqual({ hidden: ["mode"], order: ["tasks"], unknown: "keep", navigation: { expanded: { work: true, vault: true } } });
  });

  it("reports failure when the database silently declines a write instead of claiming persistence", async () => {
    seed(71, { hidden: [], order: [] });
    vi.mocked(db.updateUserProfile).mockResolvedValueOnce(undefined);
    await expect(caller(71).updateNavigationLayout({ memberId: 71, expanded: { work: true } })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    // A failed write does not poison subsequent writes in this member's queue.
    expect((await caller(71).updateNavigationLayout({ memberId: 71, expanded: { work: true } })).navigation.expanded.work).toBe(true);
  });

  it("handles a missing database during creation and malformed legacy JSON safely", async () => {
    vi.mocked(db.upsertUserProfile).mockResolvedValueOnce(undefined);
    await expect(caller(71).updateNavigationLayout({ memberId: 71, expanded: { work: true } })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    profiles.set(72, { userId: 72, dashboardLayout: "invalid-json" });
    expect((await caller(72).getNavigationLayout({ memberId: 72 })).navigation).toEqual(normalizeNavigationLayout(null));
    await caller(72).updateNavigationLayout({ memberId: 72, expanded: { vault: true } });
    expect(stored(72)).toEqual({ navigation: { expanded: { vault: true } } });
  });
});
