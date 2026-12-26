/// <reference types="bun" />
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import * as schema from "@packages/drizzle/drizzle-schema";
import { asc, eq, ne } from "drizzle-orm";
import { NextRequest } from "next/server";
import { hashPassword } from "~/server/auth/password";
import {
  createTestDatabase,
  installServerRuntime,
} from "~/test/server-runtime";

const singleton = await installServerRuntime();
const { checkAdministrators, recordDownload, recordSignIn } = await import(
  "./admin-activity"
);
const { createAuth } = await import("~/server/auth/create-auth");

const WEBHOOK = "https://hooks.slack.test/services/dummy";
const CHROME_ON_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const from = (country: string) =>
  new Headers({
    "user-agent": CHROME_ON_MAC,
    "x-vercel-ip-country": country,
  });

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let sent: string[];
let slackIsUp: boolean;

const makeAdmin = (userId: string) =>
  db.insert(schema.userRoles).values({ userId, roleId: 1 });
const events = () =>
  db
    .select()
    .from(schema.adminAuditEvents)
    .where(ne(schema.adminAuditEvents.action, "owner_alert"))
    .orderBy(asc(schema.adminAuditEvents.id));

beforeEach(async () => {
  db = await createTestDatabase();
  await db.insert(schema.roles).values({ id: 1, name: "admin" });
  await db.insert(schema.users).values(
    ["owner", "other"].map((id) => ({
      id,
      name: `Name of ${id}`,
      email: `${id}@example.test`,
    })),
  );
  await makeAdmin("owner");
  sent = [];
  slackIsUp = true;
  process.env.OWNER_ALERT_SLACK_WEBHOOK = WEBHOOK;
  spyOn(globalThis, "fetch").mockImplementation((async (
    url: string,
    init: RequestInit,
  ) => {
    expect(url).toBe(WEBHOOK);
    if (!slackIsUp) return new Response("down", { status: 503 });
    sent.push(JSON.parse(String(init.body)).text);
    return new Response("ok");
  }) as unknown as typeof fetch);
  for (const level of ["error", "warn", "info"] as const)
    spyOn(console, level).mockImplementation(() => {});
});

afterEach(() => {
  mock.restore();
  delete process.env.OWNER_ALERT_SLACK_WEBHOOK;
});

describe("administrators", () => {
  test("the first run records them and sends only the test message", async () => {
    await checkAdministrators(db);
    await checkAdministrators(db);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toStartWith("TEST MESSAGE");
    expect(await events()).toMatchObject([
      { action: "known_admins", data: { ids: ["owner"], count: 1 } },
    ]);
  });

  test("one added or removed straight in the database is reported once", async () => {
    await checkAdministrators(db);
    sent = [];

    await makeAdmin("other");
    await checkAdministrators(db);
    await checkAdministrators(db);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("became an administrator");
    expect(sent[0]).toContain("Account id: other");

    await db
      .update(schema.users)
      .set({ isActive: 0 })
      .where(eq(schema.users.id, "other"));
    await checkAdministrators(db);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("no longer an active administrator");
  });

  test("one whose account was deleted is still reported", async () => {
    await makeAdmin("other");
    await checkAdministrators(db);
    sent = [];

    await db
      .delete(schema.userRoles)
      .where(eq(schema.userRoles.userId, "other"));
    await db.delete(schema.users).where(eq(schema.users.id, "other"));
    await checkAdministrators(db);
    expect(sent[0]).toContain("no longer an active administrator");
    expect(sent[0]).toContain("Account id: other");
  });

  test("a message Slack refused is sent by the next check", async () => {
    await checkAdministrators(db);
    sent = [];
    await makeAdmin("other");

    slackIsUp = false;
    await checkAdministrators(db);
    expect(sent).toEqual([]);

    slackIsUp = true;
    await checkAdministrators(db);
    await checkAdministrators(db);
    expect(sent).toHaveLength(1);
  });
});

describe("sign-ins", () => {
  beforeEach(async () => {
    await checkAdministrators(db);
    sent = [];
  });

  test("a new place is reported and a known one is not", async () => {
    await recordSignIn(db, "owner", from("SE"));
    await recordSignIn(db, "owner", from("SE"));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("SE, Chrome, Mac OS");

    await recordSignIn(db, "owner", from("BR"));
    expect(sent).toHaveLength(2);
  });

  test("people who are not administrators are not recorded", async () => {
    const before = await events();
    await recordSignIn(db, "other", from("BR"));
    expect(await events()).toEqual(before);
    expect(sent).toEqual([]);
  });

  test("signing in through the app is recorded", async () => {
    // Credentials are read from the process's own database.
    const id = "activity_admin";
    const email = `${id}@example.test`;
    const password = "Correct-Horse-Battery-9!";
    const values = {
      id,
      name: id,
      email,
      password: await hashPassword(password),
    };
    await singleton.insert(schema.users).values(values);
    await db.insert(schema.users).values(values);
    await makeAdmin(id);
    const { handlers } = createAuth({
      db: db as never,
      github: { clientId: "x", clientSecret: "x" },
      apple: null,
    });
    const url = "http://localhost:3025/api/auth";
    const csrf = await handlers.GET(new NextRequest(`${url}/csrf`));
    const { csrfToken } = (await csrf.json()) as { csrfToken: string };
    const headers = from("BR");
    headers.set("content-type", "application/x-www-form-urlencoded");
    headers.set("cookie", csrf.headers.getSetCookie()[0]?.split(";")[0] ?? "");
    await handlers.POST(
      new NextRequest(`${url}/callback/credentials`, {
        method: "POST",
        headers,
        body: new URLSearchParams({ csrfToken, email, password }),
      }),
    );

    expect((await events()).at(-1)).toMatchObject({
      adminUserId: id,
      action: "sign_in",
      targetId: "BR, Chrome, Mac OS",
    });
  });
});

describe("downloads", () => {
  test("each is logged, and reported once a day without personal data", async () => {
    const download = {
      userId: "owner",
      action: "export_users",
      records: 2,
    } as const;
    await recordDownload(db, download);
    await recordDownload(db, download);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("2 rows");
    expect(sent[0]).not.toMatch(/Name of|@example/);
    expect(await events()).toMatchObject([
      { action: "export_users", data: { records: 2 } },
      { action: "export_users", data: { records: 2 } },
    ]);
  });
});

test("without the webhook events are logged and the server log says so", async () => {
  delete process.env.OWNER_ALERT_SLACK_WEBHOOK;
  await recordSignIn(db, "owner", from("SE"));
  await recordDownload(db, { userId: "owner", action: "download_backup" });

  expect(sent).toEqual([]);
  expect((await events()).map(({ action }) => action)).toEqual([
    "known_admins",
    "sign_in",
    "download_backup",
  ]);
  expect(console.warn).toHaveBeenCalledWith(
    expect.stringContaining("OWNER_ALERT_SLACK_WEBHOOK is not set"),
    { key: "sign_in:owner" },
  );
});

test("nothing is stopped when neither the log nor Slack works", async () => {
  slackIsUp = false;
  await db.$client.execute("drop table AdminAuditEvents");

  await recordSignIn(db, "owner", from("SE"));
  await recordDownload(db, { userId: "owner", action: "download_backup" });

  expect(sent).toEqual([]);
  const logged = Bun.inspect(
    (console.error as unknown as { mock: unknown }).mock,
  );
  expect(logged).not.toContain("hooks.slack");
});
