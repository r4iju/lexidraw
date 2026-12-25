import { readListenContent } from "~/lib/narration/read-listen-content";
import { NARRATION_UNAVAILABLE } from "~/lib/narration/contracts";
import { z } from "zod";
import { drizzle, schema } from "@packages/drizzle";
import { and, eq, or, isNull, ne, desc, sql } from "drizzle-orm";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { listenSettings, servedFormat } from "~/app/settings/schema";
import { computeDocKey, computeArticleKey } from "~/server/tts/id";
import { findReadableFacts } from "~/server/entities/readable";
import { planPathOf } from "~/server/tts/parts";
import { blobJson } from "~/server/tts/blob-read";
import { generateDocumentTtsWorkflow } from "~/workflows/document-tts/generate-document-tts-workflow";
import { generateArticleTtsWorkflow } from "~/workflows/article-tts/generate-article-tts-workflow";
import { start } from "workflow/api";
import { TRPCError } from "@trpc/server";
import { PublicAccess } from "@packages/types";
import { del } from "@vercel/blob";
import env from "@packages/env";
import { htmlToPlainText } from "@packages/lexical-nodes";
import {
  InvalidDocumentContentError,
  UnsupportedNodeTypesError,
  editorStateToMarkdown,
  parseEditorState,
} from "~/server/documents/markdown";

const JobStatus = z.enum([
  "queued",
  "processing",
  "ready",
  "error",
  "cancelled",
]);

const TtsJobSnapshot = z.object({
  docKey: z.string(),
  status: JobStatus,
  manifestUrl: z.string().url().optional(),
  stitchedUrl: z.string().url().optional(),
  segmentCount: z.number().optional(),
  plannedCount: z.number().optional(),
  error: z.string().optional(),
  updatedAt: z.string(),
});

export type TtsJobSnapshot = z.infer<typeof TtsJobSnapshot>;

async function assertCanAccessDocumentOrThrow(
  userId: string | undefined,
  documentId: string,
) {
  if (!userId) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }

  const rows = await drizzle
    .select({ id: schema.entities.id })
    .from(schema.entities)
    .leftJoin(
      schema.sharedEntities,
      eq(schema.sharedEntities.entityId, schema.entities.id),
    )
    .where(
      and(
        eq(schema.entities.id, documentId),
        eq(schema.entities.entityType, "document"),
        isNull(schema.entities.deletedAt),
        or(
          eq(schema.entities.userId, userId),
          eq(schema.sharedEntities.userId, userId),
          ne(schema.entities.publicAccess, PublicAccess.PRIVATE),
        ),
      ),
    )
    .limit(1)
    .execute();

  if (!rows[0]) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }
}

async function assertCanAccessArticleOrThrow(
  userId: string | undefined,
  articleId: string,
) {
  if (!userId) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }

  const rows = await drizzle
    .select({ id: schema.entities.id })
    .from(schema.entities)
    .leftJoin(
      schema.sharedEntities,
      eq(schema.sharedEntities.entityId, schema.entities.id),
    )
    .where(
      and(
        eq(schema.entities.id, articleId),
        eq(schema.entities.entityType, "url"),
        isNull(schema.entities.deletedAt),
        or(
          eq(schema.entities.userId, userId),
          eq(schema.sharedEntities.userId, userId),
          ne(schema.entities.publicAccess, PublicAccess.PRIVATE),
        ),
      ),
    )
    .limit(1)
    .execute();

  if (!rows[0]) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }
}

type TtsRequest = {
  provider?: string;
  voiceId?: string;
  speed?: number;
  format?: "mp3" | "ogg" | "wav";
  languageCode?: string;
  sampleRate?: number;
};

/**
 * The voice a job reads in: what the call asks for, else the caller's
 * read-aloud settings, as the settings show them.
 */
function ttsConfigFor(input: TtsRequest, stored?: Record<string, unknown>) {
  const asked = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  ) as TtsRequest;
  const cfg = { ...listenSettings(stored), ...asked };
  return { ...cfg, format: servedFormat(cfg.provider, cfg.format) };
}

type VoiceConfig = ReturnType<typeof ttsConfigFor>;

type TtsJob = typeof schema.ttsJobs.$inferSelect;

function snapshotOf(row: TtsJob): TtsJobSnapshot {
  return {
    docKey: row.id,
    status: row.status,
    manifestUrl: row.manifestUrl ?? undefined,
    stitchedUrl: row.stitchedUrl ?? undefined,
    segmentCount: row.segmentCount ?? undefined,
    plannedCount: row.plannedCount ?? undefined,
    error: row.error ?? undefined,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

/** The job last started or updated for `entityId`, in anyone's voice. */
async function latestJob(
  entityId: string,
  account: string,
): Promise<TtsJob | undefined> {
  const rows = await drizzle
    .select()
    .from(schema.ttsJobs)
    .where(
      and(
        eq(schema.ttsJobs.entityId, entityId),
        eq(schema.ttsJobs.userId, account),
      ),
    )
    .orderBy(desc(schema.ttsJobs.updatedAt), desc(schema.ttsJobs.createdAt))
    .limit(1)
    .execute();
  return rows[0];
}

/** What a finished job's manifest lists; a missing or odd one lists nothing. */
const Manifest = z.object({
  segments: z.array(z.unknown()).catch([]),
  stitchedUrl: z.string().optional().catch(undefined),
});

/**
 * The manifest or plan at `url`. For some seconds after the store writes a
 * blob a read can still miss it, so a missing one is tried again a few times.
 */
async function manifestAt(url: string) {
  for (const wait of [0, 250, 500, 1000]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    const body = await blobJson(url);
    if (body !== undefined) return Manifest.catch({ segments: [] }).parse(body);
  }
  console.warn("[tts] manifest unreadable", { url });
  return undefined;
}

const planOf = (row: TtsJob) =>
  row.runId
    ? manifestAt(
        `${env.VERCEL_BLOB_STORAGE_HOST}/${planPathOf(row.id, row.runId)}`,
      )
    : Promise.resolve(undefined);

/**
 * The parts of a job's audio a listener can play: all of a finished job's,
 * and while one runs, those made so far, from the start of its run's plan.
 * A finished job whose manifest can't be read answers from its plan, which
 * lists the same parts.
 */
async function manifestOf(row: TtsJob | undefined) {
  if (row?.status === "ready" && row.manifestUrl) {
    const manifest = (await manifestAt(row.manifestUrl)) ?? (await planOf(row));
    return {
      segments: manifest?.segments ?? [],
      stitchedUrl: manifest?.stitchedUrl ?? row.stitchedUrl ?? undefined,
    };
  }
  const made = row?.segmentCount ?? 0;
  if (row && running(row) && made > 0) {
    const plan = await planOf(row);
    return {
      segments: plan?.segments.slice(0, made) ?? [],
      stitchedUrl: undefined,
    };
  }
  return { segments: [], stitchedUrl: undefined };
}

/** Starts a run that makes a job's audio, given the run's id. */
type Starter = (runId: string) => Promise<unknown>;

/**
 * A run that has made no progress for this long has died without saying so,
 * as when its workflow was lost, and is started again.
 */
const STALLED_AFTER = 10 * 60 * 1000;

const running = (job: TtsJob) =>
  (job.status === "queued" || job.status === "processing") &&
  Date.now() - new Date(job.updatedAt).getTime() < STALLED_AFTER;

const documentRun =
  (documentId: string, markdown: string, cfg: VoiceConfig): Starter =>
  (runId) =>
    start(generateDocumentTtsWorkflow, [documentId, markdown, cfg, runId]);

const articleRun =
  (
    articleId: string,
    plainText: string,
    html: string | undefined,
    cfg: VoiceConfig,
  ): Starter =>
  (runId) =>
    start(generateArticleTtsWorkflow, [articleId, plainText, html, cfg, runId]);

const SavedLink = z.object({
  distilled: z.object({ contentHtml: z.string().optional() }).optional(),
});

/** The page a saved link was read into, as its read-aloud run reads it. */
function distilledHtmlOf(elements: string | null | undefined) {
  if (!elements) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(elements);
  } catch {
    return undefined;
  }
  return SavedLink.safeParse(parsed).data?.distilled?.contentHtml;
}

/** The caller's read-aloud settings, read fresh rather than from the session. */
async function storedTtsOf(userId: string) {
  const user = await drizzle.query.users.findFirst({
    where: (users, { eq }) => eq(users.id, userId),
    columns: { config: true },
  });
  return user?.config?.tts;
}

/** A document's text as the web's Listen reads it from the editor. */
function documentMarkdownOf(elements: string) {
  let markdown: string;
  try {
    markdown = editorStateToMarkdown(parseEditorState(elements));
  } catch (error) {
    if (
      error instanceof InvalidDocumentContentError ||
      error instanceof UnsupportedNodeTypesError
    ) {
      throw new TRPCError({
        code: "UNPROCESSABLE_CONTENT",
        message: error.message,
        cause: error,
      });
    }
    throw error;
  }
  if (!markdown.trim()) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "There is nothing in this document to read aloud",
    });
  }
  return markdown;
}

/**
 * How each kind of file is read aloud: the key its audio is kept under, and
 * the run that reads its stored content, as the web's Listen reads it.
 */
const READERS = {
  document: {
    keyOf: computeDocKey,
    runOf: (id: string, elements: string, cfg: VoiceConfig) =>
      documentRun(id, documentMarkdownOf(elements), cfg),
  },
  url: {
    keyOf: computeArticleKey,
    runOf: (id: string, elements: string, cfg: VoiceConfig) => {
      const html = distilledHtmlOf(elements);
      if (!html) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This link's page hasn't been read yet",
        });
      }
      return articleRun(id, htmlToPlainText(html), html, cfg);
    },
  },
} as const;

/**
 * A file that can be read aloud, as the web offers Listen on it, with how it
 * is read, in the caller's own read-aloud settings.
 */
async function listenableOrNotFound(id: string, userId: string) {
  const [[entity], stored] = await Promise.all([
    drizzle
      .select({
        entityType: schema.entities.entityType,
        elements: schema.entities.elements,
      })
      .from(schema.entities)
      .leftJoin(
        schema.sharedEntities,
        and(
          eq(schema.sharedEntities.entityId, schema.entities.id),
          eq(schema.sharedEntities.userId, userId),
        ),
      )
      .where(
        and(
          eq(schema.entities.id, id),
          isNull(schema.entities.deletedAt),
          or(
            eq(schema.entities.userId, userId),
            eq(schema.sharedEntities.userId, userId),
            ne(schema.entities.publicAccess, PublicAccess.PRIVATE),
          ),
        ),
      )
      .limit(1)
      .execute(),
    storedTtsOf(userId),
  ]);
  if (!entity) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Entity not found" });
  }
  if (entity.entityType !== "document" && entity.entityType !== "url") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Only documents and links can be read aloud",
    });
  }
  const reader = READERS[entity.entityType];
  const cfg = ttsConfigFor({}, stored);
  return {
    cfg,
    key: reader.keyOf(id, cfg),
    runOf: () => reader.runOf(id, entity.elements, cfg),
  };
}

const ListenedSegment = z.object({
  index: z.number().int(),
  text: z.string(),
  audioUrl: z.url(),
  sectionTitle: z.string().optional(),
  durationSec: z.number().optional(),
});

/** How far a file's audio is, with the parts made so far, from the start. */
const Listening = z
  .object({
    status: z.enum(["none", ...JobStatus.options]),
    plannedCount: z.number().int().optional(),
    segmentCount: z.number().int().optional(),
    error: z.string().optional(),
    segments: z.array(ListenedSegment),
  })
  .meta({ id: "Listening" });

async function listeningOf(
  job: TtsJob | undefined,
): Promise<z.infer<typeof Listening>> {
  if (!job) return { status: "none", segments: [] };
  const segments = (await manifestOf(job)).segments.flatMap((segment) => {
    const parsed = ListenedSegment.safeParse(segment);
    return parsed.success ? [parsed.data] : [];
  });
  return {
    status: job.status,
    plannedCount: job.plannedCount ?? undefined,
    segmentCount: job.segmentCount ?? undefined,
    error: job.error ?? undefined,
    segments,
  };
}

/** Whatever of `entityId`'s audio there is, and its job, so it is made anew. */
async function deleteAudioOf(entityId: string, from: string, account: string) {
  const row = await drizzle.query.ttsJobs.findFirst({
    where: (t) => and(eq(t.entityId, entityId), eq(t.userId, account)),
  });
  if (!row) return { deleted: false };

  const urlsToDelete: string[] = [];
  if (row.manifestUrl) {
    urlsToDelete.push(row.manifestUrl);
    try {
      const body = await blobJson(row.manifestUrl);
      if (body !== undefined) {
        const manifest = Manifest.parse(body);
        if (manifest.stitchedUrl) urlsToDelete.push(manifest.stitchedUrl);
        for (const segment of manifest.segments) {
          const audioUrl = z.object({ audioUrl: z.string() }).safeParse(segment)
            .data?.audioUrl;
          if (audioUrl) urlsToDelete.push(audioUrl);
        }
      }
    } catch (e) {
      console.warn(`[trpc][tts][${from}] Failed to fetch manifest`, e);
    }
  }

  if (urlsToDelete.length > 0) {
    try {
      await del(urlsToDelete);
    } catch (e) {
      console.warn(`[trpc][tts][${from}] Failed to delete some blobs`, e);
    }
  }

  // A run still making it finds its job gone and stops.
  await drizzle
    .delete(schema.ttsJobs)
    .where(eq(schema.ttsJobs.id, row.id))
    .execute();
  return { deleted: true };
}

const LISTEN_ERRORS = [400, 401, 403, 404, 422, 500];

export const ttsRouter = createTRPCRouter({
  startDocumentTts: protectedProcedure
    .input(
      z.object({
        documentId: z.string(),
        markdown: z.string().optional(),
        provider: z.string().optional(),
        voiceId: z.string().optional(),
        speed: z.number().optional(),
        format: z.enum(["mp3", "ogg", "wav"]).optional(),
        languageCode: z.string().optional(),
        sampleRate: z.number().optional(),
      }),
    )
    .mutation(async (): Promise<TtsJobSnapshot> => {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: NARRATION_UNAVAILABLE,
      });
    }),

  getDocumentTtsStatus: protectedProcedure
    .input(z.object({ documentId: z.string() }))
    .query(async ({ input, ctx }) => {
      await assertCanAccessDocumentOrThrow(
        ctx.session?.user?.id,
        input.documentId,
      );
      const row = await latestJob(input.documentId, ctx.session.user.id);
      return row ? snapshotOf(row) : null;
    }),

  getDocumentTtsManifest: protectedProcedure
    .input(z.object({ documentId: z.string() }))
    .query(async ({ input, ctx }) => {
      await assertCanAccessDocumentOrThrow(
        ctx.session?.user?.id,
        input.documentId,
      );
      return readListenContent(
        async () => {
          const [document] = await drizzle
            .select({
              raw: sql<unknown>`cast(${schema.entities.elements} as blob)`,
              storageType: sql<string>`typeof(${schema.entities.elements})`,
            })
            .from(schema.entities)
            .where(
              and(
                eq(schema.entities.id, input.documentId),
                eq(schema.entities.entityType, "document"),
                isNull(schema.entities.deletedAt),
              ),
            )
            .limit(1);
          return document;
        },
        async () =>
          manifestOf(await latestJob(input.documentId, ctx.session.user.id)),
      );
    }),

  deleteDocumentTts: protectedProcedure
    .input(z.object({ documentId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      await assertCanAccessDocumentOrThrow(
        ctx.session.user.id,
        input.documentId,
      );
      return deleteAudioOf(
        input.documentId,
        "deleteDocumentTts",
        ctx.session.user.id,
      );
    }),

  startArticleTts: protectedProcedure
    .input(
      z.object({
        articleId: z.string(),
        plainText: z.string().optional(),
        provider: z.string().optional(),
        voiceId: z.string().optional(),
        speed: z.number().optional(),
        format: z.enum(["mp3", "ogg", "wav"]).optional(),
        languageCode: z.string().optional(),
        sampleRate: z.number().optional(),
      }),
    )
    .mutation(async (): Promise<TtsJobSnapshot> => {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: NARRATION_UNAVAILABLE,
      });
    }),

  getArticleTtsStatus: protectedProcedure
    .input(z.object({ articleId: z.string() }))
    .query(async ({ input, ctx }) => {
      await assertCanAccessArticleOrThrow(
        ctx.session?.user?.id,
        input.articleId,
      );
      const row = await latestJob(input.articleId, ctx.session.user.id);
      return row ? snapshotOf(row) : null;
    }),

  getArticleTtsManifest: protectedProcedure
    .input(z.object({ articleId: z.string() }))
    .query(async ({ input, ctx }) => {
      await assertCanAccessArticleOrThrow(
        ctx.session?.user?.id,
        input.articleId,
      );
      return manifestOf(await latestJob(input.articleId, ctx.session.user.id));
    }),

  deleteArticleTts: protectedProcedure
    .input(z.object({ articleId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      await assertCanAccessArticleOrThrow(ctx.session.user.id, input.articleId);
      return deleteAudioOf(
        input.articleId,
        "deleteArticleTts",
        ctx.session.user.id,
      );
    }),

  listen: protectedProcedure
    .meta({
      openapi: {
        method: "POST",
        path: "/entities/{id}/listen",
        tags: ["entities"],
        summary:
          "Read a document or link aloud in the caller's voice; answers the audio when it is already made",
        protect: true,
        errorResponses: LISTEN_ERRORS,
      },
    })
    .input(z.object({ id: z.string() }))
    .output(Listening)
    .mutation(async ({ input, ctx }) => {
      const userId = ctx.session.user.id;
      await listenableOrNotFound(input.id, userId);
      const job = await latestJob(input.id, ctx.session.user.id);
      if (job?.status !== "ready")
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: NARRATION_UNAVAILABLE,
        });
      return listeningOf(job);
    }),

  listening: protectedProcedure
    .meta({
      openapi: {
        method: "GET",
        path: "/entities/{id}/listen",
        tags: ["entities"],
        summary:
          "How far the caller's audio of a document or link is, with the parts made so far",
        protect: true,
        errorResponses: LISTEN_ERRORS,
      },
    })
    .input(z.object({ id: z.string() }))
    .output(Listening)
    .query(async ({ input, ctx }) => {
      await listenableOrNotFound(input.id, ctx.session.user.id);
      const job = await latestJob(input.id, ctx.session.user.id);
      return listeningOf(job);
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const job = await drizzle.query.ttsJobs.findFirst({
        where: (t) => eq(t.id, input.id),
        columns: { entityId: true },
      });
      if (
        !job ||
        !(await findReadableFacts(drizzle, job.entityId, ctx.session.user.id))
      )
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "TTS manifest not found",
        });

      const manifestUrl = `${env.VERCEL_BLOB_STORAGE_HOST}/tts/${input.id}/manifest.json`;
      const res = await fetch(manifestUrl, { cache: "no-store" });
      if (!res.ok) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "TTS manifest not found",
        });
      }
      const json = await res.json();
      return { ...json, manifestUrl };
    }),
});
