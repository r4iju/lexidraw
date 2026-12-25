import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  articleUrl,
  refusedAsBadRequest,
} from "~/server/api/article-extraction";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { mayPayForArticle } from "~/server/extractors/article-allowance";

const GoogleSearchInput = z.object({
  query: z.string().min(1),
  num: z.number().int().min(1).max(10).optional().default(5),
  site: z.string().min(1).optional(),
  safe: z.enum(["active", "off"]).optional().default("off"),
});

export const webRouter = createTRPCRouter({
  googleSearch: protectedProcedure.input(GoogleSearchInput).query(
    async (): Promise<{
      results: {
        title: string;
        url: string;
        snippet: string;
        source?: string;
      }[];
      total?: number;
    }> => {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Paid search requires a server-authorized parent action budget. Direct and sandbox search are unavailable.",
      });
    },
  ),

  extractWebpageContent: protectedProcedure
    .input(
      z.object({
        url: articleUrl,
        maxChars: z.number().int().min(200).max(20000).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      // Prefer the robust extractor already present in the codebase
      const { extractAndSanitizeArticle } = await import(
        "~/server/extractors/article"
      );
      const distilled = await extractAndSanitizeArticle({
        url: input.url,
        viaProxies: await mayPayForArticle(ctx.session.user.id),
      }).catch(refusedAsBadRequest);
      const text = stripHtmlToText(distilled.contentHtml);
      const content =
        typeof input.maxChars === "number"
          ? text.slice(0, input.maxChars)
          : text;
      return {
        url: input.url,
        title: distilled.title,
        content,
        length: content.length,
        excerpt: distilled.excerpt ?? undefined,
      };
    }),
});

export type WebRouter = typeof webRouter;

function stripHtmlToText(html: string): string {
  return html
    .replace(/<\/(p|div|h[1-6]|li|blockquote|pre)>/gi, "\n")
    .replace(/<br\s*\/?>(?=\s*\n?)/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\r\n|\r|\n/g, "\n")
    .replace(/[\t\u00A0]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
