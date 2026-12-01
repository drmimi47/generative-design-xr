import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
const WHITE = 0xffffff; // UI chrome is colourless: white hairlines
import { surfaceUniforms } from './surfaceMaterial.js';
import { LINE, fatSegments, setSegments, loopSegments, circleSegments } from './ui/lines.js';

/**
 * An "area of interest" pinned on a surface, with architectural dimension
 * strings to the nearest edges (e.g. sill height above the floor and offset
 * from the closest corner). This is the hand-off point for Grasshopper.
 */
export class Selection {
  constructor(scene) {
    this.scene = scene;
    this.group = null;
    this.current = null;
    this.anim = 0;
    this.dims = [];
  }

  clear() {
    if (this.group) {
      this.group.traverse((o) => {
        if (o.isCSS2DObject) o.element.remove();
        o.geometry?.dispose?.();
        o.material?.dispose?.();
      });
      this.scene.remove(this.group);
    }
    this.group = null;
    this.current = null;
    this.dims = [];
  }

  set(hit) {
    this.clear();
    this.current = hit;
    this.anim = 0;
    const s = hit.surface;
    const n = s.normal;
    const g = new THREE.Group();
    g.renderOrder = 12;
    this.group = g;

    const at = (u, v, lift = 0.004) =>
      s.origin.clone().addScaledVector(s.u, u).addScaledVector(s.v, v).addScaledVector(n, lift);

    // Marker: square frame + centre point, aligned to the surface axes.
    const basis = new THREE.Matrix4().makeBasis(s.u, s.v, n);
    const marker = new THREE.Group();
    marker.quaternion.setFromRotationMatrix(basis);
    marker.position.copy(at(hit.u, hit.v, 0.005));
    const mat = (color, opacity = 1) =>
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -6 });
    // Pure white frame with a faint white bloom around it (no dark halo), a
    // whisper of fill, and a small outlined centre ring. The frame and ring
    // are screen-width lines at the regular weight (ui/lines.js), whatever
    // the distance.
    const half = 0.16;
    marker.add(new THREE.Mesh(new THREE.PlaneGeometry(half * 2, half * 2), mat(WHITE, 0.05)));
    const frame = fatSegments(4, LINE.regular, { renderOrder: 12 });
    setSegments(frame, loopSegments([[-half, -half], [half, -half], [half, half], [-half, half]]));
    const ring = fatSegments(40, LINE.regular, { renderOrder: 12 });
    setSegments(ring, circleSegments(0.02, 40));
    marker.add(frame, ring);
    this.marker = marker;
    g.add(marker);

    // Dimension strings to the nearest u-edge and v-edge.
    const [W, H] = s.size;
    const uEdge = hit.u < W / 2 ? 0 : W;
    const vEdge = s.kind === 'wall' ? 0 : hit.v < H / 2 ? 0 : H; // walls: always from the floor
    const uDist = Math.abs(hit.u - uEdge);
    const vDist = Math.abs(hit.v - vEdge);
    this.dims.push(this.#dimension(at(uEdge, hit.v), at(hit.u, hit.v), uDist));
    this.dims.push(this.#dimension(at(hit.u, vEdge), at(hit.u, hit.v), vDist));
    this.dims.forEach((d) => g.add(d.group));

    this.scene.add(g);
    surfaceUniforms.uSelect.value.copy(hit.point);
  }

  #dimension(a, b, value) {
    const group = new THREE.Group();
    // A hairline dimension line (ui/lines.js), at a true 1 CSS px.
    const line = fatSegments(1, LINE.hair, { opacity: 0.95, bloom: false, renderOrder: 12 });
    setSegments(line, [a.x, a.y, a.z, a.x, a.y, a.z]);
    group.add(line);

    const el = document.createElement('div');
    el.className = 'dim-label';
    el.textContent = `${value.toFixed(2)} m`;
    const label = new CSS2DObject(el);
    label.position.copy(a.clone().lerp(b, 0.5));
    group.add(label);
    return { group, line, a, b, el };
  }

  update(dt) {
    const target = this.current ? 1 : 0;
    surfaceUniforms.uSelectAmt.value += (target - surfaceUniforms.uSelectAmt.value) * (1 - Math.exp(-dt * 6));
    if (!this.current) return;

    this.anim = Math.min(1, this.anim + dt * 2.2);
    const e = 1 - Math.pow(1 - this.anim, 3); // ease-out cubic
    for (const d of this.dims) {
      const p = d.a.clone().lerp(d.b, e);
      setSegments(d.line, [d.a.x, d.a.y, d.a.z, p.x, p.y, p.z]);
      d.el.style.opacity = e > 0.6 ? String((e - 0.6) / 0.4) : '0';
    }
    const pop = 1 + (1 - e) * 0.5;
    this.marker.scale.setScalar(pop);
  }
}
