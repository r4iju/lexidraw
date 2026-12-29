import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { pdfText } from "~/test/pdf-text";
import { POST as renderHtml } from "./render-html/route";
import { POST as renderPdf } from "./render/pdf/route";
import { POST as screenshot } from "./screenshot/route";

const SECRET = "shared-with-the-app";
const COOKIE = "session=of-the-site";
const BYPASS = "of-the-deployment";
const env = process.env as Record<string, string | undefined>;

type Asked = { path: string; cookie: string | null; bypass: string | null };
const site: Asked[] = [];
const elsewhere: Asked[] = [];
let siteServer: ReturnType<typeof Bun.serve>;
let otherServer: ReturnType<typeof Bun.serve>;
let origin: string;

const note = (list: Asked[], request: Request) => {
  const { pathname, search } = new URL(request.url);
  list.push({
    path: pathname + search,
    cookie: request.headers.get("cookie"),
    bypass: request.headers.get("x-vercel-protection-bypass"),
  });
  return pathname;
};
const page = (body: string) =>
  new Response(
    `<link rel="icon" href="data:,">${body}
    <article id="lexical-content-doc">A document</article>
    <script>window.__readyForPdf__ = true</script>`,
    { headers: { "content-type": "text/html" } },
  );

beforeAll(() => {
  otherServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      note(elsewhere, request);
      return page("");
    },
  });
  const other = `http://127.0.0.1:${otherServer.port}`;
  siteServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = note(site, request);
      if (path === "/moved") return Response.redirect(`${other}/arrived`, 302);
      return page(
        `<div data-component-name="Toolbar">Share</div>
        <img src="/own.png"><img src="/moved"><img src="${other}/other.png">
        <iframe src="${other}/frame"></iframe>`,
      );
    },
  });
  origin = `http://localhost:${siteServer.port}`;
  env.RENDER_WORKER_SECRET = SECRET;
  env.VERCEL_AUTOMATION_BYPASS_SECRET = BYPASS;
  env.RENDER_WORKER_ALLOWED_ORIGINS = `${origin},${other}`;
});
afterAll(() => {
  siteServer.stop(true);
  otherServer.stop(true);
  delete env.RENDER_WORKER_SECRET;
  delete env.VERCEL_AUTOMATION_BYPASS_SECRET;
  delete env.RENDER_WORKER_ALLOWED_ORIGINS;
});
beforeEach(() => {
  site.length = 0;
  elsewhere.length = 0;
});

test.each([
  ["render-html", renderHtml, null],
  ["render/pdf", renderPdf, BYPASS],
  ["screenshot", screenshot, BYPASS],
] as const)(
  "/api/%s sends a page's headers with the requests to its own origin",
  async (_, route, bypass) => {
    const answer = await route(
      new NextRequest("https://worker.test/api", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${SECRET}`,
        },
        body: JSON.stringify({
          url: `${origin}/page`,
          cookiesHeader: COOKIE,
          waitUntil: "load",
          waitForDocument: true,
        }),
      }),
    );

    expect(answer.status).toBe(200);
    expect(site.map(({ path }) => path).sort()).toEqual([
      "/moved",
      "/own.png",
      "/page",
    ]);
    for (const request of site)
      expect(request).toMatchObject({ cookie: COOKIE, bypass });
    expect(elsewhere.map(({ path }) => path).sort()).toEqual([
      "/arrived",
      "/frame",
      "/other.png",
    ]);
    for (const request of elsewhere)
      expect(request).toMatchObject({ cookie: null, bypass: null });
    // The page and its frame, then the sheet number, without the toolbar.
    if (route === renderPdf)
      expect(
        pdfText(new Uint8Array(await answer.arrayBuffer()))
          .replace(/\s+/g, " ")
          .trim(),
      ).toBe("A document A document Page 1 / 1");
  },
  30_000,
);
