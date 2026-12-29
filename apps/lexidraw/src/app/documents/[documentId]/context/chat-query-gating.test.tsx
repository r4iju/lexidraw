import { createTRPCClient } from "@trpc/client";
import { expect, test } from "bun:test";
import { act } from "react";
import { SessionProvider } from "next-auth/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { observable } from "@trpc/server/observable";
import { TRPCProvider } from "~/trpc/react";
import type { AppRouter } from "~/server/api/root";
import { installDom, render } from "~/test/dom";
import { LLMProvider, useLLM } from "./llm-context";
installDom("http://localhost");
const config = {
  provider: "openai",
  modelId: "saved",
  temperature: 0,
  maxOutputTokens: 100,
};

test("signed-out chat ignores cached Pro preference without requesting protected capability", async () => {
  const calls: string[] = [];
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const client = createTRPCClient<AppRouter>({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            calls.push(op.path);
            observer.next({
              result: {
                data: {
                  available: false,
                  reason: "Protected request attempted",
                },
              },
            });
            observer.complete();
          }),
    ],
  });
  const trpc = createTRPCOptionsProxy({ client, queryClient: query });
  query.setQueryData(trpc.auth.getPowerPreference.queryKey(), { mode: "pro" });
  function Status() {
    const llm = useLLM();
    return <p>{llm.chatCapability}</p>;
  }
  const view = await render(
    <SessionProvider session={null}>
      <QueryClientProvider client={query}>
        <TRPCProvider trpcClient={client} queryClient={query}>
          <LLMProvider
            initialConfig={{
              chat: config,
              agent: config,
              autocomplete: config,
            }}
          >
            <Status />
          </LLMProvider>
        </TRPCProvider>
      </QueryClientProvider>
    </SessionProvider>,
  );
  try {
    await act(async () => {
      await Bun.sleep(30);
    });
    expect(calls).toEqual([]);
    expect(document.body.textContent).toContain("Sign in");
    expect(document.body.textContent).not.toContain("Retry");
  } finally {
    await view.unmount();
    query.clear();
  }
});
