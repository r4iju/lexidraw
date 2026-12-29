import { expect, mock, test } from "bun:test";
import { button, click, installDom, render } from "~/test/dom";
installDom();
import type { AudioPlayerProps } from "~/components/ui/audio-player";
mock.module("~/components/ui/audio-player", () => ({
  AudioPlayer: (props: AudioPlayerProps) => (
    <audio src={props.src} controls>
      <track kind="captions" />
    </audio>
  ),
}));
import { createByokSession } from "../byok/session";
let calls = 0,
  stored: string | null = null,
  release = () => {};
const byok = createByokSession(
  async () => {
    calls++;
    return new Response(new Uint8Array(48000), {
      headers: { "Content-Type": "audio/pcm" },
    });
  },
  "https://app.test",
  { narrationFixture: true },
);
byok.replace("openrouter", "synthetic-source-read-narration-key");
mock.module("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { id: "alice" } },
  }),
}));
mock.module("../byok/browser-session", () => ({
  useBrowserByok: () => byok,
  browserByokAccount: () => "alice",
  browserByokSessionGeneration: () => 1,
  browserByokStorageReady: async () => {},
}));
mock.module("./device-store", () => ({
  registerNarration: () => () => {},
  browserNarrationStore: {
    load: async () => stored,
    save: async (_: string, data: string, expected: string | null) => {
      if (stored !== expected) return false;
      stored = data;
      return true;
    },
    clear: async () => {
      stored = null;
    },
  },
}));
const source = mock(async () => {
  await new Promise<void>((r) => {
    release = r;
  });
  return "Late original document";
});
const trpc = {
  deviceNarration: {
    source: { queryOptions: () => ({ queryFn: source }) },
    capability: {
      queryOptions: () => ({
        data: { available: true },
        error: null,
        isPending: false,
        refetch: async () => {},
      }),
    },
    saved: {
      queryFilter: () => ({}),
      queryOptions: () => ({
        data: null,
        error: null,
        isPending: false,
        isLoading: false,
      }),
    },
    save: {
      mutationOptions: () => ({ mutateAsync: async () => ({ id: "saved" }) }),
    },
  },
};
mock.module("~/trpc/react", () => ({ useTRPC: () => trpc }));
const queryClient = {
  fetchQuery: (options: { queryFn: typeof source }) => options.queryFn(),
  invalidateQueries: async () => {},
};
mock.module("@tanstack/react-query", () => ({
  useQuery: (result: unknown) => result,
  useMutation: (result: unknown) => result,
  useQueryClient: () => queryClient,
}));
const { DeviceNarrationPanel } = await import("./device-panel");
test("unmount during original document read cannot admit late narration", async () => {
  const view = await render(<DeviceNarrationPanel documentId="doc" />);
  await click(button("Narrate on this device"));
  expect(source).toHaveBeenCalledTimes(1);
  await view.unmount();
  release();
  await new Promise((r) => setTimeout(r, 150));
  expect(calls).toBe(0);
  expect(stored).toBeNull();
});
