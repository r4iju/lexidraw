/// <reference types="bun" />
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as schema from "@packages/drizzle/drizzle-schema";
import { EMPTY_CONTENT } from "@packages/lexical-nodes";
import { AccessLevel, PublicAccess } from "@packages/types";
import { and, eq } from "drizzle-orm";
import { installServerRuntime } from "~/test/server-runtime";

const db = await installServerRuntime();
/** The arguments each read-aloud job was started with. */
const started: unknown[][] = [];
mock.module("workflow/api", () => ({
  start: async (_workflow: unknown, args: unknown[]) => {
    started.push(args);
    return {};
  },
}));
// The store is read over `fetch`, which the tests answer below.
mock.module("~/server/tts/blob-read", () => ({
  blobJson: async (url: string) => {
    const r = await fetch(url);
    return r.ok ? r.json() : undefined;
  },
}));
const { ttsRouter } = await import("~/server/api/routers/tts");

const OWNER = "lsn_owner";
const STRANGER = "lsn_stranger";
const DOC = "lsn_doc";
const EMPTY = "lsn_empty";
const ARTICLE = "lsn_article";
const DRAWING = "lsn_drawing";
const UNREAD = "lsn_unread";
const OGG_LISTENER = "lsn_ogg";
const OGG_DOC = "lsn_ogg_doc";
const MANIFEST = "https://blob.test/tts/doc/lsn/manifest.json";
/** Three parts a running job will make, as its run publishes them. */
const PLAN = {
  segments: ["One.", "Two.", "Three."].map((text, index) => ({
    index,
    text,
    audioUrl: `https://blob.test/tts/chunks/${index}.mp3`,
  })),
};
const callerOf = (userId: string) =>
  ttsRouter.createCaller({
    drizzle: db,
    schema,
    session: { user: { id: userId } },
    auth: { kind: "session" },
    headers: new Headers(),
  } as never);
const at = new Date("2026-09-01T00:00:00.000Z");
const row = (id: string, entityType: string, elements: string) => ({
  id,
  title: `${id} title`,
  elements,
  entityType,
  userId: OWNER,
  publicAccess: PublicAccess.PRIVATE,
  createdAt: at,
  updatedAt: at,
});
const paragraph = (text: string) => ({
  type: "paragraph",
  version: 1,
  children: [{ type: "text", version: 1, text }],
});

const realFetch = globalThis.fetch;
beforeAll(async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input).includes("/tts/plans/") &&
    String(input).endsWith("/run-live.json")
      ? Response.json(PLAN)
      : String(input) === MANIFEST
        ? Response.json({
            segments: [
              {
                index: 0,
                text: "Quarterly numbers.",
                audioUrl: "https://blob.test/tts/chunks/a.mp3",
                sectionTitle: "Summary",
              },
              {
                index: 1,
                text: "They went up.",
                audioUrl: "https://blob.test/tts/chunks/b.mp3",
              },
            ],
          })
        : String(input).startsWith("https://blob.test/")
          ? new Response(null, { status: 404 })
          : realFetch(input)) as typeof fetch;
  await db.insert(schema.users).values([
    { id: OWNER, name: "Owner", email: "lsn-owner@example.test" },
    { id: STRANGER, name: "Stranger", email: "lsn-stranger@example.test" },
    {
      id: OGG_LISTENER,
      name: "Ogg",
      email: "lsn-ogg@example.test",
      config: { tts: { voiceId: "nova", format: "ogg" } },
    },
  ]);
  await db.insert(schema.entities).values([
    row(
      DOC,
      "document",
      JSON.stringify({
        root: {
          type: "root",
          version: 1,
          children: [paragraph("Quarterly numbers went up.")],
        },
      }),
    ),
    row(EMPTY, "document", JSON.stringify(EMPTY_CONTENT)),
    row(
      ARTICLE,
      "url",
      JSON.stringify({
        url: "https://example.com/post",
        distilled: { contentHtml: "<p>The page, as it was read.</p>" },
      }),
    ),
    row(DRAWING, "drawing", "[]"),
    row(UNREAD, "url", JSON.stringify({ url: "https://example.com/later" })),
    {
      ...row(
        OGG_DOC,
        "document",
        JSON.stringify({
          root: { type: "root", version: 1, children: [paragraph("Hi.")] },
        }),
      ),
      userId: OGG_LISTENER,
    },
  ]);
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

describe("listening to a file", () => {
  test("a document without saved audio reports the staged cloud transition without starting a legacy worker", async () => {
    started.length = 0;
    await expect(callerOf(OWNER).listen({ id: DOC })).rejects.toThrow(
      "Coming soon",
    );
    expect(started).toEqual([]);
  });
  test("an article without saved audio cannot trigger unmetered cloud synthesis", async () => {
    await expect(callerOf(OWNER).listen({ id: ARTICLE })).rejects.toThrow(
      "Coming soon",
    );
    expect(started).toEqual([]);
  });

  test("answers audio already made rather than making it again", async () => {
    await db.insert(schema.ttsJobs).values({
      id: "preserved-old-voice-key",
      entityId: DOC,
      userId: OWNER,
      status: "ready",
      manifestUrl: MANIFEST,
      segmentCount: 2,
    });
    started.length = 0;

    const listening = await callerOf(OWNER).listen({ id: DOC });

    expect(started).toEqual([]);
    expect(listening).toMatchObject({
      status: "ready",
      segments: [
        {
          index: 0,
          text: "Quarterly numbers.",
          audioUrl: "https://blob.test/tts/chunks/a.mp3",
          sectionTitle: "Summary",
        },
        {
          index: 1,
          text: "They went up.",
          audioUrl: "https://blob.test/tts/chunks/b.mp3",
        },
      ],
    });
  });

  test("while its audio is made, answers the parts made so far, from the start", async () => {
    await db
      .update(schema.ttsJobs)
      .set({
        status: "processing",
        runId: "run-live",
        manifestUrl: null,
        plannedCount: 3,
        segmentCount: 2,
        updatedAt: new Date(),
      })
      .where(eq(schema.ttsJobs.entityId, DOC));

    const listening = await callerOf(OWNER).listening({ id: DOC });
    const manifest = await callerOf(OWNER).getDocumentTtsManifest({
      documentId: DOC,
    });
    const status = await callerOf(OWNER).getDocumentTtsStatus({
      documentId: DOC,
    });

    expect(listening).toMatchObject({
      status: "processing",
      plannedCount: 3,
      segmentCount: 2,
      segments: PLAN.segments.slice(0, 2),
    });
    expect(manifest.segments).toEqual(PLAN.segments.slice(0, 2));
    expect(status).toMatchObject({ status: "processing", segmentCount: 2 });
    expect(status?.manifestUrl).toBeUndefined();

    await db
      .update(schema.ttsJobs)
      .set({ status: "ready", manifestUrl: MANIFEST, segmentCount: 2 })
      .where(eq(schema.ttsJobs.entityId, DOC));
  });

  test("once made, with its manifest unreadable, answers its parts from its run's plan", async () => {
    await db
      .update(schema.ttsJobs)
      .set({
        status: "ready",
        runId: "run-live",
        manifestUrl: "https://blob.test/tts/doc/lsn/missing.json",
        segmentCount: 3,
      })
      .where(eq(schema.ttsJobs.entityId, DOC));

    const listening = await callerOf(OWNER).listening({ id: DOC });

    expect(listening).toMatchObject({
      status: "ready",
      segments: PLAN.segments,
    });
    await db
      .update(schema.ttsJobs)
      .set({ manifestUrl: MANIFEST, segmentCount: 2 })
      .where(eq(schema.ttsJobs.entityId, DOC));
  });

  /** The web's Listen asks in these too, so both play one copy. */
  test("legacy per-voice creation is unavailable without a saved recording", async () => {
    started.length = 0;
    await expect(
      callerOf(OGG_LISTENER).listen({ id: OGG_DOC }),
    ).rejects.toThrow("Coming soon");
    expect(started).toEqual([]);
  });

  test("of a document with nothing in it is refused, saying so", async () => {
    await expect(callerOf(OWNER).listen({ id: EMPTY })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message:
        "Pro narration is Coming soon. Provider account access and an enforceable audio output bound have not been verified. Saved recordings remain free to play.",
    });
  });

  test("of a link whose page was never read is refused, saying so", async () => {
    await expect(callerOf(OWNER).listen({ id: UNREAD })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message:
        "Pro narration is Coming soon. Provider account access and an enforceable audio output bound have not been verified. Saved recordings remain free to play.",
    });
  });

  test("that is neither a document nor a link is refused", async () => {
    await expect(callerOf(OWNER).listen({ id: DRAWING })).rejects.toMatchObject(
      { code: "BAD_REQUEST" },
    );
  });

  test("the caller can't open is not found", async () => {
    await expect(callerOf(STRANGER).listen({ id: DOC })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      callerOf(STRANGER).listening({ id: DOC }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("how far a file's audio is", () => {
  test("is none before anyone listened", async () => {
    await db.delete(schema.ttsJobs).where(eq(schema.ttsJobs.entityId, ARTICLE));

    expect(await callerOf(OWNER).listening({ id: ARTICLE })).toEqual({
      status: "none",
      segments: [],
    });
  });

  test("says how many parts are made while it is being made", async () => {
    await db.insert(schema.ttsJobs).values({
      id: "legacy-article-job",
      entityId: ARTICLE,
      userId: OWNER,
      status: "queued",
    });
    await db
      .update(schema.ttsJobs)
      .set({ status: "processing", plannedCount: 4, segmentCount: 1 })
      .where(eq(schema.ttsJobs.entityId, ARTICLE));

    expect(await callerOf(OWNER).listening({ id: ARTICLE })).toEqual({
      status: "processing",
      plannedCount: 4,
      segmentCount: 1,
      segments: [],
    });
  });

  test("is account-owned regardless of another account's later job", async () => {
    await db.insert(schema.ttsJobs).values({
      id: "lsn_another_voice",
      entityId: ARTICLE,
      userId: STRANGER,
      status: "error",
      error: "Not this one",
      createdAt: new Date(Date.now() + 60_000),
      updatedAt: new Date(Date.now() + 60_000),
    });

    expect(await callerOf(OWNER).listening({ id: ARTICLE })).toMatchObject({
      status: "processing",
    });
  });

  test("says why it failed", async () => {
    await db
      .update(schema.ttsJobs)
      .set({ status: "error", error: "The voice service refused" })
      .where(eq(schema.ttsJobs.userId, OWNER));

    expect(await callerOf(OWNER).listening({ id: ARTICLE })).toMatchObject({
      status: "error",
      error: "The voice service refused",
    });
  });
});

describe("the parts of an audio file by its id", () => {
  const AUDIO = "lsn_audio";

  test("go to whoever may read the file it was made from", async () => {
    const answered = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith(`/tts/${AUDIO}/manifest.json`)
        ? Response.json({ segments: [{ index: 0, text: "Numbers." }] })
        : answered(input)) as typeof fetch;
    const shared = and(
      eq(schema.sharedEntities.entityId, DOC),
      eq(schema.sharedEntities.userId, STRANGER),
    );
    try {
      await db.insert(schema.ttsJobs).values({
        id: AUDIO,
        entityId: DOC,
        userId: OWNER,
        status: "ready",
      });
      const parts = { segments: [{ text: "Numbers." }] };
      const none = { code: "NOT_FOUND" };

      expect(await callerOf(OWNER).getById({ id: AUDIO })).toMatchObject(parts);
      await expect(
        callerOf(STRANGER).getById({ id: AUDIO }),
      ).rejects.toMatchObject(none);

      await db.insert(schema.sharedEntities).values({
        id: "lsn_audio_share",
        entityId: DOC,
        userId: STRANGER,
        accessLevel: AccessLevel.READ,
      });
      expect(await callerOf(STRANGER).getById({ id: AUDIO })).toMatchObject(
        parts,
      );
    } finally {
      globalThis.fetch = answered;
      await db.delete(schema.sharedEntities).where(shared);
      await db.delete(schema.ttsJobs).where(eq(schema.ttsJobs.id, AUDIO));
    }
  });
});
