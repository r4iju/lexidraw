"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTRPC } from "~/trpc/react";
import { useCallback } from "react";
import { autoSaveEnabled } from "~/lib/auto-save";

export function useAutoSave(options?: { enabled?: boolean }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const queryEnabled = options?.enabled ?? true;
  const { data, isLoading } = useQuery(
    trpc.config.getAutoSaveConfig.queryOptions(undefined, {
      enabled: queryEnabled,
    }),
  );
  const { mutate: updateAutoSaveConfig } = useMutation(
    trpc.config.updateAutoSaveConfig.mutationOptions({
      // Optimistic update to prevent UI flicker
      onMutate: async (vars) => {
        await queryClient.cancelQueries(
          trpc.config.getAutoSaveConfig.queryFilter(),
        );
        const previous = queryClient.getQueryData(
          trpc.config.getAutoSaveConfig.queryKey(),
        );
        queryClient.setQueryData(trpc.config.getAutoSaveConfig.queryKey(), {
          enabled: vars.enabled,
        });
        return { previous } as { previous?: { enabled: boolean } };
      },
      onError: (_err, _vars, ctx) => {
        if (ctx?.previous) {
          queryClient.setQueryData(
            trpc.config.getAutoSaveConfig.queryKey(),
            ctx.previous,
          );
        }
      },
      onSettled: () => {
        queryClient.invalidateQueries(
          trpc.config.getAutoSaveConfig.queryFilter(),
        );
      },
    }),
  );

  const setEnabled = useCallback(
    (newEnabled: boolean) => {
      if (!queryEnabled) return;
      updateAutoSaveConfig({ enabled: newEnabled });
    },
    [updateAutoSaveConfig, queryEnabled],
  );

  return {
    // Unknown until it loads, and a save the user turned off is not undone.
    enabled: isLoading ? false : autoSaveEnabled(data),
    setEnabled,
    isLoading,
  };
}
