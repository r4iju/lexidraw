"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { configurator } from "@dnd-kit/abstract";
import {
  Accessibility,
  type DragDropManagerInput,
  type DropAnimationFunction,
  PointerActivationConstraints,
  PointerSensor,
} from "@dnd-kit/dom";
import {
  DragDropProvider,
  type DragEndEvent,
  DragOverlay,
} from "@dnd-kit/react";
import { useTRPC } from "~/trpc/react";
import type { RouterOutputs } from "~/trpc/shared";
import { mayDrop } from "~/lib/entity-access";
import { BesidePointer, measureChip } from "./beside-pointer";
import { type DropFolder, draggedEntity } from "./drop";
import { revalidateDashboard } from "./server-actions";
import { EntityThumbnail } from "./thumbnail-client";

type Entity = RouterOutputs["entities"]["list"][number];

type Props = {
  children: React.ReactNode;
  sortBy: "updatedAt" | "createdAt" | "title";
  sortOrder: "asc" | "desc";
};

/**
 * Cancels a drag when the window changes size or is hidden: the folders may
 * have moved from under the pointer.
 */
class WindowPointerSensor extends PointerSensor {
  static override configure = configurator(WindowPointerSensor);

  protected override handlePointerDown(
    ...press: Parameters<PointerSensor["handlePointerDown"]>
  ) {
    super.handlePointerDown(...press);
    if (!this.controller) return;
    window.addEventListener("resize", this.handleCancel);
    window.addEventListener("visibilitychange", this.handleCancel);
  }

  protected override cleanup() {
    window.removeEventListener("resize", this.handleCancel);
    window.removeEventListener("visibilitychange", this.handleCancel);
    super.cleanup();
  }
}

// Small movement for a mouse; a short long-press for touch, which scrolls.
const sensors = [
  WindowPointerSensor.configure({
    activationConstraints: ({ pointerType }) =>
      pointerType === "touch"
        ? [new PointerActivationConstraints.Delay({ value: 150, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 8 })],
    // A card is dragged by its link too, which is most of it.
    preventActivation: () => false,
  }),
];

const modifiers = [BesidePointer];

// dnd-kit would tell a screen reader how to drag with the keyboard, which
// nothing here can.
const plugins: DragDropManagerInput["plugins"] = (defaults) =>
  defaults.map((plugin) =>
    plugin === Accessibility
      ? Accessibility.configure({ screenReaderInstructions: { draggable: "" } })
      : plugin,
  );

/**
 * Sends a copy of the ghost back to its card. dnd-kit starts no new drag until
 * its own animation of the ghost has ended.
 */
const flyBack: DropAnimationFunction = ({ element, feedbackElement }) => {
  const chip = feedbackElement.firstElementChild;
  if (!chip || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const from = chip.getBoundingClientRect();
  const to = element.getBoundingClientRect();
  if (!to.width) return;
  const copy = chip.cloneNode(true) as HTMLElement;
  copy.classList.add("pointer-events-none", "fixed", "z-50");
  copy.style.left = `${from.left}px`;
  copy.style.top = `${from.top}px`;
  copy.ariaHidden = "true";
  document.body.append(copy);
  const flight = copy.animate(
    { translate: ["0 0", `${to.left - from.left}px ${to.top - from.top}px`] },
    { duration: 250, easing: "ease" },
  );
  flight.onfinish = flight.oncancel = () => copy.remove();
};

export function DraggingContext({ children, sortBy, sortOrder }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const dropped = useRef<Entity | null>(null);

  const { mutationKey, mutationFn } = trpc.entities.update.mutationOptions();
  const { mutate: updateEntity } = useMutation({
    mutationKey,
    mutationFn,
    onMutate: async (vars) => {
      const moving = dropped.current;
      const element = document.getElementById(`entity-${vars.id}`);
      if (!element) return;
      element.classList.add("hidden");

      const { id, parentId: newParentId, prevParentId: oldParentId } = vars;

      // 1) Create React Query keys for both the old and new parent
      const oldParentKey = {
        parentId: oldParentId ?? undefined,
        sortBy,
        sortOrder,
      } as const;
      const newParentKey = {
        parentId: newParentId ?? undefined,
        sortBy,
        sortOrder,
      } as const;

      await queryClient.cancelQueries(
        trpc.entities.list.queryFilter(oldParentKey),
      );
      await queryClient.cancelQueries(
        trpc.entities.list.queryFilter(newParentKey),
      );

      const oldParentData =
        queryClient.getQueryData(trpc.entities.list.queryKey(oldParentKey)) ??
        [];
      const newParentData =
        queryClient.getQueryData(trpc.entities.list.queryKey(newParentKey)) ??
        [];

      queryClient.setQueryData(
        trpc.entities.list.queryKey(oldParentKey),
        (current) => (current ? current.filter((e) => e.id !== id) : []),
      );

      const moved = oldParentData.find((e) => e.id === id) ?? moving;
      queryClient.setQueryData(
        trpc.entities.list.queryKey(newParentKey),
        (current) => {
          if (!current) return [];
          if (!moved) return current;
          return [...current, { ...moved, parentId: newParentId ?? null }];
        },
      );

      return {
        oldParentKey,
        newParentKey,
        oldParentData,
        newParentData,
      };
    },
    onError: (_error, vars, context) => {
      if (!context) return;
      const element = document.getElementById(`entity-${vars.id}`);
      if (!element) return;
      element.classList.remove("hidden");

      queryClient.setQueryData(
        trpc.entities.list.queryKey(context.oldParentKey),
        context.oldParentData,
      );
      queryClient.setQueryData(
        trpc.entities.list.queryKey(context.newParentKey),
        context.newParentData,
      );
    },
    onSuccess: async (_res, _vars, context) => {
      if (!context) return;
      await queryClient.invalidateQueries(
        trpc.entities.list.queryFilter(context.oldParentKey),
      );
      await queryClient.invalidateQueries(
        trpc.entities.list.queryFilter(context.newParentKey),
      );

      await revalidateDashboard();
    },
  });

  const handleDragEnd = ({ canceled, operation }: DragEndEvent) => {
    if (canceled) return;
    const { source, target } = operation;
    const entity = draggedEntity(source?.data);
    const folder = (target?.data as { folder?: DropFolder } | undefined)
      ?.folder;

    if (entity && folder !== undefined && mayDrop(entity, folder)) {
      dropped.current = entity;
      updateEntity({
        id: entity.id,
        parentId: folder?.id ?? null,
        prevParentId: entity.parentId,
      });
    }
  };

  return (
    <DragDropProvider
      sensors={sensors}
      plugins={plugins}
      modifiers={modifiers}
      onDragEnd={handleDragEnd}
    >
      {children}

      {/* Overlay is rendered at the root level so it’s not constrained by layout */}
      <DragOverlay dropAnimation={flyBack}>
        {({ data }) => {
          const entity = draggedEntity(data);
          return entity ? <DragChip entity={entity} /> : null;
        }}
      </DragOverlay>
    </DragDropProvider>
  );
}

/**
 * What is being dragged, as small as it can say so: its picture and name,
 * whether it is a list row or a grid card, so the target stays in sight.
 */
function DragChip({ entity }: { entity: Entity }) {
  return (
    <div
      ref={measureChip}
      className="flex h-12 w-max max-w-64 cursor-grabbing items-center gap-2.5 rounded-lg border border-border bg-popover py-1 pr-3.5 pl-1 text-popover-foreground shadow-lg"
    >
      <EntityThumbnail entity={entity} variant="row" eager />
      <span className="truncate text-row font-medium select-none">
        {entity.title}
      </span>
    </div>
  );
}
