"use client";

import { useDraggable } from "@dnd-kit/react";
import type { ReactNode } from "react";
import { may } from "~/lib/entity-access";
import { cn } from "~/lib/utils";
import type { RouterOutputs } from "~/trpc/shared";

type DragProps = {
  entity: RouterOutputs["entities"]["list"][number];
  children: ReactNode;
};

export function Drag({ entity, children }: DragProps) {
  const { ref, isDragSource } = useDraggable({
    id: entity.id,
    data: { entity },
    disabled: !may(entity.access, "move"),
  });
  // We rely on sensors in `dnd-context` for activation constraints, so
  // dragging should not start on simple clicks.

  return (
    // biome-ignore lint/a11y/useSemanticElements: it holds the card's own link and menu, which a button may not.
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      // What dragging does, rather than a name read from the whole card.
      aria-label={`Move ${entity.title}`}
      className={cn(
        "relative cursor-grab transition-opacity",
        isDragSource && "opacity-50",
      )}
    >
      {children}
    </div>
  );
}
