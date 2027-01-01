import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type Point2 = readonly [x: number, z: number];
export type Triple = readonly [number, number, number];

export const v3 = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

export function signedArea(pts: readonly Point2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

/** Normalizes winding so that `up x edge` points out of the outline. */
export function orient(pts: readonly Point2[]): Point2[] {
  return signedArea(pts) < 0 ? [...pts].reverse() : [...pts];
}

/** Parallel inset of a convex outline (positive = inward). */
export function insetOutline(pts: readonly Point2[], d: number): Point2[] {
  const n = pts.length;
  return pts.map((p, i) => {
    const a = pts[(i + n - 1) % n];
    const b = pts[(i + 1) % n];
    const l1 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1;
    const l2 = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const n1x = -(p[1] - a[1]) / l1;
    const n1z = (p[0] - a[0]) / l1;
    const n2x = -(b[1] - p[1]) / l2;
    const n2z = (b[0] - p[0]) / l2;
    const k = d / Math.max(0.2, 1 + n1x * n2x + n1z * n2z);
    return [p[0] + (n1x + n2x) * k, p[1] + (n1z + n2z) * k] as const;
  });
}

export function geometryFromTriangles(tris: readonly THREE.Vector3[]): THREE.BufferGeometry {
  const pos = new Float32Array(tris.length * 3);
  tris.forEach((p, i) => p.toArray(pos, i * 3));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return g;
}

/** Skins matching outlines at rising heights into one faceted shell. */
export function skinOutlines(
  rings: ReadonlyArray<{ y: number; pts: readonly Point2[] }>,
  capBottom = true,
  capTop = true
): THREE.BufferGeometry {
  const tris: THREE.Vector3[] = [];
  const at = (r: number, i: number): THREE.Vector3 => {
    const ring = rings[r];
    const p = ring.pts[i % ring.pts.length];
    return v3(p[0], ring.y, p[1]);
  };
  const n = rings[0].pts.length;
  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < n; i++) {
      tris.push(at(r, i), at(r + 1, i), at(r, i + 1));
      tris.push(at(r, i + 1), at(r + 1, i), at(r + 1, i + 1));
    }
  }
  for (let i = 1; i < n - 1; i++) {
    if (capBottom) tris.push(at(0, 0), at(0, i), at(0, i + 1));
    if (capTop) tris.push(at(rings.length - 1, 0), at(rings.length - 1, i + 1), at(rings.length - 1, i));
  }
  return geometryFromTriangles(tris);
}

export function loft(
  outline: readonly Point2[],
  layers: ReadonlyArray<readonly [y: number, inset: number]>,
  capBottom = true,
  capTop = true
): THREE.BufferGeometry {
  const pts = orient(outline);
  return skinOutlines(
    layers.map(([y, d]) => ({ y, pts: insetOutline(pts, d) })),
    capBottom,
    capTop
  );
}

export type Quad = readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];

export function quadNormal(q: Quad, outwardHint: THREE.Vector3): THREE.Vector3 {
  const n = q[2].clone().sub(q[0]).cross(q[3].clone().sub(q[1])).normalize();
  return n.dot(outwardHint) < 0 ? n.negate() : n;
}

/** A beveled armor slab standing proud of a quad, separated from neighbours by `gap`. */
export function slabGeometry(quad: Quad, outwardHint: THREE.Vector3, thickness: number, gap: number, bevel: number): THREE.BufferGeometry {
  const n = quadNormal(quad, outwardHint);
  const flipped = quad[2].clone().sub(quad[0]).cross(quad[3].clone().sub(quad[1])).dot(n) < 0;
  const q = flipped ? [quad[3], quad[2], quad[1], quad[0]] : [...quad];
  const shrink = (d: number, lift: number): THREE.Vector3[] =>
    q.map((p, i) => {
      const next = q[(i + 1) % 4].clone().sub(p).normalize();
      const prev = q[(i + 3) % 4].clone().sub(p).normalize();
      return p.clone().addScaledVector(next, d).addScaledVector(prev, d).addScaledVector(n, lift);
    });
  const base = shrink(gap, -0.01);
  const mid = shrink(gap, thickness * 0.55);
  const top = shrink(gap + bevel, thickness);
  const tris: THREE.Vector3[] = [];
  for (const [lo, hi] of [[base, mid], [mid, top]]) {
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      tris.push(lo[i], lo[j], hi[j], lo[i], hi[j], hi[i]);
    }
  }
  tris.push(top[0], top[1], top[2], top[0], top[2], top[3]);
  return geometryFromTriangles(tris);
}

/** Chined sections ordered from the stern (+Z) toward the nose. */
export function loftSectionsZ(
  sections: ReadonlyArray<{
    z: number;
    xIn: number;
    xOut: number;
    yBot: number;
    yTop: number;
    bevelX?: number;
    bevelY?: number;
  }>
): THREE.BufferGeometry {
  const ringVerts = (s: (typeof sections)[number]): THREE.Vector3[] => {
    const w = s.xOut - s.xIn;
    const h = s.yTop - s.yBot;
    const bx = s.bevelX ?? Math.min(0.24, w * 0.24);
    const by = s.bevelY ?? Math.min(0.24, h * 0.28);
    const { z, xIn, xOut, yBot, yTop } = s;
    return [
      v3(xIn + bx, yBot, z),
      v3(xOut - bx, yBot, z),
      v3(xOut, yBot + by, z),
      v3(xOut, yTop - by, z),
      v3(xOut - bx, yTop, z),
      v3(xIn + bx, yTop, z),
      v3(xIn, yTop - by, z),
      v3(xIn, yBot + by, z),
    ];
  };
  const rings = sections.map(ringVerts);
  const tris: THREE.Vector3[] = [];
  const n = 8;
  for (let r = 0; r < rings.length - 1; r++) {
    const a = rings[r];
    const b = rings[r + 1];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      // Sections run from +Z (a) to -Z (b) with rings wound CCW from +Z:
      // (b[i]-a[i]) x (a[j]-a[i]) points strictly OUTWARD.
      tris.push(a[i], b[i], b[j], a[i], b[j], a[j]);
    }
  }
  const first = rings[0];
  const last = rings[rings.length - 1];
  for (let i = 1; i < n - 1; i++) {
    tris.push(first[0], first[i], first[i + 1]);
    tris.push(last[0], last[i + 1], last[i]);
  }
  return geometryFromTriangles(tris);
}

export function latheZ(profile: ReadonlyArray<readonly [radius: number, z: number]>, segments: number): THREE.BufferGeometry {
  const g = new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), segments);
  g.rotateX(Math.PI / 2);
  return g;
}

export interface PartOptions {
  pos?: Triple;
  rot?: Triple;
  quat?: THREE.Quaternion;
  scale?: Triple;
  tint?: number;
  /** Keep authored vertex normals instead of faceting. */
  smooth?: boolean;
  /** Also add a copy mirrored across the ship centreline (x -> -x). */
  mirror?: boolean;
}

/**
 * Collects static parts per material, box-projects hull UVs at a constant texel
 * density, and merges everything so the detailed hull costs only a few draw calls.
 */
export class PartBatch {
  private readonly buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();

  constructor(private readonly uvMeters = 4) {}

  add(mat: THREE.Material, source: THREE.BufferGeometry, o: PartOptions = {}): void {
    const q = o.quat ?? new THREE.Quaternion().setFromEuler(new THREE.Euler(...(o.rot ?? [0, 0, 0])));
    const m = new THREE.Matrix4().compose(v3(...(o.pos ?? [0, 0, 0])), q, v3(...(o.scale ?? [1, 1, 1])));
    this.push(mat, source, m, o);
    if (o.mirror) this.push(mat, source, new THREE.Matrix4().makeScale(-1, 1, 1).multiply(m), o);
    source.dispose();
  }

  box(mat: THREE.Material, size: Triple, o: PartOptions = {}): void {
    this.add(mat, new THREE.BoxGeometry(...size), o);
  }

  /** Square-section beam between two points. */
  beam(mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, w: number, d: number, o: PartOptions = {}): void {
    const dir = b.clone().sub(a);
    const len = dir.length();
    const quat = new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), dir.normalize());
    const mid = a.clone().add(b).multiplyScalar(0.5);
    this.add(mat, new THREE.BoxGeometry(w, len, d), { ...o, quat, pos: [mid.x, mid.y, mid.z] });
  }

  /** Round pipe between two points. */
  pipe(mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, r: number, o: PartOptions = {}): void {
    const dir = b.clone().sub(a);
    const len = dir.length();
    const quat = new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), dir.normalize());
    const mid = a.clone().add(b).multiplyScalar(0.5);
    this.add(mat, new THREE.CylinderGeometry(r, r, len, 8), { smooth: true, ...o, quat, pos: [mid.x, mid.y, mid.z] });
  }

  build(parent: THREE.Object3D): void {
    for (const [mat, geos] of this.buckets) {
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, mat);
        mesh.userData.staticBatch = true;
        parent.add(mesh);
      }
    }
    this.buckets.clear();
  }

  private push(mat: THREE.Material, source: THREE.BufferGeometry, m: THREE.Matrix4, o: PartOptions): void {
    const g = source.index ? source.toNonIndexed() : source.clone();
    if (!o.smooth) g.deleteAttribute('normal');
    g.applyMatrix4(m);
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    if (m.determinant() < 0) {
      // Mirroring reverses winding; swap two corners of each triangle to restore it.
      const attrs = [pos, g.getAttribute('normal') as THREE.BufferAttribute | undefined];
      for (const attr of attrs) {
        if (!attr) continue;
        for (let i = 0; i < attr.count; i += 3) {
          const [x, y, z] = [attr.getX(i + 1), attr.getY(i + 1), attr.getZ(i + 1)];
          attr.setXYZ(i + 1, attr.getX(i + 2), attr.getY(i + 2), attr.getZ(i + 2));
          attr.setXYZ(i + 2, x, y, z);
        }
      }
    }
    if (!g.getAttribute('normal')) g.computeVertexNormals();

    const uv = new Float32Array(pos.count * 2);
    const color = new Float32Array(pos.count * 3);
    const c = new THREE.Color(o.tint ?? 0xffffff);
    const [a, b, d] = [v3(0, 0, 0), v3(0, 0, 0), v3(0, 0, 0)];
    for (let i = 0; i < pos.count; i += 3) {
      a.fromBufferAttribute(pos, i);
      b.fromBufferAttribute(pos, i + 1).sub(a);
      d.fromBufferAttribute(pos, i + 2).sub(a);
      b.cross(d);
      const [ax, ay, az] = [Math.abs(b.x), Math.abs(b.y), Math.abs(b.z)];
      for (let k = i; k < i + 3; k++) {
        const [x, y, z] = [pos.getX(k), pos.getY(k), pos.getZ(k)];
        const [u, w] = ay >= ax && ay >= az ? [x, z] : ax >= az ? [z, y] : [x, y];
        uv[k * 2] = u / this.uvMeters;
        uv[k * 2 + 1] = w / this.uvMeters;
        c.toArray(color, k * 3);
      }
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.BufferAttribute(color, 3));
    const bucket = this.buckets.get(mat);
    if (bucket) bucket.push(g);
    else this.buckets.set(mat, [g]);
  }
}

export interface HullMaterials {
  armor: THREE.MeshStandardMaterial;
  mech: THREE.MeshStandardMaterial;
  thermal: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  void: THREE.MeshStandardMaterial;
  cyan: THREE.MeshStandardMaterial;
  vent: THREE.MeshStandardMaterial;
  warm: THREE.MeshStandardMaterial;
}
