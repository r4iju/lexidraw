import { and, eq, gte, schema, type drizzle } from "@packages/drizzle";
import { errorCode } from "~/server/auth/error-code";

type Db = typeof drizzle;
type AdminEvent = Omit<
  typeof schema.adminAuditEvents.$inferInsert,
  "id" | "createdAt"
>;

export const DAY_MS = 24 * 60 * 60 * 1000;
const SLACK_TIMEOUT_MS = 5_000;

/** Never throws: a log that cannot be written must not stop anyone's work. */
export async function logAdminEvents(db: Db, events: AdminEvent[]) {
  if (events.length === 0) return;
  try {
    await db.insert(schema.adminAuditEvents).values(events);
  } catch (error) {
    console.error("[audit] the admin log could not be written", {
      actions: events.map((event) => event.action),
      error: errorCode(error),
    });
  }
}

type OwnerAlert = {
  /** Names the alert; the same key is not sent again within `cooldownMs`. */
  key: string;
  /** The administrator it is about, whom the log files it under. */
  adminUserId: string;
  /** Plain sentences, with ids at most. Never personal data or contents. */
  lines: string[];
  cooldownMs?: number;
};

/**
 * Tells the owner in Slack. Never throws. Answers false only when sending
 * failed, so a caller that can try again later knows to.
 */
export async function alertOwner(
  db: Db,
  { key, adminUserId, lines, cooldownMs = 0 }: OwnerAlert,
): Promise<boolean> {
  const webhook = process.env.OWNER_ALERT_SLACK_WEBHOOK;
  if (!webhook) {
    console.warn(
      "[audit] OWNER_ALERT_SLACK_WEBHOOK is not set, so this alert was not sent",
      { key },
    );
    return true;
  }
  if (await sentWithin(db, key, cooldownMs)) return true;

  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: slackText(lines) }),
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Slack answered ${response.status}`);
  } catch (error) {
    // Not the error itself: it can quote the webhook, which is a secret.
    console.error("[audit] an owner alert could not be sent", {
      key,
      error: errorCode(error),
    });
    return false;
  }
  await logAdminEvents(db, [
    { adminUserId, action: "owner_alert", targetType: "alert", targetId: key },
  ]);
  return true;
}

async function sentWithin(db: Db, key: string, cooldownMs: number) {
  if (cooldownMs === 0) return false;
  try {
    const [sent] = await db
      .select({ id: schema.adminAuditEvents.id })
      .from(schema.adminAuditEvents)
      .where(
        and(
          eq(schema.adminAuditEvents.targetType, "alert"),
          eq(schema.adminAuditEvents.targetId, key),
          gte(
            schema.adminAuditEvents.createdAt,
            new Date(Math.max(0, Date.now() - cooldownMs)),
          ),
        ),
      )
      .limit(1);
    return sent !== undefined;
  } catch (error) {
    console.error("[audit] earlier alerts could not be read", {
      key,
      error: errorCode(error),
    });
    return false;
  }
}

const slackText = (lines: string[]) =>
  lines
    .join("\n")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
