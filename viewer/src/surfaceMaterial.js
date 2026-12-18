import * as THREE from 'three';
import { SUN_GLSL, daylightUniforms, MAX_OPEN } from './sunlight.js';
import { LINE_GLSL, lineUniforms } from './ui/lines.js';

export { daylightUniforms };
export const MAX_WINDOWS = MAX_OPEN;

/**
 * Shared uniforms: every surface reads the same hover point so
 * the measurement grid flows naturally across corners (3D distance falloff).
 */
export const surfaceUniforms = {
  uHover: { value: new THREE.Vector3() },
  uHoverAmt: { value: 0 },
  // UI chrome is colourless now: the measurement grid reveal is white.
  uAccent: { value: new THREE.Color(1, 1, 1) },
  // ---- projected reticle (laser.js drives these; see ringMark below) ----
  uRingEye: { value: new THREE.Vector3() },     // the projector (hand / virtual)
  uRingDir: { value: new THREE.Vector3(0, 0, -1) }, // projector -> hit point
  uRingAng: { value: 0.05 },   // angular radius (rad)
  uRingAmt: { value: 0 },      // 0..1 visibility
  uPulseAng: { value: 0.05 },  // select pulse: expanding ring
  uPulseAmt: { value: 0 },
  // ---- see-through near walls (walk-through world; main.js eases it on / off) ----
  uSeeOn: { value: 0 },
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
  uniform vec3 uAccent;
  uniform vec3 uOrigin; uniform vec3 uAxisU; uniform vec3 uAxisV;
  uniform vec2 uSize; uniform float uGhost; uniform float uBaseGrid;
  uniform vec3 uColor; uniform vec3 uNormal; uniform int uFace;
  uniform float uGloss; uniform vec3 uWallAlbedo;
  uniform int uPatType; uniform vec4 uPat; // material line drawing (generate/materials.js)
  uniform int uTexType; uniform vec3 uTex; // material texture: (amount, unit variation, light joints)
  uniform float uPresence; uniform float uSee; uniform float uSeeOn;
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

  // ---- materials (generate/materials.js): thin joint lines, like a drawing ----
  // One family of joints across x, every s metres, w metres wide; fw = the
  // coordinate's screen derivative. Fades out instead of aliasing far away.
  float jl(float x, float s, float w, float fw) {
    fw = max(fw, 1e-5);
    float d = abs(fract(x / s - 0.5) - 0.5) * s;
    return clamp((w * 0.5 + fw * 0.5 - d) / fw, 0.0, 1.0) * min(1.0, w / fw);
  }
  float matHash(float n) { return fract(sin(n * 12.9898 + 4.1414) * 43758.5453); }
  // Units l x h laid in courses, each course shifted (running bond, or random for ashlar).
  float coursed(vec2 p, vec2 fw, float l, float h, float w, bool irregular) {
    float row = floor(p.y / h);
    float shift = irregular ? matHash(row) * l : mod(row, 2.0) * 0.5 * l;
    return max(jl(p.y, h, w, fw.y), jl(p.x + shift, l, w, fw.x));
  }
  // The line drawing for pattern type t with parameters k = (a, b, w, strength),
  // in surface metres p (u along, v up). 0 = no line, 1 = a full joint.
  float matPattern(vec2 p, int t, vec4 k) {
    if (t == 0) return 0.0;
    vec2 fw = fwidth(p);
    float a = k.x, b = k.y, w = k.z;
    if (t == 1) return jl(p.x, a, w, fw.x);                                   // board joints
    if (t == 2) {                                                             // formwork + tie holes
      float j = max(jl(p.x, a, w, fw.x), jl(p.y, b, w, fw.y));
      vec2 q = (fract(p / 0.6) - 0.5) * 0.6;
      float tie = 1.0 - smoothstep(0.011, 0.011 + max(fw.x, fw.y) * 1.5, length(q));
      return max(j, tie * 0.8);
    }
    if (t == 3) return coursed(p, fw, a, b, w, false);                        // brick / block bond
    if (t == 4) return coursed(p, fw, a, b, w, true);                         // ashlar stone
    if (t == 5) {                                                             // planks, staggered ends
      float col = floor(p.x / a);
      return max(jl(p.x, a, w, fw.x), jl(p.y + matHash(col) * b, b, w, fw.y));
    }
    if (t == 6) {                                                             // CLT: lamellas + panel joints
      float col = floor(p.x / a);
      float lam = max(jl(p.x, a, w * 0.6, fw.x), jl(p.y + matHash(col) * 1.8, 1.8, w * 0.6, fw.y)) * 0.4;
      return max(lam, jl(p.x, b, w * 2.0, fw.x));
    }
    if (t == 7) return max(jl(p.x, a, w, fw.x), jl(p.y, b, w, fw.y));         // steel panels
    if (t == 8) {                                                             // bamboo culms + nodes
      float col = floor(p.x / a);
      return max(jl(p.x, a, w, fw.x), jl(p.y + matHash(col) * b, b, w * 1.5, fw.y) * 0.7);
    }
    if (t == 9) {                                                             // rammed-earth strata + lifts
      float y = p.y + 0.025 * sin(p.x * 1.7 + 3.0 * matHash(floor(p.y / a)));
      return max(jl(y, a, w, fw.y) * 0.6, jl(p.y, b, w * 2.0, fw.y));
    }
    return 0.0;
  }
  // How much each unit (a brick, a board, a panel, a layer) differs in shade
  // from the next: -1..1, constant over the unit. Follows the joint pattern.
  float unitTone(vec2 p, int t, vec4 k) {
    float a = k.x, b = k.y;
    if (t == 3 || t == 4) {
      float row = floor(p.y / b);
      float shift = t == 4 ? matHash(row) * a : mod(row, 2.0) * 0.5 * a;
      return hash12(vec2(floor((p.x + shift) / a), row)) * 2.0 - 1.0;
    }
    if (t == 5 || t == 6 || t == 8) return hash12(vec2(floor(p.x / a), 7.0)) * 2.0 - 1.0;
    if (t == 7) return hash12(vec2(floor(p.x / a), floor(p.y / b))) * 2.0 - 1.0;
    if (t == 2) return hash12(vec2(floor(p.x / a), floor(p.y / b) + 3.0)) * 2.0 - 1.0; // formwork pours
    return 0.0;
  }
  // The surface's character, about -1..1: texture type t. Fine detail fades
  // out with distance (fine), so it never shimmers.
  float texTone(vec2 p, int t, vec4 k) {
    if (t == 0) return 0.0;
    vec2 fw = fwidth(p);
    float fine = 1.0 - smoothstep(0.003, 0.02, max(fw.x, fw.y));
    if (t == 1) return (vnoise(p * 1.4) - 0.5) * 1.6 + (vnoise(p * 7.0) - 0.5) * 0.8 * fine; // concrete mottling
    if (t == 2) {                                                                          // wood grain along the board
      float col = floor(p.x / k.x);
      float g = vnoise(vec2(p.x * 55.0, p.y * 1.6 + col * 9.1));
      return ((g - 0.5) * 2.0 + (vnoise(vec2(p.x * 160.0, p.y * 3.0)) - 0.5) * 0.8 * fine) * mix(0.35, 1.0, fine);
    }
    if (t == 3) return (vnoise(vec2(p.x * 70.0, p.y * 0.7)) - 0.5) * 2.0 * mix(0.3, 1.0, fine); // brushed steel
    if (t == 4) {                                                                          // round culms, shaded
      float x = fract(p.x / k.x) * 2.0 - 1.0;
      return 0.7 - 2.0 * x * x;
    }
    if (t == 5) {                                                                          // rammed-earth layers
      float y = p.y + 0.025 * sin(p.x * 1.7 + 3.0 * matHash(floor(p.y / k.x)));
      return (hash12(vec2(floor(y / k.x), 5.0)) * 2.0 - 1.0) * 1.3 + (vnoise(p * 9.0) - 0.5) * 0.6 * fine;
    }
    if (t == 6) return (vnoise(p * 3.5) - 0.5) * 1.6 + (vnoise(p * 14.0) - 0.5) * 0.7 * fine; // mycelium: soft blotches
    if (t == 7) return (vnoise(p * 45.0) - 0.5) * 2.4 * fine + (vnoise(p * 4.0) - 0.5) * 0.4; // speckle (aggregate, fibres)
    return 0.0;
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

  // See-through: walking up to a wall, a soft oval around the point of the
  // wall nearest to you clears (more the closer you are), so the next room
  // shows through and invites you on. Organic like the dial's gradient: a
  // gaussian oval, slowly warped by smooth noise (no hard edge, no flicker).
  // Computed from the camera on every surface that has it (this room's and
  // the neighbours' walls alike), so it never jumps when you change rooms.
  float seeThrough(vec3 p) {
    vec3 rel = cameraPosition - uOrigin;
    float cu = dot(rel, uAxisU);
    float u = clamp(cu, 0.0, uSize.x);
    float dist = length(vec2(dot(rel, uNormal), cu - u)); // you -> the wall, on the plan
    float near = 1.0 - smoothstep(0.3, 2.6, dist);
    if (near <= 0.0) return 0.0;
    near = near * near * (3.0 - 2.0 * near);
    vec3 q = p - uOrigin;
    vec2 at = vec2(dot(q, uAxisU), dot(q, uAxisV));
    vec2 c = vec2(u, clamp(cameraPosition.y - 0.2, 0.0, uSize.y));
    vec2 d = (at - c) / (vec2(0.85, 1.15) * (0.75 + 0.45 * near));
    float w = vnoise(at * 1.1 + vec2(uTime * 0.06, -uTime * 0.045)) - 0.5;
    return near * exp(-1.6 * dot(d, d) * (1.0 + 0.45 * w));
  }

  void main() {
    vec3 p = vWorldPos;
    vec3 rel = p - uOrigin;
    vec2 suv = vec2(dot(rel, uAxisU), dot(rel, uAxisV));
    float aa = min(length(fwidth(p)), 0.05) * 0.7;

    // Measurement grid around the laser.
    // Both hairlines; the metre lines read by strength, not weight.
    float minor = gridLine(suv, 0.25, LINE_HAIR);
    float major = gridLine(suv, 1.0, LINE_HAIR);
    float g = max(minor * 0.6, major);
    float dh = distance(p, uHover);
    float hover = uHoverAmt * (1.0 - smoothstep(0.35, 1.6, dh));
    float reveal = hover;

    // Material: by default none ("arctic" model look, like Rhino / 3ds Max):
    // one plain matte albedo, so the space reads as form and light. A surface
    // given a material (generate/materials.js) gets its colour in uColor, its
    // joints (uPatType / uPat) and its texture and unit-to-unit shading
    // (uTexType / uTex).
    float pat = matPattern(suv, uPatType, uPat) * uPat.w;
    float tone = uTex.x * texTone(suv, uTexType, uPat) + uTex.y * unitTone(suv, uPatType, uPat);
    // Joints: mortar lighter than the units (brick, stone), else a darker line.
    vec3 jointCol = uTex.z > 0.5 ? vec3(0.62, 0.6, 0.56) : uColor * 0.4;
    vec3 albedo = mix(uColor * clamp(1.0 + tone, 0.4, 1.6), jointCol, pat);

    vec3 col = vec3(0.0);
    float df = 0.0;
    if (uGhost < 0.999) {
      #if defined(REVEAL)
      vec3 n = normalize(vNormal);
      int k = int(floor(vOpen + 0.5));
      bool own = vOpen > -0.5 && k < uOpCount;
      float sun, ao = 1.0, open = 0.0;
      if (vOpen < -2.5) {
        // A wall's inner face carried on past the corner: lit as that wall is
        // (its sky through the room's openings, its sun patches, the corner's AO).
        df = 100.0 * uTau * skyView(p + n * 0.002, n, uFace) + uIRC;
        sun = sunAt(p + n * 0.002, aa);
        ao = edgeAO(0.0);
        open = openSky(p + n * 0.002, n, uFace);
      } else {
        // A reveal sees the sky through its own outer aperture (the glass).
        df = own ? 100.0 * uTau * vfRect(p + n * 0.002, n, opFace(k), uOpOut[k], faceT(opFace(k))) : (n.y > 0.5 ? 100.0 : 45.0);
        df += uIRC;
        sun = own ? sunReveal(p + n * 0.002, k, aa) : uSunAmt;
      }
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

      // Matte everywhere: no floor reflection (it mirrored ghost walls and
      // made the floor look see-through).
    }

    // permanent faint grid (floor)
    col *= 1.0 - uBaseGrid * major;
    // revealed grid (white hairlines, like the rest of the UI)
    col = mix(col, uAccent * 0.45, g * reveal * 0.28);

    // Ghost: an unbuilt surface reads as a light white veil with a fine cool
    // grid: the room's boundary, easy to see and walk through. Near a wall you
    // walk up to, a soft oval of it clears (see seeThrough); a built wall only
    // thins a little there (it still reads as built).
    float see = uSee * uSeeOn > 0.0 ? uSee * uSeeOn * seeThrough(p) : 0.0;
    float ghostGrid = max(minor * 0.35, major);
    // An unbuilt surface with a material shows its joints faintly in the veil (planned brick ...).
    float aGrid = (max(ghostGrid * 0.15, pat * 0.22) + g * reveal * 0.5) * (1.0 - 0.85 * see);
    float aVeil = 0.1 * (1.0 - 0.92 * see);
    float aGhost = aGrid + aVeil * (1.0 - aGrid);
    vec3 cGhost = (vec3(0.42, 0.47, 0.54) * aGrid + vec3(0.93, 0.95, 0.97) * aVeil * (1.0 - aGrid)) / max(aGhost, 1e-4);
    // Eased, so a surface solidifying (approved) firms up early.
    col = mix(col, cGhost, uGhost * uGhost);
    float alpha = mix(1.0 - 0.4 * see * see, aGhost, smoothstep(0.2, 1.0, uGhost));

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
    gl_FragColor.a *= uPresence; // a room next door still fading in (worldLight.js)
  }
`;

const KIND_DEFINE = { floor: 'FLOOR', wall: 'WALL', ceiling: 'CEILING', reveal: 'REVEAL' };

/**
 * kind: 'floor' | 'wall' | 'ceiling' | 'reveal'; face: 0..4 (see sunlight.js),
 * so a wall does not "see" its own openings.
 *   daylight   the room's daylight uniforms (another room: createDaylightUniforms)
 *   see        this surface clears near you (walls and their reveals)
 *   pointable  the laser reticle and measurement grid show on it (the room you are in)
 */
export function createSurfaceMaterial({
  color, kind = 'wall', face = -1, baseGrid = 0, transparent = false, gloss = 0,
  daylight = daylightUniforms, see = false, pointable = true,
}) {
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
    uPatType: { value: 0 },
    uPat: { value: new THREE.Vector4(1, 1, 0.004, 0) },
    uTexType: { value: 0 },
    uTex: { value: new THREE.Vector3(0, 0, 0) },
    uPresence: { value: 1 },
    uSee: { value: see ? 1 : 0 },
  };
  // A room next door is not pointed at: no reticle or grid on it.
  if (!pointable) Object.assign(local, { uRingAmt: { value: 0 }, uPulseAmt: { value: 0 }, uHoverAmt: { value: 0 } });
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...surfaceUniforms, ...daylight, ...local },
    vertexShader: VERT,
    fragmentShader: FRAG,
    defines: { [KIND_DEFINE[kind]]: '' },
    transparent,
    side: kind === 'reveal' ? THREE.DoubleSide : THREE.FrontSide,
  });
  mat.userData.local = local;
  return mat;
}
