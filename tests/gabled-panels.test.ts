import { expect, it } from "vitest";
import { createGabledPanels as createFromRoot } from "../src/index.ts";
import { createGabledPanels } from "../src/mesh.ts";

it("keeps attachment frames when the same gable is reshaped for tensioned fabric", () => {
  const rigid = createFromRoot({ width: 6, depth: 8, rise: 2, tileSize: 0.5 });
  const textile = createGabledPanels({ width: 6, depth: 8, rise: 2, sag: 0.35 });
  expect(textile.anchors).toEqual(rigid.anchors);
  expect(rigid.anchors.ridge).toEqual({ start: { x: 0, y: 2, z: -4 }, end: { x: 0, y: 2, z: 4 } });
  expect(rigid.anchors.leftEave.start.x).toBe(-3);
  expect(rigid.anchors.rightEave.start.x).toBe(3);

  for (const panel of Object.values(textile.panels)) {
    const center = panel.sourceVertex.indexOf(40);
    expect(panel.positions[center * 3 + 1]).toBeCloseTo(0.65, 6);
    for (const sample of [0, 8, 72, 80]) {
      const vertex = panel.sourceVertex.indexOf(sample);
      expect(panel.positions[vertex * 3 + 1]).toBe(sample % 9 === 8 ? 2 : 0);
    }
    for (let index = 1; index < panel.normals.length; index += 3) {
      expect(panel.normals[index]).toBeGreaterThan(0);
    }
  }
  expect(rigid.panels.left.indices).toHaveLength(6);
  expect(Math.max(...rigid.panels.left.uvs.filter((_, index) => index % 2 === 0))).toBeCloseTo(
    Math.hypot(3, 2) * 2,
  );
});

it("rejects degenerate or overly sagging input", () => {
  expect(() => createGabledPanels({ width: 0, depth: 4, rise: 1 })).toThrow(RangeError);
  expect(() => createGabledPanels({ width: 3, depth: Infinity, rise: 1 })).toThrow(RangeError);
  expect(() => createGabledPanels({ width: 3, depth: 4, rise: 1, sag: 0.26 })).toThrow(RangeError);
});
