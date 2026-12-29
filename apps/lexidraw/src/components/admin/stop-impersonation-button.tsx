"use client";
import { useMutation } from "@tanstack/react-query";
import { useTransition } from "react";
import { Button } from "~/components/ui/button";
import { useTRPC } from "~/trpc/react";
import { useRouter } from "next/navigation";

export default function StopImpersonationButton() {
  const trpc = useTRPC();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const stop = useMutation(trpc.adminUsers.impersonateStop.mutationOptions());

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending || stop.isPending}
      onClick={() => {
        startTransition(async () => {
          try {
            await stop.mutateAsync();
          } finally {
            router.refresh();
          }
        });
      }}
    >
      Stop impersonating
    </Button>
  );
}
