/// <reference types="bun" />
import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import * as schema from "@packages/drizzle/drizzle-schema";
import { and, eq, notInArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { installServerRuntime } from "~/test/server-runtime";

const db = await installServerRuntime();
const ADMIN = "callers_admin";
const session = { user: { id: ADMIN } };
const KEY = "backups/turso/app/2026/12/26/02-05-00-000.sql.gz.enc";

mock.module("workflow/api", () => ({ start: async () => ({}) }));
mock.module("~/server/auth", () => ({
  auth: async () => session,
  authEffective: async () => session,
}));
const blob = await import("@packages/lib/blob");
mock.module("@packages/lib/blob", () => ({
  ...blob,
  parseBackupKey: (pathname: string) => ({ pathname }),
  listBlobsByPrefix: async () => ({
    blobs: [{ pathname: KEY, url: "https://blob.example.test/backup" }],
  }),
}));

const { appRouter } = await import("~/server/api/root");
const { GET } = await import("~/app/api/backups/download/route");
const caller = appRouter.createCaller({
  drizzle: db,
  schema,
  session,
  auth: { kind: "session" },
  headers: new Headers(),
} as never);

/** What was logged since the last call, oldest first. */
const seen: number[] = [0];
async function newActions() {
  const rows = await db
    .select()
    .from(schema.adminAuditEvents)
    .where(
      and(
        eq(schema.adminAuditEvents.adminUserId, ADMIN),
        notInArray(schema.adminAuditEvents.id, seen),
      ),
    );
  seen.push(...rows.map(({ id }) => id));
  return rows.map(({ action }) => action);
}

beforeAll(async () => {
  await db
    .insert(schema.users)
    .values({ id: ADMIN, name: ADMIN, email: `${ADMIN}@example.test` });
  await db.insert(schema.roles).values({ id: 1, name: "admin" });
  await db.insert(schema.userRoles).values({ userId: ADMIN, roleId: 1 });
  for (const level of ["error", "warn", "info"] as const)
    spyOn(console, level).mockImplementation(() => {});
});
afterAll(() => mock.restore());

test("a role change is checked at once", async () => {
  await caller.adminUsers.updateRoles({ userId: ADMIN, roleIds: [1] });
  expect(await newActions()).toEqual(["update_roles", "known_admins"]);
});

test("both lists are logged when exported", async () => {
  await caller.adminUsers.exportCsv({});
  await caller.adminEntities.exportCsv({});
  expect(await newActions()).toEqual(["export_users", "export_entities"]);
});

test("a backup download is logged, even one that breaks off", async () => {
  spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("gone", { status: 404 }),
  );
  await GET(
    new NextRequest(
      `https://app.example.test/api/backups/download?key=${encodeURIComponent(KEY)}`,
    ),
  );
  expect(await newActions()).toEqual(["download_backup"]);
});
