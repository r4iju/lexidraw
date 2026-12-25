/// <reference types="bun" />
import { expect, mock, test } from "bun:test";
import * as schema from "@packages/drizzle/drizzle-schema";
import { installServerRuntime } from "~/test/server-runtime";

const db = await installServerRuntime();
mock.module("workflow/api", () => ({ start: async () => ({}) }));
const { entityRouter } = await import("~/server/api/routers/entities");

const OWNER = "elk_owner";
const LINK = "7c1f0c52-3a53-4d0e-9d53-5b8f3f1b7a01";
const owner = entityRouter.createCaller({
  drizzle: db,
  schema,
  session: { user: { id: OWNER } },
  auth: { kind: "session" },
  headers: new Headers(),
} as never);

test("a link's article loads as the extractor writes one, whoever saved it", async () => {
  await db
    .insert(schema.users)
    .values({ id: OWNER, name: "Owner", email: "elk-owner@example.test" });
  const saved = {
    url: "https://example.test/posts/one",
    note: "kept",
    distilled: {
      title: "One",
      wordCount: 2,
      contentHtml:
        '<h2 id="top">Kept</h2><p style="color:red">Text</p><button>Go</button><img src="/a.png">',
    },
  };
  await owner.create({
    id: LINK,
    title: "One",
    entityType: "url",
    elements: JSON.stringify(saved),
  });

  const loaded = JSON.parse((await owner.load({ id: LINK })).elements);

  expect(loaded).toEqual({
    ...saved,
    distilled: {
      ...saved.distilled,
      contentHtml:
        '<h2 id="top">Kept</h2><p>Text</p>Go<img src="https://example.test/a.png" loading="lazy" />',
    },
  });
});
