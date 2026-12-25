/// <reference types="bun" />
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import * as schema from "@packages/drizzle/drizzle-schema";
import { installServerRuntime } from "~/test/server-runtime";

const db = await installServerRuntime();
const { mayPayForArticle, PAID_ARTICLES } = await import("./article-allowance");
const { purgeExpiredSignInAttempts } = await import(
  "~/server/auth/sign-in-rate-limit"
);

const NOON = Date.UTC(2031, 0, 1, 12);
const { perAccount, total } = PAID_ARTICLES;

/** How many of `asks` articles `account` may pay for. */
async function paid(account: string, asks: number) {
  let count = 0;
  for (let i = 0; i < asks; i++) if (await mayPayForArticle(account)) count++;
  return count;
}

beforeEach(async () => {
  setSystemTime(NOON);
  await db.delete(schema.signInAttempts);
});
afterEach(() => {
  setSystemTime();
});

test("an account has its own number of articles a day", async () => {
  expect(await paid("one", perAccount + 5)).toBe(perAccount);
  expect(await paid("two", 1)).toBe(1);

  setSystemTime(NOON + 24 * 60 * 60_000);
  expect(await paid("one", 1)).toBe(1);
});

test("the hourly purge keeps the day's counts until the day is over", async () => {
  await paid("one", perAccount);
  setSystemTime(Date.UTC(2031, 0, 1, 23, 59));
  await purgeExpiredSignInAttempts();
  expect(await paid("one", 1)).toBe(0);

  setSystemTime(Date.UTC(2031, 0, 2));
  await purgeExpiredSignInAttempts();
  expect(await db.select().from(schema.signInAttempts)).toEqual([]);
});

test("all accounts share a total that one account cannot use up", async () => {
  expect(await paid("greedy", total)).toBe(perAccount);
  let rest = 0;
  for (let i = 0; i <= total / perAccount; i++)
    rest += await paid(`other-${i}`, perAccount);
  expect(perAccount + rest).toBe(total);
});
