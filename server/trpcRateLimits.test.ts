import { describe, expect, it, vi } from "vitest";
import type { Request } from "express";
import {
  isReadOnlyTrpcRequest,
  isSignedInOwnerRequest,
  isTimezoneCaptureRequest,
  TRPC_READ_REQUESTS_PER_MINUTE,
  TRPC_WRITE_REQUESTS_PER_MINUTE,
} from "./_core/trpcRateLimits";

describe("tRPC rate-limit policy", () => {
  it("gives dashboard reads a higher independent limit than writes", () => {
    expect(TRPC_READ_REQUESTS_PER_MINUTE).toBeGreaterThan(TRPC_WRITE_REQUESTS_PER_MINUTE);
    expect(TRPC_READ_REQUESTS_PER_MINUTE).toBeGreaterThanOrEqual(300);
    expect(TRPC_WRITE_REQUESTS_PER_MINUTE).toBe(60);
  });

  it("classifies only GET and HEAD as read requests", () => {
    expect(isReadOnlyTrpcRequest({ method: "GET" } as Request)).toBe(true);
    expect(isReadOnlyTrpcRequest({ method: "HEAD" } as Request)).toBe(true);
    expect(isReadOnlyTrpcRequest({ method: "POST" } as Request)).toBe(false);
  });

  it("keeps timezone sync out of member write budgets", () => {
    expect(isTimezoneCaptureRequest({ path: "/settings.captureTimezone" } as Request)).toBe(true);
    expect(isTimezoneCaptureRequest({ path: "/checkIns.submitEvening" } as Request)).toBe(false);
  });

  it("exempts only a verified signed-in owner", async () => {
    const request = {} as Request;
    const ownerAuth = vi.fn().mockResolvedValue({ openId: "owner-open-id" });
    const memberAuth = vi.fn().mockResolvedValue({ openId: "member-open-id" });
    const failedAuth = vi.fn().mockRejectedValue(new Error("unauthenticated"));

    await expect(isSignedInOwnerRequest(request, "owner-open-id", ownerAuth)).resolves.toBe(true);
    await expect(isSignedInOwnerRequest(request, "owner-open-id", memberAuth)).resolves.toBe(false);
    await expect(isSignedInOwnerRequest(request, "owner-open-id", failedAuth)).resolves.toBe(false);
    await expect(isSignedInOwnerRequest(request, "", ownerAuth)).resolves.toBe(false);
  });
});
