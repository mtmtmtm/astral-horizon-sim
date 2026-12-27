import { PHYSICS_CONSTANTS as P } from '../core/constants.ts';
import type { NpcShipState, PlanetDef, SpaceStationState } from '../core/types.ts';
import { add, facing, scale } from './orbitalMath.ts';

const SUFFIXES = ['Gateway', 'Station', 'Orbital', 'Outpost', 'Relay', 'Citadel'];
const FLEET: [string, NpcShipState['variant'], NpcShipState['accentColor']][] = [
  ['VANGUARD-04', 'freighter', [0.92, 0.69, 0.42]],
  ['HELIOS-7', 'courier', [0.44, 0.82, 0.95]],
  ['ORION-12', 'corvette', [0.88, 0.49, 0.42]],
  ['KESTREL-3', 'shuttle', [0.49, 0.88, 0.72]],
  ['SOLARIS-9', 'freighter', [0.95, 0.84, 0.54]],
  ['DRIFTER-2', 'shuttle', [0.69, 0.61, 0.87]],
  ['ASTRA-11', 'courier', [0.49, 0.65, 0.95]],
  ['MERIDIAN-6', 'corvette', [0.82, 0.58, 0.72]],
];

// The ascending node is +X, matching createCircularOrbitState.
function circularOrbit(mu: number, radius: number, inclination: number, phase: number) {
  const omega = Math.sqrt(mu / radius ** 3);
  const y = Math.sin(inclination);
  const z = -Math.cos(inclination);
  return (time: number) => {
    const angle = phase + time * omega;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const radial = { x: c, y: y * s, z: z * s };
    const tangent = { x: -s, y: y * c, z: z * c };
    return {
      position: scale(radial, radius), velocity: scale(tangent, radius * omega),
      orientation: facing(tangent, radial), tangent,
    };
  };
}

export type StationPose = Omit<SpaceStationState, 'distanceToShip' | 'relativeSpeed' | 'alignment'>;

/** Only time advances during integration. Sample the fleet once per rendered snapshot. */
export class OrbitalTraffic {
  private simTime = 0;
  private readonly captureOrbit: ReturnType<typeof circularOrbit>;
  private readonly name: string;
  private readonly stationOrbit: ReturnType<typeof circularOrbit>;
  private readonly fleet: { id: string; orbit: ReturnType<typeof circularOrbit> }[];
  readonly orbitRadius: number;

  constructor(planet: PlanetDef) {
    const { id, seed, mu, radius, atmosphereHeight } = planet;
    let state = seed >>> 0;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
    this.name = planet.name.split(' ')[0] + ' ' + SUFFIXES[planet.index % SUFFIXES.length];
    this.orbitRadius = radius + Math.max(atmosphereHeight + 40_000, radius * P.STATION_ORBIT_ALT_FACTOR);
    const tilt = 0.06 + random() * 0.04;
    const phaseLead = 1_500 / this.orbitRadius;
    this.stationOrbit = circularOrbit(mu, this.orbitRadius, tilt, phaseLead);
    this.captureOrbit = circularOrbit(mu, this.orbitRadius, tilt, 0);

    const lower = radius + Math.max(atmosphereHeight + 25_000, radius * 0.20);
    const upper = radius * 1.45;
    const nearby = [
      { altitude: -450, offset: -4_000 }, { altitude: 720, offset: 3_200 },
      { altitude: -1_800, offset: -10_500 }, { altitude: 2_400, offset: 13_000 },
    ];
    this.fleet = FLEET.map(([callsign], i) => {
      const near = nearby[i];
      const r = near ? this.orbitRadius + near.altitude
        : lower + (upper - lower) * (i - nearby.length + random()) / (FLEET.length - nearby.length);
      const inc = near ? tilt + (random() - 0.5) * 0.035 : (random() - 0.5) * 1.1;
      const phase = near ? phaseLead + near.offset / this.orbitRadius
        : (i - nearby.length + 1 + random() * 0.6) * 1.2;
      return { id: id + '-' + callsign, orbit: circularOrbit(mu, r, inc, phase) };
    });
  }

  advance(dt: number) { this.simTime += dt; }

  /** Start Quick Orbit near the station even after a long wait on the pad. */
  captureState() {
    const { position, velocity, orientation } = this.captureOrbit(this.simTime);
    return { position, velocity, orientation };
  }

  station(): StationPose {
    const { position, velocity, orientation, tangent } = this.stationOrbit(this.simTime);
    return {
      name: this.name, orbitRadius: this.orbitRadius, position, velocity, orientation,
      // The collar is at local -Z, 32 m forward along the prograde axis.
      dockPortPosition: add(position, scale(tangent, 32)), dockPortNormal: tangent,
    };
  }

  npcShips(): NpcShipState[] {
    return this.fleet.map(({ id, orbit }, i) => {
      const [callsign, variant, color] = FLEET[i];
      const { position, velocity, orientation } = orbit(this.simTime);
      return { id, callsign, variant, accentColor: [...color], position, velocity, orientation };
    });
  }
}
