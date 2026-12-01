import type { Vec3 } from "./sdf.js";
import { requireFiniteNumber, requirePositiveFiniteNumber } from "./validation.js";

const OPERATION = "createWallOpeningPlan";
const MAX_DIMENSION = 1_000_000;
const MAX_OPENINGS = 128;
const MAX_SOLIDS = 16_384;

/** A through-opening: X starts at left, Y starts at bottom (zero is the floor). */
export interface WallOpeningRect {
  id: string;
  left: number;
  bottom: number;
  width: number;
  height: number;
}

/** One axis-aligned local volume; consumers use the same volume for mesh and collision. */
export interface WallSolid {
  readonly min: Readonly<Vec3>;
  readonly max: Readonly<Vec3>;
  readonly center: Readonly<Vec3>;
  readonly size: Readonly<Vec3>;
}

export interface WallOpeningPlan {
  readonly id: string;
  readonly volume: WallSolid;
  /** Alignment coordinates, not a promise of exposed solid where openings meet. */
  readonly anchors: Readonly<{
    leftJamb: Readonly<Vec3>;
    rightJamb: Readonly<Vec3>;
    sill: Readonly<Vec3>;
    lintel: Readonly<Vec3>;
  }>;
}

export interface WallOpeningPlanOptions {
  width: number;
  height: number;
  thickness: number;
  openings?: readonly WallOpeningRect[];
}

export interface WallPlan {
  readonly bounds: WallSolid;
  readonly frontZ: number;
  readonly backZ: number;
  readonly openings: readonly WallOpeningPlan[];
  readonly solids: readonly WallSolid[];
}

interface Rectangle {
  left: number;
  bottom: number;
  right: number;
  top: number;
}
interface NamedRectangle extends Rectangle {
  id: string;
}

function dimension(name: string, value: number): void {
  requirePositiveFiniteNumber(OPERATION, name, value);
  if (value > MAX_DIMENSION || value / 2 === 0) {
    throw new RangeError(
      `${OPERATION}: ${name} must be <= ${MAX_DIMENSION} with nonzero half extent`,
    );
  }
}

const vector = (x: number, y: number, z: number): Readonly<Vec3> => Object.freeze({ x, y, z });
const zero = (value: number) => (value === 0 ? 0 : value);
const order = (a: Rectangle, b: Rectangle) =>
  a.bottom - b.bottom || a.left - b.left || a.top - b.top || a.right - b.right;

function volume(rect: Rectangle, thickness: number): WallSolid {
  const width = rect.right - rect.left,
    height = rect.top - rect.bottom;
  const x = rect.left + width / 2,
    y = rect.bottom + height / 2;
  if (
    ![width, height, width * height * thickness].every(
      (value) => Number.isFinite(value) && value > 0,
    ) ||
    width / 2 === 0 ||
    height / 2 === 0 ||
    x - width / 2 >= x + width / 2 ||
    y - height / 2 >= y + height / 2
  ) {
    throw new RangeError(
      `${OPERATION}: derived volume must retain finite positive extents and volume`,
    );
  }
  return Object.freeze({
    min: vector(rect.left, rect.bottom, -thickness / 2),
    max: vector(rect.right, rect.top, thickness / 2),
    center: vector(x, y, 0),
    size: vector(width, height, thickness),
  });
}

/** Subtracts rectangular through-openings from a finite wall. X is centered,
 * Y runs from floor zero to height, and Z is centered through its thickness.
 * All returned records are owned and frozen; touching boundaries are allowed. */
export function createWallOpeningPlan(options: WallOpeningPlanOptions): WallPlan {
  if (!options || typeof options !== "object")
    throw new TypeError(`${OPERATION}: options must be an object`);
  const { width, height, thickness, openings = [] } = options;
  dimension("width", width);
  dimension("height", height);
  dimension("thickness", thickness);
  if (!Array.isArray(openings) || openings.length > MAX_OPENINGS) {
    throw new RangeError(
      `${OPERATION}: openings must be an array of at most ${MAX_OPENINGS} rectangles`,
    );
  }
  const wall = { left: -width / 2, right: width / 2, bottom: 0, top: height };
  const bounds = volume(wall, thickness),
    ids = new Set<string>();
  const holes: NamedRectangle[] = Array.from(openings, (opening, index) => {
    if (
      !opening ||
      typeof opening !== "object" ||
      typeof opening.id !== "string" ||
      opening.id.trim().length === 0 ||
      opening.id.length > 128 ||
      ids.has(opening.id)
    ) {
      throw new TypeError(
        `${OPERATION}: opening ${index} requires a unique nonblank id of at most 128 characters`,
      );
    }
    ids.add(opening.id);
    requireFiniteNumber(OPERATION, `opening ${index} left`, opening.left);
    requireFiniteNumber(OPERATION, `opening ${index} bottom`, opening.bottom);
    dimension(`opening ${index} width`, opening.width);
    dimension(`opening ${index} height`, opening.height);
    const left = zero(opening.left);
    const bottom = zero(opening.bottom);
    const rect = {
      id: opening.id,
      left,
      bottom,
      right: left + opening.width,
      top: bottom + opening.height,
    };
    if (
      rect.left < wall.left ||
      rect.right > wall.right ||
      rect.bottom < 0 ||
      rect.top > height ||
      !Number.isFinite(rect.right) ||
      !Number.isFinite(rect.top) ||
      rect.right <= rect.left ||
      rect.top <= rect.bottom
    ) {
      throw new RangeError(
        `${OPERATION}: opening ${index} must retain positive bounds inside the wall`,
      );
    }
    volume(rect, thickness);
    return rect;
  });
  holes.sort((a, b) => order(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (let i = 0; i < holes.length; i++) {
    for (let j = i + 1; j < holes.length; j++) {
      const a = holes[i],
        b = holes[j];
      if (
        Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
        Math.min(a.top, b.top) > Math.max(a.bottom, b.bottom)
      ) {
        throw new RangeError(`${OPERATION}: opening interiors must not overlap`);
      }
    }
  }

  const cuts = [...new Set([0, height, ...holes.flatMap((hole) => [hole.bottom, hole.top])])].sort(
    (a, b) => a - b,
  );
  const rectangles: Rectangle[] = [];
  let previous = new Map<string, Rectangle>();
  for (let row = 0; row < cuts.length - 1; row++) {
    const bottom = cuts[row],
      top = cuts[row + 1];
    const active = holes
      .filter((hole) => hole.bottom <= bottom && hole.top >= top)
      .sort((a, b) => a.left - b.left || a.right - b.right);
    const next = new Map<string, Rectangle>();
    const span = (left: number, right: number) => {
      if (right <= left) return;
      const key = `${left}:${right}`,
        existing = previous.get(key);
      if (existing && existing.top === bottom) {
        existing.top = top;
        next.set(key, existing);
      } else {
        if (rectangles.length >= MAX_SOLIDS)
          throw new RangeError(`${OPERATION}: solid count exceeds ${MAX_SOLIDS}`);
        const rect = { left, right, bottom, top };
        rectangles.push(rect);
        next.set(key, rect);
      }
    };
    let left = wall.left;
    for (const hole of active) {
      span(left, hole.left);
      left = Math.max(left, hole.right);
    }
    span(left, wall.right);
    previous = next;
  }
  const plannedOpenings = holes.map((hole) => {
    const cut = volume(hole, thickness);
    return Object.freeze({
      id: hole.id,
      volume: cut,
      anchors: Object.freeze({
        leftJamb: vector(hole.left, cut.center.y, 0),
        rightJamb: vector(hole.right, cut.center.y, 0),
        sill: vector(cut.center.x, hole.bottom, 0),
        lintel: vector(cut.center.x, hole.top, 0),
      }),
    });
  });
  return Object.freeze({
    bounds,
    frontZ: thickness / 2,
    backZ: -thickness / 2,
    openings: Object.freeze(plannedOpenings),
    solids: Object.freeze(rectangles.sort(order).map((rect) => volume(rect, thickness))),
  });
}
