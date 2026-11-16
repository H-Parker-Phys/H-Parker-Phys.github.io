// Analytic, invented bathymetry for the hero wave tank. Not a real site.
//
// Lengths are non-dimensional "tank units": the tank is 512 × 256 units, one
// unit per cell on the desktop grid (the mobile grid uses two units per cell).
// g = 1 throughout, so the long-wave speed in still depth h is √h.
//
// Layout (x to the right, y downward on screen):
//   - deep, flat water on the left third;
//   - a gently sloping beach on the right, whose shoreline bows slightly;
//   - an offshore sandbar (a rounded mound) slightly off-centre, which makes
//     the swell peak and peel both ways (an A-frame);
//   - a rocky point jutting out from the top edge on the right, with a
//     submerged reef in front of it.
// Returns still-water depth h: positive under water, negative on land
// (minus the land elevation above still water).

export const TANK_W = 512;
export const TANK_H = 256;
export const H_DEEP = 5.6;

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export interface BedSample {
  /** Still-water depth (negative on land). */
  h: number;
  /** 0..1, how much of this cell is rock (the point and its reef). */
  rock: number;
}

export function bed(x: number, y: number): BedSample {
  const X = x / TANK_W;
  const Y = y / TANK_H;

  // Beach: flat until the toe, then a linear slope up to land. The shoreline
  // bows landward in the middle so the beach reads as a shallow bay.
  const toe = 0.42;
  const shore = 0.865 - 0.035 * Math.exp(-((Y - 0.62) ** 2) / 0.08);
  const s = (X - toe) / (shore - toe); // 0 at the toe, 1 at the shoreline
  let h = s <= 0 ? H_DEEP : H_DEEP * (1 - s);

  // Sandbar: a rounded mound, a bit taller than wide, off-centre.
  const bx = X - 0.6;
  const by = Y - 0.57;
  h -= 2.15 * Math.exp(-(bx * bx) / 0.0028 - (by * by) / 0.016);

  // Rocky point: a headland running down from the top edge and narrowing to
  // a tip, with a jagged outline; a reef continues under water past the tip.
  const reach = 0.36;                           // tip, as a fraction of the height
  const t = Y / reach;                          // 0 at the top edge, 1 at the tip
  const cx = 0.865 - 0.1 * Math.min(t, 1.2);    // the point leans left as it reaches out
  const jag = 0.009 * Math.sin(Y * 23 + 0.7) + 0.005 * Math.sin(Y * 53 + X * 15) + 0.0025 * Math.sin(Y * 113 + 2.0);
  const half = 0.085 * Math.pow(Math.max(0, 1 - t), 0.5) + jag;
  const d = Math.abs(X - cx) - half;            // < 0 inside the headland
  const inPoint = t < 1 ? 1 - smooth(-0.012, 0.004, d) : 0;
  // Land elevation on the headland, highest along its spine.
  h -= inPoint * (h + 0.6 + 2.5 * smooth(0, 0.06, -d));
  // Reef: shallow rock just off the headland and beyond its tip.
  const tipD = Math.hypot((X - (0.865 - 0.1)) * 2, Y - reach);
  const nearPoint = (t < 1 ? smooth(0.05, 0.0, d) : 0) + smooth(0.09, 0.0, tipD);
  const reef = Math.min(1, nearPoint) * (1 - inPoint);
  h -= reef * Math.max(0, h - 0.9) * 0.6;
  const rock = Math.max(inPoint, 0.8 * reef);

  return { h, rock };
}

/** Sample the bed on an nx × ny grid covering the whole tank (cell centres). */
export function sampleBed(nx: number, ny: number): { h: Float32Array; rock: Float32Array } {
  const h = new Float32Array(nx * ny);
  const rock = new Float32Array(nx * ny);
  const sx = TANK_W / nx;
  const sy = TANK_H / ny;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const b = bed((i + 0.5) * sx, (j + 0.5) * sy);
      h[j * nx + i] = b.h;
      rock[j * nx + i] = b.rock;
    }
  }
  return { h, rock };
}
