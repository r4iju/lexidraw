import { expect, mock, test } from "bun:test";
import { act } from "react";
import { SessionProvider } from "next-auth/react";
import { PathParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { createTRPCClient, TRPCClientError } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { LexicalEditor } from "lexical";
import { createClient } from "@libsql/client";
import { TRPCProvider } from "~/trpc/react";
import type { AppRouter } from "~/server/api/root";
import { installDom, render, click, button } from "~/test/dom";
import {
  commitBrowserByok,
  clearBrowserByok,
} from "~/lib/byok/browser-session";
import { installServerRuntime } from "~/test/server-runtime";
import { supplierFixture } from "~/test/supplier-fixture";
import { ProLedger } from "~/server/pro/ledger";
import { ProTextOperation } from "~/server/pro/operation";
mock.module("@packages/env", () => ({ default: { NODE_ENV: "test" } }));
installDom("http://localhost");
const { LexicalComposer } = await import("@lexical/react/LexicalComposer");
const { ContentEditable } = await import(
  "@lexical/react/LexicalContentEditable"
);
const { useLexicalComposerContext } = await import(
  "@lexical/react/LexicalComposerContext"
);
const { $getRoot, $createParagraphNode, $createTextNode } = await import(
  "lexical"
);
const db = await installServerRuntime();
const schema = await import("@packages/drizzle/drizzle-schema");
const { createProRouter } = await import("~/server/api/routers/pro");
const { default: AutocompletePlugin } = await import("./index");
window.Range.prototype.getBoundingClientRect = () =>
  new window.DOMRect(0, 0, 0, 0);
window.fetch = Object.assign(
  async () => {
    throw new Error("Unexpected device HTTP");
  },
  { preconnect() {} },
);
async function until(condition: () => boolean) {
  for (let i = 0; i < 300 && !condition(); i++)
    await act(async () => {
      await Bun.sleep(10);
    });
  expect(condition()).toBe(true);
}
function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test("replaced real suggestion registration hides old notices and ignores late cancellation while original paid identity remains recoverable", async () => {
  const account = "synthetic-d3-suggestion";
  await db.insert(schema.users).values({
    id: account,
    name: "Synthetic tester",
    email: "d3-suggestion@example.test",
    config: { aiPower: { mode: "pro" }, autocomplete: { enabled: true } },
  });
  const storage = createClient({ url: ":memory:" });
  for (const name of [
    "0015_private_pro",
    "0016_pro_billing_events",
    "0029_sandbox_billing",
    "0030_apple_sandbox",
  ])
    await storage.executeMultiple(
      (
        await Bun.file(`../../packages/drizzle/drizzle/${name}.sql`).text()
      ).replaceAll("--> statement-breakpoint", ""),
    );
  const ledger = new ProLedger(storage, {
    ownerAccountIds: ["owner"],
    supplierBooks: supplierFixture,
    now: () => 1000,
  });
  await ledger.grantEligibility("owner", account, "synthetic tester");
  await ledger.grantPeriod("owner", {
    accountId: account,
    eventId: "d3-trial",
    startsAt: 1000,
    endsAt: 100000,
    subcredits: 10_000_000,
    reason: "synthetic trial",
    environment: "test",
  });
  let supplierCalls = 0;
  const executor = new ProTextOperation(ledger, async () => {
    supplierCalls++;
    return { kind: "unknown" };
  });
  const caller = createProRouter({
    ledger: () => ledger,
    dispatch: (id, text, owner) => executor.execute(owner, id, text),
  }).createCaller({
    drizzle: db,
    schema,
    session: { user: { id: account }, expires: "2099-01-01" },
    auth: { kind: "session" },
    headers: new Headers(),
  });
  const calls: { path: string; input: unknown }[] = [];
  let originalId = "";
  let holdRead = false;
  let readEntered = false;
  let cancelEntered = false;
  const readGate = gate();
  const cancelGate = gate();
  const query = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const client = createTRPCClient<AppRouter>({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            calls.push({ path: op.path, input: op.input });
            const respond = async () => {
              // The intercepted transport carries unknown inputs; each real public router procedure validates its schema.
              switch (op.path) {
                case "auth.getPowerPreference":
                  return { mode: "pro" };
                case "config.getAutocompleteConfig":
                  return { enabled: true };
                case "pro.status":
                  return caller.status();
                case "pro.autocomplete": {
                  const result = await caller.autocomplete(
                    op.input as Parameters<typeof caller.autocomplete>[0],
                  );
                  originalId = result.id;
                  return result;
                }
                case "pro.operation": {
                  const result = await caller.operation(
                    op.input as Parameters<typeof caller.operation>[0],
                  );
                  if (holdRead) {
                    readEntered = true;
                    await readGate.promise;
                  }
                  return result;
                }
                case "pro.autocompleteRecovery":
                  return caller.autocompleteRecovery(
                    op.input as Parameters<
                      typeof caller.autocompleteRecovery
                    >[0],
                  );
                case "pro.cancel":
                  cancelEntered = true;
                  await cancelGate.promise;
                  throw new Error("Synthetic lost cancellation response");
                default:
                  throw new Error(`Unexpected in-process request ${op.path}`);
              }
            };
            void respond().then(
              (data) => {
                observer.next({ result: { data } });
                observer.complete();
              },
              (error) => observer.error(new TRPCClientError(String(error))),
            );
          }),
    ],
  });
  const trpc = createTRPCOptionsProxy({ client, queryClient: query });
  const owner = commitBrowserByok(account);
  let editor: LexicalEditor | undefined;
  function EditorRoot() {
    [editor] = useLexicalComposerContext();
    return <ContentEditable aria-label="Document body" />;
  }
  const node = (title: string) => (
    <SessionProvider session={{ user: { id: account }, expires: "2099-01-01" }}>
      <AppRouterContext.Provider
        value={{
          bfcacheId: "suggestion-test",
          back() {},
          forward() {},
          refresh() {},
          push() {},
          replace() {},
          prefetch: async () => {},
        }}
      >
        <PathParamsContext.Provider
          value={{ documentId: "synthetic-d3-document" }}
        >
          <QueryClientProvider client={query}>
            <TRPCProvider trpcClient={client} queryClient={query}>
              <LexicalComposer
                initialConfig={{
                  namespace: "D3Suggestion",
                  onError: (error) => {
                    throw error;
                  },
                }}
              >
                <EditorRoot />
                <AutocompletePlugin title={title} />
              </LexicalComposer>
            </TRPCProvider>
          </QueryClientProvider>
        </PathParamsContext.Provider>
      </AppRouterContext.Provider>
    </SessionProvider>
  );
  const view = await render(node("Original title"));
  const trigger = () =>
    document.querySelector('button[aria-label="Writing suggestions"]');
  const type = async (text: string) => {
    if (trigger()?.getAttribute("aria-expanded") === "true") {
      await click(trigger());
      await act(async () => {
        await Bun.sleep(20);
      });
    }
    await act(async () => {
      editor?.getRootElement()?.focus();
    });
    await act(async () => {
      editor?.update(
        () => {
          $getRoot().clear();
          const value = $createTextNode(text);
          $getRoot().append($createParagraphNode().append(value));
          value.selectEnd();
        },
        { discrete: true },
      );
    });
  };
  const mainStatus = () =>
    document.querySelector('p[role="status"]')?.textContent ?? "";
  try {
    expect(document.body.textContent).not.toContain("credits");
    expect(document.querySelector('[role="status"]')).toBeNull();
    await until(() => !!query.getQueryData(trpc.pro.status.queryKey()));
    await type("Hello original");
    await until(
      () => trigger()?.getAttribute("aria-description") === "Needs attention",
    );
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(document.body.textContent).not.toContain("credits");
    await click(trigger());
    await until(() => mainStatus().includes("reconciling"));
    expect(originalId).not.toBe("");
    await view.rerender(node("Replacement title"));
    expect(mainStatus()).toBe("On · accept with Tab");
    expect(button("Refresh suggestion status")).toBeDefined();
    // Respect the real registration's shared six-second request rate.
    await act(async () => {
      await Bun.sleep(6100);
    });
    holdRead = true;
    await type("Hello changed");
    await until(() => readEntered);
    await view.rerender(node("Newest title"));
    await act(async () => readGate.release());
    await until(() => cancelEntered);
    await act(async () => cancelGate.release());
    await act(async () => {
      await Bun.sleep(30);
    });
    await click(trigger());
    expect(mainStatus()).toBe("On · accept with Tab");
    expect(document.body.textContent).not.toContain(
      "Cancellation is unconfirmed. Refresh owned suggestion status.",
    );
    holdRead = false;
    await click(button("Refresh suggestion status"));
    await until(
      () => calls.filter((x) => x.path === "pro.operation").length >= 2,
    );
    expect(
      calls.filter((x) => x.path === "pro.operation").map((x) => x.input),
    ).toEqual([{ id: originalId }, { id: originalId }]);
    expect(calls.filter((x) => x.path === "pro.autocomplete")).toHaveLength(1);
    expect(supplierCalls).toBe(1);
    expect((await caller.operation({ id: originalId })).state).toBe("unknown");
    await act(async () =>
      query.setQueryData(trpc.auth.getPowerPreference.queryKey(), () => ({
        mode: "byok" as const,
        provider: "openrouter" as const,
      })),
    );
    await act(async () =>
      owner.session.replace(
        "openrouter",
        "sk-or-v1-SyntheticD3ScopedReferenceXYZ",
      ),
    );
    await act(async () => {
      await Bun.sleep(20);
    });
    expect(mainStatus()).toBe("On · accept with Tab");
    expect(button("Refresh suggestion status")).toBeDefined();
  } finally {
    readGate.release();
    cancelGate.release();
    await view.unmount();
    query.clear();
    storage.close();
    clearBrowserByok(owner.generation, owner.expirationLease);
  }
}, 20000);
