import * as THREE from 'three';
import { RES, DIAL_R, GHOST_LO } from './generate/feelField.js';
import { LINE_GLSL, lineUniforms } from './ui/lines.js';

/**
 * The feel dial: a spider diagram drawn by one fragment shader.
 *
 * Angle = the feel plane of the pad (Brighter right, Roomier up, Dimmer left,
 * Cozier down, the mixes between). Radius = how strongly that feel is present.
 * A neutral room is a calm, nearly colourless ring; every lean grows a lobe
 * in that feel's own colour (FEEL_COLORS), as strong as the lean.
 *
 * Each layer is one contour (RES radii) in a row of a small data texture:
 *   0       live: what you feel from here (the gradient, the one coloured
 *           thing in the UI: hue = which feel, saturation = how strong)
 *   1..4    echoes of the live contour a moment ago (kept, not drawn)
 *   5       ghost: the request under the pointer (dashed); stored with an
 *           offset (GHOST_LO) so its tip can come in to the hollow
 *   6..13   extra: the search population (petals) or the top 3 (white
 *           contours: A solid, B dashed, C dotted)
 * All chrome is pure white hairlines with a faint bloom, so it reads over the
 * bright unbuilt room, the dark built room and the gradient alike.
 * Contours ease toward their targets, so everything morphs smoothly.
 */

export const ROWS = 16;
export const LAYER = { LIVE: 0, ECHO: 1, GHOST: 5, EXTRA: 6 };
export const KIND = { OFF: 0, ECHO: 1, GHOST: 2, PETAL: 3, OPTION: 4 };
// Dial radii in shader units (the quad spans -1..1).
export const R_IN = DIAL_R.IN;
export const R0 = DIAL_R.ZERO;
export const RMAX = DIAL_R.MAX;
export const R_RIM = 0.985; // the fixed outer ring (feelPanel's guides); the progress runs on it
// Dash periods (dial units), as they are on the neutral ring: the ghost's
// dashes, and the options' dashes (B) and dots (C). Each contour gets the
// whole number of them nearest to these (FeelDial.update).
const DASH_PERIOD = { ghost: (R0 * Math.PI) / 24, dashed: (R0 * Math.PI) / 16, dotted: (R0 * Math.PI) / 30 };

/**
 * The colour of each feel: the one coloured thing in the UI, and it means
 * something. Hue = the direction's meaning, so a glance tells you which way
 * the room leans right here:
 *   Brighter  warm daylight gold     (sunlight on a wall)
 *   Roomier   airy cyan              (open sky, air, distance)
 *   Dimmer    deep blue-violet       (dusk, shade)
 *   Cozier    terracotta / ember     (firelight, warm enclosure)
 * Warm/cool runs along both axes' opposites, so opposite feels never share a
 * hue; the four stay apart in lightness as well as hue (gold lightest, violet
 * darkest), which keeps them distinct with red-green colour blindness
 * (checked with Machado 2009 deuteranopia / protanopia: every pair keeps an
 * OKLab difference of 0.19 or more). Diagonals blend their two neighbours in
 * OKLab with the chroma held (gold + cyan = fresh green, cyan + violet =
 * azure, violet + ember = orchid, ember + gold = amber): never brown or grey.
 */
export const FEEL_COLORS = { brighter: '#ffcc40', roomier: '#1fc0da', dimmer: '#6f5cff', cozier: '#f0603a' };

/** sRGB hex -> OKLab (L, a, b). */
function oklab(hex) {
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
const labGLSL = (hex) => `vec3(${oklab(hex).map((v) => v.toFixed(4)).join(', ')})`;

const vert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const frag = /* glsl */ `
  uniform sampler2D uData;
  uniform sampler2D uArc;   // per row: arc length along the contour at each sample (+ total)
  uniform float uAnchor;    // angle the dashes are laid out from (the picked direction)
  uniform float uKind[16];
  uniform float uAlpha[16];
  uniform float uStyle[16]; // options: 0 solid, 1 dashed, 2 dotted
  uniform float uPeriod[16]; // dash period per row (dial units): a whole number of dashes fits its contour
  uniform float uHover;
  uniform float uHoverR; // pad: radius of the amount under the hand (0 = none)
  uniform float uProgress;
  uniform float uTime;
  uniform float uFade;
  uniform float uLinePR; // drawing-buffer px per CSS px (ui/lines.js)
  varying vec2 vUv;
  ${LINE_GLSL}

  const float PI = 3.14159265;
  const float TAU = 6.2831853;
  const float R_IN = ${R_IN.toFixed(3)};
  const float R0 = ${R0.toFixed(3)};
  const float RMAX = ${RMAX.toFixed(3)};
  const float R_RIM = ${R_RIM.toFixed(3)}; // the dial's fixed outer ring
  const vec3 WHITE = vec3(1.0);

  float reachAt(float layer, float ang) {
    float v = texture2D(uData, vec2(ang / TAU + 0.5 / ${RES.toFixed(1)}, (layer + 0.5) / 16.0)).r;
    // The ghost row (5) reaches in below the neutral ring, down to the hollow.
    return abs(layer - 5.0) < 0.5 ? mix(${GHOST_LO.toFixed(5)}, 1.0, v) : v;
  }
  float radiusAt(float layer, float ang) { return R0 + reachAt(layer, ang) * (RMAX - R0); }

  // Arc length along a layer's contour from angle 0 (dial units), the same
  // piecewise-linear contour the shader draws (FeelDial.update builds it).
  float arcAt(float layer, float ang) {
    float x = ang / TAU * ${RES.toFixed(1)};
    float i = min(floor(x), ${(RES - 1).toFixed(1)});
    float v = (layer + 0.5) / 16.0;
    float a = texture2D(uArc, vec2((i + 0.5) / ${(RES + 1).toFixed(1)}, v)).r;
    float b = texture2D(uArc, vec2((i + 1.5) / ${(RES + 1).toFixed(1)}, v)).r;
    return mix(a, b, x - i);
  }
  // Distance along the contour from the anchor, either way round. Dashes laid
  // out on it keep one true length however far the contour bulges, and stay
  // symmetric about the picked direction (the seam sits opposite, out of the way).
  float alongFrom(float layer, float ang) {
    float total = texture2D(uArc, vec2((${RES.toFixed(1)} + 0.5) / ${(RES + 1).toFixed(1)}, (layer + 0.5) / 16.0)).r;
    float d = arcAt(layer, ang) - arcAt(layer, uAnchor);
    return abs(mod(d + 0.5 * total, max(total, 1e-4)) - 0.5 * total);
  }
  // Buffer px from s (dial units along a contour) to the nearest dash of a
  // pattern: dashes every period, each on for a fraction of it (0 = a dot),
  // centred on s = 0; 0 on a dash's body. Measured together with the
  // stroke's own distance (strokeDash), a dash gets round ends and a dot is
  // a true round dot. px = buffer px per dial unit. The ends' round caps add
  // half a stroke each, so the straight part is shortened by that much.
  float dashGap(float s, float period, float on, float px, float w) {
    float f = abs(fract(s / period + 0.5) - 0.5) * period;
    float h = max(0.5 * on * period - 0.5 * w * uLinePR / px, 0.0);
    return max(f - h, 0.0) * px;
  }

  // Premultiplied "over".
  vec4 over(vec4 dst, vec3 c, float a) { return vec4(c * a, a) + dst * (1.0 - a); }

  // The feels' colours (FEEL_COLORS) in OKLab, at their angles on the dial.
  const vec3 LAB_BRIGHT = ${labGLSL(FEEL_COLORS.brighter)}; // 0
  const vec3 LAB_ROOMY = ${labGLSL(FEEL_COLORS.roomier)};   // pi / 2
  const vec3 LAB_DIM = ${labGLSL(FEEL_COLORS.dimmer)};      // pi
  const vec3 LAB_COZY = ${labGLSL(FEEL_COLORS.cozier)};     // 3 pi / 2

  vec3 oklabToSrgb(vec3 c) {
    float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
    float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
    float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
    l = l * l * l; m = m * m * m; s = s * s * s;
    vec3 lin = vec3(
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
    lin = clamp(lin, 0.0, 1.0);
    return mix(lin * 12.92, 1.055 * pow(lin, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, lin));
  }

  // The meaning of a direction on the dial as a colour (OKLab): an axis holds
  // its own hue across most of its sector; a diagonal is an even blend of its
  // two neighbours (cos^2 weights sum to 1), its chroma held up so a blend
  // never sags toward grey.
  vec3 feelLab(float ang) {
    float c = cos(ang), s = sin(ang);
    float wB = max(c, 0.0) * max(c, 0.0), wD = max(-c, 0.0) * max(-c, 0.0);
    float wR = max(s, 0.0) * max(s, 0.0), wC = max(-s, 0.0) * max(-s, 0.0);
    vec3 lab = wB * LAB_BRIGHT + wR * LAB_ROOMY + wD * LAB_DIM + wC * LAB_COZY;
    float chroma = wB * length(LAB_BRIGHT.yz) + wR * length(LAB_ROOMY.yz) + wD * length(LAB_DIM.yz) + wC * length(LAB_COZY.yz);
    lab.yz *= mix(1.0, chroma / max(length(lab.yz), 1e-4), 0.7);
    return lab;
  }

  // Which feel the live lobe under angle ang stands for: the reach-weighted
  // direction of the contour nearby (+-45 deg), so a lobe is coloured by
  // where it peaks, not smeared into its neighbours' hues by its own width
  // (a pure "cozier" lobe stays ember to its flanks; a real "dimmer + cozier"
  // lean, peaking on the diagonal, is orchid).
  float leanAngle(float ang) {
    vec2 d = vec2(cos(ang), sin(ang)) * 1e-4;
    for (int k = -3; k <= 3; k++) {
      float a = ang + float(k) * (PI / 12.0);
      float r = reachAt(0.0, mod(a + TAU, TAU));
      d += vec2(cos(a), sin(a)) * r * r * exp(-0.5 * float(k * k) / 4.0);
    }
    return atan(d.y, d.x);
  }

  // The live fill's colour at angle ang, heat h (0..1, the thermal height)
  // and reach (how strongly that feel is present there, 0..1). Like a
  // single-hue thermal image: a pale haze at the rim of a lobe, the feel's
  // own colour through its body, a luminous core where it is strongest.
  // Its strength sets the saturation: a balanced room is a calm, nearly
  // colourless frost; a strong lean is a strong patch of its colour.
  vec4 feelColor(float ang, float h, float reach) {
    vec3 hue = feelLab(leanAngle(ang));
    float strength = smoothstep(0.03, 0.34, reach);
    float body = smoothstep(0.06, 0.5, h);
    float k = strength * (0.4 + 0.6 * body);
    vec3 lab = vec3(mix(0.95, hue.x, k), hue.yz * k);
    // The core only glows a touch: the colour stays richest in the body
    // (paling the core made the lobe read strongest at its rim).
    float core = smoothstep(0.78, 1.0, h) * strength;
    lab.x += 0.04 * core;
    lab.yz *= 1.0 - 0.12 * core;
    float a = smoothstep(0.015, 0.20, h) * mix(0.28, 0.94, smoothstep(0.0, 0.35, reach));
    return vec4(oklabToSrgb(lab), a);
  }

  float angDist(float a, float b) { return abs(mod(a - b + PI, TAU) - PI); }

  // Heat of the live layer at a point: a soft band between the hollow and
  // the contour, hotter where the contour reaches further. It peaks a little
  // inside the middle of the band and falls away to a whisper at the contour,
  // so a lobe is strongest in its body and dissolves at its edge (rather
  // than pooling, bright and hard-cut, against the outer ring).
  float heatAt(vec2 q) {
    float rho = length(q);
    float ang = atan(q.y, q.x);
    if (ang < 0.0) ang += TAU;
    float R = radiusAt(0.0, ang);
    float reach = (R - R0) / (RMAX - R0);
    float inside = 1.0 - smoothstep(R - 0.06, R + 0.05, rho);
    float hollow = smoothstep(R_IN - 0.03, R_IN + 0.07, rho);
    float t = clamp((rho - R_IN) / max(R - R_IN, 0.05), 0.0, 1.3);
    float bell = exp(-pow((t - 0.42) / 0.42, 2.0));
    float shimmer = 1.0 + 0.07 * sin(ang * 5.0 + uTime * 0.55) * sin(rho * 21.0 - uTime * 0.9);
    float h = inside * hollow * (0.18 + 0.82 * pow(reach, 0.8)) * bell * shimmer;
    float glow = (1.0 - inside) * hollow * 0.08 * exp(-max(rho - R, 0.0) / 0.06);
    return max(h, glow);
  }

  // Screen-space gradients of rho and ang, taken once in main() (derivatives
  // inside the loops below are undefined on some GPUs / ANGLE back ends).
  vec2 gRho, gAng;
  // Buffer px from a circle of radius r, and from a layer's contour R(ang):
  // |f| / |grad f| with f = rho - R(ang), grad f = grad rho - R'(ang) grad ang.
  float circleDist(float rho, float r) { return abs(rho - r) / max(length(gRho), 1e-7); }
  float contourDist(float layer, float rho, float ang, float R) {
    float e = TAU / ${RES.toFixed(1)};
    float dR = (radiusAt(layer, ang + e) - radiusAt(layer, ang - e)) / (2.0 * e);
    return abs(rho - R) / max(length(gRho - dR * gAng), 1e-7);
  }

  // A pure white line d buffer px away (circleDist / contourDist), w CSS px
  // wide (LINE_HAIR / _REGULAR / _EMPHASIS). It reads as luminous, like a
  // bright line seen through a camera: a very wide, very faint dark diffusion
  // (separation from a bright room), a white halation, then the crisp core;
  // the glow scales with the stroke. Widths are true screen widths, so a
  // contour is equally heavy all the way round. pat: the dash pattern
  // (1 = solid); the diffusion stays continuous, the bloom follows the dashes.
  vec4 stroke(vec4 dst, float d, float w, float a, float pat) {
    dst = over(dst, vec3(0.0), 0.1 * a * lineDiffuse(d, w));
    dst = over(dst, WHITE, 0.32 * a * pat * lineBloom(d, w));
    return over(dst, WHITE, a * pat * lineCore(d, w));
  }
  vec4 stroke(vec4 dst, float d, float w, float a) { return stroke(dst, d, w, a, 1.0); }
  // The same line, broken into dashes: g = dashGap (buffer px along the
  // line). Core and bloom follow the dashes, rounded at their ends; the faint
  // dark diffusion stays continuous, so the line holds over a bright room.
  vec4 strokeDash(vec4 dst, float d, float w, float a, float g) {
    float dd = length(vec2(d, g));
    dst = over(dst, vec3(0.0), 0.1 * a * lineDiffuse(d, w));
    dst = over(dst, WHITE, 0.32 * a * lineBloom(dd, w));
    return over(dst, WHITE, a * lineCore(dd, w));
  }

  // Option identity without colour: 0 solid, 1 dashed (round-ended), 2 dotted
  // (round dots, a little wider than the line so they read as dots). Laid
  // along the contour from the picked direction (alongFrom), a whole number
  // of them round it (period, uPeriod), so they meet without a stub.
  vec4 strokeStyled(vec4 dst, float style, float s, float period, float d, float w, float a, float px) {
    if (style < 0.5) return stroke(dst, d, w, a);
    if (style < 1.5) return strokeDash(dst, d, w, a, dashGap(s, period, 0.6, px, w));
    float wd = w * 2.0;
    return strokeDash(dst, d, wd, a, dashGap(s, period, 0.0, px, wd));
  }

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float rho = length(p);
    float ang = atan(p.y, p.x);
    if (ang < 0.0) ang += TAU;
    float aa = max(fwidth(rho), 1e-4) * 1.25;
    vec2 dpx = dFdx(p), dpy = dFdy(p);
    gRho = vec2(dFdx(rho), dFdy(rho));
    float r2 = max(rho * rho, 1e-6);
    gAng = vec2(p.x * dpx.y - p.y * dpx.x, p.x * dpy.y - p.y * dpy.x) / r2; // no seam at ang = 0
    float px = 1.0 / max(length(gRho), 1e-7); // buffer px per dial unit (for dashes along a contour)
    vec4 acc = vec4(0.0);
    float ring = smoothstep(R_IN - aa, R_IN + aa, rho) * (1.0 - smoothstep(R_RIM - aa, R_RIM + aa, rho));

    // Pad: the hovered direction (or the centre) is lifted under everything.
    if (uHover > 7.5) {
      acc = over(acc, WHITE, 0.16 * (1.0 - smoothstep(R_IN - aa, R_IN + aa, rho)));
    } else if (uHover > -0.5) {
      float inW = 1.0 - smoothstep(PI / 8.0 - 0.012, PI / 8.0 + 0.012, angDist(ang, uHover * PI / 4.0));
      acc = over(acc, WHITE, 0.07 * inW * ring);
      // How far out you point = how strong: the sector fills up to there.
      float upTo = smoothstep(R_IN - aa, R_IN + aa, rho) * (1.0 - smoothstep(uHoverR - aa, uHoverR + aa, rho));
      acc = over(acc, WHITE, 0.1 * inW * upTo * step(0.001, uHoverR));
    }

    // Fills, back to front: the search population / top 3 (white, faint).
    // Echo layers (1..4) still run but are not drawn: just the gradient.
    for (int i = 6; i < 16; i++) {
      float kind = uKind[i];
      float a = uAlpha[i];
      if (kind < 2.5 || a < 0.003) continue;
      float R = radiusAt(float(i), ang);
      float inside = 1.0 - smoothstep(R - aa, R + aa, rho);
      float hollow = smoothstep(R_IN - 0.02, R_IN + 0.04, rho);
      float t = clamp((rho - R_IN) / max(R - R_IN, 0.05), 0.0, 1.0);
      if (kind < 3.5) {
        // Petals: each sampled option, a whisper of white fill and a hairline.
        acc = over(acc, WHITE, a * 0.55 * inside * hollow * (0.4 + 0.6 * t));
        acc = stroke(acc, contourDist(float(i), rho, ang, R), LINE_HAIR, a * 2.6);
      } else {
        acc = over(acc, WHITE, a * 0.1 * inside * hollow);
      }
    }

    // Live: the feel field, coloured by meaning (feelColor) and lit like a
    // soft surface (the heat is its height), which gives the lobes depth.
    {
      float e = 0.012;
      float h = heatAt(p);
      vec3 n = normalize(vec3(-(heatAt(p + vec2(e, 0.0)) - h) / e, -(heatAt(p + vec2(0.0, e)) - h) / e, 9.0));
      vec3 Ld = normalize(vec3(-0.45, 0.55, 0.7));
      float diff = clamp(dot(n, Ld), 0.0, 1.0);
      float spec = pow(max(dot(reflect(-Ld, n), vec3(0.0, 0.0, 1.0)), 0.0), 18.0);
      vec4 tc = feelColor(ang, h, reachAt(0.0, ang));
      // Lit mostly from the front: a soft highlight on the side facing the
      // light, and only a hint of shade on the slope away from it (a deeper
      // shade there darkened the lobe's outer edge into a band of deeper
      // colour, so it seemed to pool against the ring).
      float relief = 0.95 + 0.1 * smoothstep(0.55, 1.0, diff);
      tc.rgb = min(vec3(1.0), tc.rgb * relief + spec * 0.22 * smoothstep(0.1, 0.5, h));
      acc = over(acc, tc.rgb, tc.a * uAlpha[0]);
    }

    // Outlines on top: the top 3 (solid / dashed / dotted at the regular
    // weight, the previewed one at emphasis), then the ghost (dashed).
    for (int i = 6; i < 16; i++) {
      float a = uAlpha[i];
      if (uKind[i] < 3.5 || a < 0.003) continue;
      float R = radiusAt(float(i), ang);
      float heavy = smoothstep(0.3, 0.9, a);
      acc = strokeStyled(acc, uStyle[i], alongFrom(float(i), ang), uPeriod[i], contourDist(float(i), rho, ang, R),
        mix(LINE_REGULAR, LINE_EMPHASIS, heavy), min(1.0, a * 1.15), px);
    }
    if (uKind[5] > 1.5 && uAlpha[5] > 0.003) {
      float R = radiusAt(5.0, ang);
      float inside = (1.0 - smoothstep(R - aa, R + aa, rho)) * smoothstep(R_IN, R_IN + 0.05, rho);
      acc = over(acc, WHITE, uAlpha[5] * 0.1 * inside);
      float g = dashGap(alongFrom(5.0, ang), uPeriod[5], 0.55, px, LINE_REGULAR);
      acc = strokeDash(acc, contourDist(5.0, rho, ang, R), LINE_REGULAR, uAlpha[5] * 0.95, g);
    }

    // The amount on the pad: an arc across the hovered sector, on top.
    if (uHover > -0.5 && uHover < 7.5 && uHoverR > 0.001) {
      float inW = 1.0 - smoothstep(PI / 8.0 - 0.012, PI / 8.0 + 0.012, angDist(ang, uHover * PI / 4.0));
      acc = stroke(acc, circleDist(rho, uHoverR), LINE_EMPHASIS, inW);
    }

    // Generation progress: only on the fixed outer rim (feelPanel's guides
    // draw the rim itself, the track), clockwise from the top. The done part
    // brightens the rim to the emphasis weight; nothing inside the dial moves.
    if (uProgress > 0.0) {
      float along = mod(PI * 0.5 - ang + TAU, TAU) / TAU;
      float d = circleDist(rho, R_RIM);
      float done = step(along, uProgress);
      acc = over(acc, WHITE, 0.32 * done * lineBloom(d, LINE_EMPHASIS));
      acc = over(acc, WHITE, done * lineCore(d, LINE_EMPHASIS));
    }

    gl_FragColor = acc * uFade;
  }`;

export class FeelDial {
  constructor(size) {
    this.size = size;
    this.cur = Array.from({ length: ROWS }, () => new Float32Array(RES));
    this.goal = Array.from({ length: ROWS }, () => new Float32Array(RES));
    this.speed = new Float32Array(ROWS).fill(9);
    this.data = new Uint8Array(RES * ROWS);
    this.tex = new THREE.DataTexture(this.data, RES, ROWS, THREE.RedFormat, THREE.UnsignedByteType);
    this.tex.wrapS = THREE.RepeatWrapping;
    this.tex.wrapT = THREE.ClampToEdgeWrapping;
    this.tex.magFilter = this.tex.minFilter = THREE.LinearFilter;
    this.tex.generateMipmaps = false;
    this.tex.needsUpdate = true;
    // Arc length along each row's contour (RES samples + the total), for dashes.
    this.arc = new Float32Array((RES + 1) * ROWS);
    this.arcTex = new THREE.DataTexture(this.arc, RES + 1, ROWS, THREE.RedFormat, THREE.FloatType);
    this.arcTex.magFilter = this.arcTex.minFilter = THREE.NearestFilter;
    this.arcTex.generateMipmaps = false;
    this.arcTex.needsUpdate = true;

    this.uniforms = {
      uData: { value: this.tex },
      uArc: { value: this.arcTex },
      uAnchor: { value: 0 },
      uKind: { value: new Array(ROWS).fill(0) },
      uAlpha: { value: new Array(ROWS).fill(0) },
      uStyle: { value: new Array(ROWS).fill(0) },
      uPeriod: { value: new Array(ROWS).fill(DASH_PERIOD.ghost) },
      uHover: { value: -1 },
      uHoverR: { value: 0 },
      uProgress: { value: -1 },
      uTime: { value: 0 },
      uFade: { value: 0 },
      uLinePR: lineUniforms.uLinePR, // shared, kept current by syncLines()
    };
    this.alphaGoal = new Array(ROWS).fill(0);
    this.uniforms.uKind.value[LAYER.LIVE] = 1;
    this.alphaGoal[LAYER.LIVE] = 1;

    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size),
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: vert,
        fragmentShader: frag,
        transparent: true,
        premultipliedAlpha: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.mesh.frustumCulled = false;
    this.echoClock = 0;
    this.dashN = new Array(ROWS).fill(0); // dashes round each row's contour (0 = not set yet)
    // The direction the dashes are laid out from (the picked one). It glides
    // there the short way round, so the dashes flow to a new pick, not jump.
    this.anchorGoal = 0;
  }

  /** Lay the dashes out from this angle (radians on the dial). */
  setAnchor(ang) {
    this.anchorGoal = ang;
  }

  /**
   * A whole number of dashes round a row's contour, so they meet without a
   * stub where the pattern closes. The count only changes once the contour
   * has grown or shrunk well past it (no flicker between two counts), and
   * the period eases to its new length, so dashes stretch rather than pop.
   */
  #dashPeriod(r, total, dt) {
    const u = this.uniforms;
    const kind = u.uKind.value[r], style = u.uStyle.value[r];
    const base = r === LAYER.GHOST ? DASH_PERIOD.ghost
      : kind === KIND.OPTION && style === 1 ? DASH_PERIOD.dashed
        : kind === KIND.OPTION && style === 2 ? DASH_PERIOD.dotted : 0;
    if (!base || total <= 0) return;
    const ideal = total / base;
    let n = this.dashN[r];
    const fresh = !n || u.uAlpha.value[r] < 0.02; // unseen: no need to ease
    if (fresh || Math.abs(ideal - n) > 0.7) n = this.dashN[r] = Math.max(6, Math.round(ideal));
    const goal = total / n;
    const p = u.uPeriod.value;
    p[r] = fresh ? goal : p[r] + (goal - p[r]) * (1 - Math.exp(-dt * 14));
  }

  /** Set where a layer's contour should go (it eases there). */
  set(row, reach, { snap = false, speed = 9 } = {}) {
    if (reach) this.goal[row].set(reach);
    else this.goal[row].fill(0);
    this.speed[row] = speed;
    if (snap) this.cur[row].set(this.goal[row]);
  }

  /** style (options only): 0 solid, 1 dashed, 2 dotted. */
  layer(row, kind, alpha, style = null) {
    this.uniforms.uKind.value[row] = kind;
    this.alphaGoal[row] = alpha;
    if (style != null) this.uniforms.uStyle.value[row] = style;
  }

  /** Fade every extra layer out (and the ghost). */
  clearExtras() {
    for (let r = LAYER.GHOST; r < ROWS; r++) this.alphaGoal[r] = 0;
  }

  update(dt, time) {
    const u = this.uniforms;
    u.uTime.value = time;
    u.uFade.value += (1 - u.uFade.value) * (1 - Math.exp(-dt * 4));
    const da = Math.atan2(Math.sin(this.anchorGoal - u.uAnchor.value), Math.cos(this.anchorGoal - u.uAnchor.value));
    u.uAnchor.value = (u.uAnchor.value + da * (1 - Math.exp(-dt * 10)) + Math.PI * 2) % (Math.PI * 2);

    // Echoes: the live contour a moment ago, re-sampled a few times a second.
    this.echoClock += dt;
    if (this.echoClock > 0.11) {
      this.echoClock = 0;
      for (let r = LAYER.GHOST - 1; r > LAYER.ECHO; r--) this.goal[r].set(this.goal[r - 1]);
      this.goal[LAYER.ECHO].set(this.cur[LAYER.LIVE]);
      for (let r = LAYER.ECHO; r < LAYER.GHOST; r++) {
        u.uKind.value[r] = KIND.ECHO;
        this.alphaGoal[r] = 0.32 - 0.07 * (r - LAYER.ECHO);
      }
    }

    for (let r = 0; r < ROWS; r++) {
      const a = u.uAlpha.value[r];
      u.uAlpha.value[r] = a + (this.alphaGoal[r] - a) * (1 - Math.exp(-dt * 7));
      const k = 1 - Math.exp(-dt * this.speed[r]);
      const cur = this.cur[r], goal = this.goal[r];
      const off = r * RES;
      const lo = r === LAYER.GHOST ? GHOST_LO : 0; // see reachAt in the shader
      for (let i = 0; i < RES; i++) {
        cur[i] += (goal[i] - cur[i]) * k;
        this.data[off + i] = Math.round(Math.min(1, Math.max(0, (cur[i] - lo) / (1 - lo))) * 255);
      }
      // Arc length of the contour as drawn (8-bit reach, linear between samples).
      const radius = (b) => R0 + (lo + (b / 255) * (1 - lo)) * (RMAX - R0);
      const dA = (Math.PI * 2) / RES;
      const ao = r * (RES + 1);
      this.arc[ao] = 0;
      for (let i = 0; i < RES; i++) {
        const ra = radius(this.data[off + i]), rb = radius(this.data[off + ((i + 1) % RES)]);
        this.arc[ao + i + 1] = this.arc[ao + i] + Math.hypot(0.5 * (ra + rb) * dA, rb - ra);
      }
      this.#dashPeriod(r, this.arc[ao + RES], dt);
    }
    this.tex.needsUpdate = true;
    this.arcTex.needsUpdate = true;
  }
}
