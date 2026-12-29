import { createTRPCClient } from "@trpc/client";
import { expect, mock, test } from "bun:test";
import { AccessLevel, PublicAccess } from "@packages/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { observable } from "@trpc/server/observable";
import { SessionProvider } from "next-auth/react";
import { act } from "react";
import { installDom, render } from "~/test/dom";
import { TRPCProvider } from "~/trpc/react";
import type { AppRouter } from "~/server/api/root";

installDom("https://app.test/documents/doc");
Object.defineProperty(window.HTMLCanvasElement.prototype, "getContext", {
  value: () => ({ filter: "none", measureText: () => ({ width: 0 }) }),
});
Object.defineProperty(document, "fonts", {
  value: { ready: Promise.resolve() },
});
window.scrollTo = () => {};
mock.module("next/navigation", () => ({
  useParams: () => ({ documentId: "doc" }),
  usePathname: () => "/documents/doc",
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, prefetch() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
mock.module("server-only", () => ({}));
const { INITIAL_LLM_CONFIG_FOR_PUBLIC_RENDER } = await import(
  "~/server/llm/initial-llm-config"
);
const { default: DocumentEditor } = await import("./document-editor");

const NOTICE = "Sign in to generate images.";
const entity = {
  id: "doc",
  title: "Quarterly plan",
  entityType: "document",
  appState: null,
  elements: JSON.stringify({
    root: {
      type: "root",
      version: 1,
      direction: null,
      format: "",
      indent: 0,
      children: [
        {
          type: "paragraph",
          version: 1,
          direction: null,
          format: "",
          indent: 0,
          textFormat: 0,
          textStyle: "",
          children: [
            {
              type: "text",
              version: 1,
              detail: 0,
              format: 0,
              mode: "normal",
              style: "",
              text: "Ship the fix.",
            },
          ],
        },
      ],
    },
  }),
  publicAccess: PublicAccess.PRIVATE,
  shared: false,
  accessLevel: AccessLevel.READ,
  updatedAt: new Date("2026-12-30T00:00:00Z"),
} as Parameters<typeof DocumentEditor>[0]["entity"];

/** Every word on the page of a signed-out reader, once it has settled. */
async function wordsIn(renderMode: "view" | "print" | "screenshot") {
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const client = createTRPCClient<AppRouter>({
    links: [() => () => observable(() => {})],
  });
  const view = await render(
    <SessionProvider session={null} refetchOnWindowFocus={false}>
      <QueryClientProvider client={query}>
        <TRPCProvider trpcClient={client} queryClient={query}>
          <DocumentEditor
            entity={entity}
            iceServers={[]}
            initialLlmConfig={INITIAL_LLM_CONFIG_FOR_PUBLIC_RENDER}
            signedIn={false}
            renderMode={renderMode}
          />
        </TRPCProvider>
      </QueryClientProvider>
    </SessionProvider>,
  );
  try {
    await act(async () => {
      await Bun.sleep(50);
    });
    const page = document.body.cloneNode(true) as HTMLElement;
    for (const unread of page.querySelectorAll("style, script"))
      unread.remove();
    return page.textContent;
  } finally {
    await view.unmount();
  }
}

test.each(["print", "screenshot"] as const)(
  "a %s render holds the document and nothing the app says around it",
  async (renderMode) => {
    expect(await wordsIn(renderMode)).toBe("Quarterly planShip the fix.");
  },
);

test("a signed-out reader is still told how to generate images", async () => {
  expect(await wordsIn("view")).toContain(NOTICE);
});
