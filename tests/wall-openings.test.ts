import { describe, expect, it } from "vitest";
import { createWallOpeningPlan as rootPlan } from "../src/index.ts";
import {
  createWallOpeningPlan,
  type WallOpeningRect,
  type WallPlan,
  type WallSolid,
} from "../src/mesh.ts";

const options = { width: 8, height: 6, thickness: 0.5 };
const door: WallOpeningRect = { id: "door", left: -1, bottom: 0, width: 2, height: 3 };
const windowOpening: WallOpeningRect = { id: "window", left: 1.5, bottom: 3, width: 2, height: 2 };
const capacity = (solid: WallSolid) => solid.size.x * solid.size.y * solid.size.z;
const overlaps = (a: WallSolid, b: WallSolid) =>
  Math.min(a.max.x, b.max.x) > Math.max(a.min.x, b.min.x) &&
  Math.min(a.max.y, b.max.y) > Math.max(a.min.y, b.min.y) &&
  Math.min(a.max.z, b.max.z) > Math.max(a.min.z, b.min.z);

function verify(plan: WallPlan) {
  const holes = plan.openings.map((opening) => opening.volume);
  for (const [index, solid] of plan.solids.entries()) {
    expect(solid.min.x).toBeGreaterThanOrEqual(plan.bounds.min.x);
    expect(solid.max.x).toBeLessThanOrEqual(plan.bounds.max.x);
    expect(solid.min.y).toBeGreaterThanOrEqual(0);
    expect(solid.max.y).toBeLessThanOrEqual(plan.bounds.max.y);
    expect(solid.min.z).toBe(plan.backZ);
    expect(solid.max.z).toBe(plan.frontZ);
    expect(capacity(solid)).toBeGreaterThan(0);
    for (const hole of holes) expect(overlaps(solid, hole)).toBe(false);
    for (const other of plan.solids.slice(index + 1)) expect(overlaps(solid, other)).toBe(false);
  }
  expect(plan.solids.reduce((sum, solid) => sum + capacity(solid), 0)).toBeCloseTo(
    capacity(plan.bounds) - holes.reduce((sum, hole) => sum + capacity(hole), 0),
    9,
  );
  // Independent interior-cell witnesses prove both absence inside every cut
  // and exactly one solid everywhere else, rather than only comparing totals.
  const xs = [
    ...new Set([plan.bounds.min.x, plan.bounds.max.x, ...holes.flatMap((h) => [h.min.x, h.max.x])]),
  ].sort((a, b) => a - b);
  const ys = [...new Set([0, plan.bounds.max.y, ...holes.flatMap((h) => [h.min.y, h.max.y])])].sort(
    (a, b) => a - b,
  );
  const contains = (solid: WallSolid, x: number, y: number) =>
    x > solid.min.x && x < solid.max.x && y > solid.min.y && y < solid.max.y;
  for (let i = 0; i < xs.length - 1; i++)
    for (let j = 0; j < ys.length - 1; j++) {
      const x = (xs[i] + xs[i + 1]) / 2,
        y = (ys[j] + ys[j + 1]) / 2;
      expect(plan.solids.filter((s) => contains(s, x, y))).toHaveLength(
        holes.some((h) => contains(h, x, y)) ? 0 : 1,
      );
    }
}

describe("createWallOpeningPlan", () => {
  it("exports one renderer-neutral planner from root and mesh and keeps the local frame explicit", () => {
    expect(rootPlan).toBe(createWallOpeningPlan);
    const plan = rootPlan(options);
    expect(plan.solids).toEqual([plan.bounds]);
    expect(plan.bounds).toEqual({
      min: { x: -4, y: 0, z: -0.25 },
      max: { x: 4, y: 6, z: 0.25 },
      center: { x: 0, y: 3, z: 0 },
      size: { x: 8, y: 6, z: 0.5 },
    });
    verify(plan);
  });

  it("cuts floor doors and interior windows through the same full-depth solid plan", () => {
    const plan = createWallOpeningPlan({ ...options, openings: [door, windowOpening] });
    verify(plan);
    const opening = plan.openings[0];
    expect(opening.id).toBe("door");
    expect(opening.volume.min).toEqual({ x: -1, y: 0, z: -0.25 });
    expect(opening.volume.max).toEqual({ x: 1, y: 3, z: 0.25 });
    expect(opening.anchors).toEqual({
      leftJamb: { x: -1, y: 1.5, z: 0 },
      rightJamb: { x: 1, y: 1.5, z: 0 },
      sill: { x: 0, y: 0, z: 0 },
      lintel: { x: 0, y: 3, z: 0 },
    });
    expect(createWallOpeningPlan({ ...options, openings: [door] }).solids).toHaveLength(3);
    expect(createWallOpeningPlan({ ...options, openings: [windowOpening] }).solids).toHaveLength(4);
  });

  it("accepts wall-boundary, shared-edge and shared-corner adjacency without zero-sized solids", () => {
    const plan = createWallOpeningPlan({
      ...options,
      openings: [
        { id: "left", left: -4, bottom: 0, width: 2, height: 2 },
        { id: "middle", left: -2, bottom: 0, width: 2, height: 2 },
        { id: "upper", left: 0, bottom: 2, width: 4, height: 4 },
      ],
    });
    verify(plan);
    expect(plan.solids).toHaveLength(2);
    expect(
      createWallOpeningPlan({
        ...options,
        openings: [{ id: "full", left: -4, bottom: 0, width: 8, height: 6 }],
      }).solids,
    ).toEqual([]);
    expect(
      createWallOpeningPlan({ ...options, openings: [{ ...door, bottom: -0 }] }).openings[0].volume
        .min.y,
    ).toBe(0);
  });

  it("is input-order independent, owns its snapshots and deeply freezes the output", () => {
    const input = [{ ...windowOpening }, { ...door }];
    const before = JSON.stringify(input),
      plan = createWallOpeningPlan({ ...options, openings: input });
    expect(JSON.stringify(input)).toBe(before);
    expect(createWallOpeningPlan({ ...options, openings: [...input].reverse() })).toEqual(plan);
    input[0].left = -100;
    input[1].id = "changed";
    expect(plan.openings.map((opening) => opening.id)).toEqual(["door", "window"]);
    const frozen = (value: unknown): void => {
      if (value && typeof value === "object") {
        expect(Object.isFrozen(value)).toBe(true);
        for (const child of Object.values(value)) frozen(child);
      }
    };
    frozen(plan);
  });

  it("preserves disjoint volume across staggered rectangular layouts and the opening-count boundary", () => {
    for (let count = 1; count <= 24; count++) {
      const openings = Array.from({ length: count }, (_, i) => ({
        id: `opening-${i}`,
        left: -7.5 + (i % 6) * 2.5,
        bottom: Math.floor(i / 6) * 2,
        width: 1,
        height: 1.25,
      }));
      verify(createWallOpeningPlan({ width: 16, height: 8, thickness: 0.3, openings }));
    }
    const openings = Array.from({ length: 128 }, (_, i) => ({
      id: `opening-${i}`,
      left: -128 + i * 2,
      bottom: 1,
      width: 1,
      height: 1,
    }));
    verify(createWallOpeningPlan({ width: 256, height: 3, thickness: 0.5, openings }));
    expect(() => createWallOpeningPlan({ ...options, openings: [...openings, door] })).toThrow(
      /at most 128/,
    );
  });

  it("rejects positive-area overlap even when its representable width is tiny", () => {
    expect(() =>
      createWallOpeningPlan({
        ...options,
        openings: [door, { ...windowOpening, left: 1 - 1e-12, bottom: 1 }],
      }),
    ).toThrow(/overlap/);
    expect(() =>
      createWallOpeningPlan({ ...options, openings: [door, { ...door, id: "second" }] }),
    ).toThrow(/overlap/);
  });

  it("rejects malformed, excessive, out-of-bounds and numerically collapsed input", () => {
    for (const value of [0, -1, NaN, Infinity, 1_000_001, Number.MIN_VALUE]) {
      for (const key of ["width", "height", "thickness"] as const)
        expect(() => createWallOpeningPlan({ ...options, [key]: value })).toThrow();
    }
    for (const opening of [
      { ...door, left: -5 },
      { ...door, left: 3 },
      { ...door, bottom: -0.1 },
      { ...door, bottom: 5 },
      { ...door, left: NaN },
      { ...door, width: 0 },
      { ...door, height: Infinity },
      { ...door, id: " " },
      { ...door, id: "x".repeat(129) },
    ])
      expect(() => createWallOpeningPlan({ ...options, openings: [opening] })).toThrow();
    expect(() =>
      createWallOpeningPlan({ ...options, openings: [door, { ...windowOpening, id: door.id }] }),
    ).toThrow(/unique/);
    expect(() =>
      createWallOpeningPlan({
        width: 1e6,
        height: 1e6,
        thickness: 1,
        openings: [{ id: "collapsed", left: 499999, bottom: 0, width: Number.EPSILON, height: 1 }],
      }),
    ).toThrow(/positive bounds/);
    expect(() => createWallOpeningPlan({ width: 1e-200, height: 1e-200, thickness: 1 })).toThrow(
      /volume/,
    );
    expect(() =>
      createWallOpeningPlan({ ...options, openings: null as unknown as WallOpeningRect[] }),
    ).toThrow();
    expect(() =>
      createWallOpeningPlan({ ...options, openings: [null] as unknown as WallOpeningRect[] }),
    ).toThrow();
    expect(() => createWallOpeningPlan({ ...options, openings: Array(1) })).toThrow(/opening 0/);
    expect(() => createWallOpeningPlan({ ...options, openings: [door, ...Array(2)] })).toThrow(
      /opening 1/,
    );
  });
});
