import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { ShipState } from '../core/types.ts';

/** Desktop HDR pass, before bloom. Depth here is logarithmic, even near the runway. */
export class AureliaFlightPass extends ShaderPass {
  private readonly inverse = new THREE.Quaternion();
  constructor() {
    super({
      name: 'Aurelia light and motion',
      uniforms: {
        tDiffuse: { value: null }, tDepth: { value: null },
        logFar: { value: 0 }, motion: { value: new THREE.Vector3() },
        lens: { value: new THREE.Vector2() }, protect: { value: 0 },
      },
      vertexShader: `
        varying vec2 coord;
        void main() {
          coord = uv;
          gl_Position = vec4(position.xy, 0., 1.);
        }`,
      fragmentShader: `
        uniform sampler2D tDiffuse, tDepth;
        uniform vec3 motion;
        uniform vec2 lens;
        uniform float logFar, protect;
        varying vec2 coord;
        float depthAt(vec2 uv) {
          return exp2(texture2D(tDepth, uv).x * logFar) - 1.;
        }
        // Opposed samples suppress occlusion along continuous sloped surfaces.
        float cavity(vec2 offset, float z, float r) {
          vec2 dz = (z - vec2(depthAt(coord + offset), depthAt(coord - offset))) / r;
          vec2 nearby = 1. - smoothstep(vec2(.55),vec2(2.),abs(dz));
          return max(0., dot(clamp(dz, -.8, .8), nearby) - .065);
        }
        void main() {
          vec3 color = texture2D(tDiffuse,coord).rgb;
          float z = depthAt(coord);
          if (z > 0. && z < 550.) {
            float r = clamp(z * .022, .15, 4.);
            vec2 spread = lens * r / z;
            float ao = cavity(spread * vec2(.44,0.),z,r)
                     + cavity(spread * vec2(0.,.44),z,r)
                     + cavity(spread * vec2(.72,.72),z,r)
                     + cavity(spread * vec2(.72,-.72),z,r);
            color *= 1. - min(.29, ao * .132) * (1. - smoothstep(210.,550.,z));
          }
          // A short virtual shutter projects the flight vector onto the scene.
          // Reject taps across silhouettes so the aircraft never bleeds into the landscape.
          if (z > protect && z < 2800. && dot(motion,motion) > .0001) {
            vec2 span = (motion.xy * lens + (coord - .5) * motion.z) / z;
            span *= min(1., .014 / max(.00001, length(span))) * smoothstep(protect, protect+12., z);
            float total = 1.;
            for (int i = -2; i <= 2; ++i) {
              if (i == 0) continue;
              vec2 uv = coord + span * (.5 * float(i));
              float w = 1. - smoothstep(.05,.22,abs(depthAt(uv) / z - 1.));
              color += texture2D(tDiffuse,uv).rgb * w;
              total += w;
            }
            color /= total;
          }
          gl_FragColor = vec4(color,1.);
        }`,
    });
    this.material.depthTest = false;
    this.material.depthWrite = false;
    this.enabled = false;
  }

  prepare(camera: THREE.PerspectiveCamera, ship: ShipState, distance: number, blur: boolean) {
    const u = this.uniforms;
    u.logFar.value = Math.log2(camera.far + 1);
    u.protect.value = distance + 14;
    u.lens.value.set(camera.projectionMatrix.elements[0] * .5, camera.projectionMatrix.elements[5] * .5);
    u.motion.value.copy(ship.velocity).applyQuaternion(this.inverse.copy(camera.quaternion).invert())
      .multiplyScalar(blur ? .008 * THREE.MathUtils.smoothstep(ship.speed, 30, 100) : 0);
  }

  override render(...args: Parameters<ShaderPass['render']>) {
    this.uniforms.tDepth.value = args[2].depthTexture;
    super.render(...args);
  }
}
