import "server-only";
import { errorCode } from "~/server/auth/error-code";
import { increment, SIGN_IN_LIMITS } from "~/server/auth/sign-in-rate-limit";

/** Articles a UTC day may read with the paid proxies and the page renderer. */
export const PAID_ARTICLES = { perAccount: 50, total: 200 } as const;

const DAY = 24 * 60 * 60_000;

/**
 * Counts an article `userId` asks for, and says whether paid ways of reading
 * it may be used. Without them it is still read directly, so a spent day, or
 * a store that cannot count, makes reading plainer rather than refusing it.
 *
 * The total only counts articles within their account's limit, so no one
 * account can use it up.
 */
export async function mayPayForArticle(userId: string): Promise<boolean> {
  // The counts share the sign-in table, whose hourly purge drops windows that
  // have ended: the day's last window keeps them until the day is over.
  const day = new Date(
    (Math.floor(Date.now() / DAY) + 1) * DAY - SIGN_IN_LIMITS.windowMs,
  );
  const within = async (key: string, max: number) => {
    const [row] = await increment([key], day);
    return row !== undefined && row.count <= max;
  };
  try {
    return (
      (await within(`articles:${userId}`, PAID_ARTICLES.perAccount)) &&
      (await within("articles", PAID_ARTICLES.total))
    );
  } catch (error) {
    console.error("[articles] article not counted", {
      error: errorCode(error),
    });
    return false;
  }
}
