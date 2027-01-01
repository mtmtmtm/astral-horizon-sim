import { AureliaWilds } from './AureliaWilds.ts';
import { runwayFrame } from '../core/runway.ts';
import { AureliaPort, CITY } from './AureliaPort.ts';
import { AureliaClouds, CLOUD_SHADOW_GLSL } from './AureliaClouds.ts';
import { buildRunway } from './Runway.ts';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GALAXY_CONSTANTS, SHIP_CONSTANTS } from '../core/constants.ts';
import { getQualityProfile } from '../core/device.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type { PlanetDef, Vec3 } from '../core/types.ts';
import { SHIP_SPOTLIGHT_GLSL, SHIP_SPOTLIGHT_UNIFORMS } from './ShipRenderer.ts';

const QUALITY = getQualityProfile();
const GRID = QUALITY.isMobile ? 11 : 13;
const MAX_DEPTH = QUALITY.terrainMaxDepth;
const SPLITS_PER_FRAME = QUALITY.terrainSplitsPerFrame;
const MERGES_PER_FRAME = 24;
const WARMUP_SPLITS = 48;
const SPLIT_K = 2.35;
const MERGE_K = 3.15;
const SKIRT_FRAC = 0.045;

interface QuadNode {
  face: number;
  s0: number;
  t0: number;
  s1: number;
  t1: number;
  depth: number;
  children: QuadNode[] | null;
  mesh: THREE.Mesh | null;
  center: Vec3;
  radius: number;
  patchSize: number;
}

function hypot3(x: number, y: number, z: number): number {
  return Math.hypot(x, y, z);
}

function normalize3(x: number, y: number, z: number): Vec3 {
  const len = hypot3(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

function dist3(a: Vec3, b: Vec3): number {
  return hypot3(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Cube-face (s, t) in [-1, 1] mapped onto the unit cube, then spherified. */
function cubeFaceDir(face: number, s: number, t: number): Vec3 {
  let x = 0;
  let y = 0;
  let z = 0;
  switch (face) {
    case 0:
      x = 1;
      y = t;
      z = -s;
      break;
    case 1:
      x = -1;
      y = t;
      z = s;
      break;
    case 2:
      x = s;
      y = 1;
      z = -t;
      break;
    case 3:
      x = s;
      y = -1;
      z = t;
      break;
    case 4:
      x = s;
      y = t;
      z = 1;
      break;
    default:
      x = -s;
      y = t;
      z = -1;
      break;
  }
  // Analytical cube-to-sphere (Nowell / Philip) for more even vertex spacing.
  const x2 = x * x;
  const y2 = y * y;
  const z2 = z * z;
  const sx = x * Math.sqrt(Math.max(0, 1 - y2 * 0.5 - z2 * 0.5 + (y2 * z2) / 3));
  const sy = y * Math.sqrt(Math.max(0, 1 - z2 * 0.5 - x2 * 0.5 + (z2 * x2) / 3));
  const sz = z * Math.sqrt(Math.max(0, 1 - x2 * 0.5 - y2 * 0.5 + (x2 * y2) / 3));
  return normalize3(sx, sy, sz);
}

function makeColor(rgb: [number, number, number]): THREE.Color {
  return new THREE.Color(rgb[0], rgb[1], rgb[2]);
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = (mesh as THREE.Mesh).material;
    if (mat) {
      const mats = Array.isArray(mat) ? mat : [mat];
      for (const m of mats) {
        const std = m as THREE.MeshStandardMaterial;
        if (std.map) std.map.dispose();
        m.dispose();
      }
    }
  });
}

// One periodic noise volume shared by all worlds. RGB holds central differences,
// alpha holds the scalar field. Hardware mip filtering keeps grain stable in orbit.
function makeNoiseVolume(): THREE.Data3DTexture {
  const size = 64;
  const data = new Uint8Array(size ** 3 * 4);
  let seed = 0x19a35e;
  for (let i = 3; i < data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  const offset = (x: number, y: number, z: number) =>
    4 * ((x & 63) + ((y & 63) << 6) + ((z & 63) << 12));
  const sample = (x: number, y: number, z: number) => data[offset(x, y, z) + 3];
  for (let z = 0; z < size; z++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = offset(x, y, z);
        data[i] = (255 + sample(x + 1, y, z) - sample(x - 1, y, z)) / 2;
        data[i + 1] = (255 + sample(x, y + 1, z) - sample(x, y - 1, z)) / 2;
        data[i + 2] = (255 + sample(x, y, z + 1) - sample(x, y, z - 1)) / 2;
      }
    }
  }
  const volume = new THREE.Data3DTexture(data, size, size, size);
  volume.wrapS = volume.wrapT = volume.wrapR = THREE.RepeatWrapping;
  volume.magFilter = THREE.LinearFilter;
  volume.minFilter = THREE.LinearMipmapLinearFilter;
  volume.generateMipmaps = true;
  volume.needsUpdate = true;
  return volume;
}

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
#ifdef AURELIA
  #include <shadowmap_pars_vertex>
  uniform float uTime;
#endif
varying vec3 vEyePos;
varying vec3 vPlanet;
#ifdef SURFACE
  attribute vec3 aPlanet;
  attribute float aHeight;
  uniform float uSea;
  varying vec3 vBase;
  varying vec3 vNormal;
  varying float vHeight;
#endif
void main() {
  vec3 pos = position;
  #ifdef SURFACE
    vPlanet = aPlanet;
    vHeight = aHeight;
    vBase = color;
    vNormal = normal;
    #ifdef WATER
      // Raise the same patch to sea level, retaining the skirt drop.
      vec3 delta = normalize(aPlanet) * (uSea - aHeight);
      #ifdef AURELIA
        float near = 1.0 - smoothstep(250., 1100., length((modelMatrix * vec4(pos + delta, 1.)).xyz));
        float crest = sin(dot(aPlanet,vec3(.079,.041,.063)) - uTime * .89)
                    + .46 * sin(dot(aPlanet,vec3(.073,-.091,-.111)) - uTime * 1.28);
        delta += normalize(aPlanet) * (crest * .43 * near * smoothstep(0., 6., uSea - aHeight));
      #endif
      pos += delta;
      vPlanet += delta;
    #endif
  #elif defined(DECK)
    vPlanet = position;
  #else
    vPlanet = mat3(modelMatrix) * position;
  #endif
  vEyePos = (modelMatrix * vec4(pos, 1.0)).xyz;
  #if defined(AURELIA) && defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
    vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * vec4(vEyePos, 1.);
  #endif
  gl_Position = projectionMatrix * viewMatrix * vec4(vEyePos, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const FRAGMENT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying vec3 vEyePos;
varying vec3 vPlanet;
uniform sampler3D uNoise;
uniform vec3 uSunDir, uStar, uAtmoColor, uSunsetColor;
uniform float uTime, uSeed, uRadius, uDensity, uScaleHeight;

vec4 field(vec3 p) {
  return texture(uNoise, (p + uSeed) / 64.0) - 0.5;
}
float noise3(vec3 p) { return field(p).a; }
#ifdef AURELIA
  #include <packing>
  #include <shadowmap_pars_fragment>
  ${CLOUD_SHADOW_GLSL}
  float localShadow() {
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      DirectionalLightShadow sh = directionalLightShadows[0];
      return getShadow(directionalShadowMap[0], sh.shadowMapSize, sh.shadowIntensity, sh.shadowBias,
                       sh.shadowRadius, vDirectionalShadowCoord[0]);
    #else
      return 1.;
    #endif
  }
#endif
float dusk(float sun) { return exp(-56.0 * sun * sun); }
vec3 sunlight(float sun) {
  return mix(uStar, uSunsetColor, dusk(sun) * min(1.0, uDensity) * 0.87);
}
// Preserve hue as broad reflectors approach display white. Small emissive
// details are added separately so only they can enter the HDR bloom pass.
vec3 reflected(vec3 col) {
  return col / (1.0 + max(0.0, max3(col) - 0.35));
}
vec3 airlight(vec3 col, vec3 up, float sun) {
  float grazing = 1.0 - saturate(dot(up, normalize(-vEyePos)));
  float distanceFog = 1.0 - exp(-length(vEyePos) / max(1.0, uScaleHeight * 2.8));
  float amount = distanceFog * (0.02 + 0.43 * pow4(grazing)) * min(1.3, uDensity);
  vec3 haze = uAtmoColor * (0.008 + 0.46 * smoothstep(-0.23, 0.42, sun));
  #ifdef AURELIA
    float layer = (1. - exp(-length(vEyePos) * .000064)) * pow(grazing, 1.4);
    amount = max(amount, layer * .80);
    haze += vec3(.13,.125,.10) * smoothstep(-.12,.45,sun) * grazing;
  #endif
  return mix(col, haze + uSunsetColor * dusk(sun) * 0.44, amount);
}
`;

const OUTPUT = /* glsl */ `
  #include <logdepthbuf_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const TERRAIN_FRAG = FRAGMENT + SHIP_SPOTLIGHT_GLSL + /* glsl */ `
varying vec3 vBase;
varying vec3 vNormal;
varying float vHeight;
uniform float uAmplitude, uSea;
uniform bool uCities, uVolcanic, uGlints, uGas;
uniform vec3 uPad, uOutpost;
#ifdef AURELIA
uniform vec3 uCityEast, uCityRight;
#endif

// Surface gradients from three orthogonal sections of the noise volume.
vec4 triplanar(vec3 p, vec3 n) {
  vec3 w = n * n;
  w *= w;
  w /= dot(w, vec3(1.0));
  vec4 a = field(vec3(p.yz, 6.5));
  vec4 b = field(vec3(p.zx, 21.5));
  vec4 c = field(vec3(p.xy, 44.5));
  return w.x * vec4(0.0, a.xy, a.w) + w.y * vec4(b.y, 0.0, b.x, b.w)
       + w.z * vec4(c.xy, 0.0, c.w);
}

float streets(vec3 p, vec3 up) {
  // Meter-scale street grain near the ground, plus continent-scale metro masks
  // so night lights read as city networks on a 600 km world rather than blobs.
  vec3 cell = p / 32.0 + field(p * 0.004).xyz * 0.65;
  vec3 width = max(fwidth(cell), vec3(0.001));
  vec3 lines = 1.0 - smoothstep(vec3(0.022), vec3(0.045) + width * 0.48,
                               abs(fract(cell + 0.5) - 0.5));
  lines *= (1.0 - up * up) / (1.0 + 6.0 * width);
  float grid = max3(lines);
  float blocks = noise3(p * 0.12);
  float localCity = noise3(p * 0.00042) + noise3(p * 0.00115) * 0.44;
  float metro = noise3(up * 6.8) + noise3(up * 15.5) * 0.46 + noise3(up * 31.0) * 0.18;
  float cluster = smoothstep(0.09, 0.31, localCity + 0.18 * blocks)
                * smoothstep(-0.04, 0.24, metro);
  float nearGround = 1.0 - smoothstep(900.0, 14000.0, length(vEyePos));
  float lamps = 0.04 + grid * 0.8 + smoothstep(0.062, 0.34, blocks) * 3.5;
  float orbitGlow = 0.72 + 2.15 * smoothstep(0.10, 0.36, metro);
  return cluster * mix(orbitGlow, lamps, nearGround);
}

void main() {
  vec3 up = normalize(vPlanet);
  vec3 eye = normalize(-vEyePos);
  vec3 n = normalize(vNormal);
  float sun = dot(up, uSunDir);
  float day = smoothstep(-0.055, 0.09, sun);
  float cliff = smoothstep(0.012, 0.17, 1.0 - dot(n, up));
  float elevation = vHeight / max(uAmplitude, 1.0);
  // Give high-albedo polar ice cool, shaded facets even above the near-detail LOD.
  vec3 albedo = vBase * mix(vec3(1.0), vec3(0.56, 0.72, 0.92),
                            smoothstep(0.55, 0.85, min(vBase.r, min(vBase.g, vBase.b))));
  vec3 emission = vec3(0.0);

  if (uGas) {
    float swirl = noise3(up * 11.0 + uTime * 0.003);
    float bands = sin(up.y * 135.0 + swirl * 3.0 + noise3(up * 48.0));
    albedo *= 1.0 + 0.09 * bands + 0.1 * swirl;
  } else {
    float nearDetail = 1.0 - smoothstep(1200.0, 22000.0, length(vEyePos));
    float continent = noise3(up * 2.6);
    float ranges = noise3(up * 8.4);
    vec4 rock = field(vPlanet * 0.31);
    vec4 grain = triplanar(vPlanet * 5.3, n) + 0.56 * triplanar(vPlanet * 37.0, n);
    float broad = noise3(vPlanet * 0.002) * 0.65 + noise3(vPlanet * 0.028) * 0.42 + continent * 0.78 + ranges * 0.36;
    vec3 bump = (rock.xyz * 0.26 + grain.xyz * (0.34 + 0.35 * cliff)) * nearDetail;
    n = normalize(n - bump + n * dot(n, bump));
    float strata = elevation * 16.0 + broad * 6.0 + rock.a * 1.7;
    float layers = sin(strata) * (1.0 - smoothstep(0.8, 3.0, fwidth(strata)));
    vec3 stone = mix(albedo, vec3(dot(albedo, vec3(0.3, 0.6, 0.1))), 0.4);
    albedo = mix(albedo * 1.04, stone * (0.62 + 0.16 * layers), cliff);
    albedo *= 1.0 + 0.32 * broad + 0.22 * rock.a * nearDetail + 0.31 * grain.a * nearDetail;

    #ifdef AURELIA
      float valley = 1. - smoothstep(14000., 30000., length(up - uPad) * uRadius);
      float meadow = (1. - cliff) * valley * (1. - smoothstep(700.,1100.,vHeight));
      float flecks = noise3(vPlanet * .051) + .48 * rock.a + grain.a * .25;
      vec3 grasses = mix(vec3(.052,.155,.053), vec3(.50,.53,.11), smoothstep(-.55,.55,flecks + broad * .38));
      float green = smoothstep(29., 49., length(up - uPad) * uRadius) * smoothstep(4.,35.,vHeight);
      albedo = mix(albedo, grasses, meadow * green * .53);
      // Wind scours steep faces. Broken bands of snow cling to high ledges.
      float slope = 1. - dot(n,up);
      vec3 face = vPlanet - up * vHeight * .63;
      float fissure = noise3(face * .008) + .62 * noise3(face * .026) + .33 * noise3(face * .075);
      float shelf = noise3(vPlanet * .003) + fissure * .68;
      float snow = smoothstep(-110., 100., vHeight - 1570. + shelf*840. - slope*2850.);
      vec3 shale = mix(vec3(.055,.071,.092), vec3(.32,.294,.26),
                       smoothstep(-.45,.55,fissure + .21*layers + .32*broad));
      vec3 alpine = mix(shale, vec3(.82,.89,.95) * (1. + .20*shelf), snow);
      albedo = mix(albedo, alpine, valley * max(smoothstep(.035,.27,slope),
                   smoothstep(790.,1260.,vHeight + shelf*240.)));
      // Forest canopy at distances beyond the individual tree meshes.
      float grove = noise3(vPlanet * .0025) + noise3(vPlanet * .011) * .46;
      float stands = smoothstep(.025,.29,grove + .2 * flecks) * meadow * green;
      albedo *= mix(vec3(1.),vec3(.19,.37,.42),stands * smoothstep(470.,1660.,length(vEyePos)));
      // Paint streets directly onto terrain so LOD changes cannot bury the roads.
      vec2 city = vec2(dot(up,uCityEast),dot(up,uCityRight));
      // Contiguous apron, hangar hardstands and two links to the runway.
      if (valley > 0. && city.x > -420. && city.x < 1680. && city.y < -34. && city.y > -418.) {
        float link = min(abs(city.x - 1580.),abs(city.x + 325.));
        float taxi = abs(city.y + 148.);
        if (city.y < -118. || link < 15.) {
          float joint = min(abs(fract(city.x/9.)-.5), abs(fract(city.y/9.)-.5));
          float seam = (1. - smoothstep(.002,.014,joint)) * (1. - smoothstep(80.,350.,length(vEyePos)));
          vec3 apron = mix(vec3(.055,.063,.074),vec3(.22,.235,.24),smoothstep(28.,29.,taxi));
          float line = min(taxi, city.y > -148. ? link : abs(taxi - 24.));
          albedo = mix(apron * (1. + grain.a*.29 + rock.a*.17 - seam*.38),vec3(.94,.59,.065),
                       1. - smoothstep(.16,.35,line));
        }
      }
      if (valley > 0. && city.x > ${CITY.along0}. && city.x < ${CITY.along1}.
          && city.y > 770. && city.y < ${CITY.lat1}.) {
        vec2 lot = vec2(${CITY.lotWidth}., ${CITY.lotDepth}.);
        vec2 tile = mod(city - vec2(1140.,842.) + .5*lot,lot) - .5*lot;
        vec2 border = .5*lot - abs(tile);
        float edge = min(border.x,border.y);
        float road = 1. - smoothstep(6.,7.,edge);
        float avenue = abs(city.y - 790.);
        road = max(road,1. - smoothstep(10.,11.,avenue));
        float paint = (1. - smoothstep(.13,.38,min(edge,avenue))) * step(.5,fract((city.x+city.y)*.088));
        vec3 plaza = vec3(.22,.232,.235) * (.89 + grain.a*.2 + rock.a*.4);
        vec3 pavement = mix(plaza, vec3(.038,.05,.065) + paint*.44,road);
        float contact = smoothstep(12.,39.,length(tile));
        albedo = mix(albedo, pavement * (.38 + contact*.62), smoothstep(0.,12.,edge) * .92 + road * (1. - smoothstep(0.,12.,edge)));
        emission += vec3(1.,.55,.21) * (1. - day) * paint * .65;
      }
    #endif
    if (uCities) {
      float lowland = smoothstep(-6.0, 48.0, vHeight - uSea)
                    * (1.0 - smoothstep(0.13, 0.28, elevation)) * (1.0 - cliff);
      lowland *= smoothstep(72.0, 140.0, length(up - uPad) * uRadius);
      float night = 1.0 - smoothstep(-0.24, -0.025, sun);
      emission += vec3(1.0, 0.52, 0.145) * min(1.45, streets(vPlanet, up)) * night * lowland;
    }
    if (uVolcanic) {
      float basin = 1.0 - smoothstep(-0.31, -0.065, elevation);
      float fault = abs(noise3(up * 8.8) + noise3(vPlanet * 0.014) * 0.26 + broad * 0.22 + rock.a * 0.05);
      float core = 1.0 - smoothstep(0.004, 0.035, fault);
      float heat = 0.93 + 0.07 * sin(1.7 * uTime + broad * 13.0);
      emission = basin * heat * (vec3(0.9, 0.065, 0.004) * exp(-12.0 * fault)
               + vec3(5.2, 1.18, 0.065) * core);
    }
    if (uGlints) {
      vec3 h = normalize(eye + uSunDir);
      float facet = pow(saturate(dot(n, h)), 245.0);
      float sparkle = smoothstep(0.12, 0.35, rock.a + grain.a);
      emission = day * vec3(0.77, 0.91, 1.0) * facet * (0.08 + 0.42 * sparkle);
    }
  }
  float diffuse = max(0.0, dot(n, uSunDir)) * day;
  #ifdef AURELIA
    diffuse *= localShadow() * aureliaCloudLight(vPlanet, uSunDir, uTime);
  #endif
  vec3 bounce = vec3(0.012, 0.016, 0.028) + uAtmoColor * min(1.0, uDensity)
              * (0.01 + 0.095 * smoothstep(-0.18, 0.45, sun)) * (1.0 - cliff * 0.52);
  // Night-side fill: readable starlight/moonlight so ridges, craters and grain
  // stay visible after landing on the dark hemisphere.
  float night = 1.0 - smoothstep(-0.24, 0.10, sun);
  float nightFill = mix(0.14, 0.19, saturate(uDensity));
  vec3 starlight = vec3(0.20, 0.30, 0.52);
  float hemiSky = 0.40 + 0.60 * saturate(dot(n, up) * 0.5 + 0.5);
  float horizonFill = 0.50 + 0.50 * (1.0 - abs(dot(n, up)));
  vec3 nightLit = starlight * nightFill * hemiSky
                + mix(uAtmoColor, starlight, 0.45) * 0.055 * horizonFill
                + albedo * 0.026;
  bounce += nightLit * night;
  float padArc = length(up - uPad) * uRadius;
  float outArc = length(up - uOutpost) * uRadius;
  float padFlood = exp(-padArc * padArc / 2600.0);
  float outFlood = exp(-outArc * outArc / 1150.0);
  vec3 flood = night * (vec3(0.34, 0.21, 0.09) * padFlood + vec3(0.055, 0.18, 0.25) * outFlood);
  vec3 incident = bounce + sunlight(sun) * diffuse * 0.86 + flood + shipSpotlight(vEyePos, n, day);
  vec3 col = reflected(albedo * incident) + emission;
  gl_FragColor = vec4(airlight(col, up, sun), 1.0);
` + OUTPUT;

const OCEAN_FRAG = FRAGMENT + SHIP_SPOTLIGHT_GLSL + /* glsl */ `
varying float vHeight;
uniform float uSea, uAmplitude;
uniform vec3 uOceanColor, uDeepColor;
void main() {
  vec3 up = normalize(vPlanet);
  vec3 eye = normalize(-vEyePos);
  vec3 wind = vec3(0.71, -0.27, 0.46) * uTime;
  vec3 ripple = field(vPlanet * 0.14 + wind * 0.42).xyz * 0.15
              + field(vPlanet * 1.45 - wind).xyz * 0.24
              + field(vPlanet * 5.8 + wind.yzx * 1.8).xyz * 0.11;
  #ifdef AURELIA
    // Differentiate the same swells used by the water vertices.
    vec3 d0 = vec3(.079,.041,.063), d1 = vec3(.073,-.091,-.111);
    float a = dot(vPlanet,d0) - .89*uTime;
    float b = dot(vPlanet,d1) - 1.28*uTime;
    float detail = 1. - smoothstep(350., 3400., length(vEyePos));
    ripple = ripple * .62 - detail * (cos(a)*d0 + .46*cos(b)*d1);
  #endif
  vec3 n = normalize(up + ripple);
  float sun = dot(up, uSunDir);
  float light = smoothstep(-0.07, 0.16, sun);
  float depth = max(0.0, uSea - vHeight);
  float shallow = exp(-depth / max(1.0, uAmplitude * 0.13));
  vec3 lagoon = uOceanColor * vec3(0.86, 1.46, 1.0);
  vec3 water = mix(uDeepColor * 0.48, lagoon, shallow);
  #ifdef AURELIA
    water = mix(vec3(.009,.085,.178), vec3(.044,.48,.45), exp(-depth * .023));
    water *= .93 + .16 * noise3(vPlanet * .005) + .1 * sin(a) * detail;
    float shadow = localShadow() * aureliaCloudLight(vPlanet, uSunDir, uTime);
  #endif
  float fresnel = 0.025 + 0.975 * pow(1.0 - saturate(dot(n, eye)), 5.0);
  vec3 sky = mix(uAtmoColor * uAtmoColor * 0.36, uAtmoColor * 0.62, fresnel);
  sky = mix(sky, uSunsetColor, dusk(sun) * 0.83);
  float dist = length(vEyePos);
  float orbitView = smoothstep(1800.0, 28000.0, dist);
  float nearView = 1.0 - smoothstep(220.0, 6500.0, dist);
  vec3 glitterN = normalize(n + field(vPlanet * mix(22.0, 5.4, orbitView) + wind * 0.55).xyz * mix(0.18, 0.07, orbitView));
  float nh = saturate(dot(glitterN, normalize(uSunDir + eye)));
  float sparkleField = noise3(vPlanet * mix(36.0, 7.2, orbitView) + wind * 0.8);
  float sparkle = smoothstep(0.04, 0.38, sparkleField) * (0.55 + 0.45 * noise3(vPlanet * mix(90.0, 16.0, orbitView) - wind));
  float specWide = pow(nh, mix(72.0, 42.0, orbitView));
  float specTight = pow(nh, mix(2400.0, 780.0, orbitView));
  float specOrbit = pow(nh, mix(180.0, 96.0, orbitView));
  float path = specWide * (0.045 + 0.055 * nearView)
             + specTight * (0.24 + 0.52 * sparkle) * (0.65 + 0.35 * nearView)
             + specOrbit * (0.08 + 0.14 * sparkle) * orbitView;
  float night = 1.0 - light;
  vec3 nightFill = vec3(0.009, 0.018, 0.036) + water * 0.055 + uAtmoColor * 0.017;
  vec3 col = water * (0.028 + light * (0.17 + 0.84 * max(dot(n, uSunDir), 0.0)));
  col += nightFill * night;
  col = mix(col, sky * (0.018 + light), fresnel);
  col += (water + 0.05) * shipSpotlight(vEyePos, n, light);
  col += sunlight(sun) * path * light * (0.92 + 0.28 * sparkle);
  #ifdef AURELIA
    float froth = noise3(vPlanet * .39 + wind) + .5*noise3(vPlanet * 1.5 - wind);
    float crest = sin(a) + .46*sin(b) + froth*.76 + noise3(vPlanet*.057)*.55;
    float whitecap = smoothstep(1.29,1.67,crest) * (1. - smoothstep(85.,620.,dist));
    float wash = 1. - smoothstep(.22, 2.2, depth + .85*sin(.8*uTime + b) + froth);
    vec3 ray = reflect(-eye, n);
    float clouds = smoothstep(.04,.31, noise3(ray * 9.) + .45*noise3(ray * 25.));
    col += mix(vec3(.06,.16,.27),vec3(.6,.64,.67),clouds) * fresnel * light * .55;
    col = mix(col, vec3(.81,.94,1.) * (.05 + .83*light),
              clamp(whitecap*.57 + wash*(.72 + froth*.46),0.,1.) * detail);
    col *= mix(1., shadow, light);
  #endif
  col = reflected(col);
  gl_FragColor = vec4(airlight(col, up, sun), 1.0);
` + OUTPUT;

// The shell's back face is also the sky dome. Integrate from the camera (or
// entry point in space) to the exit, so there is no switch at the atmosphere top.
const ATMOS_FRAG = FRAGMENT + /* glsl */ `
uniform vec3 uPlanetCenter;
uniform float uAtmoRadius;
void main() {
  vec3 ray = normalize(vEyePos);
  float mid = dot(uPlanetCenter, ray);
  float h = length(cross(uPlanetCenter, ray));
  float halfChord = sqrt(max(0.0, uAtmoRadius * uAtmoRadius - h * h));
  float entry = max(mid - halfChord, 0.0);
  float span = max(0.0, mid + halfChord - entry);
  vec3 start = ray * entry - uPlanetCenter;
  float mu = clamp(dot(ray, uSunDir), -1.0, 1.0);
  float rayleigh = 0.75 * (1.0 + mu * mu);
  const float g = 0.79;
  float mie = (1.0 - g*g) / pow(1.0 + g*g - 2.0*g*mu, 1.5);
  float stepSize = span / 12.0;
  vec3 scatter = vec3(0.0);
  float optical = 0.0;
  float atmoHeight = max(1.0, uAtmoRadius - uRadius);
  for (int i = 0; i < 12; i++) {
    vec3 p = start + ray * ((float(i) + 0.5) * stepSize);
    float r = length(p);
    float height = max(0.0, r - uRadius);
    float sun = dot(p / max(r, 1.0), uSunDir);
    float density = exp(-height / (0.68 * uScaleHeight))
                  * (1.0 - smoothstep(0.62, 1.0, height / atmoHeight));
    float lit = smoothstep(-0.26, 0.19, sun + height / uRadius);
    float amber = dusk(sun + 0.045);
    vec3 tint = mix(uAtmoColor * uAtmoColor, uSunsetColor, amber);
    vec3 glow = mix(uStar, uSunsetColor, amber);
    float weight = density * stepSize / uScaleHeight;
    scatter += weight * (lit * (tint * rayleigh * 0.54 + glow * mie * 0.018)
                       + amber * uSunsetColor * 0.36 + uAtmoColor * 0.003);
    optical += weight;
  }
  float depth = optical * min(1.65, uDensity);
  float observerSun = dot(normalize(-uPlanetCenter), uSunDir);
  float twilight = smoothstep(-0.94, -0.28, observerSun);
  float alpha = (1.0 - exp(-3.9 * depth)) * mix(0.14, 1.0, twilight);
  vec3 col = scatter / max(0.001, optical);
  float horizon = 1.0 - exp(-0.52 * depth);
  col = reflected(col * (0.31 + 0.57 * horizon));
  #ifdef AURELIA_SKY
    // Let daylight scatter through the long, low sightline to the mountain pass.
    float height = max(length(uPlanetCenter) - uRadius, 0.);
    float elevation = dot(ray, normalize(-uPlanetCenter));
    float mist = exp(-5.8 * abs(elevation + sqrt(2.*height/uRadius))) * exp(-height/13000.);
    vec3 veil = mix(vec3(.4,.56,.7), uSunsetColor, dusk(observerSun));
    col = mix(col, veil, .7 * mist * smoothstep(-.15,.26,observerSun));
  #endif
  gl_FragColor = vec4(col, alpha);
` + OUTPUT;

const CLOUD_FRAG = FRAGMENT + /* glsl */ `
uniform vec3 uCloudColor;
uniform float uCoverage;
uniform bool uGas;

float cloudMass(vec3 p) {
  return noise3(p) + 0.52 * noise3(p * 2.12) + 0.28 * noise3(p * 4.37);
}
void main() {
  vec3 up = normalize(vPlanet);
  vec3 wind = vec3(0.009, -0.002, -0.005) * uTime;
  vec3 p = up * 6.8 + wind;
  if (uGas) p.y *= 4.2;
  vec3 curl = field(p * 0.58 + wind * 0.16).xyz;
  p += cross(up, curl) * 1.42;
  float base = cloudMass(p);
  float wisps = noise3(p * 11.5 - wind * 4.0) * 0.15
              + noise3(p * 28.0 + wind) * 0.09;
  float threshold = (0.53 - uCoverage) * 0.76;
  float body = smoothstep(threshold - 0.085, threshold + 0.24, base + wisps);
  float high = smoothstep(0.19, 0.46, cloudMass(up * vec3(13.0, 32.0, 13.0) - wind))
             * uCoverage * 0.43;
  float sun = dot(up, uSunDir);
  vec3 tangent = uSunDir - up * sun;
  float shade = smoothstep(-0.055, 0.24, cloudMass(p + tangent * 0.19) - base - wisps);
  float facing = dot(up, normalize(-vEyePos));
  float rim = pow(1.0 - saturate(abs(facing)), 2.0);
  float day = smoothstep(-0.16, 0.32, sun);
  float silver = pow(saturate(dot(normalize(vEyePos), uSunDir)), 12.0);
  float top = 0.69 + 0.35 * body + 0.15 * rim + 0.32 * wisps - 0.36 * shade;
  top *= mix(0.71, 1.0, smoothstep(-0.2, 0.2, facing));
  vec3 col = uCloudColor * (vec3(0.034, 0.046, 0.078) + day * sunlight(sun) * top * 0.68);
  col += (0.28 * dusk(sun) * uSunsetColor + 0.38 * silver * day * uStar) * (1.08 - body * 0.6);
  float alpha = min(0.82, body * 0.72 + high) * (0.43 + 0.57 * day);
  alpha *= smoothstep(0.0, 0.19, abs(facing)) * smoothstep(1.0, 28.0, length(vEyePos));
  if (uGas) alpha *= 0.37;
  gl_FragColor = vec4(col, alpha);
` + OUTPUT;

const RING_FRAG = FRAGMENT + /* glsl */ `
uniform vec3 uRingColor;
uniform float uInner, uOuter;
float gap(float t, float center, float halfWidth, float aa) {
  return smoothstep(halfWidth - aa, halfWidth + aa, abs(t - center));
}
void main() {
  float t = saturate((length(vPlanet) - uInner) / (uOuter - uInner));
  float aa = max(fwidth(t), 0.0006);
  float dust = noise3(vec3(t * 64.0, 5.0, 1.0));
  float fine = noise3(vec3(t * 650.0, 14.0, 3.0));
  float bands = 0.6 + 0.15 * sin(t * 32.0) + 0.42 * dust + 0.48 * fine;
  float density = bands * smoothstep(0.0, 0.13, t) * (1.0 - smoothstep(0.93, 1.0, t));
  density *= gap(t, 0.641, 0.033, aa) * gap(t, 0.872, 0.007, aa)
           * gap(t, 0.235, 0.014, aa) * mix(0.32, 1.0, gap(t, 0.48, 0.003, aa));
  float axis = length(cross(vPlanet, uSunDir)) / uRadius;
  float lit = max(step(0.0, dot(vPlanet, uSunDir)), smoothstep(0.987, 1.013, axis));
  vec3 view = normalize(-vEyePos);
  float scatter = pow(saturate(dot(-view, uSunDir)), 7.0);
  float direct = abs(uSunDir.y);
  float back = step(view.y * uSunDir.y, 0.0);
  vec3 grain = mix(uRingColor, uStar, 0.2 + dust * 0.45);
  vec3 col = grain * (0.025 + lit * ((0.49 + direct) * (1.0 - back * 0.38)
           + scatter * (0.72 + 1.2 * back) + fine * 0.28));
  gl_FragColor = vec4(reflected(col), min(0.96, density * (1.08 - 0.37 * abs(view.y))));
` + OUTPUT;

// Draw the inlaid lights, panel joints and paint on the actual contact plane.
// Distances are in metres, with derivative filtering for distant approach views.
const DECK_FRAG = FRAGMENT + SHIP_SPOTLIGHT_GLSL + /* glsl */ `
uniform vec3 uPad;
float stripe(float d, float width) {
  float aa = max(fwidth(d) * 0.55, 0.001);
  return 1.0 - smoothstep(width - aa, width + aa, abs(d));
}
float segment(vec2 p, vec2 a, vec2 b) {
  vec2 line = b - a;
  return length(p - a - line * saturate(dot(p - a, line) / dot(line, line)));
}
void main() {
  vec2 p = vPlanet.xz;
  float r = length(p);
  vec2 q = vec2(min(abs(p.x), abs(p.y)), max(abs(p.x), abs(p.y)));
  float oct = max(q.y, (q.x + q.y) * 0.707107);
  float fade = 1.0 - smoothstep(0.08, 0.55, fwidth(r));
  vec2 tile = fract(p / vec2(3.0, 4.5) + 0.5) - 0.5;
  vec2 seam = (0.5 - abs(tile)) * vec2(3.0, 4.5);
  float joint = min(seam.x, seam.y);
  float bolt = length(seam - 0.14);
  float grit = noise3(vec3(p * 27.0, 7.0));
  float scuff = noise3(vec3(p * vec2(1.4, 8.0), 2.0));
  float panel = noise3(vec3(floor(p / vec2(3.0, 4.5) + 0.5), 1.0));
  vec3 metal = mix(vec3(0.115, 0.156, 0.192), vec3(0.23, 0.29, 0.33), step(15.4, r));
  metal *= 1.0 + 0.40 * panel + 0.23 * grit + 0.12 * scuff;
  metal *= 1.0 - 0.72 * fade * max(stripe(joint, 0.028), stripe(bolt, 0.048));
  metal += 0.09 * fade * stripe(joint - 0.054, 0.012);
  metal *= 1.0 - 0.74 * max(stripe(r - 14.5, 0.46), stripe(oct - 24.55, 0.81));
  metal *= 0.62 + 0.38 * smoothstep(1.0, 7.0, r + scuff);

  float tick = stripe(fract(atan(q.x, q.y) * 15.2789 + 0.5) - 0.5, 0.055);
  float paint = max(stripe(r - 13.35, 0.09), tick * stripe(r - 12.74, 0.35));
  paint = max(paint, stripe(q.x - 2.78, 0.105) * step(6.0, q.y));
  paint = max(paint, stripe(oct - 23.08, 0.12));
  // Alpha stencil.
  float a = min(segment(vec2(abs(p.x), p.y), vec2(0.0, -2.55), vec2(2.15, 2.55)),
                segment(p, vec2(-1.32, 0.84), vec2(1.32, 0.84)));
  paint = max(paint, stripe(a, 0.36));
  metal = mix(metal, vec3(0.82, 0.87, 0.86), paint * (0.9 + grit * 0.19));
  float arrow = stripe(fract((q.y - q.x * 0.54) / 1.72) - 0.5, 0.17)
              * stripe(q.x, 2.26) * stripe(q.y - 18.88, 3.2);
  float hazard = stripe(fract((q.x + q.y * 0.7) / 1.46) - 0.5, 0.24)
               * stripe(oct - 24.55, 0.55);
  metal = mix(metal, vec3(0.99, 0.46, 0.045), max(arrow, hazard) * (0.89 + scuff * 0.21));

  float sun = max(0.0, dot(uPad, uSunDir));
  float night = 1.0 - smoothstep(-0.04, 0.22, dot(uPad, uSunDir));
  vec3 eye = normalize(-vEyePos);
  float glint = pow(saturate(dot(uPad, normalize(eye + uSunDir))), 48.0);
  float flood = exp(-0.027 * dot(q - vec2(9.5, 21.5), q - vec2(9.5, 21.5)));
  #ifdef AURELIA
    sun *= localShadow() * aureliaCloudLight(uPad * uRadius, uSunDir, uTime);
  #endif
  vec3 incident = vec3(0.14) + 0.82 * sun * uStar + night * flood * vec3(0.34, 0.48, 0.65);
  incident += shipSpotlight(vEyePos, uPad, 1.0 - night);
  vec3 col = reflected(metal * incident + uStar * glint * sun * (0.12 + 0.08 * scuff));
  float lamp = stripe(r - 14.5, 0.14);
  lamp = max(lamp, stripe(q.x - 3.53, 0.085) * stripe(q.y - 18.82, 3.48));
  lamp = max(lamp, stripe(r - 5.4, 0.065) * step(1.26, q.x));
  col += vec3(0.045, 0.82, 1.0) * (lamp * 0.88 + 0.085 * exp(-3.6 * abs(r - 14.5)));
  gl_FragColor = vec4(col, 1.0);
` + OUTPUT;

const AURORA_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 vUv;
varying vec3 vPlanet;
varying vec3 vEyePos;
void main() {
  vUv = uv;
  vPlanet = mat3(modelMatrix) * position;
  vEyePos = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vEyePos, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const AURORA_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying vec2 vUv;
varying vec3 vPlanet;
varying vec3 vEyePos;
uniform float uTime;
uniform vec3 uLow, uHigh, uSunDir;
void main() {
  float h = clamp(vUv.y, 0.0, 1.0);
  float around = vUv.x;
  float t = uTime;
  float wave = sin(around * 26.0 + t * 0.78 + sin(h * 7.2 + t * 0.42) * 1.55);
  float wave2 = sin(around * 49.0 - t * 1.18 + h * 5.4);
  float folds = 0.48 + 0.52 * (0.5 + 0.5 * wave) * (0.55 + 0.45 * wave2);
  float rays = pow(abs(sin(around * 78.0 + t * 0.33 + h * 2.6)), 1.55);
  float shimmer = 0.62 + 0.38 * sin(t * 3.6 + around * 21.0 + h * 9.0);
  float heightFade = smoothstep(0.0, 0.14, h) * (1.0 - smoothstep(0.58, 1.0, h));
  float curtain = folds * (0.38 + 0.92 * rays) * shimmer;
  vec3 col = mix(uLow, uHigh, smoothstep(0.28, 0.96, h));
  col *= (0.45 + 0.42 * rays);
  float sun = dot(normalize(vPlanet), uSunDir);
  float night = 1.0 - smoothstep(-0.18, 0.38, sun);
  // Four curtains per pole can overlap along the limb.
  float alpha = heightFade * curtain * night * 0.38;
  if (alpha < 0.012) discard;
  gl_FragColor = vec4(col, alpha);
  #include <logdepthbuf_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function auroraPalette(biome: PlanetDef['biome']): { low: THREE.Color; high: THREE.Color } {
  if (biome === 'crystal' || biome === 'toxic') {
    return { low: new THREE.Color(1.15, 0.28, 1.35), high: new THREE.Color(0.22, 1.25, 1.45) };
  }
  if (biome === 'volcanic' || biome === 'desert') {
    return { low: new THREE.Color(1.45, 0.62, 0.12), high: new THREE.Color(1.35, 0.12, 0.18) };
  }
  return { low: new THREE.Color(0.18, 1.25, 0.92), high: new THREE.Color(0.72, 0.28, 1.35) };
}

function makePolarAuroraGeometry(
  hoverRadius: number,
  curtainHeight: number,
  latMinDeg: number,
  latMaxDeg: number,
  segs: number
): THREE.BufferGeometry {
  const layers = 4;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const bottom = hoverRadius - curtainHeight * 0.18;
  const top = hoverRadius + curtainHeight * 0.82;
  for (const pole of [1, -1]) {
    for (let layer = 0; layer < layers; layer++) {
      const lat = THREE.MathUtils.degToRad(
        latMinDeg + ((latMaxDeg - latMinDeg) * layer) / Math.max(1, layers - 1)
      );
      const cy = Math.sin(lat) * pole;
      const ring = Math.cos(lat);
      const base = positions.length / 3;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const x = Math.cos(a) * ring;
        const z = Math.sin(a) * ring;
        const u = i / segs;
        positions.push(x * bottom, cy * bottom, z * bottom);
        uvs.push(u, 0);
        positions.push(x * top, cy * top, z * top);
        uvs.push(u, 1);
      }
      for (let i = 0; i < segs; i++) {
        const i0 = base + i * 2;
        indices.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export class PlanetRenderer {
  readonly group: THREE.Group;

  private planet: PlanetDef;
  private roots: QuadNode[] = [];
  private readonly noise = makeNoiseVolume();
  private readonly planetCenter = new THREE.Vector3();
  private readonly padCenter = new THREE.Vector3();
  private readonly time = { value: 0 };
  private terrainMat!: THREE.ShaderMaterial;
  private oceanMat: THREE.ShaderMaterial | null = null;
  private sunLight = new THREE.DirectionalLight(0xffffff, 1.85);
  private hemiLight = new THREE.HemisphereLight(0x88aacc, 0x243044, 0.42);
  private ambientLight = new THREE.AmbientLight(0x2a3c58, 0.22);
  private scenery: (AureliaWilds | AureliaClouds | AureliaPort)[] = [];
  private decor = new THREE.Group();
  private launchpadGroup: THREE.Group | null = null;
  private starportGroup: THREE.Group | null = null;
  private beaconMat: THREE.MeshStandardMaterial | null = null;
  private approachRings: THREE.Mesh[] = [];
  private approachRingMats: THREE.MeshBasicMaterial[] = [];
  private runwayLightMats: THREE.MeshBasicMaterial[] = [];
  private outpostRadar: THREE.Object3D | null = null;
  private outpostTowerMats: THREE.MeshBasicMaterial[] = [];
  private auroraUniforms: Record<string, THREE.IUniform> | null = null;
  private lastShipPos: Vec3 | null = null;
  private lodNeedsWarmup = true;

  constructor(planet: PlanetDef) {
    this.planet = planet;
    this.group = new THREE.Group();
    this.group.name = 'PlanetRenderer';
    this.group.add(this.sunLight, this.sunLight.target, this.hemiLight, this.ambientLight, this.decor);
    this.rebuildPlanet();
  }

  setPlanet(planet: PlanetDef): void {
    this.planet = planet;
    this.rebuildPlanet();
  }

  update(shipPos: Vec3, cameraWorldPos: Vec3, elapsedTime: number, dt: number): void {
    this.updateLod(shipPos);
    this.positionPatches(cameraWorldPos);
    this.time.value = elapsedTime;
    const planetCam = this.planetCenter.set(-cameraWorldPos.x, -cameraWorldPos.y, -cameraWorldPos.z);
    this.decor.position.copy(planetCam);
    for (const layer of this.scenery) layer.update(shipPos, cameraWorldPos, elapsedTime, dt);
    if (this.auroraUniforms) this.auroraUniforms.uTime.value = elapsedTime;
    if (this.launchpadGroup) {
      this.launchpadGroup.position.addVectors(this.padCenter, planetCam);
      this.launchpadGroup.visible = this.launchpadGroup.position.lengthSq() < 3500 ** 2;
      this.updateApproachGuides(shipPos, elapsedTime);
    }
    if (this.starportGroup) {
      this.starportGroup.position.copy(planetCam);
      this.starportGroup.visible = hypot3(shipPos.x, shipPos.y, shipPos.z) < this.planet.radius + 28000;
      this.updateStarportLandmarks(elapsedTime);
    }

    const sun = this.planet.sunDir;
    const sunOffset = Math.max(8000, this.planet.radius * 3);
    this.sunLight.position.set(
      planetCam.x + sun.x * sunOffset,
      planetCam.y + sun.y * sunOffset,
      planetCam.z + sun.z * sunOffset
    );
    this.sunLight.target.position.copy(planetCam);
    if (this.sunLight.castShadow) {
      // Keep a tight light frustum around the vessel in floating-origin space.
      this.sunLight.target.position.copy(shipPos).sub(cameraWorldPos);
      this.sunLight.position.copy(sun).multiplyScalar(155).add(this.sunLight.target.position);
    }
    this.sunLight.target.updateMatrixWorld();
    // Light the ship independently of the orbital camera. At altitude the sun
    // remains visible below the local horizontal until it meets the planet limb.
    const shipR = Math.max(1, hypot3(shipPos.x, shipPos.y, shipPos.z));
    const inside = this.planet.hasAtmosphere
      ? 1 - THREE.MathUtils.smoothstep(shipR, this.planet.radius, this.planet.radius + this.planet.atmosphereHeight)
      : 0;
    const sunDot = (shipPos.x * sun.x + shipPos.y * sun.y + shipPos.z * sun.z) / shipR;
    const horizon = -Math.sqrt(Math.max(0, 1 - (this.planet.radius / shipR) ** 2));
    const day = THREE.MathUtils.smoothstep(sunDot, -0.2, 0.55);
    const night = 1 - day;
    this.sunLight.intensity = 1.85 * THREE.MathUtils.smoothstep(sunDot, horizon - 0.06, horizon + 0.06);
    const atmo = this.planet.atmosphereColor;
    this.hemiLight.color.setRGB(
      THREE.MathUtils.lerp(0.38, atmo[0], day),
      THREE.MathUtils.lerp(0.52, atmo[1], day),
      THREE.MathUtils.lerp(0.78, atmo[2], day)
    );
    this.hemiLight.groundColor.setRGB(
      THREE.MathUtils.lerp(0.10, 0.16, day),
      THREE.MathUtils.lerp(0.12, 0.13, day),
      THREE.MathUtils.lerp(0.18, 0.10, day)
    );
    this.hemiLight.intensity = 0.36 + inside * (0.24 * night + 0.44 * day);
    this.ambientLight.color.setRGB(
      THREE.MathUtils.lerp(0.16, 0.13, day),
      THREE.MathUtils.lerp(0.22, 0.20, day),
      THREE.MathUtils.lerp(0.34, 0.27, day)
    );
    this.ambientLight.intensity = 0.15 + inside * 0.14;
    if (this.beaconMat) {
      this.beaconMat.emissiveIntensity = 0.95 + 2.5 * Math.pow(0.5 + 0.5 * Math.sin(elapsedTime * 4.6), 6);
    }
    void dt;
  }

  dispose(): void {
    this.clearLod();
    this.clearDecor();
    this.noise.dispose();
    this.sunLight.shadow.dispose();
    this.group.clear();
  }

  private rebuildPlanet(): void {
    this.clearLod();
    this.clearDecor();
    const p = this.planet;
    this.sunLight.color.setRGB(...p.palette.star);
    this.sunLight.castShadow = p.id === GALAXY_CONSTANTS.HOMEWORLD_ID && !QUALITY.isMobile;
    if (this.sunLight.castShadow) {
      const shadow = this.sunLight.shadow;
      shadow.mapSize.set(1536, 1536);
      Object.assign(shadow.camera, { left: -52, right: 52, top: 52, bottom: -52, near: 2, far: 320 });
      shadow.camera.updateProjectionMatrix();
      shadow.bias = -.00018;
      shadow.normalBias = .045;
      shadow.intensity = .69;
    }
    this.hemiLight.color.setRGB(...p.atmosphereColor);
    this.hemiLight.groundColor.setRGB(0.12, 0.14, 0.20);
    this.buildDecor();
    this.buildLodRoots();
    this.lodNeedsWarmup = true;
    this.lastShipPos = null;
  }

  private releaseNode(node: QuadNode): void {
    if (node.children) {
      for (const child of node.children) this.releaseNode(child);
      node.children = null;
    }
    if (node.mesh) {
      this.group.remove(node.mesh);
      // Water is a child sharing this geometry and its elevation attributes.
      node.mesh.geometry.dispose();
      node.mesh = null;
    }
  }

  private clearLod(): void {
    for (const root of this.roots) this.releaseNode(root);
    this.roots = [];
    this.terrainMat?.dispose();
    this.oceanMat?.dispose();
    this.oceanMat = null;
  }

  private clearDecor(): void {
    for (const layer of this.scenery) {
      this.group.remove(layer.group);
      layer.dispose();
    }
    this.scenery = [];
    disposeObject(this.decor);
    this.decor.clear();
    if (this.launchpadGroup) {
      this.group.remove(this.launchpadGroup);
      disposeObject(this.launchpadGroup);
      this.launchpadGroup = null;
    }
    if (this.starportGroup) {
      this.group.remove(this.starportGroup);
      disposeObject(this.starportGroup);
      this.starportGroup = null;
    }
    this.beaconMat = null;
    this.approachRings = [];
    this.approachRingMats = [];
    this.runwayLightMats = [];
    this.outpostRadar = null;
    this.outpostTowerMats = [];
    this.auroraUniforms = null;
  }

  private buildLodRoots(): void {
    this.roots = [];
    for (let face = 0; face < 6; face++) {
      const node = this.makeNode(face, -1, -1, 1, 1, 0);
      this.ensureMesh(node);
      this.roots.push(node);
    }
  }

  private makeNode(face: number, s0: number, t0: number, s1: number, t1: number, depth: number): QuadNode {
    const sm = (s0 + s1) * 0.5;
    const tm = (t0 + t1) * 0.5;
    const dir = cubeFaceDir(face, sm, tm);
    const sample = samplePlanetTerrain(this.planet, dir);
    const radius = sample.surfaceRadius;
    const corner = cubeFaceDir(face, s0, t0);
    const patchSize = dist3(
      { x: dir.x * radius, y: dir.y * radius, z: dir.z * radius },
      { x: corner.x * radius, y: corner.y * radius, z: corner.z * radius }
    ) * 2;
    return {
      face,
      s0,
      t0,
      s1,
      t1,
      depth,
      children: null,
      mesh: null,
      center: { x: dir.x * radius, y: dir.y * radius, z: dir.z * radius },
      radius,
      patchSize: Math.max(patchSize, 4),
    };
  }

  private updateLod(shipPos: Vec3): void {
    const teleported =
      this.lastShipPos !== null &&
      dist3(shipPos, this.lastShipPos) > this.planet.radius * 0.1;
    const warmup = this.lodNeedsWarmup || this.lastShipPos === null || teleported;
    const splitBudget = warmup ? WARMUP_SPLITS : SPLITS_PER_FRAME;
    const prime = this.planet.id === GALAXY_CONSTANTS.HOMEWORLD_ID;
    const backgroundBudget = prime && !warmup ? (QUALITY.isMobile ? 2 : 3) : splitBudget;
    const mergeBudget = prime && !warmup ? 6 : MERGES_PER_FRAME;
    this.lodNeedsWarmup = false;
    this.lastShipPos = { x: shipPos.x, y: shipPos.y, z: shipPos.z };

    // Refine the patches under the aircraft first, even if another cube
    // face happens to come first in traversal order. Avoid a frame of ocean
    // under the launchpad on startup or when jumping back to the planet.
    const pending: { node: QuadNode; priority: number }[] = [];
    let merges = 0;
    const visit = (node: QuadNode) => {
      const d = dist3(shipPos, node.center);
      if (node.children) {
        if (d > node.patchSize * MERGE_K && merges < mergeBudget) {
          this.mergeNode(node);
          merges++;
          return;
        }
        for (const child of node.children) visit(child);
        return;
      }
      const maxDepth = d < this.planet.radius * 0.35 ? MAX_DEPTH : Math.min(MAX_DEPTH, 5);
      if (node.depth < maxDepth && d < node.patchSize * SPLIT_K) {
        pending.push({ node, priority: d / node.patchSize });
      }
    };
    for (const root of this.roots) visit(root);
    for (let splits = 0; pending.length && splits < splitBudget; splits++) {
      let best = 0;
      for (let i = 1; i < pending.length; i++) {
        if (pending[i].priority < pending[best].priority) best = i;
      }
      // Spend the full budget only when the aircraft outruns nearby mesh
      // generation. Distant refinements can stream in over several frames.
      if (splits >= backgroundBudget && pending[best].priority > .86) break;
      const { node } = pending[best];
      pending[best] = pending[pending.length - 1];
      pending.pop();
      this.splitNode(node);
      for (const child of node.children!) visit(child);
    }
  }

  private splitNode(node: QuadNode): void {
    if (node.children) return;
    this.releaseNode(node);
    const sm = (node.s0 + node.s1) * 0.5;
    const tm = (node.t0 + node.t1) * 0.5;
    const d = node.depth + 1;
    node.children = [
      this.makeNode(node.face, node.s0, node.t0, sm, tm, d),
      this.makeNode(node.face, sm, node.t0, node.s1, tm, d),
      this.makeNode(node.face, node.s0, tm, sm, node.t1, d),
      this.makeNode(node.face, sm, tm, node.s1, node.t1, d),
    ];
  }

  private mergeNode(node: QuadNode): void {
    if (!node.children) return;
    this.releaseNode(node);
    this.ensureMesh(node);
  }

  private ensureMesh(node: QuadNode): void {
    if (node.mesh) return;
    const geo = this.buildPatchGeometry(node);
    const seaOnly = geo.userData.submerged ? this.oceanMat : null;
    const mesh = new THREE.Mesh(geo, seaOnly ?? this.terrainMat);
    mesh.frustumCulled = true;
    if (this.oceanMat && geo.userData.wet && !seaOnly) {
      const sea = new THREE.Mesh(geo, this.oceanMat);
      mesh.add(sea);
    }
    node.mesh = mesh;
    this.group.add(mesh);
  }

  private positionPatches(cameraWorldPos: Vec3): void {
    // No line of sight can exceed the two tangent lengths to the solid
    // interior. Leave a margin for the coarsest mesh's chord error.
    const { radius, terrainAmplitude, hasOcean, seaLevel } = this.planet;
    const core = (hasOcean ? radius + seaLevel : radius - terrainAmplitude * 1.3) * 0.99;
    const cameraR = hypot3(cameraWorldPos.x, cameraWorldPos.y, cameraWorldPos.z);
    const horizon = Math.sqrt(Math.max(0, cameraR ** 2 - core ** 2));
    const walk = (node: QuadNode) => {
      if (node.children) {
        for (const c of node.children) walk(c);
        return;
      }
      // Only build the final leaves, after all splits for this frame.
      this.ensureMesh(node);
      if (node.mesh) {
        node.mesh.position.set(
          node.center.x - cameraWorldPos.x,
          node.center.y - cameraWorldPos.y,
          node.center.z - cameraWorldPos.z
        );
        const geo = node.mesh.geometry;
        const bound = geo.boundingSphere!;
        const farthest = Math.sqrt(Math.max(0, geo.userData.maxRadius ** 2 - core ** 2));
        const reach = horizon + farthest + bound.radius + bound.center.length();
        node.mesh.visible = cameraR <= core || node.mesh.position.lengthSq() <= reach ** 2;
      }
    };
    for (const root of this.roots) walk(root);
  }

  private buildPatchGeometry(node: QuadNode): THREE.BufferGeometry {
    // Refine the alpine skyline where single triangles would span entire ridges.
    const alpine = !QUALITY.isMobile && this.planet.id === GALAXY_CONSTANTS.HOMEWORLD_ID
      && node.patchSize > 1250 && node.patchSize < 11000
      && node.radius > this.planet.radius + 700;
    const n = alpine ? GRID * 2 - 1 : GRID;
    const innerCount = n * n;
    const skirtCount = n * 4;
    const vertCount = innerCount + skirtCount;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const world = new Float32Array(vertCount * 3);
    const heights = new Float32Array(vertCount);
    let maxDepth = 0;
    let maxHeight = -Infinity;

    const cx = node.center.x;
    const cy = node.center.y;
    const cz = node.center.z;

    for (let j = 0; j < n; j++) {
      const t = node.t0 + ((node.t1 - node.t0) * j) / (n - 1);
      for (let i = 0; i < n; i++) {
        const s = node.s0 + ((node.s1 - node.s0) * i) / (n - 1);
        const dir = cubeFaceDir(node.face, s, t);
        const sample = samplePlanetTerrain(this.planet, dir);
        const r = sample.surfaceRadius;
        const idx = j * n + i;
        heights[idx] = r - this.planet.radius;
        maxHeight = Math.max(maxHeight, heights[idx]);
        if (sample.isOcean) maxDepth = Math.max(maxDepth, this.planet.seaLevel - heights[idx]);
        const wx = dir.x * r;
        const wy = dir.y * r;
        const wz = dir.z * r;
        world[idx * 3] = wx;
        world[idx * 3 + 1] = wy;
        world[idx * 3 + 2] = wz;
        positions[idx * 3] = wx - cx;
        positions[idx * 3 + 1] = wy - cy;
        positions[idx * 3 + 2] = wz - cz;
        colors[idx * 3] = sample.color[0];
        colors[idx * 3 + 1] = sample.color[1];
        colors[idx * 3 + 2] = sample.color[2];
      }
    }

    const getW = (i: number, j: number, out: Vec3) => {
      // Continue the stencil one sample beyond each edge. Clamping here
      // lit adjoining patches differently, especially at the terminator.
      if (i < 0 || j < 0 || i >= n || j >= n) {
        const s = node.s0 + (node.s1 - node.s0) * i / (n - 1);
        const t = node.t0 + (node.t1 - node.t0) * j / (n - 1);
        const dir = cubeFaceDir(node.face, s, t);
        const r = samplePlanetTerrain(this.planet, dir).surfaceRadius;
        out.x = dir.x * r;
        out.y = dir.y * r;
        out.z = dir.z * r;
        return;
      }
      const k = (j * n + i) * 3;
      out.x = world[k];
      out.y = world[k + 1];
      out.z = world[k + 2];
    };
    const a: Vec3 = { x: 0, y: 0, z: 0 };
    const b: Vec3 = { x: 0, y: 0, z: 0 };
    const c: Vec3 = { x: 0, y: 0, z: 0 };
    const d: Vec3 = { x: 0, y: 0, z: 0 };

    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        getW(i - 1, j, a);
        getW(i + 1, j, b);
        getW(i, j - 1, c);
        getW(i, j + 1, d);
        const tx = b.x - a.x;
        const ty = b.y - a.y;
        const tz = b.z - a.z;
        const bx = d.x - c.x;
        const by = d.y - c.y;
        const bz = d.z - c.z;
        let nx = ty * bz - tz * by;
        let ny = tz * bx - tx * bz;
        let nz = tx * by - ty * bx;
        const idx = j * n + i;
        const wx = world[idx * 3];
        const wy = world[idx * 3 + 1];
        const wz = world[idx * 3 + 2];
        if (nx * wx + ny * wy + nz * wz < 0) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        const len = hypot3(nx, ny, nz) || 1;
        normals[idx * 3] = nx / len;
        normals[idx * 3 + 1] = ny / len;
        normals[idx * 3 + 2] = nz / len;
      }
    }

    const skirtDrop = Math.max(6, node.patchSize * SKIRT_FRAC);
    let skirtWrite = innerCount;
    const writeSkirt = (src: number) => {
      const wx = world[src * 3];
      const wy = world[src * 3 + 1];
      const wz = world[src * 3 + 2];
      const r = hypot3(wx, wy, wz) || 1;
      const scale = Math.max(0.2, (r - skirtDrop) / r);
      const k = skirtWrite;
      heights[k] = heights[src];
      world[k * 3] = wx * scale;
      world[k * 3 + 1] = wy * scale;
      world[k * 3 + 2] = wz * scale;
      positions[k * 3] = wx * scale - cx;
      positions[k * 3 + 1] = wy * scale - cy;
      positions[k * 3 + 2] = wz * scale - cz;
      colors[k * 3] = colors[src * 3];
      colors[k * 3 + 1] = colors[src * 3 + 1];
      colors[k * 3 + 2] = colors[src * 3 + 2];
      normals[k * 3] = normals[src * 3];
      normals[k * 3 + 1] = normals[src * 3 + 1];
      normals[k * 3 + 2] = normals[src * 3 + 2];
      skirtWrite++;
      return k;
    };

    const skirtIndex: number[][] = [[], [], [], []];
    for (let i = 0; i < n; i++) skirtIndex[0].push(writeSkirt(i));
    for (let j = 0; j < n; j++) skirtIndex[1].push(writeSkirt(j * n + (n - 1)));
    for (let i = n - 1; i >= 0; i--) skirtIndex[2].push(writeSkirt((n - 1) * n + i));
    for (let j = n - 1; j >= 0; j--) skirtIndex[3].push(writeSkirt(j * n));

    const indices: number[] = [];
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < n - 1; i++) {
        const i00 = j * n + i;
        const i10 = j * n + i + 1;
        const i01 = (j + 1) * n + i;
        const i11 = (j + 1) * n + i + 1;
        indices.push(i00, i10, i01, i10, i11, i01);
      }
    }

    const addSkirtQuads = (edge: number[], skirts: number[]) => {
      for (let i = 0; i < edge.length - 1; i++) {
        const a0 = edge[i];
        const a1 = edge[i + 1];
        const b0 = skirts[i];
        const b1 = skirts[i + 1];
        indices.push(a0, b0, a1, a1, b0, b1);
      }
    };
    const edge0: number[] = [];
    const edge1: number[] = [];
    const edge2: number[] = [];
    const edge3: number[] = [];
    for (let i = 0; i < n; i++) edge0.push(i);
    for (let j = 0; j < n; j++) edge1.push(j * n + (n - 1));
    for (let i = n - 1; i >= 0; i--) edge2.push((n - 1) * n + i);
    for (let j = n - 1; j >= 0; j--) edge3.push(j * n);
    addSkirtQuads(edge0, skirtIndex[0]);
    addSkirtQuads(edge1, skirtIndex[1]);
    addSkirtQuads(edge2, skirtIndex[2]);
    addSkirtQuads(edge3, skirtIndex[3]);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aPlanet', new THREE.BufferAttribute(world, 3));
    geo.setAttribute('aHeight', new THREE.BufferAttribute(heights, 1));
    geo.setIndex(indices);
    geo.computeBoundingSphere();
    geo.userData.wet = maxDepth > 0;
    geo.userData.submerged = maxHeight < this.planet.seaLevel;
    geo.userData.maxRadius = this.planet.radius + (maxDepth > 0 ? Math.max(this.planet.seaLevel, maxHeight) : maxHeight);
    if (geo.boundingSphere) geo.boundingSphere.radius += maxDepth;
    return geo;
  }

  private buildDecor(): void {
    const p = this.planet;
    const sun = p.sunDir;
    const pad = p.launchpadDir;
    const prime = p.id === GALAXY_CONSTANTS.HOMEWORLD_ID;
    const defines = prime ? { AURELIA: 1 } : {};
    const common = {
      ...(prime ? THREE.UniformsUtils.clone(THREE.UniformsLib.lights) : {}),
      uTime: this.time,
      uNoise: { value: this.noise },
      uSeed: { value: (p.seed % 65536) / 1024 },
      uSunDir: { value: new THREE.Vector3(sun.x, sun.y, sun.z) },
      uStar: { value: makeColor(p.palette.star) },
      uPlanetCenter: { value: this.planetCenter },
      uRadius: { value: p.radius },
      uScaleHeight: { value: Math.max(1, p.atmosphereScaleHeight) },
      uDensity: { value: p.hasAtmosphere ? p.atmosphereDensity : 0 },
      uAtmoColor: { value: makeColor(p.atmosphereColor) },
      uSunsetColor: { value: makeColor(p.sunsetColor) },
      uAmplitude: { value: p.terrainAmplitude },
      uGas: { value: p.biome === 'gas_giant' },
      uSea: { value: p.seaLevel },
      ...SHIP_SPOTLIGHT_UNIFORMS,
    };
    this.terrainMat = new THREE.ShaderMaterial({
      name: 'Planet surface',
      vertexShader: VERT,
      fragmentShader: TERRAIN_FRAG,
      vertexColors: true,
      defines: { ...defines, SURFACE: 1 },
      lights: prime,
      uniforms: {
        ...common,
        uCities: { value: ['temperate', 'oceanic', 'jungle'].includes(p.biome) },
        uVolcanic: { value: p.biome === 'volcanic' },
        uGlints: { value: p.biome === 'crystal' || p.biome === 'ice' },
        uPad: { value: new THREE.Vector3(pad.x, pad.y, pad.z) },
        uOutpost: { value: new THREE.Vector3() },
        ...(prime ? {
          uCityEast: { value: new THREE.Vector3().copy(runwayFrame(p).forward).multiplyScalar(runwayFrame(p).radius) },
          uCityRight: { value: new THREE.Vector3().copy(runwayFrame(p).right).multiplyScalar(runwayFrame(p).radius) },
        } : {}),
      },
    });
    if (p.hasOcean) {
      this.oceanMat = new THREE.ShaderMaterial({
        name: 'Sea surface',
        vertexShader: VERT,
        fragmentShader: OCEAN_FRAG,
        vertexColors: true,
        defines: { ...defines, SURFACE: 1, WATER: 1 },
        lights: prime,
        uniforms: {
          ...common,
          uOceanColor: { value: makeColor(p.palette.ocean) },
          uDeepColor: { value: makeColor(p.palette.deep) },
        },
      });
    }

    if (p.hasAtmosphere && p.atmosphereHeight > 0) {
      const radius = p.radius + p.atmosphereHeight;
      const atmosphere = new THREE.Mesh(
        new THREE.SphereGeometry(radius, 112, 72),
        new THREE.ShaderMaterial({
          name: 'Atmospheric scattering',
          vertexShader: VERT,
          fragmentShader: ATMOS_FRAG,
          defines: prime ? { AURELIA_SKY: 1 } : {},
          uniforms: { ...common, uAtmoRadius: { value: radius } },
          side: THREE.BackSide,
          transparent: true,
          depthWrite: false,
        })
      );
      atmosphere.renderOrder = -2;
      this.decor.add(atmosphere);
      if (prime) {
        this.scenery = [new AureliaWilds(p), new AureliaPort(p), new AureliaClouds(p)];
        for (const layer of this.scenery) this.group.add(layer.group);
      } else if (p.cloudCoverage > 0) {
        const clouds = new THREE.Mesh(
          new THREE.SphereGeometry(p.radius + p.atmosphereHeight * 0.34, 112, 72),
          new THREE.ShaderMaterial({
            name: 'Cloud deck',
            vertexShader: VERT,
            fragmentShader: CLOUD_FRAG,
            uniforms: {
              ...common,
              uCloudColor: { value: makeColor(p.palette.clouds) },
              uCoverage: { value: p.cloudCoverage },
            },
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: false,
          })
        );
        clouds.renderOrder = 2;
        this.decor.add(clouds);
      }
      const hover = p.radius + p.atmosphereHeight * 0.62;
      const curtainH = Math.max(180, p.atmosphereHeight * 0.22);
      const palette = auroraPalette(p.biome);
      this.auroraUniforms = {
        uTime: this.time,
        uLow: { value: palette.low },
        uHigh: { value: palette.high },
        uSunDir: { value: new THREE.Vector3(sun.x, sun.y, sun.z) },
      };
      const aurora = new THREE.Mesh(
        makePolarAuroraGeometry(hover, curtainH, 66, 76, QUALITY.isMobile ? 64 : 96),
        new THREE.ShaderMaterial({
          name: 'Polar aurora curtains',
          vertexShader: AURORA_VERT,
          fragmentShader: AURORA_FRAG,
          uniforms: this.auroraUniforms,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
        })
      );
      aurora.frustumCulled = false;
      aurora.renderOrder = 3;
      this.decor.add(aurora);
    }
    if (p.hasRings) {
      const inner = p.radius * p.ringInnerRatio;
      const outer = p.radius * p.ringOuterRatio;
      const rings = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 256, 1),
        new THREE.ShaderMaterial({
          name: 'Ring plane',
          vertexShader: VERT,
          fragmentShader: RING_FRAG,
          uniforms: {
            ...common,
            uRingColor: { value: makeColor(p.ringColor) },
            uInner: { value: inner },
            uOuter: { value: outer },
          },
          side: THREE.DoubleSide,
          transparent: true,
          depthWrite: false,
          forceSinglePass: true,
        })
      );
      rings.rotation.x = Math.PI / 2;
      rings.renderOrder = 3;
      this.decor.add(rings);
    }
    if (p.landable) {
      this.padCenter.set(pad.x, pad.y, pad.z).multiplyScalar(samplePlanetTerrain(p, pad).collisionRadius);
      this.launchpadGroup = this.buildLaunchpad();
      this.group.add(this.launchpadGroup);
      this.starportGroup = this.buildStarportLandmarks();
      this.group.add(this.starportGroup);
      if (prime) {
        for (const site of [this.launchpadGroup, this.starportGroup]) {
          site.traverse(o => {
            if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) {
              o.receiveShadow = true;
              o.castShadow = o.parent?.name !== 'Runway 09/27';
            }
          });
        }
      }
    }
  }

  private buildLaunchpad(): THREE.Group {
    const g = new THREE.Group();
    g.name = 'Launchpad Alpha';
    const up = this.padCenter.clone().normalize();
    const east = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), up);
    if (east.lengthSq() < 1e-8) east.set(0, 0, -1);
    const back = east.normalize().negate();
    const right = new THREE.Vector3().crossVectors(up, back);
    g.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, back));

    const deck = new THREE.CircleGeometry(28, 8, Math.PI / 8).rotateX(-Math.PI / 2);
    const deckMat = new THREE.ShaderMaterial({
      name: 'Alpha deck inlays',
      vertexShader: VERT,
      fragmentShader: DECK_FRAG,
      defines: this.terrainMat.lights ? { DECK: 1, AURELIA: 1 } : { DECK: 1 },
      lights: this.terrainMat.lights,
      uniforms: { ...this.terrainMat.uniforms },
    });
    const surface = new THREE.Mesh(deck, deckMat);
    surface.position.y = 0.008;
    g.add(surface);

    const armor = new THREE.MeshStandardMaterial({ color: 0x8b9eac, metalness: 0.4, roughness: 0.42 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x273844, metalness: 0.4, roughness: 0.59 });
    const ceramic = new THREE.MeshStandardMaterial({ color: 0xd8e1df, metalness: 0.22, roughness: 0.31 });
    const safety = new THREE.MeshStandardMaterial({ color: 0xff8029, metalness: 0.2, roughness: 0.49 });
    const strip = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.035, 0.94, 1.35) });
    const flood = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.9, 1.12, 1.32) });
    this.beaconMat = new THREE.MeshStandardMaterial({ color: 0xff8822, emissive: 0xff4109 });

    // Bake static hardware by finish. Hundreds of individual fins, lamps and
    // tank fittings cost just one draw call per material.
    const batches = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const part = (mat: THREE.Material, geo: THREE.BufferGeometry, x: number, y: number, z: number,
                  yaw = 0, tilt = 0) => {
      geo.rotateX(tilt).rotateY(yaw).translate(x, y, z);
      if (!batches.has(mat)) batches.set(mat, []);
      batches.get(mat)!.push(geo);
    };
    const box = (mat: THREE.Material, w: number, h: number, d: number,
                 x: number, y: number, z: number, yaw = 0, tilt = 0) =>
      part(mat, new THREE.BoxGeometry(w, h, d), x, y, z, yaw, tilt);
    const tube = (mat: THREE.Material, top: number, bottom: number, h: number,
                  x: number, y: number, z: number) =>
      part(mat, new THREE.CylinderGeometry(top, bottom, h, 16), x, y, z);

    part(dark, new THREE.CylinderGeometry(28, 28.55, 1.8, 8, 1, false, Math.PI / 8), 0, -0.94, 0);
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4;
      const x = Math.sin(angle);
      const z = Math.cos(angle);
      box(armor, 20.9, 0.46, 0.24, x * 25.94, -0.26, z * 25.94, angle);
      for (const sign of [-1, 1]) {
        box(strip, 3.6, 0.12, 0.31, x * 25.99 + z * sign * 7.1, -0.11,
            z * 25.99 - x * sign * 7.1, angle);
      }
      if (i % 2 !== 0) continue;
      // Recessed exhaust trenches, beyond the flight deck.
      box(dark, 9.6, 0.8, 4.9, x * 28.46, -0.5, z * 28.46, angle);
      for (let fin = -12; fin <= 12; fin++) {
        box(armor, 0.17, 0.11, 4.62, x * 28.46 + z * fin * 0.37, -0.035,
            z * 28.46 - x * fin * 0.37, angle);
      }
      for (const side of [-1, 1]) {
        box(safety, 0.32, 0.33, 4.96, x * 28.46 + z * side * 4.77, -0.08,
            z * 28.46 - x * side * 4.77, angle);
      }
    }

    for (const x of [-12.2, 12.2]) {
      for (const z of [-26.4, 26.4]) {
        const yaw = Math.atan2(-x, -z);
        tube(dark, 1.35, 2.05, 3.1, x, -0.43, z);
        tube(armor, 0.4, 0.87, 6.65, x, 4.24, z);
        tube(safety, 0.69, 0.78, 0.67, x, 2.87, z);
        tube(dark, 0.67, 0.52, 1.15, x, 7.24, z);
        box(strip, 0.15, 3.2, 0.13, x + Math.sin(yaw) * 0.59, 5.02, z + Math.cos(yaw) * 0.59, yaw, -0.07);
        box(dark, 3.15, 1.16, 0.76, x, 8.15, z, yaw, 0.32);
        for (let j = -1; j <= 1; j++) {
          box(flood, 0.81, 0.74, 0.1, x + Math.sin(yaw) * 0.4 + Math.cos(yaw) * j,
              8.02, z + Math.cos(yaw) * 0.4 - Math.sin(yaw) * j, yaw, 0.32);
        }
        tube(this.beaconMat, 0.22, 0.31, 0.54, x, 9.01, z);
      }
    }

    // Cryogenic tanks and a service manifold on the port side.
    for (const z of [-11, -6.8, -2.6]) {
      tube(dark, 1.97, 2.09, 2.3, -30, -0.3, z);
      tube(ceramic, 1.64, 1.64, 4.1, -30, 2.78, z);
      part(ceramic, new THREE.SphereGeometry(1.64, 16, 10).scale(1, 0.52, 1), -30, 4.82, z);
      for (const y of [1.53, 4.26]) tube(armor, 1.72, 1.72, 0.18, -30, y, z);
      tube(safety, 1.66, 1.66, 0.62, -30, 3.36, z);
      tube(dark, 0.44, 0.59, 0.41, -30, 5.71, z);
      tube(strip, 0.32, 0.32, 0.14, -30, 5.96, z);
    }
    box(armor, 0.44, 0.5, 10.8, -28.31, 1.01, -6.8);

    // Stepped relay tower, antenna dish, feed horn and obstruction lights.
    const tx = 29, tz = -12;
    box(dark, 5.4, 4.6, 5.4, tx, 0.54, tz);
    box(ceramic, 4.8, 2.4, 4.8, tx, 3.62, tz);
    box(strip, 4.87, 0.23, 4.87, tx, 4.22, tz);
    tube(armor, 0.45, 1.28, 9.7, tx, 9.4, tz);
    for (const y of [6.1, 9.4, 12.7]) tube(safety, 1.13, 1.25, 0.73, tx, y, tz);
    tube(dark, 0.09, 0.24, 4.5, tx, 16.35, tz);
    tube(this.beaconMat, 0.2, 0.2, 0.52, tx, 18.67, tz);
    const dish = new THREE.SphereGeometry(3.6, 24, 8, 0, Math.PI * 2, Math.PI * 0.72, Math.PI * 0.28);
    ceramic.side = THREE.DoubleSide;
    part(ceramic, dish, tx - 2.5, 12.3, tz + 1.9, -0.92, 0.86);
    part(dark, new THREE.CylinderGeometry(0.2, 0.1, 3.7, 8), tx - 1.46, 11.17, tz + 1.10, -0.92, 0.86);
    part(flood, new THREE.SphereGeometry(0.21, 8, 6), tx - 2.5, 12.3, tz + 1.9);

    for (const [material, pieces] of batches) {
      const geometry = mergeGeometries(pieces);
      for (const piece of pieces) piece.dispose();
      g.add(new THREE.Mesh(geometry, material));
    }

    this.approachRings = [];
    this.approachRingMats = [];
    const heights = [18, 48, 95];
    const radii = [22.4, 24.2, 26.0];
    for (let i = 0; i < heights.length; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x38e8ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(new THREE.RingGeometry(radii[i] - 1.15, radii[i], 72), mat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = heights[i];
      ring.renderOrder = 4;
      ring.frustumCulled = false;
      g.add(ring);
      this.approachRings.push(ring);
      this.approachRingMats.push(mat);
    }
    return g;
  }

  private updateApproachGuides(shipPos: Vec3, elapsedTime: number): void {
    if (this.approachRingMats.length === 0) return;
    const padDist = hypot3(
      shipPos.x - this.padCenter.x,
      shipPos.y - this.padCenter.y,
      shipPos.z - this.padCenter.z
    );
    const shipR = hypot3(shipPos.x, shipPos.y, shipPos.z);
    const sample = samplePlanetTerrain(this.planet, shipPos);
    const agl = shipR - sample.collisionRadius - SHIP_CONSTANTS.GEAR_HEIGHT;
    const distFade = 1 - THREE.MathUtils.smoothstep(padDist, 980, 1200);
    const airFade = THREE.MathUtils.smoothstep(agl, 0.7, 4.2);
    const fade = THREE.MathUtils.clamp(distFade * airFade, 0, 1);
    for (let i = 0; i < this.approachRingMats.length; i++) {
      const wave = 0.5 + 0.5 * Math.sin(elapsedTime * 3.4 - i * 1.15);
      const mat = this.approachRingMats[i];
      mat.opacity = fade * (0.18 + 0.42 * wave);
      const ring = this.approachRings[i];
      ring.visible = fade > 0.02;
      const pulse = 1 + 0.035 * wave;
      ring.scale.set(pulse, pulse, 1);
    }
  }

  private padTangentFrame(): { up: THREE.Vector3; tangent: THREE.Vector3; right: THREE.Vector3 } {
    const up = this.padCenter.clone().normalize();
    const east = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), up);
    if (east.lengthSq() < 1e-8) east.set(0, 0, -1);
    const tangent = east.normalize().negate();
    const right = new THREE.Vector3().crossVectors(up, tangent).normalize();
    return { up, tangent, right };
  }

  private sampleSurfacePose(dir: THREE.Vector3): { position: THREE.Vector3; normal: THREE.Vector3 } {
    const unit = dir.clone().normalize();
    const sample = samplePlanetTerrain(this.planet, unit);
    const position = unit.clone().multiplyScalar(sample.surfaceRadius);
    const eps = 0.00018;
    const east = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), unit);
    if (east.lengthSq() < 1e-8) east.set(1, 0, 0);
    east.normalize();
    const north = new THREE.Vector3().crossVectors(unit, east).normalize();
    const sampleAt = (offset: THREE.Vector3) => {
      const d = unit.clone().addScaledVector(offset, eps).normalize();
      const s = samplePlanetTerrain(this.planet, d);
      return d.multiplyScalar(s.surfaceRadius);
    };
    const pE = sampleAt(east);
    const pN = sampleAt(north);
    const normal = new THREE.Vector3().subVectors(pE, position).cross(new THREE.Vector3().subVectors(pN, position));
    if (normal.dot(unit) < 0) normal.negate();
    if (normal.lengthSq() < 1e-10) normal.copy(unit);
    else normal.normalize();
    return { position, normal };
  }

  private offsetFromPad(tangent: THREE.Vector3, meters: number): THREE.Vector3 {
    const radius = Math.max(1, this.padCenter.length());
    return this.padCenter.clone().addScaledVector(tangent, meters).normalize().multiplyScalar(radius);
  }

  private buildStarportLandmarks(): THREE.Group {
    const g = new THREE.Group();
    g.name = 'Starport Landmarks';
    g.add(buildRunway(this.planet));
    const { tangent, right } = this.padTangentFrame();
    this.runwayLightMats = [];

    const lampGeo = new THREE.SphereGeometry(0.42, 10, 8);
    const mastGeo = new THREE.CylinderGeometry(0.07, 0.1, 1.35, 8);
    const mastMat = new THREE.MeshStandardMaterial({ color: 0x2a3844, metalness: 0.55, roughness: 0.42 });
    for (let i = 0; i < 8; i++) {
      const dist = 45 + (i * (240 - 45)) / 7;
      const guess = this.offsetFromPad(tangent, dist);
      const pose = this.sampleSurfacePose(guess);
      const side = (i % 2 === 0 ? 1 : -1) * 3.4;
      pose.position.addScaledVector(right, side);
      const grounded = this.sampleSurfacePose(pose.position);
      const lamp = new THREE.Group();
      lamp.position.copy(grounded.position);
      lamp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), grounded.normal);
      const mast = new THREE.Mesh(mastGeo, mastMat);
      mast.position.y = 0.68;
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? new THREE.Color(0.09, 1.08, 1.52) : new THREE.Color(0.11, 1.15, 0.6),
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const bulb = new THREE.Mesh(lampGeo, mat);
      bulb.position.y = 1.42;
      lamp.add(mast, bulb);
      g.add(lamp);
      this.runwayLightMats.push(mat);
    }

    const outGuess = this.offsetFromPad(tangent, 320);
    const outPose = this.sampleSurfacePose(outGuess);
    this.terrainMat.uniforms.uOutpost.value.copy(outPose.position).normalize();
    const outpost = this.buildScienceOutpost();
    outpost.position.copy(outPose.position);
    outpost.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), outPose.normal);
    g.add(outpost);
    return g;
  }

  private buildScienceOutpost(): THREE.Group {
    const g = new THREE.Group();
    g.name = 'Horizon Science Outpost';
    const ceramic = new THREE.MeshStandardMaterial({ color: 0xd5e0de, metalness: 0.22, roughness: 0.34 });
    const armor = new THREE.MeshStandardMaterial({ color: 0x6d7f8c, metalness: 0.48, roughness: 0.4 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x24323c, metalness: 0.42, roughness: 0.55 });
    const windowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.18, 0.66, 0.21) });
    const cyanGlow = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.12, 0.9, 1.24),
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const pad = new THREE.Mesh(new THREE.CylinderGeometry(16.5, 17.2, 0.7, 24), dark);
    pad.position.y = 0.2;
    g.add(pad);

    const dome = new THREE.Mesh(new THREE.IcosahedronGeometry(8.4, 2), ceramic);
    dome.position.y = 5.4;
    dome.scale.set(1, 0.72, 1);
    g.add(dome);

    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const win = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.85, 0.18), windowMat);
      win.position.set(Math.cos(a) * 7.15, 5.15, Math.sin(a) * 7.15);
      win.lookAt(0, 5.15, 0);
      g.add(win);
    }
    const oculus = new THREE.Mesh(new THREE.SphereGeometry(1.15, 12, 10), windowMat);
    oculus.position.y = 11.15;
    g.add(oculus);

    const annex = new THREE.Mesh(new THREE.BoxGeometry(7.4, 3.2, 5.6), armor);
    annex.position.set(-11.2, 1.7, 3.4);
    g.add(annex);
    const annexWin = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.7, 0.12), windowMat);
    annexWin.position.set(-11.2, 2.15, 6.22);
    g.add(annexWin);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.28, 14.5, 10), dark);
    mast.position.set(10.4, 7.4, -4.2);
    g.add(mast);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.48, 10, 8), cyanGlow);
    beacon.position.set(10.4, 14.85, -4.2);
    g.add(beacon);

    const radarBase = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.45, 1.6, 12), armor);
    radarBase.position.set(8.6, 1.15, 8.2);
    g.add(radarBase);
    const radar = new THREE.Group();
    radar.position.set(8.6, 2.35, 8.2);
    const dish = new THREE.Mesh(
      new THREE.SphereGeometry(2.35, 18, 10, 0, Math.PI * 2, Math.PI * 0.62, Math.PI * 0.38),
      ceramic
    );
    dish.rotation.x = 0.72;
    const feed = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 2.1, 8), dark);
    feed.position.set(0, 0.85, 0.55);
    feed.rotation.x = 0.72;
    radar.add(dish, feed);
    g.add(radar);
    this.outpostRadar = radar;

    const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 1.15, 28, 10), armor);
    tower.position.set(-6.8, 14.1, -9.4);
    g.add(tower);
    const cabin = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.35, 2.4, 10), ceramic);
    cabin.position.set(-6.8, 28.4, -9.4);
    g.add(cabin);
    this.outpostTowerMats = [];
    const redMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.6, 0.18, 0.14),
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const cyanMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.12, 1.12, 1.55),
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const red = new THREE.Mesh(new THREE.SphereGeometry(0.38, 10, 8), redMat);
    red.position.set(-6.8, 30.05, -9.4);
    const cyan = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), cyanMat);
    cyan.position.set(-6.8, 22.4, -9.4);
    g.add(red, cyan);
    this.outpostTowerMats.push(redMat, cyanMat);
    return g;
  }

  private updateStarportLandmarks(elapsedTime: number): void {
    for (let i = 0; i < this.runwayLightMats.length; i++) {
      const phase = (elapsedTime * 1.65 + i / this.runwayLightMats.length) % 1;
      const on = phase < 0.18;
      const mat = this.runwayLightMats[i];
      mat.opacity = on ? 1 : 0.22;
      const pulse = on ? 1.15 : 0.55;
      if (i % 2 === 0) mat.color.setRGB(0.18 * pulse, 2.4 * pulse, 3.2 * pulse);
      else mat.color.setRGB(0.22 * pulse, 2.6 * pulse, 1.35 * pulse);
    }
    if (this.outpostRadar) this.outpostRadar.rotation.y = elapsedTime * 0.85;
    if (this.outpostTowerMats.length >= 2) {
      const redOn = Math.sin(elapsedTime * 5.4) > 0.15;
      const cyanOn = Math.sin(elapsedTime * 3.1 + 1.2) > 0.05;
      this.outpostTowerMats[0].opacity = redOn ? 1 : 0.18;
      this.outpostTowerMats[1].opacity = cyanOn ? 0.95 : 0.2;
    }
  }
}
