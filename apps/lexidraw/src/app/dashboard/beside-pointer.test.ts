/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { besidePointer } from "./beside-pointer";

const SCREEN = { width: 1280, height: 900 };
const CHIP = { width: 200, height: 40 };

/** Where the chip's top-left lands, in the viewport. */
const chipAt = ({
  pointer,
  touch = false,
  screen = SCREEN,
}: {
  pointer: { x: number; y: number };
  touch?: boolean;
  screen?: { width: number; height: number };
}) => besidePointer({ chip: CHIP, pointer, touch, screen });

describe("the drag ghost follows the pointer without covering what is under it", () => {
  test("a mouse holds it just below and right of the pointer", () => {
    const at = chipAt({ pointer: { x: 300, y: 24 } });
    expect(at.x).toBeGreaterThan(300);
    expect(at.x).toBeLessThan(300 + 24);
    expect(at.y).toBeGreaterThan(24);
    expect(at.y).toBeLessThan(24 + 24);
  });

  test("a finger holds it above the finger, where the hand doesn't hide it", () => {
    const at = chipAt({ pointer: { x: 150, y: 500 }, touch: true });
    expect(at.y + CHIP.height).toBeLessThan(500);
    expect(at.x).toBeGreaterThan(150);
  });

  test("near the right edge it goes to the pointer's left, still clear of it", () => {
    const at = chipAt({
      pointer: { x: 300, y: 220 },
      screen: { width: 375, height: 812 },
    });
    expect(at.x + CHIP.width).toBeLessThan(300);
    expect(at.x).toBeGreaterThanOrEqual(0);
  });

  test("a finger at the top of the screen holds it below instead, on screen", () => {
    const at = chipAt({ pointer: { x: 100, y: 24 }, touch: true });
    expect(at.y).toBeGreaterThan(24);
  });
});
