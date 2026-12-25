/// <reference types="bun" />
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { installServerRuntime } from "~/test/server-runtime";

const STUN = { urls: "stun:stun.example.test:80" };
const RELAY = { urls: "turn:turn.example.test:80" };
const FIXED = { username: "fixed", credential: "fixed-login" };
process.env.ICE_SERVER_CONFIG = JSON.stringify([STUN, { ...RELAY, ...FIXED }]);
await installServerRuntime();
const made = new Map<string, unknown>();
mock.module("next/cache", () => ({
  unstable_cache:
    (make: (...args: unknown[]) => Promise<unknown>) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify(args);
      if (!made.has(key)) made.set(key, await make(...args));
      return made.get(key);
    },
}));
const { iceServersFor } = await import("./ice-servers");

const realFetch = globalThis.fetch;
let asked: { url: string; body: unknown }[] = [];
let answer = () => Response.json({ username: "short", password: "lived" });
globalThis.fetch = (async (url: string, init: RequestInit) => {
  asked.push({ url, body: JSON.parse(String(init.body)) });
  return answer();
}) as typeof fetch;

function withRelayKey(on: boolean) {
  delete process.env.METERED_DOMAIN;
  delete process.env.METERED_SECRET_KEY;
  if (on) {
    process.env.METERED_DOMAIN = "rooms.example.test";
    process.env.METERED_SECRET_KEY = "key";
  }
}

beforeEach(() => {
  asked = [];
  made.clear();
});
afterAll(() => {
  globalThis.fetch = realFetch;
  withRelayKey(false);
});

test("the relay and its login are for signed-in callers", async () => {
  withRelayKey(true);
  expect(await iceServersFor(false)).toEqual([STUN]);
  expect(asked).toEqual([]);

  withRelayKey(false);
  expect(await iceServersFor(true)).toEqual([STUN, { ...RELAY, ...FIXED }]);
  expect(asked).toEqual([]);
});

test("with the relay's key, callers share a login that ends", async () => {
  withRelayKey(true);
  const short = { username: "short", credential: "lived" };
  expect(await iceServersFor(true)).toEqual([STUN, { ...RELAY, ...short }]);
  expect(await iceServersFor(true)).toEqual([STUN, { ...RELAY, ...short }]);
  expect(asked).toEqual([
    {
      url: "https://rooms.example.test/api/v1/turn/credential?secretKey=key",
      body: { expiryInSeconds: 172800, label: "rooms" },
    },
  ]);
});

test("a relay that makes no login leaves the configured one", async () => {
  withRelayKey(true);
  answer = () => Response.json({ message: "limit" }, { status: 403 });
  expect(await iceServersFor(true)).toEqual([STUN, { ...RELAY, ...FIXED }]);
});
