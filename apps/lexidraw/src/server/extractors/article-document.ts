import { parseHTML } from "linkedom";
import { parse, serialize } from "parse5";

export function parseArticleDocument(html: string, url: string): Document {
  // Insert missing document elements and repair malformed markup with the
  // same HTML parser that jsdom used. Linkedom keeps the resulting DOM inert.
  const { document } = parseHTML(
    serialize(parse(html, { scriptingEnabled: false })),
  );
  Object.defineProperties(document, {
    documentURI: { value: url },
    baseURI: {
      get() {
        const href = document.querySelector("base[href]")?.getAttribute("href");
        return (href && URL.parse(href, url)?.href) || url;
      },
    },
  });
  return document;
}
