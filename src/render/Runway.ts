import * as THREE from 'three';
import { RUNWAY, runwayDirection, runwayFrame } from '../core/runway.ts';
import type { PlanetDef } from '../core/types.ts';

const length = RUNWAY.end - RUNWAY.start;
const halfWidth = RUNWAY.halfWidth;

function pavement() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 4096;
  const ctx = canvas.getContext('2d')!;
  // Paint in metres, looking down the centreline from the 09 threshold.
  ctx.scale(canvas.width / (2 * halfWidth), canvas.height / length);
  ctx.translate(halfWidth, length);
  ctx.fillStyle = '#343c46';
  ctx.fillRect(-halfWidth, -length, 2 * halfWidth, length);
  ctx.fillStyle = '#272e37';
  for (let x = -30; x <= 30; x += 10) ctx.fillRect(x, -length, 0.13, length);
  for (let z = 0; z < length; z += 15) ctx.fillRect(-halfWidth, -z, 2 * halfWidth, 0.15);
  for (const side of [-1, 1]) {
    ctx.fillStyle = '#deded8';
    ctx.fillRect(side * 32 - 0.45, -length, 0.9, length);
    ctx.fillStyle = '#eca958';
    ctx.fillRect(side * 34 - 0.16, -length, 0.32, length);
  }
  ctx.fillStyle = '#f4f4ec';
  for (let z = 180; z <= length - 180; z += 60) ctx.fillRect(-0.65, -z - 16, 1.3, 32);
  for (const number of ['09', '27']) {
    ctx.fillRect(-32, -4, 64, 3);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 7; i++) ctx.fillRect(side * (4 + i * 4) - 1.25, -56, 2.5, 42);
      ctx.fillRect(side * 14 - 4, RUNWAY.start - 24, 8, 48);
      for (const z of [190, 500, 650, 800]) {
        for (let i = 0; i < (z < 600 ? 2 : 1); i++) ctx.fillRect(side * (12 + 4 * i) - 1, -z, 2, 24);
      }
    }
    // Rubber deposits along the paired main-wheel tracks.
    const rubber = ctx.createLinearGradient(0, -160, 0, -940);
    rubber.addColorStop(0, 'rgba(8,12,18,0)');
    rubber.addColorStop(0.22, 'rgba(8,12,18,0.24)');
    rubber.addColorStop(1, 'rgba(8,12,18,0)');
    ctx.fillStyle = rubber;
    for (const side of [-1, 1]) {
      for (let i = 0; i < 12; i++) ctx.fillRect(side * (1.8 + 0.26 * i) - 0.19, -940, 0.38, 780);
    }
    ctx.fillStyle = '#f4f4ec';
    ctx.save();
    ctx.scale(1, 3.8);
    ctx.font = 'bold 20px Arial';
    ctx.textAlign = 'center';
    ctx.fillText(number, 0, -20);
    ctx.restore();
    ctx.translate(0, -length);
    ctx.rotate(Math.PI);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Render the same great circle used by guidance, keeping vertex coordinates
 * relative to the aiming point to preserve precision on large worlds. */
export function buildRunway(planet: PlanetDef) {
  const frame = runwayFrame(planet);
  const group = new THREE.Group();
  group.name = 'Runway 09/27';
  group.position.copy(frame.up).multiplyScalar(frame.radius);
  const point = (along: number, lateral: number, height: number) =>
    new THREE.Vector3().copy(runwayDirection(frame, along, lateral))
      .multiplyScalar(frame.radius + height).sub(group.position);

  const surface = new THREE.PlaneGeometry(halfWidth * 2, length, 2, length / 20);
  const vertices = surface.getAttribute('position');
  for (let i = 0; i < vertices.count; i++) {
    const v = point(vertices.getY(i) + length / 2 + RUNWAY.start, vertices.getX(i), 0.055);
    vertices.setXYZ(i, v.x, v.y, v.z);
  }
  surface.computeVertexNormals();
  const map = pavement();
  group.add(new THREE.Mesh(surface, new THREE.MeshStandardMaterial({
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    map, roughness: 0.92, emissiveMap: map, emissive: 0x777b85,
  })));

  const positions: THREE.Vector3[] = [];
  const colors: number[] = [];
  function lamp(along: number, lateral: number, color: number) {
    positions.push(point(along, lateral, 0.38));
    colors.push(...new THREE.Color(color).toArray());
  }
  for (let d = 0; d <= length; d += 50) {
    for (const side of [-1, 1]) lamp(RUNWAY.start + d, side * 33, d > length - 600 ? 0xffb443 : 0xe2f4ff);
  }
  for (let x = -30; x <= 30; x += 5) {
    lamp(RUNWAY.start, x, 0x44ff9e);
    lamp(RUNWAY.end, x, 0xff4227);
  }
  for (let d = 30; d <= 720; d += 30) {
    const span = d % 150 === 0 ? 15 : 3;
    for (let x = -span; x <= span; x += 3) lamp(RUNWAY.start - d, x, 0xfff4de);
  }
  const lights = new THREE.BufferGeometry().setFromPoints(positions);
  lights.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  group.add(new THREE.Points(lights, new THREE.PointsMaterial({
    vertexColors: true, size: 2.4, sizeAttenuation: false, toneMapped: false,
  })));
  return group;
}
