import { clientIp, maySignUp } from "~/server/auth/sign-in-rate-limit";
import { PowerPreferenceSchema, powerPreference } from "~/lib/byok/preference";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { signUpInput } from "~/app/signup/schema";
import {
  confirmsDeletion,
  deletionConfirmation,
  SettingsSchema,
} from "~/app/settings/schema";
import {
  createTRPCRouter,
  protectedProcedure,
  publicProcedure,
  writerProcedure,
} from "~/server/api/trpc";
import { schema } from "@packages/drizzle";
import { and, type drizzle, eq, ne, sql } from "@packages/drizzle";
import { errorCode } from "~/server/auth/error-code";
import { hashPassword } from "~/server/auth/password";
import { deleteAccount } from "~/server/account/delete-account";
import { iceServersFor } from "~/server/rooms/ice-servers";

/**
 * Lays a settings change over what is stored: a value replaces, null removes
 * the key so the default applies again, and a missing key is left alone.
 */
function applyOverrides<T extends object>(
  current: T | undefined,
  change: Record<string, unknown> | undefined,
): T | undefined {
  if (!change) return current;
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(change)) {
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  return next as T;
}

async function identityOf(db: typeof drizzle, userId: string) {
  const [user] = await db
    .select({ email: schema.users.email, name: schema.users.name })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  if (!user) throw new TRPCError({ code: "NOT_FOUND" });
  return user;
}

const emailTaken = () =>
  new TRPCError({
    code: "CONFLICT",
    message: "An account with this email already exists",
  });

/** The unique email index refusing a write that raced the existence check. */
function isTakenEmail(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  return (
    cause instanceof Error &&
    cause.message.includes("UNIQUE constraint failed: Users.email")
  );
}

export const authRouter = createTRPCRouter({
  getPowerPreference: protectedProcedure.query(async ({ ctx }) => {
    const [user] = await ctx.drizzle
      .select({ config: schema.users.config })
      .from(schema.users)
      .where(eq(schema.users.id, ctx.session.user.id));
    const preference = powerPreference(user?.config?.aiPower);
    if (preference.mode === "pro") {
      const [access] = await ctx.drizzle
        .select()
        .from(schema.proEligibility)
        .where(eq(schema.proEligibility.accountId, ctx.session.user.id));
      if (access?.active !== 1) return { mode: "local" as const };
    }
    return preference;
  }),
  setPowerPreference: protectedProcedure
    .input(PowerPreferenceSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.mode === "pro") {
        const [access] = await ctx.drizzle
          .select()
          .from(schema.proEligibility)
          .where(eq(schema.proEligibility.accountId, ctx.session.user.id));
        if (access?.active !== 1)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Private eligibility required",
          });
      }
      await ctx.drizzle
        .update(schema.users)
        .set({
          config: sql`json_set(coalesce(${schema.users.config}, '{}'), '$.aiPower', json(${JSON.stringify(input)}))`,
        })
        .where(eq(schema.users.id, ctx.session.user.id));
    }),
  signUp: publicProcedure
    .input(signUpInput)
    .mutation(async ({ ctx, input }) => {
      if (!(await maySignUp(clientIp(ctx.headers))))
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many sign-ups from here. Try again in 15 minutes.",
        });
      const [registered] = await ctx.drizzle
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(sql`lower(${schema.users.email}) = ${input.email}`)
        .limit(1);
      if (registered) throw emailTaken();

      try {
        await ctx.drizzle.insert(schema.users).values({
          email: input.email,
          name: input.name,
          password: await hashPassword(input.password),
        });
        return true;
      } catch (error) {
        if (isTakenEmail(error)) throw emailTaken();
        console.error("[Auth] sign-up failed", { error: errorCode(error) });
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Something went wrong",
        });
      }
    }),
  getProfile: protectedProcedure.query(async ({ ctx }) => {
    const [user] = await ctx.drizzle
      .select({
        id: schema.users.id,
        email: schema.users.email,
        name: schema.users.name,
        config: schema.users.config,
      })
      .from(schema.users)
      .where(eq(schema.users.id, ctx.session.user.id));
    if (!user) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "User not found",
      });
    }
    return user;
  }),
  /** The providers linked to the caller's account. */
  signInProviders: protectedProcedure.query(async ({ ctx }) => {
    const rows = await ctx.drizzle
      .select({ provider: schema.accounts.provider })
      .from(schema.accounts)
      .where(eq(schema.accounts.userId, ctx.session.user.id));
    return rows.map((row) => row.provider);
  }),
  getLlmConfig: protectedProcedure.query(async ({ ctx }) => {
    const users = await ctx.drizzle
      .select({ config: schema.users.config })
      .from(schema.users)
      .where(eq(schema.users.id, ctx.session.user.id));
    return users[0]?.config?.llm;
  }),
  updateProfile: protectedProcedure
    .input(SettingsSchema)
    .mutation(async ({ ctx, input }) => {
      const currentUser = await ctx.drizzle
        .select({ config: schema.users.config })
        .from(schema.users)
        .where(eq(schema.users.id, ctx.session.user.id))
        .limit(1);

      const currentConfig = currentUser[0]?.config ?? {};

      const nextConfig = {
        ...currentConfig,
        // Autocomplete has its own engine, which reads this key.
        autocomplete: applyOverrides(
          currentConfig.autocomplete,
          input.autocomplete,
        ),
        tts: applyOverrides(currentConfig.tts, input.tts),
        audio: applyOverrides(
          currentConfig.audio,
          input.tts ? { preferredPlaybackRate: input.tts.speed } : undefined,
        ),
        ...(typeof input.autoSave === "boolean" && {
          autoSave: { ...currentConfig.autoSave, enabled: input.autoSave },
        }),
      };

      // Patch ordinary subtrees against the current row, preserving a concurrent AI Power change.
      let config = sql`json_set(coalesce(${schema.users.config}, '{}'), '$.autocomplete', json(${JSON.stringify(nextConfig.autocomplete ?? {})}), '$.tts', json(${JSON.stringify(nextConfig.tts ?? {})}), '$.audio', json(${JSON.stringify(nextConfig.audio ?? {})}))`;
      if (typeof input.autoSave === "boolean")
        config = sql`json_set(${config}, '$.autoSave', json(${JSON.stringify(nextConfig.autoSave)}))`;

      // Credentials sign-in matches emails whatever their case, so an email
      // another account holds in any case would take over its sign-in.
      const [holder] = await ctx.drizzle
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(
          and(
            sql`lower(${schema.users.email}) = ${input.email.trim().toLowerCase()}`,
            ne(schema.users.id, ctx.session.user.id),
          ),
        )
        .limit(1);
      if (holder) throw emailTaken();

      try {
        await ctx.drizzle
          .update(schema.users)
          .set({
            name: input.name,
            email: input.email,
            // A proof covers the address it was made for, never a new one.
            emailVerified: sql`case when ${schema.users.email} = ${input.email} then ${schema.users.emailVerified} end`,
            config,
          })
          .where(eq(schema.users.id, ctx.session.user.id));
      } catch (error) {
        if (isTakenEmail(error)) throw emailTaken();
        throw error;
      }
      return;
    }),
  /**
   * Who the caller is, over any transport. A CLI holding a token needs a cheap
   * way to check that it is still valid and what it may do; every other REST
   * path costs a document read.
   */
  me: protectedProcedure
    .meta({
      openapi: {
        method: "GET",
        path: "/me",
        tags: ["auth"],
        summary: "The user and scope the request resolves to",
        protect: true,
      },
    })
    .input(z.object({}))
    .output(
      z.object({
        userId: z.string(),
        email: z.string().nullable(),
        name: z.string().nullable(),
        authKind: z.enum(["session", "token"]),
        scope: z.enum(["read", "write"]).nullable(),
      }),
    )
    .query(({ ctx }) => ({
      userId: ctx.session.user.id,
      email: ctx.session.user.email ?? null,
      name: ctx.session.user.name ?? null,
      authKind: ctx.auth.kind,
      scope: ctx.auth.kind === "token" ? ctx.auth.scope : null,
    })),
  /** What {@link deleteAccount} takes to confirm it, for an app to ask for. */
  deletionConfirmation: writerProcedure
    .meta({
      openapi: {
        method: "GET",
        path: "/me/delete",
        tags: ["auth"],
        summary: "What confirms deleting the caller's account",
        protect: true,
      },
    })
    .input(z.object({}))
    .output(
      z.object({
        confirmation: z
          .string()
          .describe("The account's email, or its name when it has no email"),
      }),
    )
    .query(async ({ ctx }) => ({
      confirmation: deletionConfirmation(
        await identityOf(ctx.drizzle, ctx.session.user.id),
      ),
    })),
  /**
   * Deletes the caller's account for good. Any token that may write can call
   * it, whichever app or script holds it; a read-only token is refused like
   * any mutation.
   */
  deleteAccount: protectedProcedure
    .meta({
      openapi: {
        method: "POST",
        path: "/me/delete",
        tags: ["auth"],
        summary:
          "Delete the caller's account, files and tokens; confirm with its email",
        protect: true,
      },
    })
    .input(
      z.object({
        confirmation: z
          .string()
          .describe("The account's email, or its name when it has no email"),
      }),
    )
    .output(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const user = await identityOf(ctx.drizzle, ctx.session.user.id);
      if (!confirmsDeletion(user, input.confirmation)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "The confirmation does not match this account",
        });
      }
      await deleteAccount(ctx.drizzle, ctx.session.user.id);
      return { id: ctx.session.user.id };
    }),
  iceServers: publicProcedure.query(({ ctx }) =>
    iceServersFor(!!ctx.session?.user),
  ),
});
