// GLSL ES 3.00 sources for the wave tank. Written from the textbook
// equations (Peregrine's weakly dispersive Boussinesq system in depth-averaged
// velocity), discretised with second-order finite differences on a staggered
// (Arakawa C) grid.
//
// Texture layout, one texel per cell (i, j); y runs down the screen:
//   state  S = (η, Wx, Wy, φ)  η at the cell centre; W on the cell's +x face
//                             (i+½, j) and +y face (i, j+½); φ = foam.
//   vel    U = (u, v, 0, 0)    velocities on the same faces.
//   rates  T = (η_t, Fx, Fy, B)  B = breaking indicator, 0..1.
// Because h does not depend on time, Peregrine's momentum equation
//   u_t − D(u_t) = F,  D(w) = (h/2)∇[∇·(h w)] − (h²/6)∇[∇·w]
// is the same as W_t = F for W = u − D(u). W is stepped explicitly; each
// stage then recovers u from W by Jacobi sweeps on (I − D)u = W, which is
// where the implicit u_t term is solved. Any unconverged part of that solve
// stays in that stage instead of accumulating in time.
//   bed      = (h, rock, γ, src)    still depth (negative on land), rock mask,
//                                   sponge rate, source-line shape.
//   disp     = (h⁺, h⁺ on +x face, h⁺ on +y face, 0)   h⁺ = max(h, 0).
// Faces on the domain edge are walls (u = 0); the sponges sit inside them.
// g = 1 and lengths are tank units (see bathymetry.ts).

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform ivec2 uN;
uniform float uDx;
const float G = 1.0;
const float EPS = 0.004;   // thinnest water treated as wet
out vec4 o;
`;

export const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

// Shared fetch helpers for the state texture uS and bed texture uBed.
const FETCH = `
uniform sampler2D uS;
uniform sampler2D uU;
uniform sampler2D uBed;
ivec2 cl(ivec2 p) { return clamp(p, ivec2(0), uN - 1); }
vec4 S(ivec2 p) { return texelFetch(uS, cl(p), 0); }
float hb(ivec2 p) { return texelFetch(uBed, cl(p), 0).r; }
// Face velocities, zero on (and beyond) the walls.
float U(ivec2 p) { return (p.x < 0 || p.x >= uN.x - 1 || p.y < 0 || p.y >= uN.y) ? 0.0 : texelFetch(uU, p, 0).r; }
float V(ivec2 p) { return (p.y < 0 || p.y >= uN.y - 1 || p.x < 0 || p.x >= uN.x) ? 0.0 : texelFetch(uU, p, 0).g; }
// A face is wet when the higher surface beside it stands above the higher bed
// beside it (dry cells carry η = −h, i.e. the surface sits on the bed).
bool faceWet(float eL, float eR, float hL, float hR) { return max(eL, eR) + min(hL, hR) > EPS; }
`;

/**
 * Explicit right-hand side at one stage (written straight into a rates slot):
 *   η_t = −∇·[(h+η)u] + source
 *   F   = −g∇η − (u·∇)u + ∇·(ν∇u)        (ν: breaking eddy viscosity)
 * plus the breaking indicator B for this cell.
 */
export const RHS = HEADER + FETCH + `
uniform sampler2D uTp;      // most recent rates (η_t and B drive ν)
uniform vec4 uSrc[3];       // per component: (strength, k_y, ω, phase)
uniform float uTime;
uniform float uNuMax;
uniform float uBreak;       // 0 disables breaking
uniform float uAdv;         // 0 disables the advective terms (tests)
const float DELTA2 = 1.4;   // mixing-length coefficient² for ν

// Eddy viscosity in cell p, from the previous rates: ν = B δ² H η_t.
float nu(ivec2 p) {
  vec4 t = texelFetch(uTp, cl(p), 0);
  float H = max(S(p).r + hb(p), 0.0);
  return min(uNuMax, uBreak * t.a * DELTA2 * H * max(t.r, 0.0));
}

// a·∂q/∂s by third-order upwind-biased differences: fourth-order central
// plus a fourth-difference dissipation scaled by |a|, which damps grid-scale
// (aliasing) noise and leaves wavelengths of many cells nearly untouched.
float adv3(float a, float m2, float m1, float c, float p1, float p2) {
  float d = (-p2 + 8.0 * p1 - 8.0 * m1 + m2);
  float k = (p2 - 4.0 * p1 + 6.0 * c - 4.0 * m1 + m2);
  return (a * d + abs(a) * k) / (12.0 * uDx);
}
// First-order upwind, used in the thin swash layer.
float adv1(float a, float m1, float c, float p1) {
  return a * (a > 0.0 ? c - m1 : p1 - c) / uDx;
}

// Mass flux through the +x face of cell p (upwind total depth).
float fluxX(ivec2 p) {
  float u = U(p);
  if (u == 0.0) return 0.0;
  ivec2 q = p + ivec2(1, 0);
  ivec2 up = u > 0.0 ? p : q;
  float eUp = S(up).r;
  float hf = 0.5 * (hb(p) + hb(q));
  float Hf = max(0.0, min(eUp + hf, eUp + hb(up)));
  return u * Hf;
}
float fluxY(ivec2 p) {
  float v = V(p);
  if (v == 0.0) return 0.0;
  ivec2 q = p + ivec2(0, 1);
  ivec2 up = v > 0.0 ? p : q;
  float eUp = S(up).r;
  float hf = 0.5 * (hb(p) + hb(q));
  float Hf = max(0.0, min(eUp + hf, eUp + hb(up)));
  return v * Hf;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = S(p);
  float h = hb(p);
  vec4 bed = texelFetch(uBed, p, 0);

  // Continuity.
  float div = fluxX(p) - fluxX(p - ivec2(1, 0)) + fluxY(p) - fluxY(p - ivec2(0, 1));
  float src = 0.0;
  if (bed.a > 0.0) {
    float y = (float(p.y) + 0.5) * uDx;
    for (int c = 0; c < 3; c++) src += uSrc[c].x * sin(uSrc[c].y * y - uSrc[c].z * uTime + uSrc[c].w);
    src *= bed.a;
  }
  float etat = -div / uDx + src;

  // Breaking indicator: the surface rises faster than a fraction of the local
  // long-wave speed (equivalently, the front face is steeper than a
  // threshold slope), with a lower threshold once a cell is already
  // breaking; or the crest stands higher than about half the still depth.
  vec4 tp = texelFetch(uTp, p, 0);
  float H = s.r + h;
  float Bk = 0.0;
  if (H > 0.05) {
    float r = tp.r / sqrt(G * H);
    float thr = mix(0.3, 0.18, clamp(tp.a, 0.0, 1.0));
    float crest = tp.r > 0.0 ? smoothstep(0.36, 0.6, s.r / max(h, 0.05)) : 0.0;
    Bk = uBreak * max(smoothstep(thr, 1.8 * thr, r), crest);
  }

  float idx2 = 1.0 / (uDx * uDx);

  // x momentum on the +x face.
  float Fx = 0.0;
  ivec2 pe = p + ivec2(1, 0);
  if (p.x < uN.x - 1) {
    float eR = S(pe).r, hR = hb(pe);
    if (faceWet(s.r, eR, h, hR)) {
      float u = U(p);
      float Hf = max(s.r, eR) + min(h, hR);
      float vb = 0.25 * (V(p) + V(pe) + V(p - ivec2(0, 1)) + V(pe - ivec2(0, 1)));
      float uE = U(p + ivec2(1, 0)), uW = U(p - ivec2(1, 0));
      float uE2 = U(p + ivec2(2, 0)), uW2 = U(p - ivec2(2, 0));
      int jn = max(p.y - 1, 0), js = min(p.y + 1, uN.y - 1);
      float uN_ = U(ivec2(p.x, jn)), uS_ = U(ivec2(p.x, js));
      float uN2 = U(ivec2(p.x, max(p.y - 2, 0))), uS2 = U(ivec2(p.x, min(p.y + 2, uN.y - 1)));
      // Third-order upwind-biased advection, first-order in the thin swash.
      float wUp = 1.0 - smoothstep(0.15, 0.5, Hf);
      float a3 = adv3(u, uW2, uW, u, uE, uE2) + adv3(vb, uN2, uN_, u, uS_, uS2);
      float a1 = adv1(u, uW, u, uE) + adv1(vb, uN_, u, uS_);
      float adv = uAdv * mix(a3, a1, wUp);
      float nuF = 0.5 * (nu(p) + nu(pe));
      float lap = (uE + uW + uN_ + uS_ - 4.0 * u) * idx2;
      Fx = -G * (eR - s.r) / uDx - adv + nuF * lap;
    }
  }

  // y momentum on the +y face.
  float Fy = 0.0;
  ivec2 ps = p + ivec2(0, 1);
  if (p.y < uN.y - 1) {
    float eD = S(ps).r, hD = hb(ps);
    if (faceWet(s.r, eD, h, hD)) {
      float v = V(p);
      float Hf = max(s.r, eD) + min(h, hD);
      float ub = 0.25 * (U(p) + U(ps) + U(p - ivec2(1, 0)) + U(ps - ivec2(1, 0)));
      float vS = V(p + ivec2(0, 1)), vN = V(p - ivec2(0, 1));
      float vS2 = V(p + ivec2(0, 2)), vN2 = V(p - ivec2(0, 2));
      float vW = V(ivec2(max(p.x - 1, 0), p.y)), vE = V(ivec2(min(p.x + 1, uN.x - 1), p.y));
      float vW2 = V(ivec2(max(p.x - 2, 0), p.y)), vE2 = V(ivec2(min(p.x + 2, uN.x - 1), p.y));
      float wUp = 1.0 - smoothstep(0.15, 0.5, Hf);
      float a3 = adv3(v, vN2, vN, v, vS, vS2) + adv3(ub, vW2, vW, v, vE, vE2);
      float a1 = adv1(v, vN, v, vS) + adv1(ub, vW, v, vE);
      float adv = uAdv * mix(a3, a1, wUp);
      float nuF = 0.5 * (nu(p) + nu(ps));
      float lap = (vS + vN + vE + vW - 4.0 * v) * idx2;
      Fy = -G * (eD - s.r) / uDx - adv + nuF * lap;
    }
  }

  o = vec4(etat, Fx, Fy, Bk);
}
`;

/**
 * One weighted-Jacobi sweep recovering the velocity from W:
 *   (I − D) u = W,   D(w) = (h/2) ∇[∇·(h w)] − (h²/6) ∇[∇·w].
 * Iterate X ← X + (W − (I − D)X) / M, with M = 1 + (4/3) h²/Δx², twice the
 * operator's own diagonal term, which keeps the sweep stable for the
 * checkerboard modes that the grad-div coupling of u and v creates.
 * The input iterate is wa·Xa + wb·Xb, so the first sweep can start from a
 * linear extrapolation of the two previous velocity fields.
 */
export const JACOBI = HEADER + FETCH + `
uniform sampler2D uDisp;
uniform sampler2D uXa;
uniform sampler2D uXb;
uniform float uWa;
uniform float uWb;

vec2 X(ivec2 p) {
  vec2 a = texelFetch(uXa, cl(p), 0).rg;
  vec2 b = texelFetch(uXb, cl(p), 0).rg;
  return uWa * a + uWb * b;
}
float Xu(ivec2 p) { return (p.x < 0 || p.x >= uN.x - 1 || p.y < 0 || p.y >= uN.y) ? 0.0 : X(p).x; }
float Xv(ivec2 p) { return (p.y < 0 || p.y >= uN.y - 1 || p.x < 0 || p.x >= uN.x) ? 0.0 : X(p).y; }
vec3 dsp(ivec2 p) { return texelFetch(uDisp, cl(p), 0).rgb; }

// Q = ∇·(h⁺ X) and P = ∇·X at cell p.
vec2 QP(ivec2 p) {
  float uE = Xu(p), uW = Xu(p - ivec2(1, 0));
  float vS = Xv(p), vN = Xv(p - ivec2(0, 1));
  float hE = dsp(p).g, hW = dsp(p - ivec2(1, 0)).g;
  float hS = dsp(p).b, hN = dsp(p - ivec2(0, 1)).b;
  if (p.x == 0) hW = 0.0;
  if (p.y == 0) hN = 0.0;
  float Q = (hE * uE - hW * uW + hS * vS - hN * vN) / uDx;
  float P = (uE - uW + vS - vN) / uDx;
  return vec2(Q, P);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 r = S(p);          // W in .g, .b
  vec2 x0 = X(p);
  vec2 qp0 = QP(p);
  float idx = 1.0 / uDx;
  float idx2 = idx * idx;
  vec4 s = S(p);
  float h = hb(p);
  vec3 d = dsp(p);

  float xu = 0.0;
  if (p.x < uN.x - 1) {
    ivec2 pe = p + ivec2(1, 0);
    if (faceWet(s.r, S(pe).r, h, hb(pe))) {
      vec2 qpE = QP(pe);
      float hf = d.g;
      float Dx = 0.5 * hf * (qpE.x - qp0.x) * idx - (hf * hf / 6.0) * (qpE.y - qp0.y) * idx;
      float M = 1.0 + (4.0 / 3.0) * hf * hf * idx2;
      xu = x0.x + (r.g - (x0.x - Dx)) / M;
    }
  }
  float xv = 0.0;
  if (p.y < uN.y - 1) {
    ivec2 ps = p + ivec2(0, 1);
    if (faceWet(s.r, S(ps).r, h, hb(ps))) {
      vec2 qpS = QP(ps);
      float hf = d.b;
      float Dy = 0.5 * hf * (qpS.x - qp0.x) * idx - (hf * hf / 6.0) * (qpS.y - qp0.y) * idx;
      float M = 1.0 + (4.0 / 3.0) * hf * hf * idx2;
      xv = x0.y + (r.b - (x0.y - Dy)) / M;
    }
  }
  o = vec4(xu, xv, 0.0, 0.0);
}
`;

/**
 * Time update of (η, W): S = S0 + Δt Σ c_k T_k (third-order Adams–Bashforth
 * predictor, fourth-order Adams–Moulton corrector), then the split, implicit
 * terms: bottom friction and sponge relaxation (applied to W, which equals u
 * in the shallows where they matter), wet/dry fixes, and (corrector only) the
 * foam field: semi-Lagrangian advection by u, injection where breaking,
 * exponential decay.
 */
export const UPDATE = HEADER + FETCH + `
uniform sampler2D uT0;
uniform sampler2D uT1;
uniform sampler2D uT2;
uniform sampler2D uT3;
uniform vec4 uC;           // weights for T0..T3
uniform float uDt;
uniform float uFoam;       // 1 on the corrector stage
uniform float uFoamDecay;  // exp(−Δt/τ)
uniform float uFoamRate;   // injection per unit time at B = 1
uniform float uCf;         // quadratic bottom-friction coefficient
uniform float uSponge;     // 0 disables the sponges

vec4 rate(ivec2 p) {
  p = cl(p);
  return uC.x * texelFetch(uT0, p, 0) + uC.y * texelFetch(uT1, p, 0)
       + uC.z * texelFetch(uT2, p, 0) + uC.w * texelFetch(uT3, p, 0);
}
float gam(ivec2 p) { return uSponge * texelFetch(uBed, cl(p), 0).b; }
// New surface in cell p (positivity: never below the bed).
float etaNew(ivec2 p) {
  float h = hb(p);
  float e = S(p).r + uDt * rate(p).r;
  if (h > 0.0) e /= 1.0 + uDt * gam(p);
  return max(e, -h);
}
float faceW(float u0, float ut, float eL, float eR, float hL, float hR, float g) {
  if (!faceWet(eL, eR, hL, hR)) return 0.0;
  float u = u0 + uDt * ut;
  float Hf = max(eL, eR) + min(hL, hR);
  u /= 1.0 + uDt * (uCf * abs(u) / max(Hf, 0.05) + g);
  float cap = min(3.0, 2.0 * sqrt(G * Hf) + 0.05);
  return clamp(u, -cap, cap);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = S(p);
  vec4 r = rate(p);
  float h = hb(p);
  float e = etaNew(p);

  float u = 0.0;
  if (p.x < uN.x - 1) {
    ivec2 q = p + ivec2(1, 0);
    u = faceW(s.g, r.g, e, etaNew(q), h, hb(q), 0.5 * (gam(p) + gam(q)));
  }
  float v = 0.0;
  if (p.y < uN.y - 1) {
    ivec2 q = p + ivec2(0, 1);
    v = faceW(s.b, r.b, e, etaNew(q), h, hb(q), 0.5 * (gam(p) + gam(q)));
  }

  float foam = s.a;
  if (uFoam > 0.5) {
    float uc = 0.5 * (U(p) + U(p - ivec2(1, 0)));
    float vc = 0.5 * (V(p) + V(p - ivec2(0, 1)));
    vec2 x = vec2(p) - uDt * vec2(uc, vc) / uDx;
    vec2 f = fract(x);
    ivec2 b = ivec2(floor(x));
    float a00 = S(b).a, a10 = S(b + ivec2(1, 0)).a;
    float a01 = S(b + ivec2(0, 1)).a, a11 = S(b + ivec2(1, 1)).a;
    foam = mix(mix(a00, a10, f.x), mix(a01, a11, f.x), f.y);
    float decay = e + h > EPS ? uFoamDecay : uFoamDecay * uFoamDecay;
    foam = clamp(foam * decay + uDt * uFoamRate * r.a / max(dot(uC, vec4(1.0)), 1e-6), 0.0, 1.0);
  }
  o = vec4(e, u, v, foam);
}
`;

/** Add a Gaussian hump to the surface (pointer pokes). */
export const POKE = HEADER + FETCH + `
uniform vec2 uAt;     // tank units
uniform float uAmp;
uniform float uRad;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = S(p);
  float h = hb(p);
  vec2 x = (vec2(p) + 0.5) * uDx;
  float d2 = dot(x - uAt, x - uAt) / (uRad * uRad);
  if (h > 0.2 && s.r + h > 0.2) s.r += uAmp * exp(-d2);
  o = s;
}
`;

/** Initial state: still water, dry land surface on the bed. */
export const INIT = HEADER + `
uniform sampler2D uBed;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float h = texelFetch(uBed, p, 0).r;
  o = vec4(max(0.0, -h), 0.0, 0.0, 0.0);
}
`;

/** Clear a rates texture. */
export const ZERO = HEADER + `
void main() { o = vec4(0.0); }
`;

/** Grid-resolution fields for drawing, written to a filterable half-float
 *  texture: (η, foam, B, total depth). */
export const DERIVE = HEADER + FETCH + `
uniform sampler2D uT;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = S(p);
  float h = hb(p);
  float H = s.r + h;
  float eta = H > EPS ? s.r : 0.0;
  o = vec4(eta, s.a, texelFetch(uT, p, 0).a, H);
}
`;

/**
 * Top-down shading. Colours follow the look notes: deep navy → turquoise by
 * still depth, sea-green glow on crests, slope lighting from a low sun on the
 * left (backs of waves lit, fronts darker), a small specular glint, lacy foam
 * capped below paint-white, sand for dry cells and rock for the point.
 */
export const DRAW = `#version 300 es
precision highp float;
uniform sampler2D uF;      // (η, foam, B, H), linear filtered
uniform sampler2D uBedV;   // (h, rock), linear filtered
uniform vec2 uRes;         // canvas pixels
uniform vec2 uGrid;        // grid cells
uniform float uDx;
uniform float uTime;
uniform float uHDeep;
out vec4 o;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 w = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), w.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), w.x), w.y);
}
vec3 hex(float r, float g, float b) { return vec3(r, g, b) / 255.0; }

void main() {
  vec2 uv = vec2(gl_FragCoord.x / uRes.x, 1.0 - gl_FragCoord.y / uRes.y);
  vec2 tank = uv * uGrid * uDx;           // tank units
  vec2 px = 1.0 / uGrid;
  vec4 f = texture(uF, uv);
  vec2 bed = texture(uBedV, uv).rg;
  float h = bed.r, rock = bed.g;
  float eta = f.r, foam = f.g, brk = f.b, H = f.a;

  // Surface slope from the filtered field (central differences, one cell).
  float eE = texture(uF, uv + vec2(px.x, 0)).r, eW = texture(uF, uv - vec2(px.x, 0)).r;
  float eS = texture(uF, uv + vec2(0, px.y)).r, eN = texture(uF, uv - vec2(0, px.y)).r;
  vec2 grad = vec2(eE - eW, eS - eN) / (2.0 * uDx);
  // Faint two-octave ripple for micro texture.
  vec2 rp = tank * 0.11;
  float n1 = vnoise(rp + vec2(uTime * 0.02, uTime * 0.008)) + 0.5 * vnoise(rp * 2.9 - vec2(uTime * 0.015, -uTime * 0.02));
  float n2 = vnoise(rp + vec2(7.3, 1.1) - vec2(uTime * 0.012, 0.0)) + 0.5 * vnoise(rp * 2.9 + vec2(3.0, 9.0));
  grad += 0.004 * vec2(n1 - 0.75, n2 - 0.75);
  vec3 nrm = normalize(vec3(-5.0 * grad, 1.0));
  vec3 sun = normalize(vec3(-0.62, -0.35, 0.70));
  float lit = dot(nrm, sun) / sun.z;           // 1 on flat water

  // Water.
  vec3 deep = hex(11.0, 46.0, 63.0), shallow = hex(29.0, 122.0, 140.0);
  vec3 col = mix(shallow, deep, smoothstep(0.0, uHDeep, h));
  col *= mix(0.74, 1.0, smoothstep(0.0, 1.0, lit)) + 0.25 * max(lit - 1.0, 0.0);
  col += hex(47.0, 168.0, 140.0) * clamp(eta * 0.5, 0.0, 0.5) * 0.4;
  col = mix(col, hex(188.0, 216.0, 238.0), clamp((lit - 1.0) * 0.5, 0.0, 0.1));
  vec3 hv = normalize(sun + vec3(0, 0, 1));
  float spec = pow(max(dot(nrm, hv), 0.0), 60.0);
  // Reef and sand seen through shallow water.
  col = mix(col, hex(60.0, 70.0, 66.0), rock * (1.0 - smoothstep(0.5, 2.5, H)) * 0.55);
  vec3 wetSand = hex(138.0, 122.0, 94.0);
  col = mix(wetSand * 0.9, col, smoothstep(0.0, 0.7, H));

  // Foam: lacy, capped below 0.9, whitening tops of breaking crests.
  // Two drifting noise octaves break the foam into lace; dense foam still
  // keeps holes because the result is capped below 0.9.
  float fn = vnoise(tank * 0.35 + vec2(uTime * 0.02, 0.0)) * 0.62 + vnoise(tank * 1.25 - vec2(0.0, uTime * 0.03)) * 0.38;
  float crest = brk * smoothstep(0.05, 0.6, eta);
  float cover = (foam * 1.4 + crest * 1.1) * (0.35 + 1.1 * fn);
  float foamAmt = smoothstep(0.18, 0.95, cover) * 0.9;
  vec3 foamCol = hex(232.0, 241.0, 240.0) * mix(0.82, 1.0, clamp(lit, 0.0, 1.2));
  col = mix(col, foamCol, foamAmt);
  col += spec * 0.25 * (1.0 - foamAmt);

  // Land: sand (wet → dry with elevation) and rock.
  float elev = -h;
  // Hillshade the land from the bed slope, same sun as the water.
  float bE = texture(uBedV, uv + vec2(px.x, 0)).r, bW = texture(uBedV, uv - vec2(px.x, 0)).r;
  float bS = texture(uBedV, uv + vec2(0, px.y)).r, bN = texture(uBedV, uv - vec2(0, px.y)).r;
  vec3 ln = normalize(vec3(1.2 * vec2(bE - bW, bS - bN) / (2.0 * uDx), 1.0));
  float shade = clamp(dot(ln, sun) / sun.z, 0.55, 1.25);
  float grain = vnoise(tank * 0.9) * 0.5 + vnoise(tank * 3.1) * 0.5;
  vec3 sand = mix(wetSand, hex(216.0, 196.0, 154.0), smoothstep(0.15, 1.6, elev));
  sand *= 0.92 + 0.12 * grain;
  float rn = vnoise(tank * 0.18) * 0.6 + vnoise(tank * 0.5 + 3.0) * 0.3 + vnoise(tank * 1.4) * 0.1;
  vec3 rk = hex(107.0, 98.0, 88.0) * (0.62 + 0.6 * rn) * mix(0.85, 1.1, smoothstep(0.0, 2.0, elev));
  vec3 land = mix(sand, rk, rock) * mix(1.0, shade, 0.4 + 0.6 * rock);
  float wet = smoothstep(0.0, 0.06, H);
  col = mix(land, col, wet);

  o = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;
