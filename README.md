# ASTRAL HORIZON — Orbital Flight & Galaxy Simulator

A browser-based 3D WebGL2/Three.js space flight simulator featuring **2,001 original sci-fi worlds**, seamless **planetary takeoff and landing**, real **Keplerian orbital mechanics**, and **Space Jump** interstellar travel.

## Features
- **Seamless Surface-to-Orbit Flight:** Start landed on Launchpad Alpha on *Aurelia Prime*, fire VTOL thrusters to lift off vertically, pitch toward the horizon, and burn into a stable orbit—then de-orbit and land on any terrestrial, oceanic, desert, volcanic, ice, jungle, toxic, crystal, or barren world.
- **Real Orbital Mechanics:** 64-bit Newtonian gravity integration, live Apoapsis (AP) / Periapsis (PE) / Eccentricity / Orbital Period telemetry, 3D glowing orbital trajectory curve with AP/PE markers, KSP-style 3D Navball (Prograde, Retrograde, Radial Out, Anti-Radial), SAS autopilot modes, atmospheric drag & reentry heat glow, and up to 100× orbital time warp.
- **2,001-World Galaxy Atlas & Space Jump:** Open the interactive spiral Galaxy Map (`M`) to search, filter by biome, inspect planetary dossiers, and engage the Jump Drive once clear of the atmosphere—emerging directly into a stable circular capture orbit around your destination world.
- **Floating-Origin Adaptive Terrain LOD:** Cube-sphere quadtree terrain subdivision synchronized with the physics collision sampler so landing gear contacts the rendered ground cleanly without float32 jitter.
- **3 Camera Modes & Procedural WebAudio:** Chase camera, 3D first-person cockpit canopy (`C`), and planet-wide Orbital Overview, paired with synthesized engine thrusters, atmospheric wind, reentry roar, and hyperspace audio cues.

## Controls
| Key | Action |
|---|---|
| `W` / `S` | Pitch down / up |
| `A` / `D` | Yaw left / right |
| `Q` / `E` | Roll left / right |
| `Shift` / `Ctrl` | Throttle up / down |
| `Z` / `X` | Full throttle / cut throttle |
| `Space` | Vertical VTOL thrust (liftoff / hover climb) |
| `V` or `Alt` | Gentle vertical descent |
| `J` / WINGS | Deploy or fold wings for extra lift and lower-speed gliding in atmosphere |
| `I` / AIRBRAKE | Extend or retract aerodynamic brakes without burning fuel |
| `B` / BRAKE | Hold for powered reverse thrust in flight or wheel braking on the ground |
| `U` / PADS or WHEELS | Switch between landing pads and wheels in flight or while stopped. Compact screens label wheels TIRES. |
| `G` / `H` | Toggle landing gear / hover assist |
| `T` or `1`–`6` | Cycle or select SAS mode (`OFF`, `STAB`, `PROGRADE`, `RETROGRADE`, `RADIAL_OUT`, `SURFACE_LEVEL`) |
| `,` / `.` | Decrease / increase orbital time warp |
| `C` | Cycle camera (`CHASE` / `COCKPIT` / `ORBITAL`) |
| `M` | Open / close Galaxy Map (2,001 worlds) |
| `O` | Start or cancel orbital ascent. Starting the burn stows wings and airbrakes. |
| `L` | Start or cancel auto-landing using the selected gear |
| Mouse Drag / Wheel | Orbit & zoom camera |

### Landing and ground handling

Auto-land manages wings and airbrakes in atmosphere. The wings deploy after the fast part of reentry when dynamic pressure allows. Airbrakes extend when needed and retract before the flare. Press `J` or `I` to override either control independently during that approach. Manually deployed reentry brakes still release when horizontal speed drops through 280 m/s. Airless landings use the vectoring engines.

Choose the landing mode with `U`, then press `L` or LAND.

- **WHEELS** routes to runway 09 beside the starport on each landable world. The ship lines up, follows a 3.5° glide path, lowers its wheels and flares over the threshold. It touches down at about 75 m/s forward speed and brakes automatically. Hold `B` for stronger braking. Applying throttle or steering takes over the rollout.
- **PADS** uses the selected landing site or the current descent path. The ship switches to vertical descent for the last 25 m and stops on contact. Any custom site stays saved while you use wheels.

On wheels, use throttle to taxi, `A` / `D` to steer, `X` to cut power and `B` to stop. Use VTOL for takeoff.

### Mobile / iPhone Touch Controls
- Automatically enabled on phones & tablets (toggleable via the **TOUCH** HUD button):
  - **Left Thumb:** Attitude virtual joystick (pitch/yaw) + **ROLL** buttons
  - **Right Thumb:** Vertical main throttle slider (`0%` / `MAX`) + holdable **VTOL LIFT** & **DESC** buttons
  - **Viewport / Galaxy Map:** 1-finger drag to orbit/pan, **2-finger pinch to zoom**, and **TELEM** toggle for full orbital telemetry.

## Local Development
```bash
npm install
npm run dev
```

## Verification
```bash
npm test
npm run build
```
