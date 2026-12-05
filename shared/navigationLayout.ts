export const NAVIGATION_GROUP_KEYS = ["work", "reflect", "vault", "more", "admin"] as const;
export type NavigationGroupKey = (typeof NAVIGATION_GROUP_KEYS)[number];
export type NavigationLayout = { expanded: Record<NavigationGroupKey, boolean> };

export function isNavigationGroupKey(key: string): key is NavigationGroupKey {
  return (NAVIGATION_GROUP_KEYS as readonly string[]).includes(key);
}

export function jsonObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function normalizeNavigationLayout(value: unknown): NavigationLayout {
  const expanded = jsonObject(jsonObject(value).expanded);
  return {
    expanded: Object.fromEntries(NAVIGATION_GROUP_KEYS.map((key) => [
      key, typeof expanded[key] === "boolean" ? expanded[key] : false,
    ])) as NavigationLayout["expanded"],
  };
}

/** Only replace the requested property; other dashboard/navigation fields survive. */
export function mergeNavigationLayout(
  dashboardLayout: unknown,
  expanded: Partial<NavigationLayout["expanded"]>,
): Record<string, unknown> {
  const current = jsonObject(dashboardLayout);
  const navigation = jsonObject(current.navigation);
  const patch = Object.fromEntries(Object.entries(expanded).filter(([key, value]) =>
    isNavigationGroupKey(key) && typeof value === "boolean",
  ));
  return {
    ...current,
    navigation: {
      ...navigation,
      expanded: { ...jsonObject(navigation.expanded), ...patch },
    },
  };
}

/** The most specific route wins (Capture Archive belongs to Vault, not Today). */
export function activeNavigationGroup(
  location: string,
  items: readonly { href: string; group: string }[],
): NavigationGroupKey | undefined {
  const path = location.split(/[?#]/)[0];
  const match = items
    .filter(({ href }) => path === href || (href !== "/" && path.startsWith(`${href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return match && isNavigationGroupKey(match.group) ? match.group : undefined;
}

/** A deliberate toggle wins over the automatic reveal for this route visit. */
export function navigationGroupExpanded(
  key: NavigationGroupKey,
  layout: NavigationLayout,
  activeGroup?: NavigationGroupKey,
  routeOverrides: Partial<NavigationLayout["expanded"]> = {},
): boolean {
  return routeOverrides[key] ?? (layout.expanded[key] || key === activeGroup);
}
