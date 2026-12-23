import { describe, expect, it } from "vitest";
import { createIsosurfaceMesh as rootMesh } from "../src/index.ts";
import type { ProceduralMesh } from "../src/mesh.ts";
import { createIsosurfaceMesh } from "../src/mesh.ts";
import { opSubtraction, sdSphere } from "../src/sdf.ts";

const ball = (radius: number) => (x: number, y: number, z: number) =>
  sdSphere({ x, y, z }, { x: 0, y: 0, z: 0 }, radius);
const vertex = (mesh: ProceduralMesh, id: number) => mesh.positions.subarray(id * 3, id * 3 + 3);

/** Signed volume by the divergence theorem; positive when triangles face outward. */
function volume(mesh: ProceduralMesh): number {
  let sum = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => vertex(mesh, mesh.indices[i + k]));
    sum +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return sum / 6;
}

/** Directed edges by position, so blocks that only share coordinates can be joined. */
function openEdges(meshes: readonly ProceduralMesh[]): number {
  const edges = new Map<string, number>();
  for (const mesh of meshes)
    for (let i = 0; i < mesh.indices.length; i += 3)
      for (let k = 0; k < 3; k += 1) {
        const from = vertex(mesh, mesh.indices[i + k]).join();
        const to = vertex(mesh, mesh.indices[i + ((k + 1) % 3)]).join();
        edges.set(`${from}>${to}`, (edges.get(`${from}>${to}`) ?? 0) + 1);
      }
  let open = 0;
  for (const [edge, uses] of edges) {
    const [from, to] = edge.split(">");
    if (uses !== 1 || edges.get(`${to}>${from}`) !== 1) open += 1;
  }
  return open;
}

describe("createIsosurfaceMesh", () => {
  it("is exported from the root and the mesh subpath", () => {
    expect(rootMesh).toBe(createIsosurfaceMesh);
  });

  it("closes a sphere, faces it outward and keeps its size", () => {
    const mesh = createIsosurfaceMesh({
      cellSize: 0.25,
      start: [-10, -10, -10],
      cells: [20, 20, 20],
      distanceAt: ball(2),
    });
    expect(openEdges([mesh])).toBe(0);
    const exact = (4 / 3) * Math.PI * 8;
    expect(volume(mesh)).toBeGreaterThan(exact * 0.97);
    expect(volume(mesh)).toBeLessThan(exact * 1.01);
    for (let id = 0; id < mesh.positions.length / 3; id += 1) {
      const p = vertex(mesh, id);
      const n = mesh.normals.subarray(id * 3, id * 3 + 3);
      const radius = Math.hypot(...p);
      expect(Math.abs(radius - 2)).toBeLessThan(0.03);
      expect((p[0] * n[0] + p[1] * n[1] + p[2] * n[2]) / radius).toBeGreaterThan(0.999);
    }
  });

  it("joins neighbouring blocks without a gap or a doubled face", () => {
    const blocks = [-10, 0].flatMap((x) =>
      [-10, 0].flatMap((y) =>
        [-10, 0].map((z) =>
          createIsosurfaceMesh({
            cellSize: 0.3,
            start: [x, y, z],
            cells: [10, 10, 10],
            distanceAt: ball(2.1),
          }),
        ),
      ),
    );
    expect(blocks.every((block) => block.indices.length > 0)).toBe(true);
    expect(openEdges(blocks)).toBe(0);
  });

  it("bores a tunnel through solid ground", () => {
    // A block of rock with a round bore along X; both mouths are open.
    const mesh = createIsosurfaceMesh({
      cellSize: 0.25,
      start: [-14, -14, -14],
      cells: [28, 28, 28],
      distanceAt: (x, y, z) =>
        opSubtraction(Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) - 3, Math.hypot(y, z) - 1),
    });
    expect(openEdges([mesh])).toBe(0);
    const vertices = mesh.positions.length / 3;
    const triangles = mesh.indices.length / 3;
    // V - E + F is 2 for a ball and 0 once there is one hole through it.
    expect(vertices - triangles / 2).toBe(0);
    expect(volume(mesh)).toBeCloseTo(216 - Math.PI * 6, -1);
  });

  it("leaves no triangle without area when the surface runs through lattice nodes", () => {
    // The box faces and four lines of the bore lie exactly on nodes here.
    const mesh = createIsosurfaceMesh({
      cellSize: 0.25,
      start: [-14, -14, -14],
      cells: [28, 28, 28],
      distanceAt: (x, y, z) =>
        opSubtraction(Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) - 3, Math.hypot(y, z) - 1),
    });
    let smallest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => vertex(mesh, mesh.indices[i + k]));
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const area = Math.hypot(
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      );
      smallest = Math.min(smallest, area);
    }
    expect(smallest).toBeGreaterThan(1e-7);
  });

  it("keeps vertices apart far from the origin and refuses to go where it cannot", () => {
    // One node of empty space inside solid rock: the tightest surface there is.
    const pocket = (at: number) => () =>
      createIsosurfaceMesh({
        cellSize: 1,
        start: [at - 2, at - 2, at - 2],
        cells: [4, 4, 4],
        distanceAt: (x, y, z) => -((x - at) ** 2 + (y - at) ** 2 + (z - at) ** 2),
      });
    const mesh = pocket(16_000)();
    const places = new Set<string>();
    for (let id = 0; id < mesh.positions.length / 3; id += 1) places.add(vertex(mesh, id).join());
    expect(places.size).toBe(8);
    expect(openEdges([mesh])).toBe(0);
    expect(pocket(16_384)).toThrow("too small for Float32");
  });

  it("refuses cells finer than the smallest Float32 step", () => {
    const tiny = () =>
      createIsosurfaceMesh({
        cellSize: 1e-45,
        start: [0, 0, 0],
        cells: [2, 2, 2],
        distanceAt: (_x, y) => y - 5e-46,
      });
    expect(tiny).toThrow("too small for Float32");
  });

  it("places the surface correctly when edge samples differ by more than a double holds", () => {
    const mesh = createIsosurfaceMesh({
      cellSize: 1,
      start: [0, 0, 0],
      cells: [2, 2, 2],
      distanceAt: (_x, y) => 1e308 * Math.tanh(4 * (y - 0.5)),
      normalAt: () => ({ x: 0, y: 1, z: 0 }),
    });
    expect(mesh.positions.length).toBeGreaterThan(0);
    for (let id = 0; id < mesh.positions.length / 3; id += 1)
      expect(mesh.positions[id * 3 + 1]).toBeCloseTo(0.5, 6);
  });

  it("takes normals from samples whose difference overflows", () => {
    // Gentle on the nodes, enormous between them, where only the normals look.
    const mesh = createIsosurfaceMesh({
      cellSize: 1,
      start: [0, 0, 0],
      cells: [2, 2, 2],
      distanceAt: (_x, y) => (Number.isInteger(y) ? y - 0.25 : Math.sign(y - 0.25) * 1.7e308),
    });
    expect(mesh.normals.length).toBeGreaterThan(0);
    for (let id = 0; id < mesh.positions.length / 3; id += 1)
      expect([...mesh.normals.subarray(id * 3, id * 3 + 3)]).toEqual([0, 1, 0]);
  });

  it("splits a twisted quad so neither triangle faces the solid", () => {
    // The shorter diagonal of this one quad leaves a triangle facing the negative side.
    const mesh = createIsosurfaceMesh({
      cellSize: 1,
      start: [0, 0, 0],
      cells: [1, 1, 1],
      distanceAt: (x, y, z) => x - 0.5 + y * y * z + 8 * y * z * z - 8 * y * y,
    });
    expect(mesh.indices.length).toBe(6);
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const ids = [0, 1, 2].map((k) => mesh.indices[i + k]);
      const [a, b, c] = ids.map((id) => vertex(mesh, id));
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const face = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      ];
      // The field's own gradient in the middle of the triangle.
      const [, y, z] = [0, 1, 2].map((axis) => (a[axis] + b[axis] + c[axis]) / 3);
      const gradient = [1, 2 * y * z + 8 * z * z - 16 * y, y * y + 16 * y * z];
      expect(face[0] * gradient[0] + face[1] * gradient[1] + face[2] * gradient[2]).toBeGreaterThan(
        0,
      );
    }
  });

  it("stays closed where two sheets touch diagonally, with four triangles on one edge", () => {
    // Two pockets on opposite corners of a lattice face: the known non-manifold case.
    const mesh = createIsosurfaceMesh({
      cellSize: 1,
      start: [-2, -2, -2],
      cells: [5, 5, 5],
      distanceAt: (x, y, z) =>
        Math.min(Math.hypot(x, y, z), Math.hypot(x - 1, y - 1, z)) - 0.6,
    });
    const uses = new Map<string, number>();
    for (let i = 0; i < mesh.indices.length; i += 3)
      for (let k = 0; k < 3; k += 1) {
        const ends = [mesh.indices[i + k], mesh.indices[i + ((k + 1) % 3)]];
        const edge = ends.sort((p, q) => p - q).join();
        uses.set(edge, (uses.get(edge) ?? 0) + 1);
      }
    const counts = [...uses.values()];
    expect(counts.filter((count) => count % 2 !== 0)).toEqual([]);
    expect(counts.filter((count) => count === 4)).toHaveLength(1);
    expect(Math.max(...counts)).toBe(4);
  });

  it("depends on the field exactly as far out as documented", () => {
    // Block [0, 4) hears from -1.5 to 4.5 cells: nodes -1 to 4, and half a cell for normals.
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    createIsosurfaceMesh({
      cellSize: 1,
      start: [0, 0, 0],
      cells: [4, 4, 4],
      distanceAt: (x, y, z) => {
        low = Math.min(low, x);
        high = Math.max(high, x);
        // Tangled enough to cross the outermost cells at every slant.
        return Math.sin(2.6 * x) + Math.sin(2.3 * y + 1) + Math.sin(2.1 * z + 2);
      },
    });
    expect(low).toBeLessThan(-1);
    expect(low).toBeGreaterThanOrEqual(-1.5);
    expect(high).toBeGreaterThan(4);
    expect(high).toBeLessThanOrEqual(4.5);
  });

  it("puts vertices in the cells from start - 1 to start + cells - 1", () => {
    const mesh = createIsosurfaceMesh({
      cellSize: 1,
      start: [0, 0, 0],
      cells: [4, 4, 4],
      distanceAt: (_x, y) => y - 0.3,
    });
    const xs = [...mesh.positions].filter((_, i) => i % 3 === 0);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([-0.5, 3.5]);
  });

  it("normalizes very large authored normals", () => {
    const mesh = createIsosurfaceMesh({
      cellSize: 1,
      start: [-2, -2, -2],
      cells: [4, 4, 4],
      distanceAt: ball(1.3),
      normalAt: () => ({ x: 1.5e308, y: 1.5e308, z: 0 }),
    });
    expect(mesh.normals[0]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(mesh.normals[1]).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it("returns empty arrays where nothing crosses", () => {
    const mesh = createIsosurfaceMesh({
      cellSize: 1,
      start: [0, 0, 0],
      cells: [2, 2, 2],
      distanceAt: () => 1,
    });
    expect([
      mesh.positions.length,
      mesh.normals.length,
      mesh.uvs.length,
      mesh.indices.length,
    ]).toEqual([0, 0, 0, 0]);
  });

  it("uses authored normals and UVs", () => {
    const mesh = createIsosurfaceMesh({
      cellSize: 1,
      start: [-2, -2, -2],
      cells: [4, 4, 4],
      distanceAt: (_x, y) => y - 0.25,
      normalAt: () => ({ x: 0, y: 4, z: 0 }),
      uvAt: (point, normal) => [point.x * 2, normal.y],
    });
    expect(mesh.indices.length).toBe(4 * 4 * 6);
    for (let id = 0; id < mesh.positions.length / 3; id += 1) {
      expect(mesh.positions[id * 3 + 1]).toBeCloseTo(0.25, 6);
      expect([...mesh.normals.subarray(id * 3, id * 3 + 3)]).toEqual([0, 1, 0]);
      expect(mesh.uvs[id * 2]).toBeCloseTo(mesh.positions[id * 3] * 2, 5);
      expect(mesh.uvs[id * 2 + 1]).toBe(1);
    }
  });

  it("repeats exactly", () => {
    const options = {
      cellSize: 0.4,
      start: [-8, -8, -8],
      cells: [16, 16, 16],
      distanceAt: (x: number, y: number, z: number) => ball(2)(x, y, z) + Math.sin(x * 5) * 0.1,
    } as const;
    expect(createIsosurfaceMesh(options)).toEqual(createIsosurfaceMesh(options));
  });

  it.each([
    ["cellSize", { cellSize: 0 }],
    ["start", { start: [0.5, 0, 0] }],
    ["start", { start: [0, 0] }],
    ["cells", { cells: [0, 1, 1] }],
    ["sample count", { cells: [400, 400, 400] }],
    ["distanceAt", { distanceAt: undefined }],
    ["distanceAt", { distanceAt: () => Number.NaN }],
    ["normalAt", { normalAt: 3 }],
    ["zero vector", { normalAt: () => ({ x: 0, y: 0, z: 0 }) }],
    ["normals must be finite", { normalAt: () => ({ x: "1", y: 0, z: 0 }) }],
    ["uvAt", { uvAt: "x" }],
    ["uvAt must return two numbers", { uvAt: () => null }],
    ["uvAt must return two numbers", { uvAt: () => [0, 0, 7] }],
    ["block bounds", { start: [Number.MAX_SAFE_INTEGER - 2, 0, 0], cellSize: 1e30 }],
  ])("rejects a bad %s", (message, change) => {
    const options = {
      cellSize: 1,
      start: [-2, -2, -2],
      cells: [4, 4, 4],
      distanceAt: ball(1.3),
      ...change,
    };
    expect(() => createIsosurfaceMesh(options as never)).toThrow(message);
  });
});
