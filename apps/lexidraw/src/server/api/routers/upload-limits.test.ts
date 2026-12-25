/// <reference types="bun" />
import { expect, test } from "bun:test";
import * as schema from "@packages/drizzle/drizzle-schema";
import { PublicAccess } from "@packages/types";
import { getPayloadFromClientToken } from "@vercel/blob/client";
import { IMAGE, VIDEO } from "~/lib/media-kinds";
import { installServerRuntime } from "~/test/server-runtime";

const db = await installServerRuntime();
const { appRouter } = await import("../root");

const id = "00000000-0000-4000-8000-0000000000aa";
await db.insert(schema.users).values({ id: "uploader", name: "Uploader" });
await db.insert(schema.entities).values({
  id,
  title: "Pictures",
  elements: "{}",
  entityType: "document",
  publicAccess: PublicAccess.PRIVATE,
  userId: "uploader",
});
const caller = appRouter.createCaller({
  drizzle: db,
  schema,
  session: { user: { id: "uploader" }, expires: "" },
  auth: { kind: "session" },
  headers: new Headers(),
} as never);

test("a browser's upload token carries the size its kind allows", async () => {
  const limit = ({ token }: { token: string }) =>
    getPayloadFromClientToken(token).maximumSizeInBytes;
  const picture = { entityId: id, contentType: "image/png" } as const;

  const icons = await caller.snapshot.generateClientUploadTokens(picture);
  expect(icons.map(limit)).toEqual([IMAGE.maxBytes, IMAGE.maxBytes]);
  expect(
    limit(
      await caller.entities.generateUploadUrl({ ...picture, mode: "direct" }),
    ),
  ).toBe(IMAGE.maxBytes);
  expect(
    limit(
      await caller.entities.generateVideoUploadUrl({
        entityId: id,
        contentType: "video/mp4",
        mode: "direct",
      }),
    ),
  ).toBe(VIDEO.maxBytes);
});
