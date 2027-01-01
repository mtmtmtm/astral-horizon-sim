import { Vector3, type Camera, type Matrix4 } from 'three';
import type { BlockShipBlueprint } from '../core/blockShip.ts';
import type { Vec3 } from '../core/types.ts';
import { Airframe, type FlightBalance } from '../physics/airframe.ts';
import { button, el, setData, setHidden, setPressed, setText } from './dom.ts';

/** A low-speed balance preview. The fuel slider never modifies the flight. */
export class HangarBalance {
  private model!: Airframe;
  private previous?: FlightBalance;
  private readonly point = new Vector3();
  private readonly root: HTMLElement;
  private readonly cg: HTMLElement;
  private readonly cl: HTMLElement;
  private readonly offset: HTMLElement;
  private readonly fuel: HTMLInputElement;
  private readonly load: HTMLElement;
  private readonly advice: HTMLElement;
  private enabled = true;

  constructor(viewport: HTMLElement) {
    this.root = el('div', 'ah-balance', viewport);
    this.cg = el('div', 'ah-center ah-center-cg', this.root);
    this.cl = el('div', 'ah-center ah-center-cl', this.root);
    el('span', '', this.cg, 'CG · Center of gravity');
    el('span', '', this.cl, 'CL · Center of lift');
    const bar = el('div', 'ah-balance-bar ah-hangar-panel ah-panel', this.root);
    const toggle = button('ah-btn ah-btn--sm', bar, 'BALANCE', 'Show gravity (CG) and lift (CL) markers', () => {
      this.enabled = !this.enabled;
      setPressed(toggle, this.enabled);
      setData(this.root, 'collapsed', String(!this.enabled));
    });
    setPressed(toggle, true);
    const readout = el('div', 'ah-balance-reading', bar);
    this.offset = el('strong', '', readout);
    this.advice = el('span', '', readout);
    const fuel = el('label', 'ah-balance-fuel', bar);
    fuel.title = 'Preview fuel burn without changing your fuel supply';
    this.load = el('span', '', fuel);
    this.fuel = el('input', '', fuel);
    this.fuel.type = 'range';
    this.fuel.value = '100';
    this.fuel.setAttribute('aria-label', 'Preview fuel percentage');
  }

  setFuel(fraction: number) {
    this.fuel.value = String(Math.round(fraction * 100));
  }

  setBlueprint(bp: BlockShipBlueprint) {
    this.model = new Airframe(bp);
  }

  update(wings: number, offsetY: number, world: Matrix4, camera: Camera, area: DOMRect, cockpit: boolean) {
    setHidden(this.root, cockpit);
    if (cockpit || !this.enabled) return;
    const fuel = Number(this.fuel.value);
    const balance = this.model.sample(fuel / 100, wings);
    if (balance !== this.previous) {
      this.previous = balance;
      const { x, z } = balance.arm;
      const aligned = Math.abs(z) < 0.05;
      const asymmetric = Math.abs(x) >= 0.1;
      const offset = aligned
        ? 'CL aligned with CG'
        : 'CL ' + Math.abs(z).toFixed(2) + ' m ' + (z > 0 ? 'aft of CG' : 'ahead of CG');
      const lateral = asymmetric ? ' · ' + Math.abs(x).toFixed(2) + ' m ' + (x > 0 ? 'right' : 'left') : '';
      setText(this.offset, offset + lateral);
      setData(this.offset, 'warn', String(asymmetric || z < -0.05));
      setText(
        this.advice,
        asymmetric
          ? 'Roll bias · mirror wings or redistribute mass'
          : aligned
            ? 'Neutral pitch · little restoring force'
            : z < 0
              ? 'Nose-up tendency · move wings aft or mass forward'
              : 'Restoring pitch · lift acts behind the CG'
      );
      setText(this.load, 'Test fuel ' + fuel + '% · ' + balance.massTons.toFixed(1) + ' t');
    }
    this.project(this.cg, balance.cg, offsetY, world, camera, area);
    this.project(this.cl, balance.cl, offsetY, world, camera, area);
  }

  private project(marker: HTMLElement, p: Vec3, y: number, world: Matrix4, camera: Camera, area: DOMRect) {
    const ndc = this.point
      .set(p.x, p.y + y, p.z)
      .applyMatrix4(world)
      .project(camera);
    setHidden(marker, Math.abs(ndc.z) > 1);
    const x = ((1 + ndc.x) * window.innerWidth) / 2 - area.left;
    const top = ((1 - ndc.y) * window.innerHeight) / 2 - area.top;
    marker.style.transform = 'translate(' + x.toFixed(1) + 'px,' + top.toFixed(1) + 'px)';
  }
}
