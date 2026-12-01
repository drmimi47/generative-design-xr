import * as THREE from 'three';
import { SUN_GLSL, daylightUniforms, MAX_OPEN } from './sunlight.js';
import { LINE_GLSL, lineUniforms } from './ui/lines.js';

export { daylightUniforms };
export const MAX_WINDOWS = MAX_OPEN;

/**
 * Shared uniforms: every surface reads the same hover / selection points so
 * the measurement grid flows naturally across corners (3D distance falloff).
 */
export const surfaceUniforms = {
  uHover: { value: new THREE.Vector3() },
  uHoverAmt: { value: 0 },
  uSelect: { value: new THREE.Vector3() },
  uSelectAmt: { value: 0 },
  // UI chrome is colourless now: the measurement grid reveal is white.
  uAccent: { value: new THREE.Color(1, 1, 1) },
  // ---- projected reticle (laser.js drives these; see ringMark below) ----
  uRingEye: { value: new THREE.Vector3() },     // the projector (hand / virtual)
  uRingDir: { value: new THREE.Vector3(0, 0, -1) }, // projector -> hit point
  uRingAng: { value: 0.05 },   // angular radius (rad)
  uRingAmt: { value: 0 },      // 0..1 visibility
  uPulseAng: { value: 0.05 },  // select pulse: expanding ring
  uPulseAmt: { value: 0 },
  uLinePR: lineUniforms.uLinePR, // buffer px per CSS px (ui/lines.js): ring + grid widths
  // ---- end projected reticle ----
};

/**
 * The room's surfaces, lit only by daylight through the openings (no scene
 * lights): darkness is the canvas, the openings are the subject.
 *
 *   ambient  = sky seen through every opening (Lambert's contour integral,
 *              per pixel, for the surface's own normal) + the engine's
 *              uniform reflected component + bounced sun;
 *   sun      = exact direct-sun patches (see sunlight.js), crisp with the
 *              sun's real penumbra;
 *   floor    = the daylight factor on the work plane (what the engine scores,
 *              also the L map); plain matte, no texture or gloss (arctic look);
 *   ghost    = an unbuilt surface (uGhost 0..1): a faint cool translucent plane.
 * Per-surface uniforms live on mat.userData.local so the room can move walls.
 */

const VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vOpen;
  #ifdef REVEAL
  attribute float aOpen;
  #endif
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorldPos = w.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    #ifdef REVEAL
    vOpen = aOpen;
    #else
    vOpen = -1.0;
    #endif
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const FRAG = /* glsl */ `
  #include <common>
  ${SUN_GLSL}
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vOpen;
  uniform vec3 uHover; uniform float uHoverAmt;
  uniform vec3 uSelect; uniform float uSelectAmt;
  uniform vec3 uAccent;
  uniform vec3 uOrigin; uniform vec3 uAxisU; uniform vec3 uAxisV;
  uniform vec2 uSize; uniform float uGhost; uniform float uBaseGrid;
  uniform vec3 uColor; uniform vec3 uNormal; uniform int uFace;
  uniform float uGloss; uniform vec3 uWallAlbedo;
  // ---- projected reticle (laser.js) ----
  uniform vec3 uRingEye; uniform vec3 uRingDir;
  uniform float uRingAng; uniform float uRingAmt;
  uniform float uPulseAng; uniform float uPulseAmt;
  uniform float uLinePR;
  ${LINE_GLSL}
  // A white ring cast by a projector at uRingEye along uRingDir: every point
  // whose angle off that axis is uRingAng. The projector is off the eye (the
  // hand), so the ring bends across corners, reveals and the floor like real
  // projected light. w is the line weight in CSS px (ui/lines.js), measured
  // on screen (the angle's true screen gradient, so it is as heavy at 45 deg).
  // Returns (crisp white core, white bloom, very wide faint dark diffusion),
  // the glow scaled to the stroke: pure white that reads luminous.
  vec3 ringMark(vec3 p, float ang, float w) {
    vec3 v = p - uRingEye;
    float along = dot(v, uRingDir);
    float th = atan(length(cross(v, uRingDir)), along); // no early-out: derivatives need uniform flow
    float g = clamp(length(vec2(dFdx(th), dFdy(th))), 1e-6, 0.05);
    float d = abs(th - ang) / g; // buffer px from the ring's centre line
    return vec3(lineCore(d, w), lineBloom(d, w), lineDiffuse(d, w)) * step(0.0, along);
  }
  // ---- end projected reticle ----

  // Analytic ambient occlusion for a box room: every edge of every surface
  // meets a perpendicular surface, so all edges get the same soft falloff.
  float edgeAO(float d) { return 1.0 - 0.22 * exp(-d / 0.5) - 0.1 * exp(-d / 0.05); }

  // Grid lines w CSS px wide (ui/lines.js), at their true screen width.
  float gridLine(vec2 p, float spacing, float w) {
    vec2 g = p / spacing;
    vec2 gx = dFdx(g), gy = dFdy(g);
    vec2 fw = max(sqrt(gx * gx + gy * gy), vec2(1e-5));
    vec2 l = abs(fract(g - 0.5) - 0.5) / fw; // buffer px to each line
    return max(lineCore(l.x, w), lineCore(l.y, w));
  }
  // Physical-width joints (w metres) that fade out instead of aliasing.
  float joints(vec2 p, float s, float w) {
    vec2 d = abs(fract(p / s - 0.5) - 0.5) * s;
    vec2 fw = max(fwidth(p), vec2(1e-5));
    vec2 l = clamp((w * 0.5 + fw * 0.5 - d) / fw, 0.0, 1.0) * min(vec2(1.0), w / fw);
    return max(l.x, l.y);
  }

  // Dim (deep blue) -> adequate 2 % (green) -> bright 5 % (amber) -> white.
  vec3 dfRamp(float df) {
    vec3 c0 = vec3(0.09, 0.13, 0.27), c1 = vec3(0.13, 0.48, 0.55), c2 = vec3(0.55, 0.76, 0.36);
    vec3 c3 = vec3(1.0, 0.72, 0.20), c4 = vec3(1.0, 0.97, 0.90);
    if (df < 1.0) return mix(c0, c1, df);
    if (df < 2.0) return mix(c1, c2, df - 1.0);
    if (df < 5.0) return mix(c2, c3, (df - 2.0) / 3.0);
    return mix(c3, c4, clamp((df - 5.0) / 5.0, 0.0, 1.0));
  }
  float isoLine(float v, float level) {
    float w = max(fwidth(v), 1e-4);
    return 1.0 - smoothstep(0.0, w * 1.6, abs(v - level));
  }

  void main() {
    vec3 p = vWorldPos;
    vec3 rel = p - uOrigin;
    vec2 suv = vec2(dot(rel, uAxisU), dot(rel, uAxisV));
    float aa = min(length(fwidth(p)), 0.05) * 0.7;

    // Measurement grid around the laser / selection.
    // Both hairlines; the metre lines read by strength, not weight.
    float minor = gridLine(suv, 0.25, LINE_HAIR);
    float major = gridLine(suv, 1.0, LINE_HAIR);
    float g = max(minor * 0.6, major);
    float dh = distance(p, uHover);
    float hover = uHoverAmt * (1.0 - smoothstep(0.35, 1.6, dh));
    float ds = distance(p, uSelect);
    float sel = uSelectAmt * (1.0 - smoothstep(0.25, 1.1, ds));
    float reveal = max(hover, sel * 0.75);

    // Material: none on purpose ("arctic" model look, like Rhino / 3ds Max).
    // One plain matte albedo, so the space reads as form and light, not as
    // concrete or any particular construction.
    vec3 albedo = uColor;

    vec3 col = vec3(0.0);
    float df = 0.0;
    if (uGhost < 0.999) {
      #if defined(REVEAL)
      vec3 n = normalize(vNormal);
      int k = int(floor(vOpen + 0.5));
      bool own = vOpen > -0.5 && k < uOpCount;
      // A reveal sees the sky through its own outer aperture (the glass).
      df = own ? 100.0 * uTau * vfRect(p + n * 0.002, n, opFace(k), uOpOut[k], faceT(opFace(k))) : (n.y > 0.5 ? 100.0 : 45.0);
      df += uIRC;
      float sun = own ? sunReveal(p + n * 0.002, k, aa) : uSunAmt;
      float ao = 1.0, open = 0.0;
      #elif defined(FLOOR)
      vec3 n = vec3(0.0, 1.0, 0.0);
      df = daylightAt(vec3(p.x, uWorkPlane, p.z));
      float sun = sunAt(p + n * 0.002, aa);
      float ao = edgeAO(suv.x) * edgeAO(uSize.x - suv.x) * edgeAO(suv.y) * edgeAO(uSize.y - suv.y);
      float open = openSky(p + n * 0.002, n, 5);
      #else
      vec3 n = uNormal;
      df = 100.0 * uTau * skyView(p + n * 0.002, n, uFace) + uIRC;
      float sun = sunAt(p + n * 0.002, aa);
      float ao = edgeAO(suv.x) * edgeAO(uSize.x - suv.x) * edgeAO(suv.y) * edgeAO(uSize.y - suv.y);
      float open = openSky(p + n * 0.002, n, uFace);
      #endif
      float E = (uAmbBase + uSkyE * (df * 0.01 + uGhostSky * open) + uBounce) * ao;
      col = albedo * (E + sun * max(dot(n, uSunDir), 0.0) * uSunE);

      // Matte everywhere: no floor reflection (it mirrored the half-ghost wall
      // under design and made the floor look see-through).
    }

    // permanent faint grid (floor)
    col *= 1.0 - uBaseGrid * major;
    // revealed grid (white hairlines, like the rest of the UI) + a soft lift
    // of the selected area
    col = mix(col, uAccent * 0.45, g * reveal * 0.28);
    col += uAccent * 0.03 * sel * (1.0 - smoothstep(0.0, 0.9, ds));

    // Ghost: an unbuilt surface reads as a faint, cool translucent plane.
    float ghostGrid = max(minor * 0.3, major * 0.75);
    // Eased, so a half-ghost (the surface under design) stays mostly built
    // and dark, and its openings read as light.
    col = mix(col, vec3(0.42, 0.47, 0.54), uGhost * uGhost);
    float alpha = mix(1.0, 0.13 + ghostGrid * 0.22 + g * reveal * 0.5, smoothstep(0.2, 1.0, uGhost));

    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #ifdef FLOOR
    // False-colour daylight map (L), in display space so it stays legible.
    float iso = max(isoLine(df, 2.0), isoLine(df, 5.0));
    gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(dfRamp(df), 1.0)).rgb, uDayMap * 0.92);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.06), uDayMap * iso * 0.85);
    #endif

    // ---- projected reticle (laser.js), in display space, over everything ----
    if (uRingAmt > 0.002 || uPulseAmt > 0.002) {
      vec3 r = ringMark(p, uRingAng, LINE_REGULAR) * uRingAmt;
      vec3 q = ringMark(p, uPulseAng, LINE_REGULAR) * uPulseAmt;
      vec3 m = max(r, q);
      float lit = max(m.x, 0.3 * m.y);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.0), 0.12 * m.z);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0), lit);
      gl_FragColor.a = max(gl_FragColor.a, max(lit, 0.12 * m.z));
    }
    // ---- end projected reticle ----
  }
`;

const KIND_DEFINE = { floor: 'FLOOR', wall: 'WALL', ceiling: 'CEILING', reveal: 'REVEAL' };

/**
 * kind: 'floor' | 'wall' | 'ceiling' | 'reveal'; face: 0..4 (see sunlight.js),
 * so a wall does not "see" its own openings.
 */
export function createSurfaceMaterial({ color, kind = 'wall', face = -1, baseGrid = 0, transparent = false, gloss = 0 }) {
  const local = {
    uOrigin: { value: new THREE.Vector3() },
    uAxisU: { value: new THREE.Vector3(1, 0, 0) },
    uAxisV: { value: new THREE.Vector3(0, 1, 0) },
    uBaseGrid: { value: baseGrid },
    uSize: { value: new THREE.Vector2(1, 1) },
    uGhost: { value: 0 },
    uColor: { value: new THREE.Color().setStyle(color, THREE.LinearSRGBColorSpace) },
    uNormal: { value: new THREE.Vector3(0, 1, 0) },
    uFace: { value: face },
    uGloss: { value: gloss },
    uWallAlbedo: { value: new THREE.Color(0.5, 0.5, 0.5) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...surfaceUniforms, ...daylightUniforms, ...local },
    vertexShader: VERT,
    fragmentShader: FRAG,
    defines: { [KIND_DEFINE[kind]]: '' },
    transparent,
    side: kind === 'reveal' ? THREE.DoubleSide : THREE.FrontSide,
  });
  mat.userData.local = local;
  return mat;
}
