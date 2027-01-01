import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GALAXY_CONSTANTS } from '../core/constants.ts';
import { runwayFrame } from '../core/runway.ts';
import { getPlanetById } from '../data/galaxy.ts';
import { AureliaClouds } from './AureliaClouds.ts';
import { AureliaPort } from './AureliaPort.ts';
import { AureliaWilds } from './AureliaWilds.ts';

const prime = getPlanetById(GALAXY_CONSTANTS.HOMEWORLD_ID);
const frame = runwayFrame(prime);
const start = new THREE.Vector3().copy(frame.up).multiplyScalar(frame.radius);
const orbit = start.clone().setLength(prime.radius + 150000);

describe('Aurelia Prime scenery', () => {
  it('anchors the port to the runway and releases traffic buffers on departure', () => {
    const port = new AureliaPort(prime);
    const offset = new THREE.Vector3(7, 5, -11);
    port.update(start, start.clone().add(offset), 1, .016);
    expect(port.group.position.clone().add(offset).length()).toBeLessThan(.001);
    const cars = port.group.getObjectByName('Highway Cars') as THREE.InstancedMesh;
    const before = new THREE.Matrix4();
    const after = new THREE.Matrix4();
    cars.getMatrixAt(0, before);
    port.update(start, start, 2, .5);
    cars.getMatrixAt(0, after);
    expect(after.equals(before)).toBe(false);
    port.update(start, orbit, 3, .016);
    expect(port.group.visible).toBe(false);
    port.update(orbit, orbit, 4, .016);
    expect(port.group.visible).toBe(false);
    let released = false;
    cars.addEventListener('dispose', () => { released = true; });
    port.dispose();
    expect(released).toBe(true);
  });

  it('uses the camera altitude to transition between local and orbital scenery', () => {
    const sky = new AureliaClouds(prime);
    const wilds = new AureliaWilds(prime);
    const clouds = sky.group.getObjectByName('AureliaCumulusField')!;
    const shell = sky.group.getObjectByName('AureliaOrbitalCloudShell')!;
    for (const camera of [start, orbit, start]) {
      sky.update(start, camera, 5, .016);
      wilds.update(start, camera, 5, .016);
      expect(clouds.visible).toBe(camera === start);
      expect(wilds.group.visible).toBe(camera === start);
      expect(shell.position.clone().add(camera).length()).toBeLessThan(.001);
    }
    sky.dispose();
    wilds.dispose();
    expect(sky.group.children).toHaveLength(0);
    expect(wilds.group.children).toHaveLength(0);
  });
});
