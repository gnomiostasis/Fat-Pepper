import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PAL } from '../art/palette';
import { ModelBuilder, inkedMesh } from './toon';

// The threats that come after Pepper once the big red Aussie is gone, one for each part of the world:
// the pound's helicopter, a giant robot vacuum, a thunderstorm, the kraken and a meteor shower.
// Each model is built at a round size in its own units and scaled to Pepper every frame.
// Positions are in the 2D layout (cm, y down): x stays x, the layout's y becomes z, height is y.

/** Warnings painted on the ground (spotlights, rings, shadows) are drawn over everything, under the arrows. */
const ORDER_MARK = 900;
const DISC = new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2);
const RING = new THREE.RingGeometry(0.84, 1, 56).rotateX(-Math.PI / 2);
const STRIP = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

function mark(geo: THREE.BufferGeometry, color: string, opacity: number) {
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false }));
  m.renderOrder = ORDER_MARK;
  m.visible = false;
  return m;
}

function setMark(m: THREE.Mesh, x: number, y: number, r: number, opacity?: number, color?: string) {
  m.visible = true;
  m.position.set(x, 0, y);
  m.scale.set(r, 1, r);
  const mat = m.material as THREE.MeshBasicMaterial;
  if (opacity !== undefined) mat.opacity = opacity;
  if (color !== undefined) mat.color.set(color);
}

/** A lamp or glow: flat colour that doesn't take the light, so it can change colour each frame. */
function glow(geo: THREE.BufferGeometry, color: string) {
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color }));
}

// ---------- the pound's helicopter ----------

export interface HeliPose {
  /** Where the craft is; its spotlight lands at sx,sy. */
  x: number;
  y: number;
  sx: number;
  sy: number;
  heading: number;
  /** How high it hovers, in cm. */
  height: number;
  /** Pepper's radius: it's built to her size. */
  r: number;
  /** The spotlight on the ground, and how close it is to locking on (0..1). Radius 0 turns it off. */
  spotR: number;
  lock: number;
  /** Rotor turns. */
  spin: number;
  /** 1 normal, shrinking to 0 as Pepper gulps it. */
  scale: number;
  t: number;
}

/** A chunky navy and butter-yellow helicopter with a searchlight under its nose, facing +x, about 4 Pepper radii long. */
export class Heli3D {
  readonly root = new THREE.Group();
  private craft = new THREE.Group();
  private rotor = new THREE.Group();
  private tail = new THREE.Group();
  private spot = mark(DISC, PAL.yellow, 0.3);
  private spotEdge = mark(RING, PAL.yellow, 0.7);
  private beam: THREE.Mesh;

  constructor() {
    this.craft.add(inkedMesh(new ModelBuilder()
      .ball(0, 0, 0, 60, PAL.navy, { sx: 1.5 })
      .ball(0, -4, 0, 61, PAL.white, { sx: 1.2, sy: 0.35, sz: 1.01 })
      .ball(48, 10, 0, 42, PAL.sky, { sx: 1.1, sy: 0.9, sz: 0.95 })
      .rod(-130, 15, 0, 13, 150, 'x', PAL.navy)
      .box(-200, 0, 22, 8, 10, 60, PAL.mustard)
      .box(-195, 0, 26, 70, 18, 6, PAL.mustard)
      .rod(0, -64, 45, 6, 180, 'x', PAL.grey)
      .rod(0, -64, -45, 6, 180, 'x', PAL.grey)
      .box(30, 45, 6, 6, -64, 30, PAL.grey).box(-30, 45, 6, 6, -64, 30, PAL.grey)
      .box(30, -45, 6, 6, -64, 30, PAL.grey).box(-30, -45, 6, 6, -64, 30, PAL.grey)
      .cyl(0, 0, 12, 56, 16, PAL.grey)
      .ball(72, -40, 0, 15, PAL.yellow)
      .build()));
    this.rotor.position.y = 72;
    this.rotor.add(inkedMesh(new ModelBuilder()
      .box(0, 0, 400, 18, 0, 4, PAL.ink).box(0, 0, 18, 400, 0, 4, PAL.ink).cyl(0, 0, 14, -2, 8, PAL.grey).build()));
    this.tail.position.set(-200, 40, 8);
    this.tail.add(inkedMesh(new ModelBuilder().box(0, 0, 10, 3, -38, 76, PAL.ink).box(0, 0, 76, 3, -5, 10, PAL.ink).build()));
    this.craft.add(this.rotor, this.tail);

    // Its searchlight: a faint slanting beam from the nose down to a bright disc on the ground.
    const cone = new THREE.CylinderGeometry(0.06, 1, 1, 40, 1, true).translate(0, 0.5, 0);
    this.beam = new THREE.Mesh(cone, new THREE.MeshBasicMaterial({ color: PAL.yellow, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }));
    this.beam.renderOrder = ORDER_MARK - 1;
    this.root.add(this.craft);
    this.root.visible = false;
  }

  /** The ground marks go straight in the scene, so they sit at ground level whatever the craft does. */
  attach(scene: THREE.Object3D) {
    scene.add(this.root, this.spot, this.spotEdge, this.beam);
    this.hide();
  }

  hide() {
    this.root.visible = this.spot.visible = this.spotEdge.visible = this.beam.visible = false;
  }

  pose(p: HeliPose) {
    const s = (p.r / 100) * 0.75 * p.scale;
    this.root.visible = s > 0.0001;
    this.root.position.set(p.x, p.height + 64 * s, p.y);
    this.root.rotation.y = -p.heading;
    // A little nose-down tilt while it flies, and a gentle bob.
    this.craft.rotation.z = p.height > p.r * 0.5 ? -0.12 : 0;
    this.craft.position.y = Math.sin(p.t * 2.2) * 4 * (p.height > p.r * 0.5 ? 1 : 0);
    this.root.scale.setScalar(Math.max(0.0001, s));
    this.rotor.rotation.y = p.spin;
    this.tail.rotation.z = p.spin * 1.7;
    const on = p.spotR > 0 && p.scale >= 1;
    this.beam.visible = on;
    if (!on) { this.spot.visible = this.spotEdge.visible = false; return; }
    // Yellow when it's looking, going red as it locks on.
    const col = new THREE.Color(PAL.yellow).lerp(new THREE.Color(PAL.collar), p.lock);
    const pulse = p.lock > 0 ? 0.1 * Math.sin(p.t * 20) * p.lock : 0;
    setMark(this.spot, p.sx, p.sy, p.spotR, 0.22 + 0.25 * p.lock + pulse);
    (this.spot.material as THREE.MeshBasicMaterial).color.copy(col);
    setMark(this.spotEdge, p.sx, p.sy, p.spotR, 0.75);
    (this.spotEdge.material as THREE.MeshBasicMaterial).color.copy(col);
    const lamp = new THREE.Vector3(p.x + Math.cos(p.heading) * 72 * s, p.height + 24 * s, p.y + Math.sin(p.heading) * 72 * s);
    const ground = new THREE.Vector3(p.sx, 0, p.sy), dir = lamp.sub(ground);
    this.beam.position.copy(ground);
    this.beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    this.beam.scale.set(p.spotR * 0.8, dir.length(), p.spotR * 0.8);
    (this.beam.material as THREE.MeshBasicMaterial).color.copy(col);
  }
}

// ---------- the giant robot vacuum ----------

export interface VacPose {
  x: number;
  y: number;
  heading: number;
  /** Its radius in cm. */
  r: number;
  /** How far its suction reaches, in cm (0 once it's dead). */
  range: number;
  /** 'go' teal, 'warn' flashing red, 'turbo' red, 'dead' grey. */
  light: 'go' | 'warn' | 'turbo' | 'dead';
  /** Brush turns. */
  spin: number;
  scale: number;
  t: number;
}

/** A round robot vacuum, grey and white with a bumper, two side brushes and a light on top, facing +x, radius 100. */
export class Vacuum3D {
  readonly root = new THREE.Group();
  private brushes: THREE.Group[] = [];
  private light: THREE.Mesh;
  private range = mark(RING, PAL.sky, 0.45);
  private rangeFill = mark(DISC, PAL.sky, 0.08);
  private swirl = mark(RING, PAL.white, 0.5);

  constructor() {
    this.root.add(inkedMesh(new ModelBuilder()
      .cyl(0, 0, 100, 2, 22, PAL.greyLight)
      .cyl(0, 0, 94, 24, 8, PAL.white)
      .ring(0, 14, 0, 99, 7, '#5d6270')
      .box(86, 0, 16, 70, 10, 16, '#5d6270')
      .cyl(-34, 0, 34, 31, 3, PAL.greyLight)
      .cyl(30, 0, 22, 31, 3, PAL.grey)
      .build()));
    this.light = glow(new THREE.CylinderGeometry(15, 15, 4, 24), PAL.teal);
    this.light.position.set(30, 34, 0);
    this.root.add(this.light);
    for (const z of [-62, 62]) {
      const g = new THREE.Group();
      g.position.set(68, 3, z);
      const b = new ModelBuilder();
      for (let i = 0; i < 3; i++) b.box(0, 0, 70, 5, 0, 3, PAL.mustardDark, { ry: (i * Math.PI * 2) / 3 });
      g.add(inkedMesh(b.cyl(0, 0, 9, 0, 5, PAL.grey).build()));
      this.root.add(g);
      this.brushes.push(g);
    }
    this.root.visible = false;
  }

  attach(scene: THREE.Object3D) {
    scene.add(this.root, this.range, this.rangeFill, this.swirl);
    this.hide();
  }

  hide() {
    this.root.visible = this.range.visible = this.rangeFill.visible = this.swirl.visible = false;
  }

  pose(p: VacPose) {
    const s = (p.r / 100) * p.scale;
    this.root.visible = true;
    this.root.position.set(p.x, 0, p.y);
    this.root.rotation.y = -p.heading;
    this.root.scale.set(Math.max(0.0001, s), Math.max(0.0001, s), Math.max(0.0001, s));
    this.brushes.forEach((b, i) => { b.rotation.y = p.spin * (i ? 1 : -1); });
    const flash = Math.sin(p.t * 22) > 0;
    const c = p.light === 'dead' ? PAL.grey : p.light === 'turbo' || (p.light === 'warn' && flash) ? PAL.collar : p.light === 'warn' ? PAL.white : PAL.teal;
    (this.light.material as THREE.MeshBasicMaterial).color.set(c);
    if (p.range <= 0 || p.scale < 1) { this.range.visible = this.rangeFill.visible = this.swirl.visible = false; return; }
    // Its reach, with a ring that keeps shrinking in toward it, like air being drawn in.
    const turbo = p.light === 'turbo';
    setMark(this.range, p.x, p.y, p.range, turbo ? 0.7 : 0.45, turbo ? PAL.collar : PAL.sky);
    setMark(this.rangeFill, p.x, p.y, p.range, turbo ? 0.14 : 0.08, turbo ? PAL.collar : PAL.sky);
    const k = (p.t * (turbo ? 1.6 : 0.8)) % 1;
    setMark(this.swirl, p.x, p.y, p.r + (p.range - p.r) * (1 - k), 0.5 * k);
  }
}

// ---------- the thunderstorm ----------

interface Bolt {
  ring: THREE.Mesh;
  fill: THREE.Mesh;
  bolt: THREE.Mesh;
}

/** A dark thundercloud, with a pool of warning rings and lightning bolts. Cloud radius 100. */
export class Storm3D {
  readonly root = new THREE.Group();
  private scene: THREE.Object3D | null = null;
  private pool: Bolt[] = [];
  private used = 0;
  private boltGeo = zigzag();
  private rain = new THREE.Group();

  constructor() {
    const b = new ModelBuilder();
    const puffs: [number, number, number, number, string][] = [
      [0, 0, 0, 70, '#8a8f9c'], [60, -10, 25, 55, '#7b808d'], [-60, -5, -20, 58, '#7b808d'], [20, 15, -55, 50, '#9a9fab'],
      [-25, 10, 55, 52, '#9a9fab'], [-95, -15, 25, 40, '#8a8f9c'], [95, -12, -25, 42, '#8a8f9c'], [0, 30, 0, 55, '#a3a8b3'],
    ];
    for (const [x, y, z, r, c] of puffs) b.ball(x, y, z, r, c, { sy: 0.7 });
    const cloud = inkedMesh(b.build());
    cloud.castShadow = true;
    this.root.add(cloud);
    // Rain streaks under it
    const rb = new ModelBuilder();
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2, d = 25 + (i % 4) * 22;
      rb.box(Math.cos(a) * d, Math.sin(a) * d, 3, 3, -150 - (i % 3) * 30, 70, PAL.sky);
    }
    const rain = new THREE.Mesh(rb.build().fill, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.6 }));
    this.rain.add(rain);
    this.root.add(this.rain);
    this.root.visible = false;
  }

  attach(scene: THREE.Object3D) {
    this.scene = scene;
    scene.add(this.root);
    this.hide();
  }

  hide() {
    this.root.visible = false;
    this.begin();
    this.end();
  }

  pose(x: number, y: number, height: number, r: number, scale: number, t: number) {
    const s = (r / 100) * scale;
    this.root.visible = scale > 0.001;
    this.root.position.set(x, height, y);
    this.root.scale.setScalar(Math.max(0.0001, s));
    this.root.rotation.y = t * 0.1;
    this.rain.position.y = -((t * 220) % 60);
  }

  /** Call before drawing this frame's strikes, then end() after. */
  begin() {
    this.used = 0;
  }

  /**
   * One strike: a warning ring at x,y filling in as `k` goes 0..1, then (with `flash` > 0) a bolt from the
   * cloud at cx,cy,ch down to it.
   */
  strike(x: number, y: number, ringR: number, k: number, flash: number, cx: number, cy: number, ch: number) {
    if (!this.scene) return;
    if (this.used >= this.pool.length) {
      const bm = new THREE.Mesh(this.boltGeo, new THREE.MeshBasicMaterial({ color: PAL.yellow, depthTest: false, depthWrite: false, transparent: true }));
      bm.renderOrder = ORDER_MARK + 2;
      const s = { ring: mark(RING, PAL.yellow, 0.8), fill: mark(DISC, PAL.yellow, 0.3), bolt: bm };
      s.fill.renderOrder = ORDER_MARK + 1;
      this.scene.add(s.ring, s.fill, s.bolt);
      this.pool.push(s);
    }
    const s = this.pool[this.used++];
    if (flash > 0) {
      setMark(s.ring, x, y, ringR * (1 + 0.3 * (1 - flash)), flash, PAL.white);
      setMark(s.fill, x, y, ringR, 0.7 * flash, PAL.white);
      const from = new THREE.Vector3(cx, ch, cy), to = new THREE.Vector3(x, 0, y), dir = from.clone().sub(to);
      const len = dir.length();
      s.bolt.visible = true;
      s.bolt.position.copy(to);
      s.bolt.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      // Its zigzag and thickness go with the ring, not with how far it falls.
      s.bolt.scale.set(ringR * 3, len, ringR * 3);
      (s.bolt.material as THREE.MeshBasicMaterial).opacity = Math.min(1, flash * 1.5);
    } else {
      // Yellow, turning red as the bolt comes
      const c = new THREE.Color(PAL.yellow).lerp(new THREE.Color(PAL.collar), k);
      setMark(s.ring, x, y, ringR, 0.85);
      (s.ring.material as THREE.MeshBasicMaterial).color.copy(c);
      setMark(s.fill, x, y, ringR * Math.max(0.02, k), 0.3 + 0.2 * k);
      (s.fill.material as THREE.MeshBasicMaterial).color.copy(c);
      s.bolt.visible = false;
    }
  }

  end() {
    for (let i = this.used; i < this.pool.length; i++) {
      const s = this.pool[i];
      s.ring.visible = s.fill.visible = s.bolt.visible = false;
    }
  }
}

/** A jagged lightning bolt from 0,0,0 up to 0,1,0, made of thin boxes. */
function zigzag() {
  const pts: THREE.Vector3[] = [new THREE.Vector3(0, 0, 0)];
  for (let i = 1; i < 7; i++) pts.push(new THREE.Vector3((i % 2 ? 1 : -1) * 0.05, i / 7, (i % 3 - 1) * 0.03));
  pts.push(new THREE.Vector3(0, 1, 0));
  const geos: THREE.BufferGeometry[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], d = b.clone().sub(a), len = d.length();
    const g = new THREE.BoxGeometry(0.035, len, 0.035);
    g.applyMatrix4(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(up, d.normalize()), new THREE.Vector3(1, 1, 1)));
    geos.push(g);
  }
  return mergeGeometries(geos)!;
}

// ---------- the kraken ----------

export interface TentaclePose {
  /** Where it comes out of the sea, the way it points, and how long it is (cm). */
  x: number;
  y: number;
  angle: number;
  len: number;
  /** How far up it's raised, 0 flat on the ground, 1 reared right back. */
  lift: number;
  /** 0 sunk away, 1 all the way out. */
  out: number;
  /** 0..1, how dark its shadow warning is (0 hides it), and its width. */
  warn: number;
  width: number;
}

/** A big lilac octopus head peeking out of the sea, and its tentacles. Head radius 100; a tentacle is 1000 long. */
export class Kraken3D {
  readonly root = new THREE.Group();
  private head = new THREE.Group();
  private scene: THREE.Object3D | null = null;
  private arms: { root: THREE.Group; pivot: THREE.Group; strip: THREE.Mesh }[] = [];
  private armModel = (() => {
    const b = new ModelBuilder();
    for (let i = 0; i <= 20; i++) {
      const x = i * 50, r = 55 - i * 2.1;
      b.ball(x, r * 0.3, 0, r, PAL.purple, { sy: 0.75 });
      if (i % 2 === 0 && i < 19) { b.ball(x, r * 0.1, r * 0.75, r * 0.28, PAL.pink); b.ball(x, r * 0.1, -r * 0.75, r * 0.28, PAL.pink); }
    }
    return b.build();
  })();

  constructor() {
    this.head.add(inkedMesh(new ModelBuilder()
      .ball(0, 0, 0, 100, PAL.purple, { sy: 1.1 })
      .ball(-20, 70, 0, 70, '#c7b4e4', { sx: 1.2, sy: 0.9 })
      .ball(62, 45, 38, 22, PAL.white).ball(62, 45, -38, 22, PAL.white)
      .ball(78, 46, 40, 11, PAL.ink).ball(78, 46, -40, 11, PAL.ink)
      .ball(85, 15, 0, 14, PAL.pink, { sx: 0.6 })
      .build()));
    this.root.add(this.head);
    this.root.visible = false;
  }

  attach(scene: THREE.Object3D) {
    this.scene = scene;
    scene.add(this.root);
    this.hide();
  }

  hide() {
    this.root.visible = false;
    for (const a of this.arms) a.root.visible = a.strip.visible = false;
  }

  /** The head at x,y, `r` its radius, sunk by `sink` (0 up, 1 under). */
  pose(x: number, y: number, heading: number, r: number, sink: number, t: number, scale: number) {
    const s = (r / 100) * scale;
    this.root.visible = scale > 0.001 && sink < 1;
    this.root.position.set(x, (-0.35 - sink * 1.2) * r + Math.sin(t * 1.7) * 0.05 * r, y);
    this.root.rotation.y = -heading;
    this.root.scale.setScalar(Math.max(0.0001, s));
    this.head.rotation.z = Math.sin(t * 1.1) * 0.06;
  }

  /** Poses the i-th tentacle (making it if need be); hide the rest with `arm(i, null)`. */
  arm(i: number, p: TentaclePose | null) {
    if (!this.scene) return;
    while (this.arms.length <= i) {
      const root = new THREE.Group(), pivot = new THREE.Group();
      pivot.add(inkedMesh(this.armModel));
      root.add(pivot);
      const strip = mark(STRIP, PAL.rust, 0.4);
      this.scene.add(root, strip);
      this.arms.push({ root, pivot, strip });
    }
    const a = this.arms[i];
    if (!p) { a.root.visible = a.strip.visible = false; return; }
    a.root.visible = p.out > 0.01;
    a.root.position.set(p.x, -(1 - p.out) * p.width, p.y);
    a.root.rotation.y = -p.angle;
    a.pivot.rotation.z = p.lift * 0.55;
    const s = p.len / 1000;
    a.pivot.scale.set(s * Math.max(0.05, p.out), Math.max(0.0001, (p.width / 110)), Math.max(0.0001, p.width / 110));
    if (p.warn <= 0) { a.strip.visible = false; return; }
    a.strip.visible = true;
    a.strip.position.set(p.x + Math.cos(p.angle) * p.len / 2, 0, p.y + Math.sin(p.angle) * p.len / 2);
    a.strip.rotation.y = -p.angle;
    a.strip.scale.set(p.len, 1, p.width);
    (a.strip.material as THREE.MeshBasicMaterial).opacity = 0.2 + 0.4 * p.warn;
  }
}

// ---------- the meteor shower ----------

interface Rock {
  big: THREE.Mesh;
  star: THREE.Mesh;
  ring: THREE.Mesh;
  fill: THREE.Mesh;
}

/** Falling meteors: big grey rocks with a flaming tail, and little golden shooting stars. Radius 100. */
export class Meteors3D {
  private scene: THREE.Object3D | null = null;
  private pool: Rock[] = [];
  private used = 0;
  private rock = new ModelBuilder()
    .ball(0, 0, 0, 100, '#8c7f73')
    .ball(45, 55, 35, 32, '#74695f').ball(-50, 35, 50, 26, '#74695f').ball(10, -40, -70, 30, '#74695f')
    .coneAt(0, 150, 0, 80, 160, PAL.orange).coneAt(0, 125, 0, 50, 110, PAL.yellow)
    .build();
  private starModel = new ModelBuilder()
    .ball(0, 0, 0, 100, PAL.yellow)
    .ball(-30, 35, 30, 35, PAL.white)
    .coneAt(0, 150, 0, 55, 170, PAL.mustard).coneAt(0, 120, 0, 32, 110, PAL.white)
    .build();

  attach(scene: THREE.Object3D) {
    this.scene = scene;
    this.hide();
  }

  hide() {
    this.begin();
    this.end();
  }

  begin() {
    this.used = 0;
  }

  /**
   * One meteor of radius `mr` landing at x,y. `k` goes 0..1 as it falls from `from` (a point in the sky,
   * in 3D: layout x, height, layout y); past 1 it has landed and `k - 1` is how long ago, for the puff.
   */
  meteor(x: number, y: number, mr: number, big: boolean, k: number, from: THREE.Vector3) {
    if (!this.scene) return;
    if (this.used >= this.pool.length) {
      const r: Rock = {
        big: inkedMesh(this.rock), star: inkedMesh(this.starModel),
        ring: mark(RING, PAL.collar, 0.85), fill: mark(DISC, PAL.collar, 0.3),
      };
      r.fill.renderOrder = ORDER_MARK + 1;
      this.scene.add(r.big, r.star, r.ring, r.fill);
      this.pool.push(r);
    }
    const r = this.pool[this.used++];
    const col = big ? PAL.collar : PAL.yellow;
    const mesh = big ? r.big : r.star, other = big ? r.star : r.big;
    other.visible = false;
    if (k < 1) {
      const to = new THREE.Vector3(x, mr * 0.6, y), at = from.clone().lerp(to, k * k);
      mesh.visible = true;
      mesh.position.copy(at);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), from.clone().sub(to).normalize());
      mesh.scale.setScalar((mr / 100) * (big ? 1 : 0.8));
      setMark(r.ring, x, y, mr, 0.85, col);
      setMark(r.fill, x, y, mr * Math.max(0.02, k), big ? 0.3 + 0.2 * k : 0.25, col);
    } else {
      // Landed: a puff ring spreads out and fades.
      const a = Math.min(1, (k - 1) / 0.5);
      mesh.visible = false;
      setMark(r.ring, x, y, mr * (1 + a * 1.2), 0.8 * (1 - a), big ? PAL.greyLight : PAL.white);
      r.fill.visible = false;
    }
  }

  end() {
    for (let i = this.used; i < this.pool.length; i++) {
      const r = this.pool[i];
      r.big.visible = r.star.visible = r.ring.visible = r.fill.visible = false;
    }
  }
}

/** All the threats, made once and shared by every run. */
export class Threats3D {
  readonly heli = new Heli3D();
  readonly vacuum = new Vacuum3D();
  readonly storm = new Storm3D();
  readonly kraken = new Kraken3D();
  readonly meteors = new Meteors3D();

  attach(scene: THREE.Object3D) {
    this.heli.attach(scene);
    this.vacuum.attach(scene);
    this.storm.attach(scene);
    this.kraken.attach(scene);
    this.meteors.attach(scene);
  }

  hide() {
    this.heli.hide();
    this.vacuum.hide();
    this.storm.hide();
    this.kraken.hide();
    this.meteors.hide();
  }
}
