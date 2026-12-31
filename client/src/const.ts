import { resolveAuthReturnTo } from "./auth/signInModel";

export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

/** Public entry stays on the Continuary origin, preserving an internal destination. */
export const getLoginUrl = (returnTo?: string) => {
  const destination = resolveAuthReturnTo(returnTo);
  return `/sign-in?${new URLSearchParams({ returnTo: destination }).toString()}`;
};

/** Explicit legacy fallback. Never call the branded helper from this path. */
export const getManusLoginUrl = (returnTo?: string) => {
  const destination = resolveAuthReturnTo(returnTo);
  return `/api/continuary-auth/manus/start?${new URLSearchParams({ returnTo: destination }).toString()}`;
};

/** Fresh Manus proof returns to the branded link flow, not directly to member data. */
export const getManusLinkUrl = (returnTo?: string) => {
  const destination = resolveAuthReturnTo(returnTo);
  const linkReturn = `/sign-in?${new URLSearchParams({ link: "1", returnTo: destination }).toString()}`;
  return `/api/continuary-auth/manus/start?${new URLSearchParams({ returnTo: linkReturn }).toString()}`;
};
