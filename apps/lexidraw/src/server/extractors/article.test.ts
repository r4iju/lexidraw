/// <reference types="bun" />
import { describe, expect, mock, test } from "bun:test";
import type { Resolve } from "@packages/lib/public-address";
import type { Hop } from "~/server/net/public-fetch";

mock.module("server-only", () => ({}));
process.env.BRIGHTDATA_PROXY_URL = "http://user:pass@127.0.0.1:9";
process.env.BRIGHTDATA_PROXY_SESSION_COUNT = "50";
const lib = { ...(await import("@packages/lib")) };
let proxies = 0;
mock.module("@packages/lib", () => ({
  ...lib,
  getBrightDataProxyUrls: async (
    ask: Parameters<typeof lib.getBrightDataProxyUrls>[0],
  ) => {
    const urls = await lib.getBrightDataProxyUrls(ask);
    proxies += urls.length;
    return urls;
  },
}));
const { extractAndSanitizeArticle, sanitizeArticleContent } = await import(
  "./article"
);

const resolve: Resolve = async (host) => [
  {
    address: host === "metadata.example" ? "169.254.169.254" : "93.184.215.14",
    family: 4,
  },
];

/** A site answering from `pages`, keeping each request's URL and cookie. */
function site(pages: Record<string, string>) {
  const asked: { url: string; cookie: string | null }[] = [];
  const hop: Hop = async (url, _address, init) => {
    asked.push({ url: url.href, cookie: init.headers.get("cookie") });
    const page = pages[url.href];
    return page === undefined
      ? new Response("gone", { status: 404 })
      : new Response(page, { headers: { "content-type": "text/html" } });
  };
  return { asked, network: { resolve, hop } };
}

const LONG = `<article><h1>Post</h1>${"<p>A sentence of the post, long enough to read. </p>".repeat(40)}</article>`;
const short = (head: string) =>
  `<html><head>${head}</head><body><p>Subscribe.</p></body></html>`;

test("native article body sanitizes active HTML and loads the full page's images", () => {
  const html = sanitizeArticleContent(
    '<h2>Heading</h2><p onclick="steal()">Body<script>steal()</script></p><img src="/image.png" loading="lazy"><a href="/other">Other</a>',
    "https://example.test/article",
    true,
  );
  expect(html).toContain("<h2>Heading</h2>");
  expect(html).not.toContain("steal");
  expect(html).toContain('src="https://example.test/image.png"');
  expect(html).toContain('loading="eager"');
  expect(html).toContain('href="https://example.test/other"');
});

describe("distilling a link", () => {
  test("preserves paragraph boundaries when the HTML parser repairs a nested table", async () => {
    const url = "https://news.example/posts/malformed";
    const { network } = site({
      [url]:
        "<title>Malformed fixture</title><main><h1>Heading</h1>" +
        "<p>One<p>Two<table><tr><td>Three</table>" +
        "<p>A sentence of the post, long enough to read.</p>".repeat(20) +
        "<p>Unclosed article",
    });

    const article = await extractAndSanitizeArticle({ url, network });

    expect(article.contentHtml).toContain(
      "<p>One</p><p>Two</p><p>Three</p><p></p>",
    );
  });

  test("keeps inert template content out of the article", async () => {
    const url = "https://news.example/posts/template";
    const { network } = site({
      [url]: LONG.replace(
        "</article>",
        "<template><p>Template placeholder</p></template></article>",
      ),
    });

    const article = await extractAndSanitizeArticle({ url, network });

    expect(article.contentHtml).toContain("A sentence of the post");
    expect(article.contentHtml).not.toContain("Template placeholder");
  });

  test("extracts an article without document tags and resolves its relative URLs", async () => {
    const url = "https://news.example/posts/post";
    const { asked, network } = site({
      [url]: `<title>A Sample Article</title><base href="/assets/">${LONG.replace(
        "</article>",
        '<p><a href="related">Related</a></p><img src="photo.png" alt="Photo"></article>',
      )}`,
    });

    const article = await extractAndSanitizeArticle({ url, network });

    expect(article.title).toBe("A Sample Article");
    expect(article.contentHtml).toContain("A sentence of the post");
    expect(article.contentHtml).toContain(
      'href="https://news.example/assets/related"',
    );
    expect(article.images).toContainEqual({
      src: "https://news.example/assets/photo.png",
      alt: "Photo",
    });
    expect(asked).toEqual([{ url, cookie: null }]);
  });

  test("refuses a link to a private address, however it is written, asking nothing", async () => {
    const { asked, network } = site({});
    for (const url of [
      "http://169.254.169.254/latest/meta-data/",
      "http://2130706433/",
      "http://0xa9fea9fe/",
      "http://[::ffff:10.0.0.1]/",
      "http://[fc00::1]/",
      "http://metadata.example/",
    ])
      await expect(
        extractAndSanitizeArticle({ url, network, timeoutMs: 200 }),
      ).rejects.toThrow("Not a public address");
    expect(asked).toEqual([]);
  });

  test("follows no AMP, canonical or frame link that leads inside", async () => {
    const { asked, network } = site({
      "https://news.example/post": short(
        '<link rel="amphtml" href="http://169.254.169.254/amp"><link rel="canonical" href="http://metadata.example/post">',
      ),
      "https://news.example/framed": `<html><body><iframe src="http://10.0.0.1/frame"></iframe></body></html>`,
    });
    await extractAndSanitizeArticle({
      url: "https://news.example/post",
      network,
    }).catch(() => undefined);
    await extractAndSanitizeArticle({
      url: "https://news.example/framed",
      network,
    }).catch(() => undefined);
    expect(asked.map(({ url }) => url)).toEqual([
      "https://news.example/post",
      "https://news.example/framed",
    ]);
  });

  test("asks a few proxies, and only when told to", async () => {
    const { network } = site({});
    const read = (viaProxies?: boolean, html?: string) =>
      extractAndSanitizeArticle({
        url: "https://news.example/gone",
        html,
        viaProxies,
        network,
        timeoutMs: 200,
      }).catch(() => undefined);

    await read();
    await read(true, LONG);
    expect(proxies).toBe(0);
    await read(true);
    expect(proxies).toBe(5);
  });

  test("gives up on a page that never ends, by its size and by its time", async () => {
    const read = async (everyMs: number, limits: object) => {
      let sent = 0;
      let closed = false;
      const hop: Hop = async () =>
        new Response(
          new ReadableStream({
            async pull(body) {
              await new Promise((next) => setTimeout(next, everyMs));
              if (++sent > 400) body.close();
              else body.enqueue(new Uint8Array(1024).fill(97));
            },
            cancel() {
              closed = true;
            },
          }),
        );
      const reading = extractAndSanitizeArticle({
        url: "https://news.example/endless",
        network: { resolve, hop },
        ...limits,
      });
      await expect(reading).rejects.toThrow();
      expect(closed).toBe(true);
      return sent;
    };

    expect(await read(0, { maxBytes: 10 * 1024 })).toBeLessThan(20);
    expect(await read(10, { timeoutMs: 100 })).toBeLessThan(30);
  });

  test("sends a site's cookies to that site alone", async () => {
    const { asked, network } = site({
      "https://news.example/post": short(
        '<link rel="amphtml" href="https://amp.elsewhere.example/post">',
      ),
      "https://amp.elsewhere.example/post": LONG,
    });
    await extractAndSanitizeArticle({
      url: "https://news.example/post",
      cookiesHeader: "session=1",
      network,
    });
    expect(asked).toEqual([
      { url: "https://news.example/post", cookie: "session=1" },
      { url: "https://amp.elsewhere.example/post", cookie: null },
    ]);
  });
});
