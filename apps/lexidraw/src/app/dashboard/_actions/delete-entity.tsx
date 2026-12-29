"use client";

import { useQuery, useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { Button } from "~/components/ui/button";
import { entityHref } from "~/lib/entity-types";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { useTRPC } from "~/trpc/react";
import type { RouterOutputs } from "~/trpc/shared";
import { revalidateDashboard } from "../server-actions";
import { toast } from "sonner";

type Props = {
  entity:
    | RouterOutputs["entities"]["list"][number]
    | { id: string; entityType: string; title: string };
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
};

export default function DeleteEntity({ entity, isOpen, onOpenChange }: Props) {
  const trpc = useTRPC();
  const router = useRouter();
  const { mutate: remove, isPending } = useMutation(
    trpc.entities.delete.mutationOptions(),
  );
  const { data: metadata } = useQuery(
    trpc.entities.getMetadata.queryOptions({
      id: entity.id,
    }),
  );

  const handleDelete = () => {
    remove(
      { id: entity.id },
      {
        onSuccess: async () => {
          await revalidateDashboard();
          const afterDeleteHref = metadata?.parentId
            ? entityHref("directory", metadata.parentId)
            : "/dashboard";
          router.replace(afterDeleteHref);
          toast.success(`Deleted “${entity.title}”.`);
          onOpenChange(false);
        },
        onError: (error) => {
          toast.error(`Couldn’t delete “${entity.title}”. Try again.`, {
            description: error.message,
          });
        },
      },
    );
  };

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle className="leading-snug">
            Delete “{entity.title}”?
          </DialogTitle>
          <DialogDescription>
            It’s removed for everyone it’s shared with. You can restore it from
            the Trash.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button
            variant="destructive-confirm"
            type="button"
            onClick={handleDelete}
            disabled={isPending}
          >
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
