import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from '@shared/const';
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { isDatabasePoolOverloaded } from "./databasePool";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  // Strip internal stack traces from client-facing error responses in production.
  // In development the full stack is preserved for debugging.
  errorFormatter({ shape }) {
    const isProduction = process.env.NODE_ENV === "production";
    return {
      ...shape,
      data: {
        ...shape.data,
        stack: isProduction ? undefined : shape.data?.stack,
      },
    };
  },
});

export const router = t.router;

// A saturated connection pool is transient backpressure, not an application
// defect. Convert the internal pool signal into the same bounded retry channel
// the client already uses for HTTP 429 responses.
const databaseBackpressure = t.middleware(async ({ next }) => {
  try {
    const result = await next();
    if (!result.ok && isDatabasePoolOverloaded(result.error)) {
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: "The database is busy. Please retry shortly.",
        cause: result.error,
      });
    }
    return result;
  } catch (error) {
    if (isDatabasePoolOverloaded(error)) {
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: "The database is busy. Please retry shortly.",
        cause: error,
      });
    }
    throw error;
  }
});

export const publicProcedure = t.procedure.use(databaseBackpressure);

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

export const protectedProcedure = t.procedure.use(requireUser);

export const adminProcedure = publicProcedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;

    if (!ctx.user || ctx.user.role !== 'admin') {
      throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }

    return next({
      ctx: {
        ...ctx,
        user: ctx.user,
      },
    });
  }),
);
