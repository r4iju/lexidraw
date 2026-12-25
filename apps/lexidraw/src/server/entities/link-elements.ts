import "server-only";
import { z } from "zod";
import { sanitizeArticleContent } from "~/server/extractors/article";

const SavedArticle = z.looseObject({
  url: z.string().catch(""),
  distilled: z.looseObject({ contentHtml: z.string() }),
});

/**
 * A link's stored `elements` as its readers get them. Owners can store
 * anything there, and readers draw the article as HTML, so it goes out in the
 * form the extractor writes.
 */
export function readableLinkElements(elements: string): string {
  let json: unknown;
  try {
    json = JSON.parse(elements);
  } catch {
    return elements;
  }
  const { data: link } = SavedArticle.safeParse(json);
  if (!link) return elements;
  return JSON.stringify({
    ...link,
    distilled: {
      ...link.distilled,
      contentHtml: sanitizeArticleContent(link.distilled.contentHtml, link.url),
    },
  });
}
