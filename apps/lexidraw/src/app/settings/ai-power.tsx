"use client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { MigrationNotice } from "./migration-notice";
import { ProTrialSection, type ProStatus } from "./pro-trial";
import { ProviderKeyInput } from "./provider-key-input";
import { useState, useSyncExternalStore } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { useBrowserByok } from "~/lib/byok/browser-session";
import type { PowerPreference } from "~/lib/byok/preference";
import { queryAccess } from "~/lib/generation/query-access";
import { QueryNotice } from "~/lib/generation/query-notice";
import { useTRPC } from "~/trpc/react";

type Activity =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "error" }
  | { status: "done"; text: string };
const noCredential = () => undefined;
export function AiPowerSection({
  preference,
  accountId,
  proStatus,
}: {
  preference: PowerPreference;
  accountId: string;
  proStatus: ProStatus;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const query = useQuery(
    trpc.auth.getPowerPreference.queryOptions(undefined, {
      initialData: preference,
    }),
  );
  const access = queryAccess(query, true, "AI power preference");
  const save = useMutation(
    trpc.auth.setPowerPreference.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries(
          trpc.auth.getPowerPreference.queryFilter(),
        ),
    }),
  );
  const [activity, setActivity] = useState<Activity>({ status: "idle" });
  const session = useBrowserByok(accountId);
  const credential = useSyncExternalStore(
    session?.subscribe ?? (() => () => {}),
    session?.reference ?? noCredential,
    noCredential,
  );
  const ownKey = query.data.mode === "byok";
  const pending = activity.status === "pending";
  async function connect(form: HTMLFormElement) {
    const input = form.querySelector("#provider-key");
    if (
      !(input instanceof HTMLInputElement) ||
      !session ||
      access.kind !== "ready"
    )
      return;
    const value = input.value;
    input.value = "";
    setActivity({ status: "pending" });
    let reference: ReturnType<typeof session.replace> | undefined;
    try {
      reference = session.replace("openrouter", value);
      await session.text(reference, "Reply with the word connected.");
      if (session.reference() === reference)
        setActivity({ status: "done", text: "Key validated on this device." });
    } catch {
      if (reference && session.reference() !== reference) return;
      if (reference) session.remove();
      setActivity({ status: "error" });
    }
  }
  async function complete(form: HTMLFormElement) {
    const input = form.elements.namedItem("text");
    if (
      !(input instanceof HTMLInputElement) ||
      !session ||
      !credential ||
      access.kind !== "ready"
    )
      return;
    setActivity({ status: "pending" });
    try {
      const text = await session.autocomplete(credential, input.value);
      if (session.reference() === credential)
        setActivity({
          status: "done",
          text: text || "No confident continuation.",
        });
    } catch {
      if (session.reference() !== credential) return;
      setActivity({ status: "error" });
    }
  }
  return (
    <section
      id="settings-ai-power"
      className="flex flex-col gap-4"
      aria-labelledby="ai-power-title"
    >
      <h2 id="ai-power-title" className="text-title font-semibold">
        AI power
      </h2>
      <QueryNotice access={access} retry={() => void query.refetch()} />
      <Label htmlFor="power-source">Preferred power source</Label>
      <Select
        value={query.data.mode}
        disabled={save.isPending || access.kind !== "ready"}
        onValueChange={(value) => {
          const next: PowerPreference =
            value === "byok"
              ? { mode: "byok", provider: "openrouter" }
              : value === "pro"
                ? { mode: "pro" }
                : { mode: "local" };
          if (next.mode !== "byok") session?.remove();
          setActivity({ status: "idle" });
          save.mutate(next);
        }}
      >
        <SelectTrigger id="power-source">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="local">Local device</SelectItem>
          <SelectItem value="byok">My provider key (OpenRouter)</SelectItem>
          <SelectItem value="pro" disabled={!proStatus.eligible}>
            {proStatus.eligible ? "Pro (private trial)" : "Pro, coming soon"}
          </SelectItem>
        </SelectContent>
      </Select>
      <p className="text-sm text-muted-foreground">
        {query.data.mode === "pro"
          ? "AI features use your Pro credits, including narration."
          : query.data.mode === "byok"
            ? "Text uses your OpenRouter key on this device; OpenRouter bills you."
            : "Runs on this device. Text generation isn't supported in this browser yet."}
      </p>
      {save.isError && <p role="alert">Could not save the power preference.</p>}
      <ProTrialSection accountId={accountId} initialStatus={proStatus} />
      {ownKey && (
        <>
          <p role="status" className="text-sm">
            {credential
              ? "Key present on this device."
              : "No key on this device."}
          </p>
          <details className="text-sm text-muted-foreground">
            <summary className="cursor-pointer select-none">
              About your key
            </summary>
            <p className="mt-1">
              OpenRouter text only; images, narration and paid search are
              unavailable here. Keys stay in memory on this device until sign
              out or page closure, so another device needs its own key.
              Validation sends a small paid text request directly to OpenRouter,
              which bills it; no Pro credits are used.
            </p>
          </details>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void connect(event.currentTarget);
            }}
          >
            <Label htmlFor="provider-key">OpenRouter key</Label>
            <ProviderKeyInput disabled={pending || access.kind !== "ready"} />
            <div className="flex gap-2">
              <Button
                type="submit"
                disabled={pending || access.kind !== "ready"}
              >
                {credential ? "Replace and validate key" : "Validate key"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!credential}
                onClick={() => {
                  session?.remove();
                  setActivity({ status: "idle" });
                }}
              >
                Remove key
              </Button>
            </div>
          </form>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void complete(event.currentTarget);
            }}
          >
            <Label htmlFor="byok-text">Text to continue</Label>
            <Input
              id="byok-text"
              name="text"
              placeholder="The next thing I want to write is "
              maxLength={3000}
              required
            />
            <Button
              type="submit"
              disabled={!credential || pending || access.kind !== "ready"}
            >
              Generate continuation on this device
            </Button>
          </form>
        </>
      )}
      {pending && <p role="status">Connecting directly to OpenRouter…</p>}
      {activity.status === "error" && (
        <p role="alert">
          Direct provider access unavailable. Check your key, permissions, or
          browser connection. No fallback was used.
        </p>
      )}
      {activity.status === "done" && (
        <p role="status" className="whitespace-pre-wrap">
          {activity.text}
        </p>
      )}
      <MigrationNotice phase="advance" />
    </section>
  );
}
