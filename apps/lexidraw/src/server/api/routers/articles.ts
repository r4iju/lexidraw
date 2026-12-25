import { z } from "zod";
import {
  articleUrl,
  refusedAsBadRequest,
} from "~/server/api/article-extraction";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { extractAndSanitizeArticle } from "~/server/extractors/article";
import { mayPayForArticle } from "~/server/extractors/article-allowance";
import { eq, schema } from "@packages/drizzle";

export const articlesRouter = createTRPCRouter({
  extractFromUrl: protectedProcedure
    .meta({
      openapi: {
        method: "POST",
        path: "/articles/extract",
        protect: true,
        tags: ["articles"],
        summary: "Extract the sanitized content of a public article URL",
      },
    })
    .input(
      z.object({
        url: articleUrl,
        // optional client overrides; currently not used to change HTML
        maxChars: z.number().int().min(200).max(200000).optional(),
        keepQuotes: z.boolean().optional(),
      }),
    )
    .output(
      z.object({
        title: z.string(),
        byline: z.string().nullable(),
        siteName: z.string().nullable(),
        wordCount: z.number().nullable(),
        excerpt: z.string().nullable(),
        contentHtml: z.string(),
        bestImageUrl: z.string().nullable(),
        datePublished: z.string().nullable(),
        updatedAt: z.string(),
        __options: z.object({
          maxChars: z.number().optional(),
          keepQuotes: z.boolean().optional(),
        }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Load per-user defaults (if any) to record intent; extractor returns HTML
      const user = await ctx.drizzle.query.users.findFirst({
        where: eq(schema.users.id, ctx.session.user.id),
        columns: { config: true },
      });
      const articleCfg = user?.config?.articles ?? {};
      const _maxChars = input.maxChars ?? articleCfg.maxChars;
      const _keepQuotes = input.keepQuotes ?? articleCfg.keepQuotes;

      const distilled = await extractAndSanitizeArticle({
        url: input.url,
        viaProxies: await mayPayForArticle(ctx.session.user.id),
      }).catch(refusedAsBadRequest);

      return {
        title: distilled.title,
        byline: distilled.byline ?? null,
        siteName: distilled.siteName ?? null,
        wordCount: distilled.wordCount ?? null,
        excerpt: distilled.excerpt ?? null,
        contentHtml: distilled.contentHtml,
        bestImageUrl: distilled.bestImageUrl ?? null,
        datePublished: distilled.datePublished ?? null,
        updatedAt: distilled.updatedAt,
        // Echo back the effective options to help UIs debug
        __options: {
          maxChars: _maxChars,
          keepQuotes: _keepQuotes,
        },
      } as const;
    }),
});

export type ArticlesRouter = typeof articlesRouter;
