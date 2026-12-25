/// <reference types="bun" />
import { afterEach, describe, expect, mock, test } from "bun:test";
import * as schema from "@packages/drizzle/drizzle-schema";
import { installServerRuntime } from "~/test/server-runtime";

const db = await installServerRuntime();

let session: { user: { id: string } } | null = null;
const realAuth = await import("~/server/auth");
mock.module("~/server/auth", () => ({ ...realAuth, auth: () => session }));
const realHeaders = await import("next/headers");
mock.module("next/headers", () => ({
  ...realHeaders,
  headers: async () => new Headers(),
}));

const { default: AdminLlmOverviewPage } = await import("./page");

await db.insert(schema.users).values([
  { id: "llmpage_admin", name: "Admin", email: "llmpage-admin@example.test" },
  { id: "llmpage_user", name: "User", email: "llmpage-user@example.test" },
]);
const [role] = await db
  .insert(schema.roles)
  .values({ name: "admin" })
  .onConflictDoUpdate({ target: schema.roles.name, set: { name: "admin" } })
  .returning();
if (!role) throw new Error("no admin role");
await db
  .insert(schema.userRoles)
  .values({ userId: "llmpage_admin", roleId: role.id });

afterEach(() => {
  session = null;
});

/** Where the page sends the visitor, or null when it renders. */
const redirectOf = () =>
  AdminLlmOverviewPage().then(
    () => null,
    (error: { digest?: string }) => error.digest?.split(";")[2] ?? error,
  );

describe("the AI usage page", () => {
  test("opens for an admin", async () => {
    session = { user: { id: "llmpage_admin" } };
    expect(await redirectOf()).toBeNull();
  });

  test("sends anyone else away itself, without its layout", async () => {
    expect(await redirectOf()).toBe("/signin");
    session = { user: { id: "llmpage_user" } };
    expect(await redirectOf()).toBe("/");
  });
});
