"use client";
import { useMutation } from "@tanstack/react-query";
import { Button } from "~/components/ui/button";
import { useTRPC } from "~/trpc/react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { UserRow } from "./columns";

export function RowActions({ row }: { row: UserRow }) {
  const trpc = useTRPC();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const start = useMutation(trpc.adminUsers.impersonateStart.mutationOptions());
  const stop = useMutation(trpc.adminUsers.impersonateStop.mutationOptions());
  const toggleActive = useMutation(
    trpc.adminUsers.toggleActive.mutationOptions(),
  );

  return (
    <div className="flex gap-2 justify-end">
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await start.mutateAsync({ userId: row.id });
            router.refresh();
          } finally {
            setBusy(false);
          }
        }}
      >
        Impersonate
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await stop.mutateAsync();
            router.refresh();
          } finally {
            setBusy(false);
          }
        }}
      >
        Stop
      </Button>
      <Button
        variant={row.isActive ? "destructive" : "secondary"}
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await toggleActive.mutateAsync({
              userId: row.id,
              active: !row.isActive,
            });
            router.refresh();
          } finally {
            setBusy(false);
          }
        }}
      >
        {row.isActive ? "Deactivate" : "Activate"}
      </Button>
    </div>
  );
}
