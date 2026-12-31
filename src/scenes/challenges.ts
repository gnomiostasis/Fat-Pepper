import Phaser from 'phaser';
import * as THREE from 'three';
import type { Box } from '../game/level';
import {
  formatSize, HELI_END_R, HELI_LOCK, HELI_ACCEL, HELI_SPEED, HELI_SPOT, KRAKEN_END_R, KRAKEN_GAP, KRAKEN_WARN, KRAKEN_WIDTH,
  METEOR_BIG, METEOR_FALL, METEOR_GAP, STORM_END_R, STORM_GAP, STORM_RING, STORM_WARN, THREAT_DELAY, THREAT_LEAVE,
  VAC_END_R, VAC_PULL, VAC_RANGE, VAC_SIZE, VAC_SPEED, VAC_TURBO, VAC_TURBO_T, VAC_TURN, VAC_WARN_T, WIN_R,
} from '../game/tuning';
import type { Threats3D } from '../world3d/threats3d';
import type { Goal, RunStats } from './events';

// After the big red Aussie, something new comes after Pepper in every part of the world, one after another,
// right up to the edge of space: the pound's helicopter over the town, a giant robot vacuum across the
// countryside, a thunderstorm over the island, the kraken out in the ocean, and a meteor shower on the way
// up to space. Each is sized to Pepper, so it reads the same on screen at any size, and each lasts until
// she reaches its size. Then it's beaten, and she gets a moment to eat it before the next one shows up.

/** What the threats need from the game. */
export interface ChallengeHost {
  /** Pepper: where she is, how fast she's going, her radius. */
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly r: number;
  /** Her top speed in cm/s without powerups. */
  pace(): number;
  /** How many cm the camera shows across the screen's short side. */
  view(): number;
  bounds(): Box;
  /** The Aussie is all done, so the threats can start. */
  ready(): boolean;
  /** Slide Pepper over by dx,dy (the vacuum's suction). */
  push(dx: number, dy: number): void;
  toast(msg: string): void;
  goalChanged(): void;
  /** The run is lost; Pepper shrinks away into `into` if given. */
  lose(outcome: RunStats['outcome'], msg: string, into?: [number, number]): void;
  /** Pepper eats something worth a bite of `size` at x,y. */
  feed(name: string, size: number, x: number, y: number): void;
  /** Loose things within `rad` of x,y no bigger than `max` are gobbled by something else (the vacuum). */
  slurp(x: number, y: number, rad: number, max: number): void;
  /** The warning arrow over Pepper's head, pointing at x,y. */
  arrow(show: boolean, x?: number, y?: number): void;
}

type Kind = 'heli' | 'vacuum' | 'storm' | 'kraken' | 'meteors';

/** The threats in order, each with the size Pepper has to reach to beat it. */
const ORDER: [Kind, number][] = [['heli', HELI_END_R], ['vacuum', VAC_END_R], ['storm', STORM_END_R], ['kraken', KRAKEN_END_R], ['meteors', WIN_R]];

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

abstract class Threat {
  t = 0;
  x = 0;
  y = 0;
  heading = 0;
  /** Pepper has reached its size: it's beaten, and she can eat it. */
  beaten = false;
  beatenT = 0;
  /** Seconds since Pepper ate it, or -1. */
  eatenT = -1;
  /** It limped off before she could eat it. */
  left = false;
  /** 1, shrinking as it's eaten or leaves. */
  scale = 1;
  constructor(protected h: ChallengeHost, protected w: Threats3D, readonly startR: number, readonly endR: number) {}
  abstract readonly name: string;
  /** Goal bar: "... at 90 m", then once beaten. */
  abstract readonly label: string;
  abstract readonly reached: string;
  /** The toast when it shows up, and when it's beaten. */
  abstract intro(): string;
  abstract beatenMsg(): string;
  abstract step(dt: number): void;
  abstract render(dt: number): void;
  abstract hide(): void;
  /** Beaten, before it's eaten: it stays put (or creeps off) for Pepper to come and get. */
  stepBeaten(_dt: number) {}
  /** How close Pepper has to get to eat it, past her own radius. */
  abstract eatReach(): number;
  /** Where the warning arrow points, or null for none (it's all round her). */
  target(): [number, number] | null { return [this.x, this.y]; }

  /** Off screen in a random direction, `k` views away. */
  protected spawnOff(k: number) {
    const a = Math.random() * Math.PI * 2, d = this.h.view() * k, b = this.h.bounds();
    this.x = Phaser.Math.Clamp(this.h.x + Math.cos(a) * d, b.x, b.x + b.w);
    this.y = Phaser.Math.Clamp(this.h.y + Math.sin(a) * d, b.y, b.y + b.h);
    this.heading = Math.atan2(this.h.y - this.y, this.h.x - this.x);
  }

  /** Seconds Pepper takes to run her own radius. She gets slower for her size as she grows, so warnings last longer. */
  protected radT() {
    return this.h.r / this.h.pace();
  }

  protected distTo() {
    return Math.hypot(this.h.x - this.x, this.h.y - this.y);
  }
}

// ---------- the pound's helicopter ----------

/** Flies at Pepper, faster than she runs but turning wide. Stay in its spotlight too long and a net drops. */
class Heli extends Threat {
  readonly name = 'the pound\'s helicopter';
  readonly label = 'Helicopter runs out of fuel at';
  readonly reached = 'Eat the helicopter!';
  private speed = 0;
  private vx = 0;
  private vy = 0;
  private lock = 0;
  private spin = 0;
  private height = 0;

  constructor(h: ChallengeHost, w: Threats3D, s: number, e: number) {
    super(h, w, s, e);
    this.spawnOff(1.3);
    this.height = this.hover();
  }

  intro() {
    return `The pound sent a helicopter! Stay out of its spotlight: cut sideways, it turns wide. It runs out of fuel at ${formatSize(this.endR)}.`;
  }
  beatenMsg() { return 'The helicopter ran out of fuel and landed! Go eat it.'; }
  eatReach() { return this.h.r * 1.2; }

  /** It hovers low, back behind its spotlight, so it doesn't hide Pepper. */
  private hover() { return this.h.r * 1.6; }

  step(dt: number) {
    const h = this.h, P = h.pace(), d = this.distTo();
    // It homes in on her and matches her speed, but it's heavy: it can only change velocity so fast,
    // so a sharp turn leaves it overshooting. Far off, it hurries back.
    const max = P * (d > h.view() * 0.7 ? 1.6 : HELI_SPEED);
    let wx = h.vx + (h.x - this.x) * 2, wy = h.vy + (h.y - this.y) * 2;
    const wl = Math.hypot(wx, wy);
    if (wl > max) { wx *= max / wl; wy *= max / wl; }
    let ax = wx - this.vx, ay = wy - this.vy;
    const al = Math.hypot(ax, ay), cap = P * HELI_ACCEL * dt;
    if (al > cap) { ax *= cap / al; ay *= cap / al; }
    this.vx += ax; this.vy += ay;
    this.x += this.vx * dt; this.y += this.vy * dt;
    this.speed = Math.hypot(this.vx, this.vy);
    if (this.speed > P * 0.1) this.heading = Phaser.Math.Angle.RotateTo(this.heading, Math.atan2(this.vy, this.vx), dt * 4);
    this.height += (this.hover() - this.height) * (1 - Math.exp(-dt * 2));
    this.spin += dt * 30;
    // Its first few seconds are a free look, while it flies in.
    const inside = this.t > 3 && d < h.r * HELI_SPOT;
    this.lock = Phaser.Math.Clamp(this.lock + (inside ? dt / HELI_LOCK : -dt / (HELI_LOCK * 1.4)), 0, 1);
    if (this.lock >= 1) h.lose('heli', 'Gotcha! The pound\'s helicopter dropped a net on Pepper.', [this.x, this.y]);
  }

  stepBeaten(dt: number) {
    // Out of fuel: it sputters down and lands where it is.
    this.lock = 0;
    this.speed *= Math.exp(-dt * 3);
    this.x += Math.cos(this.heading) * this.speed * dt;
    this.y += Math.sin(this.heading) * this.speed * dt;
    this.height *= Math.exp(-dt * 2.5);
    this.spin += dt * 30 * Math.max(0.1, 1 - this.beatenT / 3);
  }

  render() {
    const back = this.h.r * 1.4 * Math.min(1, this.height / this.h.r);
    this.w.heli.pose({
      x: this.x - Math.cos(this.heading) * back, y: this.y - Math.sin(this.heading) * back, sx: this.x, sy: this.y, heading: this.heading, height: this.height, r: this.h.r, spotR: this.beaten ? 0 : this.h.r * HELI_SPOT,
      lock: this.lock, spin: this.spin, scale: this.scale, t: this.t,
    });
  }
  hide() { this.w.heli.hide(); }
}

// ---------- the giant robot vacuum ----------

/** Trundles after Pepper, sucking her in when she's close and going turbo every so often. */
class Vacuum extends Threat {
  readonly name = 'the giant robot vacuum';
  readonly label = 'Vacuum battery dies at';
  readonly reached = 'Eat the robot vacuum!';
  private speed = 0;
  private spin = 0;
  /** Seconds until its next turbo, of its warning flash, and of the turbo itself. */
  private cool = 6;
  private warn = 0;
  private turbo = 0;
  private slurpT = 0;

  constructor(h: ChallengeHost, w: Threats3D, s: number, e: number) {
    super(h, w, s, e);
    this.spawnOff(1.2);
  }

  intro() {
    return `A giant robot vacuum! Don't get sucked in. When its light flashes red, it's about to go turbo. Its battery dies at ${formatSize(this.endR)}.`;
  }
  beatenMsg() { return 'The robot vacuum\'s battery died! Go eat it.'; }
  eatReach() { return this.rad(); }
  private rad() { return this.h.r * VAC_SIZE; }
  private range() { return this.rad() * VAC_RANGE; }

  step(dt: number) {
    const h = this.h, P = h.pace(), d = this.distTo(), rv = this.rad();
    this.heading = Phaser.Math.Angle.RotateTo(this.heading, Math.atan2(h.y + h.vy * 0.3 - this.y, h.x + h.vx * 0.3 - this.x), VAC_TURN * dt);
    // Turbo: a red flash, then a burst of speed and suction.
    if (this.turbo > 0) { this.turbo -= dt; if (this.turbo <= 0) this.cool = rnd(5, 7.5); }
    else if (this.warn > 0) { this.warn -= dt; if (this.warn <= 0) this.turbo = VAC_TURBO_T; }
    else if ((this.cool -= dt) <= 0 && this.t > 3) this.warn = VAC_WARN_T;
    const boost = this.turbo > 0 ? VAC_TURBO : 1;
    // It beeps and starts up first, which gives Pepper a moment to see where it is.
    const want = this.t < 2 ? 0 : P * (d > h.view() * 0.8 ? 1 : VAC_SPEED * boost);
    this.speed += (want - this.speed) * (1 - Math.exp(-dt * 3));
    this.x += Math.cos(this.heading) * this.speed * dt;
    this.y += Math.sin(this.heading) * this.speed * dt;
    this.spin += dt * (8 + 10 * (boost - 1));

    // Suction: strongest right up close, fading to nothing at the edge of its reach.
    const range = this.range();
    if (this.t > 2.5 && d < range && d > 0.001) {
      const k = Phaser.Math.Clamp(1 - (d - rv) / (range - rv), 0, 1);
      const pull = P * VAC_PULL * k * (this.turbo > 0 ? 1.35 : 1) * dt;
      h.push(((this.x - h.x) / d) * pull, ((this.y - h.y) / d) * pull);
    }
    // It hoovers up Pepper's snacks as it goes.
    if ((this.slurpT -= dt) <= 0) { this.slurpT = 0.1; h.slurp(this.x, this.y, rv * 1.05, rv * 1.2); }
    if (d < rv * 0.85 + h.r * 0.55) h.lose('vacuumed', 'SHLOOP! The giant robot vacuum sucked Pepper up.', [this.x, this.y]);
  }

  stepBeaten(dt: number) {
    this.speed *= Math.exp(-dt * 2);
    this.x += Math.cos(this.heading) * this.speed * dt;
    this.y += Math.sin(this.heading) * this.speed * dt;
    this.spin += dt * 8 * Math.max(0, 1 - this.beatenT);
  }

  render() {
    const light = this.beaten ? 'dead' : this.turbo > 0 ? 'turbo' : this.warn > 0 ? 'warn' : 'go';
    this.w.vacuum.pose({ x: this.x, y: this.y, heading: this.heading, r: this.rad(), range: this.beaten ? 0 : this.range(), light, spin: this.spin, scale: this.scale, t: this.t });
  }
  hide() { this.w.vacuum.hide(); }
}

// ---------- the thunderstorm ----------

interface Strike { x: number; y: number; r: number; age: number; hit: boolean; warn: number }

/** A thundercloud follows Pepper about, aiming bolts at where she's headed. Each one shows a warning ring first. */
class Storm extends Threat {
  readonly name = 'the thundercloud';
  readonly label = 'The storm blows itself out at';
  readonly reached = 'Eat the storm cloud!';
  private strikes: Strike[] = [];
  private next = 2.5;
  private count = 0;
  private height = 0;

  constructor(h: ChallengeHost, w: Threats3D, s: number, e: number) {
    super(h, w, s, e);
    this.spawnOff(0.8);
    this.height = this.hover();
  }

  intro() {
    return `A thunderstorm rolls in! Lightning strikes where Pepper is heading: dodge the rings. It blows itself out at ${formatSize(this.endR)}.`;
  }
  beatenMsg() { return 'The storm has rained itself out! Gulp down the cloud.'; }
  eatReach() { return this.h.r * 1.6; }
  private hover() { return this.beaten ? this.h.r * 0.6 : this.h.view() * 0.12; }
  target() { return this.beaten ? [this.x, this.y] as [number, number] : null; }

  /** The cloud keeps a little up-screen of Pepper, so it never hides her. */
  private follow(dt: number, k: number) {
    const h = this.h, tx = h.x, ty = h.y - h.view() * 0.16;
    const a = 1 - Math.exp(-dt * 1.2 * k);
    this.x += (tx - this.x) * a; this.y += (ty - this.y) * a;
  }

  step(dt: number) {
    const h = this.h;
    this.follow(dt, 1);
    this.height += (this.hover() - this.height) * (1 - Math.exp(-dt * 2));
    if ((this.next -= dt) <= 0) {
      this.count++;
      this.next = STORM_GAP * rnd(0.8, 1.15) * (this.count % 5 === 0 ? 1.4 : 1);
      // Aimed where she'll be when it lands, give or take.
      const warn = STORM_WARN + 1.9 * this.radT();
      const lead = warn * 0.85, jit = h.r * 0.5, ringR = h.r * STORM_RING;
      const a = Math.random() * Math.PI * 2;
      this.strikes.push({ x: h.x + h.vx * lead + Math.cos(a) * jit, y: h.y + h.vy * lead + Math.sin(a) * jit, r: ringR, age: 0, hit: false, warn });
      // Every fifth is a double: one ahead of her, one right where she is.
      if (this.count % 5 === 0) this.strikes.push({ x: h.x, y: h.y, r: ringR, age: -0.15, hit: false, warn });
    }
    for (const s of this.strikes) {
      s.age += dt;
      if (!s.hit && s.age >= s.warn) {
        s.hit = true;
        if (Math.hypot(h.x - s.x, h.y - s.y) < s.r + h.r * 0.25) {
          h.lose('zapped', 'ZAP! A bolt of lightning sent Pepper running home to hide under the bed.');
          return;
        }
      }
    }
    this.strikes = this.strikes.filter((s) => s.age < s.warn + 0.35);
  }

  stepBeaten(dt: number) {
    // Rained out, it sinks down low and drifts after her, so she can catch it.
    this.follow(dt, 0.3);
    this.height += (this.hover() - this.height) * (1 - Math.exp(-dt * 2));
    for (const s of this.strikes) s.age += dt;
    this.strikes = this.strikes.filter((s) => s.age < s.warn + 0.35);
  }

  render() {
    const st = this.w.storm, r = this.h.r * (this.beaten ? 1 : 1.25);
    st.pose(this.x, this.y, this.height, r, this.scale, this.t);
    st.begin();
    if (this.scale >= 1) {
      for (const s of this.strikes) {
        if (s.age < 0) continue;
        const k = Math.min(1, s.age / s.warn), flash = s.age >= s.warn ? 1 - (s.age - s.warn) / 0.35 : 0;
        st.strike(s.x, s.y, s.r, k, flash, this.x, this.y, this.height);
      }
    }
    st.end();
  }
  hide() { this.w.storm.hide(); }
}

// ---------- the kraken ----------

interface Arm { x: number; y: number; angle: number; len: number; age: number; hit: boolean; width: number; warn: number }

/** Lurks in the sea near Pepper and slams tentacles down across her path. Each one's shadow shows first. */
class Kraken extends Threat {
  readonly name = 'the kraken';
  readonly label = 'The kraken gets scared at';
  readonly reached = 'Eat the kraken before it dives!';
  private arms: Arm[] = [];
  private next = 2.5;
  private count = 0;

  constructor(h: ChallengeHost, w: Threats3D, s: number, e: number) {
    super(h, w, s, e);
    this.spawnOff(0.6);
  }

  intro() {
    return `The KRAKEN! When a tentacle's shadow shows, get out from under it. It gets scared of Pepper at ${formatSize(this.endR)}.`;
  }
  beatenMsg() { return 'Pepper is too big for the kraken! It\'s diving: eat it quick!'; }
  eatReach() { return this.rad(); }
  private rad() { return this.h.r * 1.3; }
  /** It keeps this far from her, and its tentacles reach this far. */
  private keep() { return this.h.r * 3.5; }
  private reach() { return this.h.r * 7; }

  step(dt: number) {
    const h = this.h, P = h.pace(), d = this.distTo();
    // Keeps half a tentacle away from her, on whichever side it's on.
    const keep = this.keep(), a0 = Math.atan2(this.y - h.y, this.x - h.x);
    const tx = h.x + Math.cos(a0) * keep, ty = h.y + Math.sin(a0) * keep;
    const td = Math.hypot(tx - this.x, ty - this.y), sp = Math.min(td, P * (d > h.view() * 0.8 ? 1.5 : 0.9) * dt);
    if (td > 0.001) { this.x += ((tx - this.x) / td) * sp; this.y += ((ty - this.y) / td) * sp; }
    this.heading = Phaser.Math.Angle.RotateTo(this.heading, Math.atan2(h.y - this.y, h.x - this.x), dt * 3);

    if ((this.next -= dt) <= 0) {
      this.count++;
      // Later on, every third slam is two at once, fanned out either side of her: the safe spot is right between them.
      const late = h.r > Math.sqrt(this.startR * this.endR);
      this.next = KRAKEN_GAP * rnd(0.85, 1.15);
      const warn = KRAKEN_WARN + 1.2 * this.radT();
      const lead = warn * 0.5, px = h.x + h.vx * lead, py = h.y + h.vy * lead;
      const base = Math.atan2(py - this.y, px - this.x), len = this.reach(), width = h.r * KRAKEN_WIDTH;
      const fans = late && this.count % 3 === 0 ? [-0.45, 0.45] : [0];
      for (const f of fans) {
        const ang = base + f, bx = this.x + Math.cos(ang) * this.rad() * 0.7, by = this.y + Math.sin(ang) * this.rad() * 0.7;
        this.arms.push({ x: bx, y: by, angle: ang, len, age: 0, hit: false, width, warn });
      }
    }
    for (const arm of this.arms) {
      arm.age += dt;
      // It's dangerous from the slam until it's lain there a moment.
      if (!arm.hit && arm.age >= arm.warn && arm.age < arm.warn + 0.35) {
        const ex = arm.x + Math.cos(arm.angle) * arm.len, ey = arm.y + Math.sin(arm.angle) * arm.len;
        const near = segPoint(h.x, h.y, arm.x, arm.y, ex, ey);
        if (near.d < arm.width / 2 + h.r * 0.55) {
          arm.hit = true;
          h.lose('grabbed', 'SPLOOSH! The kraken grabbed Pepper and pulled her under the sea.', [near.x, near.y]);
          return;
        }
      }
    }
    this.arms = this.arms.filter((a) => a.age < a.warn + 1.3);
  }

  stepBeaten(dt: number) {
    for (const a of this.arms) a.age = Math.max(a.age, a.warn + 0.9) + dt;
    this.arms = this.arms.filter((a) => a.age < a.warn + 1.3);
    // Scared, it swims away from her as it sinks.
    const h = this.h, a = Math.atan2(this.y - h.y, this.x - h.x), sp = h.pace() * 0.45 * dt;
    this.x += Math.cos(a) * sp; this.y += Math.sin(a) * sp;
    this.heading = Phaser.Math.Angle.RotateTo(this.heading, a, dt * 4);
  }

  render() {
    const sink = this.beaten ? Math.min(1, this.beatenT / THREAT_LEAVE) * 0.9 : 0;
    this.w.kraken.pose(this.x, this.y, this.heading, this.rad(), sink, this.t, this.scale);
    let i = 0;
    for (const a of this.arms) {
      const warnK = Math.min(1, a.age / a.warn), after = a.age - a.warn;
      // Rears up as its shadow darkens, slams down flat, lies there, then slides back into the sea.
      const lift = after < 0 ? 0.3 + 0.7 * warnK : Math.max(0, 1 - after / 0.12);
      const out = after < 0.9 ? Math.min(1, a.age / 0.3) : Math.max(0, 1 - (after - 0.9) / 0.4);
      this.w.kraken.arm(i++, {
        x: a.x, y: a.y, angle: a.angle, len: a.len, lift, out, width: a.width,
        warn: this.scale < 1 ? 0 : after < 0 ? 0.4 + 0.6 * warnK + 0.15 * Math.sin(a.age * 25) * warnK : after < 0.35 ? 1 : 0,
      });
    }
    for (let k = i; k < i + 3; k++) this.w.kraken.arm(k, null);
  }
  hide() { this.w.kraken.hide(); }
}

// ---------- the meteor shower ----------

interface Rock { x: number; y: number; r: number; big: boolean; age: number; fall: number; landed: boolean; from: THREE.Vector3 }

/** Meteors rain down all round Pepper. Dodge the big rocks (red rings); catch the little shooting stars (gold rings). */
class Meteors extends Threat {
  readonly name = 'the meteor shower';
  readonly label = 'Reach space at';
  readonly reached = 'Pepper reached space!';
  private rocks: Rock[] = [];
  private next = 2;
  /** Which way they're all coming in from, slanting down out of the sky. */
  private from = Math.random() * Math.PI * 2;

  intro() {
    return 'A meteor shower! Dodge the big rocks in the red rings, and catch the little shooting stars in the gold rings for a snack.';
  }
  beatenMsg() { return ''; }
  eatReach() { return 0; }
  target() { return null; }

  step(dt: number) {
    const h = this.h, view = h.view();
    this.x = h.x; this.y = h.y;
    if ((this.next -= dt) <= 0) {
      this.next = METEOR_GAP * rnd(0.7, 1.3);
      const big = Math.random() < METEOR_BIG;
      const mr = h.r * (big ? rnd(0.8, 1.35) : rnd(0.35, 0.55));
      // Some come right at her (where she's headed); the rest land all round.
      const fall = METEOR_FALL + 1.4 * this.radT();
      const lead = fall * 0.8, cx = h.x + h.vx * lead, cy = h.y + h.vy * lead;
      const aimed = Math.random() < (big ? 0.3 : 0.5);
      const a = Math.random() * Math.PI * 2, d = aimed ? Math.random() * h.r * 0.6 : Math.sqrt(Math.random()) * view * 0.55;
      const x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d;
      const sky = new THREE.Vector3(x + Math.cos(this.from) * view * 0.9, view * 0.25, y + Math.sin(this.from) * view * 0.9);
      this.rocks.push({ x, y, r: mr, big, age: 0, fall, landed: false, from: sky });
    }
    for (const m of this.rocks) {
      m.age += dt;
      if (m.landed || m.age < m.fall) continue;
      m.landed = true;
      const d = Math.hypot(h.x - m.x, h.y - m.y);
      if (m.big && d < m.r * 0.9 + h.r * 0.5) {
        h.lose('bonked', 'BONK! A big meteor landed right on Pepper.');
        return;
      }
      if (!m.big && d < m.r + h.r) {
        // Caught it! She snaps it out of the air.
        h.feed('a shooting star', m.r * 2.4, m.x, m.y);
        m.age = m.fall + 1;
      }
    }
    this.rocks = this.rocks.filter((m) => m.age < m.fall + 0.5);
  }

  render() {
    const mt = this.w.meteors;
    mt.begin();
    for (const m of this.rocks) mt.meteor(m.x, m.y, m.r, m.big, m.age >= m.fall ? 1 + (m.age - m.fall) : m.age / m.fall, m.from);
    mt.end();
  }
  hide() { this.w.meteors.hide(); }
}

/** Runs the threats one after another from the end of the Aussie's chase to the edge of space. */
export class Challenges {
  private cur: Threat | null = null;
  private idx = -1;
  private wait = THREAT_DELAY;
  /** Threats Pepper has eaten this run. */
  eaten = 0;

  constructor(private h: ChallengeHost, private w: Threats3D) {
    this.w.hide();
  }

  /** The threat that's after Pepper now, if any. */
  get active() {
    return this.cur;
  }

  step(dt: number) {
    const h = this.h;
    if (!h.ready()) return;
    if (!this.cur) {
      if (this.idx >= ORDER.length - 1) return;
      if ((this.wait -= dt) <= 0) this.spawn();
      return;
    }
    const c = this.cur;
    c.t += dt;
    if (c.eatenT >= 0 || c.left) return;
    if (!c.beaten && h.r >= c.endR) {
      c.beaten = true;
      const msg = c.beatenMsg();
      if (msg) h.toast(msg);
      h.goalChanged();
    }
    if (!c.beaten) { c.step(dt); return; }
    c.beatenT += dt;
    c.stepBeaten(dt);
    if (Math.hypot(h.x - c.x, h.y - c.y) < h.r + c.eatReach()) {
      c.eatenT = 0;
      this.eaten++;
      // A good meal: about a Pepper-sized bite.
      h.feed(c.name, h.r * 1.2, c.x, c.y);
    } else if (c.beatenT > THREAT_LEAVE) {
      c.left = true;
      h.toast(`${c.name[0].toUpperCase()}${c.name.slice(1)} got away! Something else is coming...`);
    }
  }

  /** The next threat Pepper hasn't already outgrown. */
  private spawn() {
    const r = this.h.r;
    let i = this.idx + 1;
    while (i < ORDER.length - 1 && ORDER[i][1] < r * 1.3) i++;
    this.idx = i;
    const [kind, end] = ORDER[i];
    const make = { heli: Heli, vacuum: Vacuum, storm: Storm, kraken: Kraken, meteors: Meteors }[kind];
    this.cur = new make(this.h, this.w, r, end);
    this.h.toast(this.cur.intro());
    this.h.goalChanged();
  }

  render(dt: number, playing: boolean) {
    const c = this.cur;
    if (!c) { this.h.arrow(false); return; }
    // Eaten, or limping off: it shrinks away, then the next one's on its way.
    if (c.eatenT >= 0 || c.left) {
      if (c.eatenT >= 0) c.eatenT += dt; else c.beatenT += dt;
      c.scale = Math.max(0, c.scale - dt / (c.left ? 1 : 0.3));
      if (c.scale <= 0) {
        c.hide();
        this.cur = null;
        this.wait = THREAT_DELAY;
        this.h.goalChanged();
        this.h.arrow(false);
        return;
      }
    }
    c.render(dt);
    const tg = c.target();
    const off = tg && playing && c.scale >= 1 && Math.hypot(tg[0] - this.h.x, tg[1] - this.h.y) > this.h.view() * 0.45;
    if (off) this.h.arrow(true, tg[0], tg[1]); else this.h.arrow(false);
  }

  /** What the goal bar shows while a threat is about, or null. */
  goal(): Goal | null {
    const c = this.cur;
    if (!c && this.h.ready() && this.idx < ORDER.length - 1) return { from: 0, to: 1, label: '', reached: 'Something is coming...' };
    if (!c || c.eatenT >= 0 || c.left) return null;
    if (c.beaten) return { from: 0, to: 1, label: '', reached: c.reached };
    return { from: c.startR, to: c.endR, label: c.label, reached: c.reached };
  }

  hide() {
    this.cur?.hide();
    this.w.hide();
  }
}

/** Closest point on segment a-b to x,y, and how far it is. */
function segPoint(x: number, y: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const t = Phaser.Math.Clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  const px = ax + dx * t, py = ay + dy * t;
  return { x: px, y: py, d: Math.hypot(x - px, y - py) };
}
