import { createParametricSheetMesh } from "./parametricSheet.js";
import type { Vec3 } from "./sdf.js";

export interface GabledPanelsOptions {
  /** Horizontal distance between the eaves, in local units. */
  width: number;
  depth: number;
  rise: number;
  /** Maximum drop inside each panel. Edges stay on the original frames. */
  sag?: number;
  /** Length of a material repeat along the slope and ridge. Defaults to one local unit. */
  tileSize?: number;
}

interface AttachmentEdge {
  start: Vec3;
  end: Vec3;
}

/** Two outward-facing sheets aligned on the same ridge, with separate eave anchors.
 * Material, thickness, fastening and structural support belong to the consumer. */
export function createGabledPanels({
  width,
  depth,
  rise,
  sag = 0,
  tileSize = 1,
}: GabledPanelsOptions) {
  if (![width, depth, rise, tileSize].every((value) => Number.isFinite(value) && value > 0)) {
    throw new RangeError("Gable width, depth, rise and tile size must be finite and positive");
  }
  if (!Number.isFinite(sag) || sag < 0 || sag > rise / 4) {
    throw new RangeError("Gable sag must be between zero and one quarter of the rise");
  }

  const halfWidth = width / 2;
  const halfDepth = depth / 2;
  const slopeLength = Math.hypot(halfWidth, rise);
  const refinement = sag > 0 ? 9 : 2;
  const panel = (side: -1 | 1) => {
    const positionAt = (u: number, v: number): Vec3 => ({
      x: side * halfWidth * (1 - u),
      y: u * rise - sag * 16 * u * (1 - u) * v * (1 - v),
      z: (v - 0.5) * depth,
    });
    return createParametricSheetMesh({
      columns: refinement,
      rows: refinement,
      positionAt,
      insideAt: (u, v) => {
        const point = positionAt(u, v);
        return { ...point, y: point.y - 1 };
      },
      uvAt: (u, v) => [(u * slopeLength) / tileSize, (v * depth) / tileSize],
    });
  };
  const edge = (x: number, y: number): AttachmentEdge => ({
    start: { x, y, z: -halfDepth },
    end: { x, y, z: halfDepth },
  });

  return {
    panels: { left: panel(-1), right: panel(1) },
    anchors: {
      leftEave: edge(-halfWidth, 0),
      ridge: edge(0, rise),
      rightEave: edge(halfWidth, 0),
    },
  };
}
