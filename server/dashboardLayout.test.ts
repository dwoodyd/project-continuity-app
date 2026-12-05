import { describe, expect, it } from "vitest";
import { DASHBOARD_MODULES, normalizeDashboardLayout, presentationOrder } from "../client/src/lib/dashboardModules";

describe("dashboard layout preferences", () => {
  it("uses tasks as the only optional module shown by default", () => {
    const layout = normalizeDashboardLayout(null);
    expect(DASHBOARD_MODULES.filter(module => !layout.hidden.includes(module.key)).map(module => module.key)).toEqual(["tasks"]);
    expect(layout.order).toEqual(DASHBOARD_MODULES.map(module => module.key));
  });
  it("keeps existing valid choices and defaults newly introduced modules to collapsed", () => {
    const layout = normalizeDashboardLayout({ hidden: ["knowledge_graph", "unknown" as any], order: ["projects", "tasks", "unknown" as any] });
    expect(layout.hidden).toEqual(["knowledge_graph", "threshold", "guidance", "evidence", "ideas"]);
    expect(layout.hidden).not.toContain("projects");
    expect(layout.order.slice(0, 2)).toEqual(["projects", "tasks"]);
    expect(layout.order).toContain("mode");
  });
  it("does not reset an explicitly expanded new module on reload", () => {
    const layout = normalizeDashboardLayout({ hidden: [], order: DASHBOARD_MODULES.map(module => module.key) });
    expect(layout.hidden).toEqual([]);
  });
  it("applies explicit reordering consistently", () => {
    const layout = normalizeDashboardLayout({ hidden: [], order: ["projects", "tasks"] });
    expect(presentationOrder("projects", layout)).toBe(10);
    expect(presentationOrder("tasks", layout)).toBe(20);
  });
});
