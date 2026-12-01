import * as THREE from 'three';
import { RES, DIAL_R } from './generate/feelField.js';
import { LINE_GLSL, lineUniforms } from './ui/lines.js';

/**
 * The feel dial: a spider diagram drawn by one fragment shader.
 *
 * Angle = the feel plane of the pad (Brighter right, Roomier up, Dimmer left,
 * Cozier down, the mixes between). Radius = how strongly that feel is present.
 * A neutral room is a calm ring; every lean grows a thermal lobe.
 *
 * Each layer is one contour (RES radii) in a row of a small data texture:
 *   0       live: what you feel from here (the thermal gradient, the one
 *           coloured thing in the UI)
 *   1..4    echoes of the live contour a moment ago (kept, not drawn)
 *   5       ghost: where a hovered feel would take it (dashed)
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

const vert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const frag = /* glsl */ `
  uniform sampler2D uData;
  uniform float uKind[16];
  uniform float uAlpha[16];
  uniform float uStyle[16]; // options: 0 solid, 1 dashed, 2 dotted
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
  const vec3 WHITE = vec3(1.0);

  float reachAt(float layer, float ang) {
    return texture2D(uData, vec2(ang / TAU + 0.5 / ${RES.toFixed(1)}, (layer + 0.5) / 16.0)).r;
  }
  float radiusAt(float layer, float ang) { return R0 + reachAt(layer, ang) * (RMAX - R0); }

  // Premultiplied "over".
  vec4 over(vec4 dst, vec3 c, float a) { return vec4(c * a, a) + dst * (1.0 - a); }

  // Thermal / spectral ramp: peach haze -> orange -> pink -> blue -> lilac -> yellow core.
  vec4 thermal(float h) {
    vec3 c0 = vec3(1.000, 0.878, 0.808);
    vec3 c1 = vec3(1.000, 0.584, 0.345);
    vec3 c2 = vec3(0.976, 0.627, 0.769);
    vec3 c3 = vec3(0.373, 0.592, 1.000);
    vec3 c4 = vec3(0.890, 0.784, 0.965);
    vec3 c5 = vec3(1.000, 0.937, 0.502);
    vec3 c = c0;
    c = mix(c, c1, smoothstep(0.10, 0.32, h));
    c = mix(c, c2, smoothstep(0.34, 0.50, h));
    c = mix(c, c3, smoothstep(0.50, 0.66, h));
    c = mix(c, c4, smoothstep(0.70, 0.84, h));
    c = mix(c, c5, smoothstep(0.84, 0.98, h));
    return vec4(c, smoothstep(0.015, 0.20, h) * 0.94);
  }

  float angDist(float a, float b) { return abs(mod(a - b + PI, TAU) - PI); }

  // Heat of the live layer at a point: a soft band between the hollow and
  // the contour, hotter where the contour reaches further.
  float heatAt(vec2 q) {
    float rho = length(q);
    float ang = atan(q.y, q.x);
    if (ang < 0.0) ang += TAU;
    float R = radiusAt(0.0, ang);
    float reach = (R - R0) / (RMAX - R0);
    float inside = 1.0 - smoothstep(R - 0.02, R + 0.04, rho);
    float hollow = smoothstep(R_IN - 0.03, R_IN + 0.07, rho);
    float t = clamp((rho - R_IN) / max(R - R_IN, 0.05), 0.0, 1.3);
    float bell = exp(-pow((t - 0.55) / 0.5, 2.0));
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

  // Option identity without colour: 0 solid, 1 dashed, 2 dotted.
  float pattern(float style, float ang) {
    if (style < 0.5) return 1.0;
    if (style < 1.5) return step(0.38, fract(ang * 16.0 / PI));
    float f = abs(fract(ang * 36.0 / PI) - 0.5);
    return 1.0 - smoothstep(0.16, 0.26, f);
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
    vec4 acc = vec4(0.0);
    float ring = smoothstep(R_IN - aa, R_IN + aa, rho) * (1.0 - smoothstep(0.985 - aa, 0.985 + aa, rho));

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

    // Live: the thermal field, lit like a soft surface (the heat is its
    // height), which gives the lobes their depth.
    {
      float e = 0.012;
      float h = heatAt(p);
      vec3 n = normalize(vec3(-(heatAt(p + vec2(e, 0.0)) - h) / e, -(heatAt(p + vec2(0.0, e)) - h) / e, 7.0));
      vec3 Ld = normalize(vec3(-0.45, 0.55, 0.7));
      float diff = clamp(dot(n, Ld), 0.0, 1.0);
      float spec = pow(max(dot(reflect(-Ld, n), vec3(0.0, 0.0, 1.0)), 0.0), 18.0);
      vec4 tc = thermal(h);
      tc.rgb = min(vec3(1.0), tc.rgb * (0.8 + 0.26 * diff) + spec * 0.28 * smoothstep(0.1, 0.5, h));
      acc = over(acc, tc.rgb, tc.a * uAlpha[0]);
    }

    // Outlines on top: the top 3 (solid / dashed / dotted at the regular
    // weight, the previewed one at emphasis), then the ghost (dashed).
    for (int i = 6; i < 16; i++) {
      float a = uAlpha[i];
      if (uKind[i] < 3.5 || a < 0.003) continue;
      float R = radiusAt(float(i), ang);
      float heavy = smoothstep(0.3, 0.9, a);
      acc = stroke(acc, contourDist(float(i), rho, ang, R), mix(LINE_REGULAR, LINE_EMPHASIS, heavy), min(1.0, a * 1.15), pattern(uStyle[i], ang));
    }
    if (uKind[5] > 1.5 && uAlpha[5] > 0.003) {
      float R = radiusAt(5.0, ang);
      float inside = (1.0 - smoothstep(R - aa, R + aa, rho)) * smoothstep(R_IN, R_IN + 0.05, rho);
      acc = over(acc, WHITE, uAlpha[5] * 0.1 * inside);
      float dash = step(0.45, fract(ang * 24.0 / PI));
      acc = stroke(acc, contourDist(5.0, rho, ang, R), LINE_REGULAR, uAlpha[5] * 0.95, dash);
    }

    // The amount on the pad: an arc across the hovered sector, on top.
    if (uHover > -0.5 && uHover < 7.5 && uHoverR > 0.001) {
      float inW = 1.0 - smoothstep(PI / 8.0 - 0.012, PI / 8.0 + 0.012, angDist(ang, uHover * PI / 4.0));
      acc = stroke(acc, circleDist(rho, uHoverR), LINE_EMPHASIS, inW);
    }

    // Generation progress around the rim.
    if (uProgress > -0.5) {
      float along = mod(PI * 0.5 - ang + TAU, TAU) / TAU;
      // a faint hairline track, the done part at emphasis
      float d = circleDist(rho, RMAX);
      acc = over(acc, WHITE, 0.22 * lineCore(d, LINE_HAIR));
      acc = stroke(acc, d, LINE_EMPHASIS, 1.0, step(along, uProgress));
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

    this.uniforms = {
      uData: { value: this.tex },
      uKind: { value: new Array(ROWS).fill(0) },
      uAlpha: { value: new Array(ROWS).fill(0) },
      uStyle: { value: new Array(ROWS).fill(0) },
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
      for (let i = 0; i < RES; i++) {
        cur[i] += (goal[i] - cur[i]) * k;
        this.data[off + i] = Math.round(Math.min(1, Math.max(0, cur[i])) * 255);
      }
    }
    this.tex.needsUpdate = true;
  }
}
