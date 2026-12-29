/// <reference types="bun" />
import { expect, mock, test } from "bun:test";
import { act } from "react";
import { button, click, installDom, render } from "~/test/dom";

installDom("https://app.test/documents/doc-1");

const BLOCK = {
  id: "8a8c8f5e-3c55-4c47-9f6a-2f0b6c0c7f11",
  revision: "a".repeat(64),
  html: "<button id='go'>Go</button>",
  css: "",
  javascript: "blockReady();",
  data: {},
  defaults: {},
  description: "Counter",
  height: 240,
};

/** Every request for the block's saved source, as the running view makes them. */
const reads: unknown[] = [];
let savedRevision = BLOCK.revision;
const trpc = {
  htmlBlocks: {
    preview: { queryOptions: () => ({ data: undefined, isError: false }) },
    get: {
      queryOptions: (input: unknown) => ({
        data: undefined,
        isError: false,
        queryFn: async () => {
          reads.push(input);
          return { block: { ...BLOCK, revision: savedRevision } };
        },
      }),
    },
  },
};
mock.module("~/trpc/react", () => ({ useTRPC: () => trpc }));
const queryClient = {
  fetchQuery: (options: { queryFn: () => Promise<unknown> }) =>
    options.queryFn(),
};
const { keepPreviousData } = await import("@tanstack/react-query");
mock.module("@tanstack/react-query", () => ({
  keepPreviousData,
  useQuery: (result: unknown) => result,
  useQueryClient: () => queryClient,
}));
mock.module("next/navigation", () => ({
  useParams: () => ({ documentId: "doc-1" }),
}));
let theme = "light";
mock.module("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: theme, forcedTheme: undefined }),
}));
mock.module("@packages/lexical-nodes/html-block/runtime", () => ({
  prepareHTML: (body: HTMLElement, html: string) => {
    body.innerHTML = html;
  },
  startHTMLBlock: async () => ({ dispose() {} }),
}));

/** Lets the test say when the block scrolls near the reader's screen. */
const observers: {
  callback: IntersectionObserverCallback;
  target?: Element;
}[] = [];
(globalThis as Record<string, unknown>).IntersectionObserver = class {
  entry: (typeof observers)[number];
  constructor(callback: IntersectionObserverCallback) {
    this.entry = { callback };
    observers.push(this.entry);
  }
  observe(target: Element) {
    this.entry.target = target;
  }
  disconnect() {
    observers.splice(observers.indexOf(this.entry), 1);
  }
};
async function scrollNear(isIntersecting: boolean) {
  await act(async () => {
    for (const { callback, target } of [...observers])
      callback(
        [{ isIntersecting, target } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
  });
}
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
/** The sandboxed page finishing its load, which starts the interpreter. */
async function frameLoads() {
  const frame = document.querySelector("iframe");
  if (!frame) throw new Error("no running frame");
  await act(async () => {
    frame.dispatchEvent(new window.Event("load"));
  });
  await settle();
  return frame;
}

const { HTMLBlockView } = await import(".");
function Block() {
  return <HTMLBlockView stored={BLOCK} />;
}

test("a block starts by itself once it is near the screen, and offers Reset only after the reader changes it", async () => {
  reads.length = 0;
  const view = await render(<Block />);
  expect(document.querySelector("iframe")).toBeNull();
  expect(reads).toHaveLength(0);
  expect(button("Run")).toBeUndefined();

  await scrollNear(true);
  await settle();
  expect(reads).toHaveLength(1);
  const frame = await frameLoads();
  expect(frame.style.visibility).toBe("");
  expect(document.body.textContent).not.toContain("Interactions are private");
  await act(async () => {
    const page = frame.contentWindow as unknown as typeof window;
    frame.contentDocument?.body.dispatchEvent(
      new page.KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
    );
  });
  expect(button("Reset")).toBeUndefined();

  const go = frame.contentDocument?.getElementById("go");
  await click(go);
  expect(button("Reset")).toBeDefined();

  const section = document.querySelector("section");
  await click(button("Reset"));
  // Reset removes its own button, so focus stays with the block instead of the page.
  expect(document.activeElement).toBe(section);
  await settle();
  expect(reads).toHaveLength(2);
  const restarted = await frameLoads();
  expect(restarted).not.toBe(frame);
  expect(button("Reset")).toBeUndefined();

  // Scrolling away and back keeps the reader's instance rather than starting over.
  await click(restarted.contentDocument?.getElementById("go"));
  await scrollNear(false);
  await scrollNear(true);
  await settle();
  expect(reads).toHaveLength(2);
  expect(document.querySelector("iframe")).toBe(restarted);
  expect(button("Reset")).toBeDefined();
  await view.unmount();
});

test("a theme change restarts the block at its saved state, so Reset goes away", async () => {
  reads.length = 0;
  const view = await render(<Block />);
  await scrollNear(true);
  await settle();
  const frame = await frameLoads();
  await click(frame.contentDocument?.getElementById("go"));
  expect(button("Reset")).toBeDefined();

  for (const next of ["dark", "light"]) {
    theme = next;
    await view.rerender(<Block />);
    await frameLoads();
    expect(button("Reset")).toBeUndefined();
  }
  await view.unmount();
});

test("a block that cannot start says why and offers to try again", async () => {
  reads.length = 0;
  savedRevision = "b".repeat(64);
  const view = await render(<Block />);
  await scrollNear(true);
  await settle();
  expect(document.body.textContent).toContain("This block changed");
  expect(document.querySelector("iframe")).toBeNull();

  savedRevision = BLOCK.revision;
  await click(button("Try again"));
  await settle();
  expect(reads).toHaveLength(2);
  expect(document.querySelector("iframe")).not.toBeNull();
  await view.unmount();
});

test("a running block's frame grows to fit its content, so it never scrolls inside the page", async () => {
  reads.length = 0;
  // Each block page reports its scrollable height, as a browser lays it out.
  let contentHeight = 0;
  const frames = window.HTMLIFrameElement.prototype;
  const contentWindow = Object.getOwnPropertyDescriptor(
    frames,
    "contentWindow",
  );
  Object.defineProperty(frames, "contentWindow", {
    configurable: true,
    get() {
      const page = contentWindow?.get?.call(this);
      if (page)
        Object.defineProperty(page.Element.prototype, "scrollHeight", {
          configurable: true,
          get: () => contentHeight,
        });
      return page;
    },
  });
  async function interact(height: number) {
    contentHeight = height;
    await click(
      document.querySelector("iframe")?.contentDocument?.getElementById("go"),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }
  try {
    contentHeight = 300;
    const view = await render(<Block />);
    await scrollNear(true);
    await settle();
    const frame = await frameLoads();
    const box = frame.parentElement as HTMLElement;
    expect(box.style.height).toBe("300px");

    await interact(420);
    expect(box.style.height).toBe("420px");
    // Shrinking would hand height back to CSS that depends on it, so the frame keeps its size.
    await interact(260);
    expect(box.style.height).toBe("420px");
    // Past the cap the block scrolls inside rather than taking over the page.
    await interact(5000);
    expect(box.style.height).toBe("2000px");

    // Reset starts again from the saved height.
    contentHeight = 200;
    await click(button("Reset"));
    await settle();
    expect(box.style.height).toBe(`${BLOCK.height}px`);
    await frameLoads();
    expect(box.style.height).toBe(`${BLOCK.height}px`);
    await view.unmount();
  } finally {
    if (contentWindow)
      Object.defineProperty(frames, "contentWindow", contentWindow);
  }
});
