import {
  and,
  desc,
  eq,
  inArray,
  schema,
  type drizzle,
} from "@packages/drizzle";
import { userAgentFromString } from "next/server";
import { errorCode } from "~/server/auth/error-code";
import { alertOwner, DAY_MS, logAdminEvents } from "./owner-alert";

type Db = typeof drizzle;

const KNOWN_ADMINS = "known_admins";
const IF_UNEXPECTED =
  "If this wasn't expected, deactivate the account under Admin > Users.";

/** Active accounts with the admin role, whichever way they got it. */
async function activeAdmins(db: Db) {
  const rows = await db
    .selectDistinct({ id: schema.users.id })
    .from(schema.userRoles)
    .innerJoin(schema.roles, eq(schema.userRoles.roleId, schema.roles.id))
    .innerJoin(schema.users, eq(schema.userRoles.userId, schema.users.id))
    .where(and(eq(schema.roles.name, "admin"), eq(schema.users.isActive, 1)));
  return rows.map(({ id }) => id).sort();
}

/**
 * Compares the administrators with those seen last time, so a change made
 * straight in the database is noticed too. The first run only records them.
 *
 * Log entries go when their account is deleted, so the list is filed under
 * every administrator, and any one of them left keeps it.
 */
export async function checkAdministrators(db: Db) {
  try {
    const current = await activeAdmins(db);
    const [last] = await db
      .select({ data: schema.adminAuditEvents.data })
      .from(schema.adminAuditEvents)
      .where(
        and(
          eq(schema.adminAuditEvents.targetType, "admins"),
          eq(schema.adminAuditEvents.action, KNOWN_ADMINS),
        ),
      )
      .orderBy(desc(schema.adminAuditEvents.id))
      .limit(1);
    const known = (last?.data as { ids: string[] } | undefined)?.ids;
    const added = known ? current.filter((id) => !known.includes(id)) : [];
    const removed = known?.filter((id) => !current.includes(id)) ?? [];

    if (!known || added.length > 0 || removed.length > 0) {
      let told = true;
      for (const id of [...added, ...removed]) {
        const sent = await alertOwner(db, {
          key: `administrator:${id}`,
          adminUserId: current[0] ?? id,
          lines: [
            added.includes(id)
              ? "Lexidraw: an account became an administrator."
              : "Lexidraw: an account is no longer an active administrator.",
            `Account id: ${id}. Administrators now: ${current.length}.`,
            added.includes(id)
              ? IF_UNEXPECTED
              : "If this wasn't expected, see who is left under Admin > Users.",
          ],
        });
        told &&= sent;
      }
      const holders = await db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(inArray(schema.users.id, [...current, ...removed]));
      await logAdminEvents(
        db,
        holders.map(({ id }) => ({
          adminUserId: id,
          action: KNOWN_ADMINS,
          targetType: "admins",
          targetId: id,
          data: {
            // An alert that failed is tried again by the next check.
            ids: told ? current : known,
            count: current.length,
            added,
            removed,
          },
        })),
      );
      console.info("[audit] administrators recorded", {
        count: current.length,
        added: added.length,
        removed: removed.length,
      });
    }

    const [first] = current;
    if (first && process.env.OWNER_ALERT_SLACK_WEBHOOK) {
      await alertOwner(db, {
        key: "alerts_on",
        adminUserId: first,
        lines: [
          "TEST MESSAGE from Lexidraw. Nothing happened: this shows that admin alerts reach you.",
          `Administrators now: ${current.length}. If that is more than you expect, look under Admin > Users.`,
        ],
        cooldownMs: Number.POSITIVE_INFINITY,
      });
    }
  } catch (error) {
    console.error("[audit] the administrators could not be checked", {
      error: errorCode(error),
    });
  }
}

/** Where and with what a request came from, without its address. */
function describeClient(headers: Headers | undefined) {
  const { browser, os } = userAgentFromString(
    headers?.get("user-agent") ?? undefined,
  );
  return [
    headers?.get("x-vercel-ip-country") ?? "unknown country",
    browser.name ?? "unknown browser",
    os.name ?? "unknown system",
  ].join(", ");
}

/** Logs an administrator's sign-in, and alerts when the place is new for them. */
export async function recordSignIn(
  db: Db,
  userId: string,
  headers: Headers | undefined,
) {
  await checkAdministrators(db);
  try {
    if (!(await activeAdmins(db)).includes(userId)) return;
    const client = describeClient(headers);
    const [seen] = await db
      .select({ id: schema.adminAuditEvents.id })
      .from(schema.adminAuditEvents)
      .where(
        and(
          eq(schema.adminAuditEvents.adminUserId, userId),
          eq(schema.adminAuditEvents.targetType, "client"),
          eq(schema.adminAuditEvents.targetId, client),
        ),
      )
      .limit(1);
    const told =
      seen !== undefined ||
      (await alertOwner(db, {
        key: `sign_in:${userId}`,
        adminUserId: userId,
        lines: [
          `Lexidraw: an administrator signed in from a country, browser or system not seen for them before: ${client}.`,
          `Account id: ${userId}.`,
          IF_UNEXPECTED,
        ],
      }));
    await logAdminEvents(db, [
      {
        adminUserId: userId,
        action: "sign_in",
        // Filed as a known client only once the owner has heard of it.
        targetType: told ? "client" : "unreported_client",
        targetId: client,
      },
    ]);
  } catch (error) {
    console.error("[audit] an administrator's sign-in could not be recorded", {
      error: errorCode(error),
    });
  }
}

const DOWNLOADS = {
  download_backup: "a full database backup",
  export_users: "the list of accounts",
  export_entities: "the list of everyone's files",
} as const;

/** Logs other people's data leaving the app, and alerts once a day per person. */
export async function recordDownload(
  db: Db,
  download: {
    userId: string;
    action: keyof typeof DOWNLOADS;
    records?: number;
  },
) {
  const { userId, action, records } = download;
  await logAdminEvents(db, [
    {
      adminUserId: userId,
      action,
      targetType: "download",
      targetId: action,
      data: records === undefined ? null : { records },
    },
  ]);
  await alertOwner(db, {
    key: `${action}:${userId}`,
    adminUserId: userId,
    lines: [
      `Lexidraw: an administrator downloaded ${DOWNLOADS[action]}${records === undefined ? "" : ` (${records} rows)`}.`,
      `Account id: ${userId}. More of these by the same person in the next 24 hours are logged without a message.`,
      IF_UNEXPECTED,
    ],
    cooldownMs: DAY_MS,
  });
}
