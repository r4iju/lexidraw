"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { useTRPC } from "~/trpc/react";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

type Policy = {
  id: number;
  mode: "chat" | "agent" | "autocomplete" | "image";
  provider: string;
  modelId: string;
  temperature: number;
  maxOutputTokens: number;
  allowedModels: { provider: string; modelId: string }[];
  enforcedCaps: {
    maxOutputTokensByProvider: {
      openai: number;
      google: number;
      openrouter?: number;
    };
  };
  extraConfig?: Record<string, unknown>;
};

function ModeCard({
  title,
  policy,
  onChange,
  onSave,
  saving,
  error,
}: {
  title: string;
  policy: Policy;
  onChange: (p: Policy) => void;
  onSave: (p: Policy) => void;
  saving: boolean;
  error?: string | null;
}) {
  const [allowedText, setAllowedText] = React.useState(
    JSON.stringify(policy.allowedModels, null, 2),
  );
  const [jsonError, setJsonError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setAllowedText(JSON.stringify(policy.allowedModels, null, 2));
    setJsonError(null);
  }, [policy.allowedModels]);

  const validateAndFormatJson = React.useCallback(() => {
    try {
      const parsed = JSON.parse(allowedText);
      if (!Array.isArray(parsed)) {
        setJsonError("Must be an array of objects");
        return null;
      }
      for (const item of parsed) {
        if (
          typeof item !== "object" ||
          !item ||
          typeof item.provider !== "string" ||
          typeof item.modelId !== "string"
        ) {
          setJsonError(
            "Each item must have 'provider' and 'modelId' as strings",
          );
          return null;
        }
      }
      setJsonError(null);
      // Format the JSON nicely
      const formatted = JSON.stringify(parsed, null, 2);
      setAllowedText(formatted);
      return parsed;
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : "Invalid JSON");
      return null;
    }
  }, [allowedText]);

  return (
    <section className="rounded-md border border-border p-4">
      <div className="text-sm font-medium mb-3">{title}</div>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${policy.mode}-provider`}>Provider</Label>
          <Input
            id={`${policy.mode}-provider`}
            value={policy.provider}
            onChange={(e) => onChange({ ...policy, provider: e.target.value })}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${policy.mode}-modelId`}>Model ID</Label>
          <Input
            id={`${policy.mode}-modelId`}
            value={policy.modelId}
            onChange={(e) => onChange({ ...policy, modelId: e.target.value })}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${policy.mode}-temperature`}>
            Temperature (0-1)
          </Label>
          <Input
            id={`${policy.mode}-temperature`}
            type="number"
            step="0.01"
            min={0}
            max={1}
            value={policy.temperature}
            onChange={(e) =>
              onChange({ ...policy, temperature: Number(e.target.value) })
            }
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${policy.mode}-maxTokens`}>Max output tokens</Label>
          <Input
            id={`${policy.mode}-maxTokens`}
            type="number"
            min={1}
            value={policy.maxOutputTokens}
            onChange={(e) =>
              onChange({ ...policy, maxOutputTokens: Number(e.target.value) })
            }
          />
        </div>
      </div>

      <div className="grid gap-1.5 mt-4">
        <div className="flex items-center justify-between">
          <Label htmlFor={`${policy.mode}-allowed`}>Allowed models</Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={validateAndFormatJson}
            className="h-7 text-xs"
          >
            Format JSON
          </Button>
        </div>
        <div className="text-xs text-muted-foreground mb-1">
          Array of allowed provider/model combinations. Example:
        </div>
        <pre className="text-xs text-muted-foreground bg-muted p-2 rounded-md border border-border mb-2 overflow-x-auto">
          {`[
  {"provider": "openai", "modelId": "gpt-5.2"},
  {"provider": "google", "modelId": "gemini-3-flash"}
]`}
        </pre>
        <Textarea
          id={`${policy.mode}-allowed`}
          value={allowedText}
          onChange={(e) => {
            setAllowedText(e.target.value);
            setJsonError(null);
          }}
          onBlur={validateAndFormatJson}
          className={cn(
            "font-mono text-xs",
            jsonError && "border-destructive focus-visible:ring-destructive",
          )}
          rows={8}
          placeholder='[{"provider": "openai", "modelId": "gpt-5.2"}]'
        />
        {jsonError ? (
          <div className="text-destructive text-xs">{jsonError}</div>
        ) : null}
      </div>

      <div className="flex items-center gap-2 mt-4">
        <Button
          onClick={() => {
            const parsed = validateAndFormatJson();
            if (parsed) {
              const nextPolicy = { ...policy, allowedModels: parsed };
              onChange(nextPolicy);
              onSave(nextPolicy);
            } else {
              onSave(policy);
            }
          }}
          disabled={saving || !!jsonError}
        >
          {saving ? "Saving..." : "Save"}
        </Button>
        {error ? <div className="text-destructive text-sm">{error}</div> : null}
      </div>
    </section>
  );
}

export function PoliciesEditor({
  initialPolicies,
}: {
  initialPolicies: Policy[];
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  // Use query hook to get live data that auto-refreshes
  // Force refetch on mount to ensure we get fresh data from server
  const { data: serverPoliciesRaw = initialPolicies } = useQuery(
    trpc.adminLlm.policies.getAll.queryOptions(undefined, {
      initialData: initialPolicies,
      refetchOnMount: true,
      refetchOnWindowFocus: false,
    }),
  );

  // Normalize null to undefined for extraConfig to match Policy type
  const serverPolicies = serverPoliciesRaw.map((p) => ({
    ...p,
    extraConfig: p.extraConfig ?? undefined,
  }));

  const buildPolicies = React.useCallback(
    (policiesFromServer: Policy[]): Policy[] => {
      const byMode = new Map(
        policiesFromServer.map((p) => [p.mode, p] as const),
      );
      const defaults: Record<Policy["mode"], Omit<Policy, "id">> = {
        chat: {
          mode: "chat",
          provider: "openai",
          modelId: "gpt-5.2",
          temperature: 0.7,
          maxOutputTokens: 8192,
          allowedModels: [
            { provider: "openai", modelId: "gpt-5.2" },
            { provider: "google", modelId: "gemini-3-pro-preview" },
          ],
          enforcedCaps: {
            maxOutputTokensByProvider: { openai: 32768, google: 65535 },
          },
          extraConfig: undefined,
        },
        agent: {
          mode: "agent",
          provider: "openai",
          modelId: "gpt-5.2",
          temperature: 0.7,
          maxOutputTokens: 8192,
          allowedModels: [
            { provider: "openai", modelId: "gpt-5.2" },
            { provider: "openai", modelId: "gpt-5.2-pro" },
            { provider: "google", modelId: "gemini-3-pro-preview" },
          ],
          enforcedCaps: {
            maxOutputTokensByProvider: { openai: 32768, google: 65535 },
          },
          extraConfig: undefined,
        },
        autocomplete: {
          mode: "autocomplete",
          provider: "openrouter",
          modelId: "deepseek/deepseek-v4.1-flash",
          temperature: 0.2,
          maxOutputTokens: 64,
          allowedModels: [
            { provider: "openrouter", modelId: "deepseek/deepseek-v4.1-flash" },
          ],
          enforcedCaps: {
            maxOutputTokensByProvider: {
              openai: 32768,
              google: 65535,
              openrouter: 64,
            },
          },
          extraConfig: undefined,
        },
        image: {
          mode: "image",
          provider: "google",
          modelId: "gemini-3-pro-image-preview",
          temperature: 0.2,
          maxOutputTokens: 2048,
          allowedModels: [
            { provider: "google", modelId: "gemini-3-pro-image-preview" },
            { provider: "google", modelId: "gemini-3-pro-preview" },
          ],
          enforcedCaps: {
            maxOutputTokensByProvider: { openai: 32768, google: 65535 },
          },
          extraConfig: undefined,
        },
      };

      const modes: Policy["mode"][] = [
        "chat",
        "agent",
        "autocomplete",
        "image",
      ];
      return modes.map(
        (mode) => byMode.get(mode) ?? ({ id: 0, ...defaults[mode] } as Policy),
      );
    },
    [],
  );

  const [policies, setPolicies] = React.useState<Policy[]>(() =>
    buildPolicies(serverPolicies),
  );

  // Sync state when server data changes (but preserve local edits until save)
  const prevServerPoliciesRef = React.useRef(serverPolicies);
  React.useEffect(() => {
    // Only sync if server data actually changed (different IDs or content)
    const prevStr = JSON.stringify(prevServerPoliciesRef.current);
    const currStr = JSON.stringify(serverPolicies);
    if (prevStr !== currStr) {
      prevServerPoliciesRef.current = serverPolicies;
      setPolicies(buildPolicies(serverPolicies));
    }
  }, [serverPolicies, buildPolicies]);

  const upsert = useMutation(
    trpc.adminLlm.policies.upsert.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries(
          trpc.adminLlm.policies.getAll.queryFilter(),
        );
      },
    }),
  );

  const savePolicy = async (p: Policy) => {
    await upsert.mutateAsync({
      mode: p.mode,
      provider: p.provider,
      modelId: p.modelId,
      temperature: p.temperature,
      maxOutputTokens: p.maxOutputTokens,
      allowedModels: p.allowedModels,
      enforcedCaps: p.enforcedCaps,
      extraConfig: p.extraConfig ?? null,
    });
  };

  const setOne = (mode: Policy["mode"], next: Policy) => {
    setPolicies((prev) => prev.map((p) => (p.mode === mode ? next : p)));
  };

  return (
    <div className="grid gap-6">
      {policies.map((p) => (
        <ModeCard
          key={p.mode}
          title={
            p.id === 0
              ? `${p.mode.toUpperCase()} (Not Saved - Click Save to create)`
              : p.mode.toUpperCase()
          }
          policy={p}
          onChange={(np) => setOne(p.mode, np)}
          onSave={(np) => savePolicy(np)}
          saving={upsert.isPending}
          error={upsert.isError ? upsert.error.message : null}
        />
      ))}
    </div>
  );
}
