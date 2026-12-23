/** Renderer-neutral surface extraction from a signed scalar field in 3D. */

import type { ProceduralMesh } from "./mesh.js";
import type { Vec3 } from "./sdf.js";

/** One block of an unbounded lattice whose node `(i, j, k)` sits at `(i, j, k) * cellSize`. */
export interface IsosurfaceMeshOptions {
  /** Edge length of a cubic cell. */
  cellSize: number;
  /** Lattice index of the block's lowest corner. */
  start: readonly [number, number, number];
  /** Cells in the block along X, Y and Z. */
  cells: readonly [number, number, number];
  /** Negative inside the solid, positive outside. Must be deterministic and finite. */
  distanceAt: (x: number, y: number, z: number) => number;
  /** Authored unit normal. Without it, normals follow the field's gradient. */
  normalAt?: (point: Vec3) => Vec3;
  /** Without it, UVs are the vertex's X and Z. */
  uvAt?: (point: Vec3, normal: Vec3) => readonly [number, number];
}

const OP = "createIsosurfaceMesh";
const MAX_SAMPLES = 4_000_000;
/** How close to a lattice node, in cells, the surface may cross an edge. */
const NODE_MARGIN = 0.01;
const MAX_FLOAT32 = 3.4028234663852886e38;

function fail(message: string): never {
  throw new Error(`${OP}: ${message}`);
}

function finite(name: string, value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_FLOAT32)
    fail(`${name} must be finite and representable in Float32`);
  return value;
}

function triple(name: string, value: readonly number[], minimum: number): void {
  if (!Array.isArray(value) || value.length !== 3) fail(`${name} must have three entries`);
  for (const entry of value)
    if (!Number.isSafeInteger(entry) || entry < minimum)
      fail(`${name} must hold integers${minimum > -Infinity ? ` of at least ${minimum}` : ""}`);
}

/** The eight cell corners as bit patterns, paired along each axis. */
const CELL_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

/**
 * Extracts the zero surface of `distanceAt` with surface nets: one vertex in each
 * crossed cell, at the mean of its edge crossings, and one quad for each crossed
 * lattice edge. Triangles face the positive side.
 *
 * Blocks tile. A block owns the lattice edges that begin inside it and samples one
 * extra layer of cells below its low faces, so neighbouring blocks compute identical
 * shared vertices and never emit the same quad. Its vertices therefore lie in cells
 * `start - 1` to `start + cells - 1`; a surface that carries on past the high side is
 * left open there for the neighbour to continue.
 */
export function createIsosurfaceMesh(options: IsosurfaceMeshOptions): ProceduralMesh {
  if (options === null || typeof options !== "object") fail("options must be an object");
  const { cellSize, start, cells, distanceAt, normalAt, uvAt } = options;
  if (!Number.isFinite(cellSize) || cellSize <= 0)
    fail("cellSize must be a positive finite number");
  triple("start", start, -Infinity);
  triple("cells", cells, 1);
  if (typeof distanceAt !== "function") fail("distanceAt must be a function");
  if (normalAt !== undefined && typeof normalAt !== "function") fail("normalAt must be a function");
  if (uvAt !== undefined && typeof uvAt !== "function") fail("uvAt must be a function");

  // Nodes run from -1 to cells inclusive, relative to start.
  const nx = cells[0] + 2;
  const ny = cells[1] + 2;
  const nz = cells[2] + 2;
  const count = nx * ny * nz;
  if (!Number.isSafeInteger(count) || count > MAX_SAMPLES)
    fail(`sample count exceeds ${MAX_SAMPLES}`);
  // Built from whole lattice indices, so a node shared by two blocks has one coordinate.
  const coordinate = (axis: 0 | 1 | 2, node: number) => (start[axis] + node - 1) * cellSize;
  let farthest = 0;
  for (const axis of [0, 1, 2] as const) {
    if (!Number.isSafeInteger(start[axis] - 1) || !Number.isSafeInteger(start[axis] + cells[axis]))
      fail("block bounds must be safe lattice indices");
    farthest = Math.max(
      farthest,
      Math.abs(finite("block bounds", coordinate(axis, 0))),
      Math.abs(finite("block bounds", coordinate(axis, cells[axis] + 1))),
    );
  }
  // Float32 steps grow with distance. Past this point stored vertices would merge.
  if (2 ** (Math.floor(Math.log2(farthest)) - 23) > (cellSize * NODE_MARGIN) / 8)
    fail("cellSize is too small for Float32 positions this far from the origin");

  const stride = [1, nx, nx * ny] as const;
  const samples = new Float64Array(count);
  for (let k = 0, id = 0; k < nz; k += 1)
    for (let j = 0; j < ny; j += 1)
      for (let i = 0; i < nx; i += 1, id += 1) {
        const value = distanceAt(coordinate(0, i), coordinate(1, j), coordinate(2, k));
        if (!Number.isFinite(value)) fail("distanceAt must return a finite number");
        samples[id] = value;
      }

  const corner = Array.from(
    { length: 8 },
    (_, bits) => (bits & 1) * stride[0] + ((bits >> 1) & 1) * stride[1] + (bits >> 2) * stride[2],
  );
  const vertexOf = new Int32Array(count).fill(-1);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];

  /** The vertex of the cell whose low corner is this node, made on first use. */
  const vertexAt = (i: number, j: number, k: number): number => {
    const id = i + j * stride[1] + k * stride[2];
    if (vertexOf[id] >= 0) return vertexOf[id];
    let x = 0;
    let y = 0;
    let z = 0;
    let crossings = 0;
    for (const [low, high] of CELL_EDGES) {
      const a = samples[id + corner[low]];
      const b = samples[id + corner[high]];
      if (a < 0 === b < 0) continue;
      // A surface exactly on a node would put several cells' vertices on that one point and
      // leave triangles without area, so crossings stay a hundredth of a cell off nodes.
      const t = Math.min(1 - NODE_MARGIN, Math.max(NODE_MARGIN, a / (a - b)));
      x += (low & 1) + ((high & 1) - (low & 1)) * t;
      y += ((low >> 1) & 1) + (((high >> 1) & 1) - ((low >> 1) & 1)) * t;
      z += (low >> 2) + ((high >> 2) - (low >> 2)) * t;
      crossings += 1;
    }
    const point = {
      x: (start[0] + i - 1 + x / crossings) * cellSize,
      y: (start[1] + j - 1 + y / crossings) * cellSize,
      z: (start[2] + k - 1 + z / crossings) * cellSize,
    };
    let normal: Vec3;
    if (normalAt) {
      normal = normalAt({ ...point });
      if (normal === null || typeof normal !== "object") fail("normalAt must return a Vec3");
    } else {
      const h = cellSize * 0.5;
      normal = {
        x: distanceAt(point.x + h, point.y, point.z) - distanceAt(point.x - h, point.y, point.z),
        y: distanceAt(point.x, point.y + h, point.z) - distanceAt(point.x, point.y - h, point.z),
        z: distanceAt(point.x, point.y, point.z + h) - distanceAt(point.x, point.y, point.z - h),
      };
    }
    for (const part of [normal.x, normal.y, normal.z])
      if (!Number.isFinite(part)) fail("normals must be finite");
    // Scaled first, so large but finite parts cannot overflow the length.
    const scale = Math.max(Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z));
    const length = scale && Math.hypot(normal.x / scale, normal.y / scale, normal.z / scale);
    if (length === 0) {
      if (normalAt) fail("normalAt must not return a zero vector");
      // A perfectly balanced field, as between two walls meeting: any unit vector is honest.
      normal = { x: 0, y: 1, z: 0 };
    } else {
      normal = {
        x: normal.x / scale / length,
        y: normal.y / scale / length,
        z: normal.z / scale / length,
      };
    }
    const uv = uvAt ? uvAt({ ...point }, { ...normal }) : [point.x, point.z];
    if (!Array.isArray(uv) || uv.length !== 2) fail("uvAt must return two numbers");
    const vertex = positions.length / 3;
    positions.push(
      finite("position", point.x),
      finite("position", point.y),
      finite("position", point.z),
    );
    normals.push(normal.x, normal.y, normal.z);
    uvs.push(finite("uv", uv[0]), finite("uv", uv[1]));
    vertexOf[id] = vertex;
    return vertex;
  };

  const indices: number[] = [];
  for (let k = 1; k < nz - 1; k += 1)
    for (let j = 1; j < ny - 1; j += 1)
      for (let i = 1; i < nx - 1; i += 1) {
        const id = i + j * stride[1] + k * stride[2];
        const inside = samples[id] < 0;
        for (let axis = 0; axis < 3; axis += 1) {
          if (inside === samples[id + stride[axis]] < 0) continue;
          // The four cells around the edge, counter-clockwise seen from its far end.
          const ring =
            axis === 0
              ? [
                  vertexAt(i, j - 1, k - 1),
                  vertexAt(i, j, k - 1),
                  vertexAt(i, j, k),
                  vertexAt(i, j - 1, k),
                ]
              : axis === 1
                ? [
                    vertexAt(i - 1, j, k - 1),
                    vertexAt(i - 1, j, k),
                    vertexAt(i, j, k),
                    vertexAt(i, j, k - 1),
                  ]
                : [
                    vertexAt(i - 1, j - 1, k),
                    vertexAt(i, j - 1, k),
                    vertexAt(i, j, k),
                    vertexAt(i - 1, j, k),
                  ];
          const [a, b, c, d] = inside ? ring : [ring[0], ring[3], ring[2], ring[1]];
          // Split along the shorter diagonal, which keeps thin features rounder.
          const gap = (p: number, q: number) =>
            Math.hypot(
              positions[p * 3] - positions[q * 3],
              positions[p * 3 + 1] - positions[q * 3 + 1],
              positions[p * 3 + 2] - positions[q * 3 + 2],
            );
          if (gap(a, c) <= gap(b, d)) indices.push(a, b, c, a, c, d);
          else indices.push(b, c, d, b, d, a);
        }
      }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: positions.length / 3 <= 65_536 ? new Uint16Array(indices) : new Uint32Array(indices),
  };
}
