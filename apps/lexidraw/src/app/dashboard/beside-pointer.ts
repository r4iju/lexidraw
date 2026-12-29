import { Modifier } from "@dnd-kit/abstract";
import type { DragDropManager } from "@dnd-kit/dom";
import { signal } from "@dnd-kit/state";

/** Between the pointer and the ghost, and between the ghost and the screen's edge. */
const GAP = 12;
/** A finger is wider than a pointer's tip, and the hand below it hides more. */
const FINGER_GAP = 28;

type Size = { width: number; height: number };

type Point = { x: number; y: number };

/** The ghost's size; until it has been laid out, its widest and its height. */
const chipSize = signal<Size>({ width: 256, height: 48 });

/** The ghost's ref: the size it is laid out at moves it, pointer still or not. */
export function measureChip(chip: HTMLElement | null) {
  if (chip) {
    chipSize.value = { width: chip.offsetWidth, height: chip.offsetHeight };
  }
}

/**
 * Where a drag ghost of `chip`'s size goes in `screen`: beside the pointer
 * rather than where the dragged card was, so what the pointer is over, and its
 * highlight, stay in sight. Below and right of a mouse, above a finger, and
 * flipped to the other side where the screen runs out.
 */
export function besidePointer({
  chip,
  pointer,
  touch,
  screen,
}: {
  chip: Size;
  pointer: Point;
  touch: boolean;
  screen: Size;
}): Point {
  const right = pointer.x + GAP;
  const x =
    right + chip.width <= screen.width - GAP
      ? right
      : Math.max(GAP, pointer.x - GAP - chip.width);

  const gap = touch ? FINGER_GAP : GAP;
  const below = pointer.y + gap;
  const above = pointer.y - gap - chip.height;
  const y = touch
    ? above >= GAP
      ? above
      : below
    : below + chip.height <= screen.height - GAP
      ? below
      : above;

  return { x, y };
}

/** Holds what the drag overlay shows beside the pointer. */
export class BesidePointer extends Modifier<DragDropManager> {
  // The overlay is laid over the card as it was when the drag began, and moves
  // from there however the page scrolls.
  private start: { event: Event | null; card: Point } | undefined;

  override apply({
    activatorEvent,
    position,
    source,
    transform,
  }: Parameters<Modifier<DragDropManager>["apply"]>[0]): Point {
    const card: unknown = source?.element;
    if (!(card instanceof Element)) return transform;
    if (this.start?.event !== activatorEvent) {
      const { left, top } = card.getBoundingClientRect();
      this.start = { event: activatorEvent, card: { x: left, y: top } };
    }
    const from = this.start?.card;
    if (!from) return transform;

    const at = besidePointer({
      chip: chipSize.value,
      pointer: position.current,
      touch:
        activatorEvent instanceof PointerEvent &&
        activatorEvent.pointerType === "touch",
      screen: { width: window.innerWidth, height: window.innerHeight },
    });
    return { x: at.x - from.x, y: at.y - from.y };
  }
}
