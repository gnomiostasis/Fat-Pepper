import Phaser from 'phaser';
import { ITEM_BY_ID, ItemDef } from '../art/items';
import { PAL, hexNum } from '../art/palette';
import { CHOMP_WORDS, chompKey } from '../art/textures';
import { Joystick, isTouch } from './joystick';
import type { Box, Level, Pt, Seg } from '../game/level';
import { Tiers } from '../game/grid';
import { Region, RegionName, World, buildWorld } from '../game/world';
import {
  APPETITE, JAWS, POWER_BY_ID, PowerId, RUSH, RUSH_TIME, STREAK, STREAK_CAP, STREAK_GAP,
  Stacks, TONGUE, ZOOMIES, rollChoices,
} from '../game/powerups';
import {
  CATCHER_EAT_R, CATCHER_R, CATCHER_RAD, catcherNet, CATCHER_SIZE, CATCHER_SPEED, DOOR_R, EAT_RATIO, GROW_K, HOUSE_BITE, ISLAND_R, OCEAN_R, SPACE_R, START_R, STREET_R, TOWN_R, WALL_R, WIN_R,
  canHop, fatFor, formatSize, grownRadius, OUTDOOR_ZOOM, speedFor, viewFor,
  SHEP_DELAY, SHEP_FLEE_PACE, SHEP_GROW, SHEP_OUTGROW, SHEP_PACE, SHEP_PANT_T, SHEP_POUNCE, SHEP_POUNCE_COOL, SHEP_POUNCE_T, SHEP_START,
} from '../game/tuning';
import { ITEMS } from '../art/items';
import { Placed, World3D, getWorld } from '../world3d/World3D';
import { netReach } from '../world3d/catcher3d';
import { DREAM } from '../world3d/ending';
import { EV, Goal, PowerState, RunStats } from './events';
import { ChallengeHost, Challenges } from './challenges';

interface Thing extends Placed {
  /** Collision radius for loose items. */
  rad: number;
  /** Collision box for furniture. */
  box?: Box;
  eaten: boolean;
  /** The mountains and volcanoes sitting on an island, which go down with it if Pepper hasn't eaten them first. */
  tops?: Thing[];
}

/** A building in the neighborhood, which Pepper can eat once she's big enough. */
interface House {
  /** Index into the level's buildings, which is also its 3D model. */
  i: number;
  box: Box;
  poly: Pt[];
  /** Its outline, solid like a wall until it's eaten. */
  edges: Seg[];
  /** How big it counts as for eating. */
  bite: number;
  /** Its footprint in cm², which is how much it grows Pepper. */
  area: number;
  eaten: boolean;
}

/** Things in town that count as a whole neighborhood. */
const HOODS = new Set(['hood', 'hoodrow']);
/** Things in the countryside that count as a whole town. */
const TOWNS = new Set(['smalltown', 'bigtown']);
/** Things on the island that count as a whole city. */
const CITIES = new Set(['city', 'capital']);
/** Things out in the ocean that count as a whole island. */
const ISLES = new Set(['isle', 'bigisle', 'volcano', 'mainland']);
/** Mountains and volcanoes sitting on top of the ocean's islands, smaller meals than the islands under them. */
const TOPS = new Set(['seapeak', 'massif', 'volcanocone']);

/** The dog catcher, once he's on Pepper's trail. */
interface Catcher {
  x: number;
  y: number;
  vx: number;
  vy: number;
  heading: number;
  gait: number;
  /** Seconds left in his net lunge, and until he can lunge again. */
  lunge: number;
  cool: number;
  /** 0..1, how far the net is swung down. */
  swing: number;
  /** When he's stuck behind something he walks sideways for a moment. */
  detour: number;
  detourAng: number;
  checkT: number;
  lastX: number;
  lastY: number;
  /** Once Pepper is big enough to eat him, he gives up the chase and cowers where he stands. */
  cowering: boolean;
  /** 0..1, how far into his cower he is. */
  cower: number;
  /** Seconds he's been out, for his trembling. */
  t: number;
  /** How big his net is right now; it grows (never shrinks) to fit Pepper. */
  net: number;
  /** Seconds since Pepper ate him, or -1. */
  eatenT: number;
  /** Seconds he stands dazed after his net slips off Slippery Fur. */
  stun: number;
}

/** The fat red Australian Shepherd, who chases Pepper after the dog catcher, trying to eat her. */
interface Shepherd {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** His radius: he starts out much bigger than Pepper and keeps growing. */
  r: number;
  heading: number;
  gait: number;
  /** Seconds left in his pounce, until he can pounce again, and of panting after one. */
  pounce: number;
  cool: number;
  pant: number;
  detour: number;
  detourAng: number;
  checkT: number;
  lastX: number;
  lastY: number;
  /** Pepper has outgrown him: he tucks his bobtail and runs for it. */
  scared: boolean;
  /** 0..1, how wide his jaws are. */
  chomp: number;
  /** Seconds left of barking where he stands when he first spots her, before he gives chase. */
  bark: number;
  /** Seconds since Pepper ate him, or -1. */
  eatenT: number;
  t: number;
}

/** The slowest anything in the house slides when Pepper leans on it, as a share of her pace. */
const PUSH_MIN = 0.1;

/** Sizes of the cells in the stacked spatial hashes, from crumbs up to whole towns. */
const TIERS = [200, 2000, 20000, 200000];

/** True until the first run starts: only then does Pepper wait for the title card before waking. */
let firstRun = true;

export class GameScene extends Phaser.Scene {
  /** The whole world as one level. */
  private level!: Level;
  /** Its parts, from the inside out: the house, the neighborhood, the town, the countryside. */
  private regions: Region[] = [];
  private houseBox!: Box;
  /** Pepper has been out the dog door. */
  private outside = false;
  /** The parts of the world Pepper has set foot in, each greeted once. */
  private seen = new Set<RegionName>();
  /** The house's own walls come first in the level's walls; eating any of them takes the rest of the house with it. */
  private houseWallN = 0;
  private houseGone = false;
  /** Extra camera pull-back: 1 indoors, easing up to OUTDOOR_ZOOM once outside. */
  private zoom = 1;
  private catcher: Catcher | null = null;
  /** Pepper ate the dog catcher, so he's gone for good. */
  private catcherEaten = false;
  private shepherd: Shepherd | null = null;
  /** Seconds until the Aussie shows up, once the dog catcher is dealt with. */
  private shepWait = SHEP_DELAY;
  /** Pepper ate the Aussie, so the chase is over for good. */
  private shepherdEaten = false;
  /** How big Pepper was when he showed up, where the goal bar starts. */
  private shepSpawnR = 0;
  /** Seconds until the goal bar next catches up with how big he's grown. */
  private shepGoalT = 0;
  /** Seconds since the Aussie gobbled Pepper up, or -1. */
  private gulpedT = -1;
  /** The threats that come after the Aussie, one for each part of the world, right up to space. */
  private challenges!: Challenges;
  /** Where Pepper is being carried off to (into the helicopter, the vacuum, the sea), and for how long. */
  private lostInto: [number, number] | null = null;
  private lostT = 0;
  private houses: House[] = [];
  /**
   * Walls Pepper can eat a piece at a time, by index into [...level.walls, ...level.counters]. Outdoors that's
   * every yard fence, once she can eat a house. Indoors it's the inside walls and the kitchen counter, once
   * she's too big for the doorways, so she can never get boxed into a room.
   */
  private fences: { i: number; seg: Seg; eaten: boolean }[] = [];
  /** How big a fence counts as: the same as the smallest house, so everything opens up at once. */
  private fenceBite = Infinity;
  private housesEaten = 0;
  private hoodsEaten = 0;
  private townsEaten = 0;
  private citiesEaten = 0;
  private islesEaten = 0;
  private mainlandEaten = 0;
  /** Pepper has eaten a mountain or volcano off an island. */
  private topEaten = false;
  /** Building edges, solid like walls but drawn as part of the building. */
  private buildingPolys: Pt[][] = [];
  private things: Thing[] = [];
  /** Which thing each piece of furniture's collision box belongs to. */
  private boxOwner = new Map<Box, Thing>();
  /** Things and solid boxes by where they are, so only the ones near Pepper get checked each frame. */
  private grid = new Tiers<Thing>(TIERS);
  private solidGrid = new Tiers<Box>(TIERS);
  /** Walls and the kitchen counter. */
  private segs: Seg[] = [];
  private doorFlap: Box | null = null;
  private world!: World3D;
  private stick!: Joystick;
  private keys!: Record<'up' | 'down' | 'left' | 'right' | 'w' | 'a' | 's' | 'd', Phaser.Input.Keyboard.Key>;

  private r = START_R;
  private shownR = START_R;
  private x = 0;
  private y = 0;
  private vx = 0;
  private vy = 0;
  /** The velocity the player is steering for this frame, which is how hard Pepper leans on what she's pushing. */
  private wantX = 0;
  private wantY = 0;
  /** Pepper is pushing something this frame, so she keeps facing where she's steering. */
  private pushing = false;
  private heading = -Math.PI / 2;
  private walkPhase = 0;
  private chomp = 0;
  /** Seconds into the current bite lunge, or -1 when not biting. */
  private biteT = -1;
  /** Extra tail wagging right after a snack; fades out. */
  private happy = 0;
  private lastPop = 0;
  private started = false;
  /** Waking up in her bed, before play starts. */
  private waking = false;
  private finished = false;
  /** How big Pepper got in the ending, for the finish card. */
  private endR = 0;
  /** The run's stats, held back while the ending plays. */
  private endStats: RunStats | null = null;
  private eatenCount = 0;
  private startTime = 0;
  private tooSmallUntil = 0;

  // ---- roguelike powerups ----
  private stacks: Stacks = {};
  /** Size thresholds (see thresholds()) that have already given Pepper a pick. */
  private credited = new Set<string>();
  /** Picks earned but not taken yet: the one at the start, then one per threshold (a big bite can pass two). */
  private pendingPicks = 0;
  /** The game is paused while the player picks a powerup. */
  private picking = false;
  private pickStart = 0;
  private streak = 0;
  private lastBite = -99;
  /** Sugar Rush boost left, in seconds. */
  private rushT = 0;

  constructor() {
    super('game');
  }

  create() {
    // A restarted scene reuses this object, so reset everything here.
    this.things = []; this.segs = [];
    this.r = this.shownR = START_R;
    this.vx = this.vy = 0; this.heading = -Math.PI / 2; this.walkPhase = 0; this.chomp = 0;
    this.biteT = -1; this.happy = 0; this.lastPop = 0;
    this.started = false; this.waking = false; this.finished = false; this.endStats = null; this.endR = 0; this.eatenCount = 0; this.tooSmallUntil = 0;
    this.outside = false; this.seen = new Set(['house']); this.houseGone = false;
    this.catcher = null; this.catcherEaten = false; this.zoom = 1;
    this.shepherd = null; this.shepWait = SHEP_DELAY; this.shepherdEaten = false; this.gulpedT = -1;
    this.lostInto = null; this.lostT = 0;
    this.houses = []; this.housesEaten = 0; this.hoodsEaten = 0; this.townsEaten = 0; this.citiesEaten = 0; this.islesEaten = 0; this.mainlandEaten = 0; this.topEaten = false;
    // One free pick as soon as the run starts.
    this.stacks = {}; this.credited.clear(); this.pendingPicks = 1; this.picking = false;
    this.streak = 0; this.lastBite = -99; this.rushT = 0;

    // The level is drawn in 3D underneath; this scene keeps the rules and the comic pops.
    this.world = getWorld();
    this.world.catcher.show(false);
    this.world.shepherd.root.visible = false;
    this.loadWorld(buildWorld());
    this.heading = -Math.PI / 2;
    this.challenges = new Challenges(this.challengeHost(), this.world.threats);

    const kb = this.input.keyboard!;
    this.keys = kb.addKeys({
      up: 'UP', down: 'DOWN', left: 'LEFT', right: 'RIGHT', w: 'W', a: 'A', s: 'S', d: 'D',
    }) as GameScene['keys'];
    // Phones and tablets steer with a thumbstick that appears wherever a finger goes down.
    this.stick = new Joystick(this);
    this.stick.setEnabled(() => this.started && !this.finished && !this.picking);

    // Every run opens on Pepper asleep in her bed. The first time, the title card is up and she wakes when the
    // player presses start; after that she wakes straight away (from the ending, she was already dreaming).
    const carryOn = this.world.startIntro();
    this.game.events.emit(EV.hud, false);
    const onStart = () => {
      if (this.started || this.waking) return;
      this.waking = true;
      this.world.wakeIntro(() => {
        this.waking = false;
        this.started = true;
        this.startTime = this.time.now;
        this.game.events.emit(EV.hud, true);
      }, firstRun || carryOn ? 0 : 1.2);
    };
    if (!firstRun) this.time.delayedCall(0, onStart);
    firstRun = false;
    this.game.events.on(EV.start, onStart);
    const onPick = (id: PowerId) => this.takePower(id);
    this.game.events.on(EV.pick, onPick);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.game.events.off(EV.start, onStart);
      this.game.events.off(EV.pick, onPick);
    });

    this.game.events.emit(EV.size, this.r);
    this.emitGoal();
    this.emitPowers();
  }

  // ---------- setting up a level ----------

  private loadWorld(w: World) {
    const level = w.level;
    this.level = level;
    this.regions = w.regions;
    this.houseBox = w.regions[0].box;
    this.houseWallN = w.regions[0].level.walls.length + (w.regions[0].level.frontDoor ? 1 : 0);
    this.things = []; this.segs = []; this.boxOwner.clear();
    this.grid = new Tiers(TIERS); this.solidGrid = new Tiers(TIERS);
    this.x = level.spawn.x; this.y = level.spawn.y;
    this.vx = this.vy = 0;

    this.buildingPolys = level.buildings.map((b) => b.poly);
    this.houses = level.buildings.map((b, i): House => {
      const xs = b.poly.map((p) => p[0]), ys = b.poly.map((p) => p[1]);
      const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      const edges = b.poly.map((a, k): Seg => ({ a, b: b.poly[(k + 1) % b.poly.length], t: 4 }));
      // The longest wall, so a house turned to face a curving street isn't judged by its slanted bounding box.
      const long = Math.max(...edges.map((e) => Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1])));
      return { i, box, poly: b.poly, edges, bite: long * HOUSE_BITE, area: polyArea(b.poly), eaten: false };
    });
    const edges = this.houses.flatMap((h) => h.edges);
    this.fences = [...level.walls, ...level.counters].map((seg, i) => ({ i, seg, eaten: false }));
    // Pepper's own house counts as the biggest house on the street.
    this.fenceBite = this.houses.length ? Math.min(...this.houses.map((h) => h.bite)) : Infinity;
    this.segs = [...level.walls, ...level.counters, ...edges];
    if (level.stairs) this.solidGrid.insertBox(level.stairs, level.stairs);
    this.doorFlap = null;
    if (level.door) {
      this.doorFlap = { x: level.door.x, y: level.door.y - level.door.half, w: level.wallThickness, h: level.door.half * 2 };
      this.solidGrid.insertBox(this.doorFlap, this.doorFlap);
    }

    this.world.build(level);
    const decals: Placed[] = level.decals.map((d) => ({ def: ITEM_BY_ID[d.id], x: d.x, y: d.y, rot: Phaser.Math.DegToRad(d.rot) }));
    for (const spot of level.furniture) this.addFurniture(spot.id, spot.x, spot.y, spot.rot);
    this.linkTops();
    // Loose things in each part of the world, kept out of the part inside it
    w.regions.forEach((rg, i) => this.scatterItems(rg.level, i > 0 ? w.regions[i - 1].box : undefined, i === 0));
    this.world.addThings([...decals, ...this.things]);
    this.world.follow(this.x, this.y, this.viewCm(), 0, true);
    this.renderDog(0);
  }

  /**
   * The size thresholds on the HUD's goal bar that are each worth one powerup pick the first time Pepper reaches it.
   * Reaching space ends the run, so it isn't one.
   */
  private thresholds(): [string, number][] {
    // Only the big steps count, about every other goal, so picks stay a treat: five plus the one at the start.
    return [
      ['door', DOOR_R], ['catcher-eat', this.catcherEatR()], ['towns', this.townEatR()],
      ['island', ISLAND_R], ['ocean', OCEAN_R],
    ];
  }

  /** Tells the HUD what Pepper is growing toward right now. */
  private emitGoal() {
    let goal: Goal;
    const houseR = this.houseEatR(), hoodR = this.hoodEatR(), townR = this.townEatR(), cityR = this.cityEatR();
    const isleR = this.isleEatR(), mainR = this.mainlandEatR();
    if (!this.outside) goal = { from: START_R, to: DOOR_R, label: 'Dog door at', reached: 'Dog door: OPEN!' };
    else if (!this.catcher && !this.catcherEaten) goal = { from: DOOR_R, to: CATCHER_R, label: 'Dog catcher alert at', reached: 'The dog catcher is coming!' };
    else if (!this.catcherEaten) goal = { from: CATCHER_R, to: this.catcherEatR(), label: 'Eat the catcher at', reached: 'Eat the dog catcher!' };
    else if (!this.shepherdEaten && !this.shepherd) goal = { from: 0, to: 1, label: '', reached: 'Something big is coming...' };
    else if (!this.shepherdEaten && !this.shepherd!.scared) goal = { from: this.shepSpawnR, to: this.shepherd!.r * SHEP_OUTGROW, label: 'Outgrow the Aussie at', reached: 'Pepper outgrew the Aussie!' };
    else if (!this.shepherdEaten) goal = { from: 0, to: 1, label: '', reached: 'Catch and eat the Aussie!' };
    else if (this.challenges.goal()) goal = this.challenges.goal()!;
    else if (this.r < houseR && this.housesEaten === 0) goal = { from: this.catcherEatR(), to: houseR, label: 'Eat houses at', reached: 'Houses are on the menu!' };
    else if (this.r < hoodR && this.hoodsEaten === 0) goal = { from: Math.min(houseR, this.r), to: hoodR, label: 'Eat neighborhoods at', reached: 'Neighborhoods are on the menu!' };
    else if (this.r < townR && this.townsEaten === 0) goal = { from: Math.min(hoodR, this.r), to: townR, label: 'Eat towns at', reached: 'Whole towns are on the menu!' };
    else if (this.r < ISLAND_R) goal = { from: Math.min(townR, this.r), to: ISLAND_R, label: 'Outgrow the countryside at', reached: 'Off to the island!' };
    else if (this.r < cityR && this.citiesEaten === 0) goal = { from: ISLAND_R, to: cityR, label: 'Eat cities at', reached: 'Whole cities are on the menu!' };
    else if (this.r < OCEAN_R) goal = { from: Math.min(Math.max(cityR, ISLAND_R), this.r), to: OCEAN_R, label: 'Outgrow the island at', reached: 'Out to sea!' };
    else if (this.r < isleR && this.islesEaten === 0) goal = { from: OCEAN_R, to: isleR, label: 'Eat whole islands at', reached: 'Whole islands are on the menu!' };
    else if (this.r < mainR && this.mainlandEaten === 0) goal = { from: Math.min(Math.max(isleR, OCEAN_R), this.r), to: mainR, label: 'Eat the mainland at', reached: 'The mainland is on the menu!' };
    else goal = { from: Math.min(Math.max(mainR, OCEAN_R), this.r), to: WIN_R, label: 'Reach space at', reached: 'Pepper reached space!' };
    this.game.events.emit(EV.goal, goal);
  }

  private addFurniture(id: string, x: number, y: number, rotDeg: number) {
    const def = ITEM_BY_ID[id];
    const sc = def.size / Math.max(def.w, def.h);
    // Collision is an upright box: the turned footprint's bounds, trimmed a little when it sits at an angle
    // so Pepper doesn't bump into thin air at the corners.
    const a = Phaser.Math.DegToRad(rotDeg), c = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a));
    const trim = rotDeg % 90 === 0 ? 1 : 0.85;
    const bw = (def.w * c + def.h * sn) * sc * trim, bh = (def.w * sn + def.h * c) * sc * trim;
    const box = { x: x - bw / 2, y: y - bh / 2, w: bw, h: bh };
    this.solidGrid.insertBox(box, box);
    const t: Thing = { def, x, y, rot: Phaser.Math.DegToRad(rotDeg), rad: Math.min(bw, bh) / 2, box, eaten: false };
    this.boxOwner.set(box, t);
    this.addThing(t);
  }

  /** Hands each mountain and volcano out in the ocean to the island it stands on. */
  private linkTops() {
    const isles = this.things.filter((t) => t.box && ISLES.has(t.def.id));
    for (const top of this.things) {
      if (!TOPS.has(top.def.id)) continue;
      let best: Thing | undefined;
      for (const i of isles) {
        const b = i.box!;
        if (top.x < b.x || top.y < b.y || top.x > b.x + b.w || top.y > b.y + b.h) continue;
        if (!best || i.def.size < best.def.size) best = i;
      }
      if (best) (best.tops ??= []).push(top);
    }
  }

  private addThing(t: Thing) {
    this.things.push(t);
    if (t.box) this.grid.insertBox(t, t.box);
    else this.grid.insert(t, t.x - t.rad, t.y - t.rad, t.x + t.rad, t.y + t.rad);
  }

  /** Solid boxes (furniture, the stairs, the dog door's flap) that might be within `r` of x,y. */
  private solidsNear(x: number, y: number, r: number) {
    return this.solidGrid.near(x, y, r);
  }

  /** Scatters a part of the world's loose things over its rooms, keeping out of `hole` (the part inside it). */
  private scatterItems(h: Level, hole?: Box, home = false) {
    const w = this.level;
    const area = h.rooms.map((r) => r.box.w * r.box.h), total = area.reduce((a, b) => a + b, 0);
    const pickRoom = () => {
      let t = Math.random() * total;
      for (let i = 0; i < h.rooms.length; i++) { t -= area[i]; if (t <= 0) return h.rooms[i].box; }
      return h.rooms[0].box;
    };

    const radOf = (def: ItemDef) => (def.size / 2) * ((def.w + def.h) / 2) / Math.max(def.w, def.h);
    const tryPlace = (def: ItemDef, x: number, y: number) => {
      const rad = radOf(def);
      if (this.solidsNear(x, y, rad + 3).some((b) => circleBoxDist(x, y, b) < rad + 3)) return false;
      if (this.segs.some((sg) => segHit(x, y, sg).d < rad + sg.t / 2 + 3)) return false;
      if (this.grid.near(x, y, rad + 1).some((o) => !o.box && o.rad > 2 && Math.hypot(o.x - x, o.y - y) < rad + o.rad + 1)) return false;
      if (hole && x > hole.x - rad && y > hole.y - rad && x < hole.x + hole.w + rad && y < hole.y + hole.h + rad) return false;
      if (this.buildingPolys.some((poly) => inPoly(x, y, poly))) return false;
      if (!this.canEat(def.size)) {
        // Keep the start spot and the ways through clear of anything Pepper can't eat yet.
        if (Math.hypot(x - w.spawn.x, y - w.spawn.y) < rad + this.r * 6) return false;
        if (w.door && Math.hypot(x - w.door.x, y - w.door.y) < rad + 80) return false;
        if (w.doorways.some(([dx, dy]) => Math.hypot(x - dx, y - dy) < rad + Math.max(50, this.r * 2))) return false;
      }
      this.addThing({ def, x, y, rot: Math.random() * Math.PI * 2, rad, eaten: false });
      return true;
    };
    const randomSpot = (rad: number, room = pickRoom()) =>
      [room.x + rad + Math.random() * (room.w - rad * 2), room.y + rad + Math.random() * (room.h - rad * 2)];
    const placeIn = (def: ItemDef, room?: Box) => {
      for (let tries = 0; tries < 40; tries++) {
        const [x, y] = randomSpot(radOf(def), room);
        if (tryPlace(def, x, y)) return;
      }
    };

    // Big things first so the small stuff fills in around them.
    const order = Object.entries(h.scatter).sort((a, b) => ITEM_BY_ID[b[0]].size - ITEM_BY_ID[a[0]].size);
    for (const [id, count] of order) {
      for (let n = 0; n < count; n++) placeIn(ITEM_BY_ID[id]);
    }
    // Room-specific things: cans in the pantry, boxes in the garage, shoes by the front door.
    for (const room of h.rooms) {
      for (const [id, count] of Object.entries(room.extras ?? {})) {
        for (let n = 0; n < count; n++) placeIn(ITEM_BY_ID[id], room.box);
      }
    }

    // Spills of tiny food. The first one lands right next to Pepper.
    let first = home;
    for (const pile of h.piles) {
      const def = ITEM_BY_ID[pile.id];
      for (let n = 0; n < pile.piles; n++) {
        let [cx, cy] = randomSpot(pile.spread);
        if (first) { cx = h.spawn.x + this.r * 5.5; cy = h.spawn.y - this.r; first = false; }
        for (let i = 0; i < pile.each; i++) {
          const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * pile.spread;
          tryPlace(def, cx + Math.cos(a) * d, cy + Math.sin(a) * d);
        }
      }
    }
  }

  /** How many cm the camera shows across the screen's short side right now. */
  private viewCm() {
    return viewFor(this.shownR) * this.zoom;
  }

  // ---------- the loop ----------

  update(time: number, delta: number) {
    const dt = Math.min(delta / 1000, 0.05);
    // The ending plays on its own; the HUD keeps up with how big Pepper is getting.
    const km = this.world.endingKm();
    if (km !== null) {
      this.endR = Math.max(this.r, km * 50000);
      this.game.events.emit(EV.size, this.endR);
      // As the orbit shrinks into her dream, the HUD goes, just as it was before the run began.
      if ((this.world.endingTime() ?? 0) >= DREAM) this.game.events.emit(EV.hud, false);
      this.world.render(dt);
      return;
    }
    if (this.endStats) {
      // The ending is over and she's back asleep in her bed: the finish card comes up over her.
      const stats = { ...this.endStats, r: this.endR };
      this.endStats = null;
      this.time.delayedCall(700, () => this.game.events.emit(EV.done, stats));
    }
    if (this.started && !this.finished && !this.picking) {
      this.step(time, dt);
      if (this.pendingPicks > 0) this.offerPowers();
    }
    this.shownR += (this.r - this.shownR) * (1 - Math.exp(-dt * 8));
    this.chomp *= Math.exp(-dt * 10);
    this.renderDog(dt);
    this.stick.draw(dt);
    // Once he's been gulped down and shrunk away, the dog catcher is gone for good.
    if (this.catcher && this.catcher.eatenT >= 0.35) { this.catcher = null; this.world.catcher.show(false); }
    this.renderCatcher(dt);
    if (this.shepherd && this.shepherd.eatenT >= 0.35) { this.shepherd = null; this.world.shepherd.root.visible = false; }
    this.renderShepherd(dt);
    this.challenges.render(dt, this.started && !this.finished);
    this.drawDoorArrow();
    this.zoom += ((this.outside ? OUTDOOR_ZOOM : 1) - this.zoom) * (1 - Math.exp(-dt * 2));
    this.world.follow(this.x, this.y, this.viewCm(), dt);
    this.world.render(dt);
  }

  private step(time: number, dt: number) {
    // Steering: keys, a thumbstick on touch screens, or hold the mouse where Pepper should go
    let dx = 0, dy = 0;
    const k = this.keys;
    if (k.left.isDown || k.a.isDown) dx -= 1;
    if (k.right.isDown || k.d.isDown) dx += 1;
    if (k.up.isDown || k.w.isDown) dy -= 1;
    if (k.down.isDown || k.s.isDown) dy += 1;
    const p = this.input.activePointer;
    // Slows to a stop right under the pointer instead of jittering around it
    let ease = 1;
    if (this.stick.active) {
      const v = this.stick.vec, m = v.length();
      if (m > 0) {
        // Turn the screen drag into a floor direction, so "up" on the stick is always up on screen.
        const [sx, sy] = this.world.toScreen(this.x, this.y), reach = 100 / m;
        const wp = this.world.ground(sx + v.x * reach, sy + v.y * reach);
        if (wp) {
          const px = wp[0] - this.x, py = wp[1] - this.y, d = Math.hypot(px, py);
          if (d > 0) { dx = px / d; dy = py / d; ease = m; }
        }
      }
    } else if (p.isDown && !isTouch(p)) {
      const wp = this.world.ground(p.x, p.y);
      if (wp) {
        const px = wp[0] - this.x, py = wp[1] - this.y, d = Math.hypot(px, py);
        if (d > this.r * 0.4) { dx = px / d; dy = py / d; ease = Math.min(1, d / (this.r * 2.5)); }
      }
    }
    const len = Math.hypot(dx, dy);
    if (len > 0) { dx /= len; dy /= len; }

    this.rushT = Math.max(0, this.rushT - dt);
    const speed = this.topSpeed() * ease * this.paddle(), a = 1 - Math.exp(-dt * 22);
    this.wantX = dx * speed; this.wantY = dy * speed;
    this.vx += (dx * speed - this.vx) * a;
    this.vy += (dy * speed - this.vy) * a;
    this.x += this.vx * dt;
    this.y += this.vy * dt;

    // Bite first, then bump: anything she has just walked into and is big enough for gets eaten
    // before it can push her back, so she ploughs straight through houses, fences and furniture.
    this.eatNearby();
    this.pushing = false;
    this.collide(time, dt);
    if (this.finished) return;
    const b = this.level.bounds;
    this.x = Phaser.Math.Clamp(this.x, b.x + this.r, b.x + b.w - this.r);
    this.y = Phaser.Math.Clamp(this.y, b.y + this.r, b.y + b.h - this.r);
    this.greet();
    this.pullSnacks(dt);
    this.eatNearby();
    this.stepCatcher(dt);
    this.stepShepherd(dt);
    if (!this.finished) this.challenges.step(dt);

    const v = Math.hypot(this.vx, this.vy);
    if (this.pushing && (this.wantX || this.wantY)) this.heading = Phaser.Math.Angle.RotateTo(this.heading, Math.atan2(this.wantY, this.wantX), dt * 8);
    else if (v > this.topSpeed() * 0.1) this.heading = Phaser.Math.Angle.RotateTo(this.heading, Math.atan2(this.vy, this.vx), dt * 24);
    this.walkPhase += (v / this.r) * dt * 1.4;
  }

  private collide(time: number, dt: number) {
    const r = this.r;
    // Once Pepper is too wide for the town's streets she steps over whatever she can't eat yet,
    // anywhere, so nothing in the whole world can box her in.
    const overAll = r >= STREET_R;
    const indoors = this.inHouse(this.x, this.y);
    for (const b of this.solidsNear(this.x, this.y, r + 1)) {
      if (b !== this.doorFlap && indoors && canHop(r, Math.min(b.w, b.h))) continue;
      const nx = Phaser.Math.Clamp(this.x, b.x, b.x + b.w), ny = Phaser.Math.Clamp(this.y, b.y, b.y + b.h);
      let ox = this.x - nx, oy = this.y - ny;
      const d = Math.hypot(ox, oy);
      if (d >= r) continue;
      const id = this.boxOwner.get(b)?.def.id ?? '';
      if (overAll) {
        // Striding over a whole neighborhood or town: say when she'll be able to eat one.
        if (time > this.tooSmallUntil && ISLES.has(id) && !this.canEat(this.boxOwner.get(b)!.def.size)) {
          this.tooSmallUntil = time + 6000;
          this.game.events.emit(EV.toast, id === 'mainland'
            ? `Pepper can gulp down the mainland at ${formatSize(this.mainlandEatR())}.`
            : `Pepper can gulp a whole island at ${formatSize(this.isleEatR())}.`);
        } else if (time > this.tooSmallUntil && (HOODS.has(id) || TOWNS.has(id) || CITIES.has(id))) {
          this.tooSmallUntil = time + 6000;
          this.game.events.emit(EV.toast, HOODS.has(id)
            ? `Pepper can gulp a whole neighborhood at ${formatSize(this.hoodEatR())}.`
            : TOWNS.has(id) ? `Pepper can gulp a whole town at ${formatSize(this.townEatR())}.`
              : `Pepper can gulp a whole city at ${formatSize(this.cityEatR())}.`);
        }
        continue;
      }

      if (b === this.doorFlap) {
        if (!this.outside && r >= DOOR_R) { this.exitThroughDoor(); return; }
        if (!this.outside && time > this.tooSmallUntil) {
          this.tooSmallUntil = time + 2500;
          this.game.events.emit(EV.toast, `Too small! Pepper needs to be ${formatSize(DOOR_R)} to jump through.`);
          this.world.flapBump();
        }
      } else if (time > this.tooSmallUntil && HOODS.has(id)) {
        this.tooSmallUntil = time + 4000;
        this.game.events.emit(EV.toast, `A whole neighborhood is too big to eat yet! Pepper can gulp one at ${formatSize(this.hoodEatR())}.`);
      } else if (time > this.tooSmallUntil && TOWNS.has(id)) {
        this.tooSmallUntil = time + 4000;
        this.game.events.emit(EV.toast, `A whole town is too big to eat yet! Pepper can gulp one at ${formatSize(this.townEatR())}.`);
      }

      // Indoors, furniture she can't eat or hop yet budges a little each time she leans on it.
      const owner = this.boxOwner.get(b);
      const moved = owner && d > 0.0001 ? this.shove(owner, ox / d, oy / d, dt) : 0;
      if (moved > 0) {
        const mx = Phaser.Math.Clamp(this.x, b.x, b.x + b.w), my = Phaser.Math.Clamp(this.y, b.y, b.y + b.h);
        ox = this.x - mx; oy = this.y - my;
        const d2 = Math.hypot(ox, oy);
        if (d2 > 0.0001) {
          ox /= d2; oy /= d2;
          if (d2 < r) { this.x = mx + ox * r; this.y = my + oy * r; }
          this.leanOn(ox, oy, moved / dt);
        }
        continue;
      }
      if (d > 0.0001) { ox /= d; oy /= d; this.x = nx + ox * r; this.y = ny + oy * r; }
      else {
        // Centre is inside the box: push out the shortest way.
        const left = this.x - b.x, right = b.x + b.w - this.x, top = this.y - b.y, bottom = b.y + b.h - this.y;
        const m = Math.min(left, right, top, bottom);
        if (m === left) { ox = -1; oy = 0; this.x = b.x - r; }
        else if (m === right) { ox = 1; oy = 0; this.x = b.x + b.w + r; }
        else if (m === top) { ox = 0; oy = -1; this.y = b.y - r; }
        else { ox = 0; oy = 1; this.y = b.y + b.h + r; }
      }
      const vn = this.vx * ox + this.vy * oy;
      if (vn < 0) { this.vx -= vn * ox; this.vy -= vn * oy; }
    }

    for (const sg of this.segs) {
      const hit = segHit(this.x, this.y, sg), min = r + sg.t / 2;
      if (hit.d >= min || hit.d < 0.0001) continue;
      const ox = (this.x - hit.x) / hit.d, oy = (this.y - hit.y) / hit.d;
      this.x = hit.x + ox * min; this.y = hit.y + oy * min;
      const vn = this.vx * ox + this.vy * oy;
      if (vn < 0) { this.vx -= vn * ox; this.vy -= vn * oy; }
    }

    // Loose things that are still too big to eat are solid too.
    for (const t of this.grid.near(this.x, this.y, r)) {
      if (t.eaten || t.box || overAll || this.canEat(t.def.size)) continue;
      let ox = this.x - t.x, oy = this.y - t.y;
      const d = Math.hypot(ox, oy), min = r + t.rad * 0.85;
      if (d >= min || d < 0.0001) continue;
      ox /= d; oy /= d;
      // Indoors she nudges it along instead, slowly, so nothing can wall her in.
      const moved = this.shove(t, ox, oy, dt);
      if (moved > 0) {
        ox = this.x - t.x; oy = this.y - t.y;
        const d2 = Math.hypot(ox, oy);
        if (d2 < 0.0001) continue;
        ox /= d2; oy /= d2;
        if (d2 < min) { this.x = t.x + ox * min; this.y = t.y + oy * min; }
        this.leanOn(ox, oy, moved / dt);
        continue;
      }
      this.x = t.x + ox * min; this.y = t.y + oy * min;
      const vn = this.vx * ox + this.vy * oy;
      if (vn < 0) { this.vx -= vn * ox; this.vy -= vn * oy; }
      this.world.wobble(t);
    }
  }

  /**
   * Pepper is pushing something along -ox,-oy at `speed`: she walks with it at its pace, instead of
   * stopping dead against it each frame and starting off again the next, which made her stutter.
   */
  private leanOn(ox: number, oy: number, speed: number) {
    const vn = this.vx * ox + this.vy * oy;
    this.vx -= (vn + speed) * ox; this.vy -= (vn + speed) * oy;
    this.pushing = true;
  }

  /**
   * Pepper leans into something in the house that she can't eat yet (it's off along -ox,-oy from her):
   * it slides away from her, slower the bigger it is next to her, and stops at walls and other furniture.
   * Returns how far it moved away from her (0 if it didn't budge).
   */
  private shove(t: Thing, ox: number, oy: number, dt: number) {
    if (t.eaten || !this.inHouse(t.x, t.y)) return 0;
    const press = -(this.wantX * ox + this.wantY * oy);
    if (press <= 0) return 0;
    // How easy it is to push: about half her pace for something just out of reach, a crawl for the sofa.
    const eatSize = this.r * (EAT_RATIO + JAWS * this.n('jaws'));
    const ease = Phaser.Math.Clamp((0.55 * eatSize) / t.def.size, PUSH_MIN, 0.55) * (t.box ? 0.7 : 1);
    const step = press * ease * dt;
    const mx = -ox * step, my = -oy * step;
    if (t.box) {
      // Try the whole nudge, then each half of it on its own, so it slides along a wall it's against.
      const b = t.box, x0 = b.x, y0 = b.y;
      for (const [sx, sy] of [[mx, my], [mx, 0], [0, my]]) {
        if (Math.abs(sx) + Math.abs(sy) < 1e-4) continue;
        b.x = x0 + sx; b.y = y0 + sy;
        if (this.boxFree(b)) {
          t.x += sx; t.y += sy;
          this.solidGrid.remove(b); this.solidGrid.insertBox(b, b);
          this.grid.remove(t); this.grid.insertBox(t, b);
          this.world.move(t);
          return Math.max(0, -(sx * ox + sy * oy));
        }
      }
      b.x = x0; b.y = y0;
      return 0;
    }
    // A loose thing slides along whatever it's pushed into.
    let x = t.x + mx, y = t.y + my;
    const rad = t.rad * 0.85;
    for (let pass = 0; pass < 2; pass++) {
      for (const sg of this.segs) {
        const hit = segHit(x, y, sg), min = rad + sg.t / 2;
        if (hit.d >= min || hit.d < 0.0001) continue;
        x = hit.x + ((x - hit.x) / hit.d) * min; y = hit.y + ((y - hit.y) / hit.d) * min;
      }
      for (const b of this.solidsNear(x, y, rad + 1)) {
        const nx = Phaser.Math.Clamp(x, b.x, b.x + b.w), ny = Phaser.Math.Clamp(y, b.y, b.y + b.h);
        const d = Math.hypot(x - nx, y - ny);
        if (d >= rad) continue;
        if (d < 0.0001) return 0;
        x = nx + ((x - nx) / d) * rad; y = ny + ((y - ny) / d) * rad;
      }
    }
    // Wedged in a corner: leave it where it was.
    if (Math.hypot(x - t.x, y - t.y) < step * 0.05) return 0;
    if (this.segs.some((sg) => segHit(x, y, sg).d < rad + sg.t / 2 - 0.5)) return 0;
    const moved = Math.max(0, -((x - t.x) * ox + (y - t.y) * oy));
    t.x = x; t.y = y;
    this.grid.remove(t);
    this.grid.insert(t, t.x - t.rad, t.y - t.rad, t.x + t.rad, t.y + t.rad);
    this.world.move(t);
    this.world.wobble(t);
    return moved;
  }

  /** Is a pushed piece of furniture clear of the walls and everything else solid? */
  private boxFree(b: Box) {
    if (this.segs.some((sg) => segBoxDist(sg, b) < sg.t / 2)) return false;
    return !this.solidsNear(b.x + b.w / 2, b.y + b.h / 2, Math.max(b.w, b.h)).some((o) =>
      o !== b && o.x < b.x + b.w && b.x < o.x + o.w && o.y < b.y + b.h && b.y < o.y + o.h);
  }

  private eatNearby() {
    const reach = this.r * (0.8 + TONGUE * this.n('tongue'));
    for (const t of this.grid.near(this.x, this.y, Math.max(reach, this.r + 2))) {
      if (t.eaten || !this.canEat(t.def.size)) continue;
      const d = t.box ? circleBoxDist(this.x, this.y, t.box) : Math.hypot(this.x - t.x, this.y - t.y) - t.rad * 0.6;
      // Long Tongue reaches loose snacks. Furniture is solid, so walls keep Pepper at arm's length:
      // bumping into a piece she's big enough for is the bite.
      if (d < (t.box ? this.r + 2 : reach)) this.eat(t);
    }
    // Houses are walled in, so Pepper just has to touch one she's big enough for.
    for (const h of this.houses) {
      if (!h.eaten && this.canEat(h.bite) && circleBoxDist(this.x, this.y, h.box) < this.r + 8) this.eatHouse(h);
    }
    // At house size the fences go too, and the walls of Pepper's own house, so nothing is left standing.
    // Indoors, once Pepper is too big for the doorways, she chomps through the inside walls and the
    // kitchen counter instead.
    const fences = this.canEat(this.fenceBite), inner = this.r >= WALL_R;
    if (fences || inner) {
      const nw = this.level.walls.length;
      for (const f of this.fences) {
        if (f.eaten || !(fences || f.seg.inner || f.i >= nw)) continue;
        if (segHit(this.x, this.y, f.seg).d < this.r + f.seg.t / 2 + 8) this.eatFence(f);
      }
    }
  }

  // ---------- powerups ----------

  /** How many of a powerup Pepper has. */
  private n(id: PowerId) {
    return this.stacks[id] ?? 0;
  }

  private canEat(size: number) {
    return size <= this.r * (EAT_RATIO + JAWS * this.n('jaws'));
  }

  /** Pepper's size when she can eat the dog catcher: always 5 m, since his net keeps growing to fit her until then. */
  private catcherEatR() {
    return CATCHER_EAT_R;
  }

  /** Pepper's size when she can eat the smallest house still standing, with Big Jaws counted. */
  private houseEatR() {
    const left = this.houses.filter((h) => !h.eaten);
    if (!left.length) return this.hoodEatR();
    return Math.min(...left.map((h) => h.bite)) / (EAT_RATIO + JAWS * this.n('jaws'));
  }

  /** Pepper's size when she can eat the smallest neighborhood still standing in town, with Big Jaws counted. */
  private hoodEatR() {
    const left = this.things.filter((t) => !t.eaten && HOODS.has(t.def.id));
    if (!left.length) return this.townEatR();
    return Math.min(...left.map((t) => t.def.size)) / (EAT_RATIO + JAWS * this.n('jaws'));
  }

  /** Pepper's size when she can eat the smallest town still standing in the countryside, with Big Jaws counted. */
  private townEatR() {
    const left = this.things.filter((t) => !t.eaten && TOWNS.has(t.def.id));
    if (!left.length) return this.cityEatR();
    return Math.min(...left.map((t) => t.def.size)) / (EAT_RATIO + JAWS * this.n('jaws'));
  }

  /** Pepper's size when she can eat the smallest city still standing on the island, with Big Jaws counted. */
  private cityEatR() {
    const left = this.things.filter((t) => !t.eaten && CITIES.has(t.def.id));
    if (!left.length) return this.isleEatR();
    return Math.min(...left.map((t) => t.def.size)) / (EAT_RATIO + JAWS * this.n('jaws'));
  }

  /** Pepper's size when she can eat the smallest island still out in the ocean, with Big Jaws counted. */
  private isleEatR() {
    const left = this.things.filter((t) => !t.eaten && ISLES.has(t.def.id) && t.def.id !== 'mainland');
    if (!left.length) return this.mainlandEatR();
    return Math.min(...left.map((t) => t.def.size)) / (EAT_RATIO + JAWS * this.n('jaws'));
  }

  /** Pepper's size when she can eat a stretch of the mainland, with Big Jaws counted. */
  private mainlandEatR() {
    const left = this.things.filter((t) => !t.eaten && t.def.id === 'mainland');
    if (!left.length) return WIN_R;
    return Math.min(...left.map((t) => t.def.size)) / (EAT_RATIO + JAWS * this.n('jaws'));
  }

  /** Is x,y inside Pepper's house? */
  private inHouse(x: number, y: number) {
    const b = this.houseBox;
    return x > b.x && y > b.y && x < b.x + b.w && y < b.y + b.h;
  }

  /** The innermost part of the world at x,y. */
  private regionAt(x: number, y: number) {
    return this.regions.find((rg) => x >= rg.box.x && y >= rg.box.y && x <= rg.box.x + rg.box.w && y <= rg.box.y + rg.box.h) ?? this.regions[this.regions.length - 1];
  }

  /** The first time Pepper sets foot in a new part of the world, say what's to eat there. */
  private greet() {
    if (!this.outside) return;
    const name = this.regionAt(this.x, this.y).name;
    if (this.seen.has(name)) return;
    this.seen.add(name);
    if (name === 'town') {
      this.game.events.emit(EV.toast, `Welcome to town! Buses, shops and churches are all food here. Whole neighborhoods are on the menu at ${formatSize(this.hoodEatR())}.`);
    } else if (name === 'country') {
      this.game.events.emit(EV.toast, `The countryside! Farms, forests and castles are all food out here. Whole towns are on the menu at ${formatSize(this.townEatR())}.`);
    } else if (name === 'island') {
      this.game.events.emit(EV.toast, `The island! Hills, forests, ports and mountains, ships out at sea, and whole cities at ${formatSize(this.cityEatR())}.`);
    } else if (name === 'ocean') {
      this.game.events.emit(EV.toast, `The open ocean! Icebergs, fleets, atolls and even clouds are food out here, and so are the mountains and volcanoes on the islands. Whole islands are on the menu at ${formatSize(this.isleEatR())}.`);
    }
  }

  /** In water (a river, a lake or a pond, off the bridges) a smaller Pepper has to paddle, at about half speed. */
  private paddle() {
    const { water, paths } = this.level;
    if (!water || this.r >= STREET_R || !water.some((poly) => inPoly(this.x, this.y, poly))) return 1;
    const onBridge = paths?.some((p) => p.pts.some((q, i) => i > 0 && segHit(this.x, this.y, { a: p.pts[i - 1], b: q, t: 0 }).d < p.w / 2));
    return onBridge ? 1 : 0.5;
  }

  private topSpeed() {
    const rush = 1 + RUSH * this.n('rush') * Math.min(1, this.rushT / RUSH_TIME);
    return speedFor(this.r) * (1 + ZOOMIES * this.n('zoomies')) * rush;
  }

  /** Snack Magnet: loose food nearby slides toward Pepper, stopping at walls. */
  private pullSnacks(dt: number) {
    const m = this.n('magnet');
    if (!m) return;
    const range = this.r * (2.2 + 1.4 * m), pull = speedFor(this.r) * (0.35 + 0.2 * m);
    for (const t of this.grid.near(this.x, this.y, range)) {
      if (t.eaten || t.box || !this.canEat(t.def.size)) continue;
      const dx = this.x - t.x, dy = this.y - t.y, d = Math.hypot(dx, dy);
      if (d > range || d < 0.001) continue;
      const step = Math.min(d, pull * (1.2 - d / range) * dt);
      const nx = t.x + (dx / d) * step, ny = t.y + (dy / d) * step;
      if (this.segs.some((sg) => segHit(nx, ny, sg).d < t.rad * 0.5 + sg.t / 2)) continue;
      t.x = nx; t.y = ny;
      this.grid.remove(t);
      this.grid.insert(t, t.x - t.rad, t.y - t.rad, t.x + t.rad, t.y + t.rad);
      this.world.move(t);
    }
  }

  /** A pick is waiting (the start of a run, or a new size threshold): pause and offer three powerups. */
  private offerPowers() {
    const choices = rollChoices(this.stacks);
    if (!choices.length) { this.pendingPicks = 0; return; }
    this.picking = true;
    this.pickStart = this.time.now;
    this.vx = this.vy = 0;
    this.game.events.emit(EV.offer, choices, Object.keys(this.stacks).length === 0);
  }

  private takePower(id: PowerId) {
    if (!this.picking) return;
    this.picking = false;
    this.pendingPicks--;
    // The pause doesn't count toward the run's time.
    this.startTime += this.time.now - this.pickStart;
    this.stacks[id] = this.n(id) + 1;
    if (id === 'treats') this.treatRain();
    this.game.events.emit(EV.toast, `${POWER_BY_ID[id].name}!`);
    this.emitPowers();
    this.emitGoal();
  }

  private emitPowers() {
    const left = this.thresholds().filter(([k]) => !this.credited.has(k)).map(([, r]) => r);
    const s: PowerState = { stacks: { ...this.stacks }, next: left.length ? Math.min(...left) : null };
    this.game.events.emit(EV.powers, s);
  }

  /** Treat Rain: a ring of snacks sized for Pepper right now drops in around her. */
  private treatRain() {
    const r = this.r;
    const snacks = ITEMS.filter((d) => !d.furniture && d.size >= r * 0.25 && d.size <= r * 0.9);
    const pool = snacks.length ? snacks : ITEMS.filter((d) => !d.furniture && d.size <= r).slice(-4);
    const b = this.level.bounds, added: Thing[] = [];
    for (let i = 0; i < 18; i++) {
      const def = pool[Math.floor(Math.random() * pool.length)];
      const rad = (def.size / 2) * ((def.w + def.h) / 2) / Math.max(def.w, def.h);
      for (let tries = 0; tries < 12; tries++) {
        const a = Math.random() * Math.PI * 2, d = r * (2 + Math.random() * 4);
        const x = this.x + Math.cos(a) * d, y = this.y + Math.sin(a) * d;
        if (x < b.x + rad || y < b.y + rad || x > b.x + b.w - rad || y > b.y + b.h - rad) continue;
        if (this.solidsNear(x, y, rad + 2).some((s) => circleBoxDist(x, y, s) < rad + 2)) continue;
        if (this.segs.some((sg) => segHit(x, y, sg).d < rad + sg.t / 2 + 2)) continue;
        if (this.buildingPolys.some((poly) => inPoly(x, y, poly))) continue;
        const t: Thing = { def, x, y, rot: Math.random() * Math.PI * 2, rad, eaten: false };
        added.push(t);
        break;
      }
    }
    for (const t of added) this.addThing(t);
    this.world.addThings(added);
  }

  /** Grows Pepper by a bite worth `gained` (added to r²), with the powerups that boost each bite. */
  private grow(gained: number) {
    const now = this.time.now / 1000;
    this.streak = now - this.lastBite < STREAK_GAP ? Math.min(STREAK_CAP, this.streak + 1) : 0;
    this.lastBite = now;
    const boost = 1 + APPETITE * this.n('appetite') + STREAK * this.n('streak') * this.streak;
    this.r = Math.sqrt(this.r * this.r + gained * boost);
    if (this.n('rush')) this.rushT = RUSH_TIME;
    this.eatenCount++;
    this.chomp = 1;
    this.biteT = 0;
    this.happy = 1;
  }

  private eat(t: Thing) {
    t.eaten = true;
    this.grid.remove(t);
    if (t.box) this.solidGrid.remove(t.box);
    const before = this.r;
    const town = TOWNS.has(t.def.id), city = CITIES.has(t.def.id);
    if (town) this.townsEaten++;
    if (city) this.citiesEaten++;
    const isle = ISLES.has(t.def.id);
    if (isle) this.islesEaten++;
    if (t.def.id === 'mainland') this.mainlandEaten++;
    const hood = HOODS.has(t.def.id) || town || city || isle;
    if (HOODS.has(t.def.id)) this.hoodsEaten++;
    if (t.def.name === 'house') this.housesEaten++;
    this.grow(grownRadius(this.r, t.def.size) ** 2 - this.r * this.r);

    const mouthX = this.x + Math.cos(this.heading) * this.r * 1.6, mouthY = this.y + Math.sin(this.heading) * this.r * 1.6;
    this.world.eat(t, mouthX, mouthY, this.r * 1.2);

    const [sx, sy] = this.world.toScreen(mouthX, mouthY, this.r * 1.2), ppc = this.world.pxPerCm();
    this.crumbBurst(sx, sy, before * ppc);
    if (hood) this.lastPop = 0;
    if (t.def.size >= before * 0.7) this.chompPop(sx, sy, before * ppc);

    this.game.events.emit(EV.eat, t.def.name);
    if (HOODS.has(t.def.id) && this.hoodsEaten === 1) this.game.events.emit(EV.toast, 'Pepper ate a whole neighborhood!');
    if (town && this.townsEaten === 1) this.game.events.emit(EV.toast, 'Pepper ate a whole town!');
    if (city && this.citiesEaten === 1) this.game.events.emit(EV.toast, 'Pepper ate a whole city!');
    if (t.def.id === 'capital') this.game.events.emit(EV.toast, 'Pepper ate the capital!');
    if (isle && this.islesEaten === 1) this.game.events.emit(EV.toast, `Pepper ate a whole ${t.def.name}!`);
    if (t.def.id === 'mainland' && this.mainlandEaten === 1) this.game.events.emit(EV.toast, 'Pepper ate a whole stretch of the mainland!');
    if (TOPS.has(t.def.id) && !this.topEaten) {
      this.topEaten = true;
      this.game.events.emit(EV.toast, `Pepper ate a ${t.def.name} right off an island! Whole islands are on the menu at ${formatSize(this.isleEatR())}.`);
    }
    this.afterGrow(before);
    // Anything still standing on an island goes down with it.
    for (const top of t.tops ?? []) if (!top.eaten) this.eat(top);
  }

  /** Pepper swallows a whole house, walls, roof and all. */
  private eatHouse(h: House) {
    h.eaten = true;
    this.housesEaten++;
    const gone = new Set(h.edges);
    this.segs = this.segs.filter((sg) => !gone.has(sg));
    this.buildingPolys = this.buildingPolys.filter((p) => p !== h.poly);
    const before = this.r;
    // A house is worth its whole footprint, so each one is a big jump.
    this.grow(GROW_K * h.area / 4);

    const mouthX = this.x + Math.cos(this.heading) * this.r * 1.6, mouthY = this.y + Math.sin(this.heading) * this.r * 1.6;
    this.world.eatBuilding(h.i, mouthX, mouthY, this.r * 1.2);
    const [sx, sy] = this.world.toScreen(mouthX, mouthY, this.r * 1.2), ppc = this.world.pxPerCm();
    this.crumbBurst(sx, sy, before * ppc);
    this.lastPop = 0;
    this.chompPop(sx, sy, before * ppc);

    this.game.events.emit(EV.eat, 'a house');
    if (this.housesEaten === 1) this.game.events.emit(EV.toast, 'Pepper ate a whole house!');
    this.afterGrow(before);
  }

  /** A whole stretch of yard fence (or inside wall), gulped like a breadstick. */
  private eatFence(f: GameScene['fences'][number]) {
    f.eaten = true;
    this.segs = this.segs.filter((sg) => sg !== f.seg);
    const before = this.r;
    const len = Math.hypot(f.seg.b[0] - f.seg.a[0], f.seg.b[1] - f.seg.a[1]);
    // Yard fences are thin, so they count as a strip about a metre wide. The house's walls just count their footprint.
    const ofHouse = f.i < this.houseWallN || f.i >= this.level.walls.length;
    this.grow(GROW_K * (len * (ofHouse ? f.seg.t : 100)) / 4);

    const mouthX = this.x + Math.cos(this.heading) * this.r * 1.6, mouthY = this.y + Math.sin(this.heading) * this.r * 1.6;
    this.world.eatWall(f.i, mouthX, mouthY, this.r * 1.2);
    const [sx, sy] = this.world.toScreen(mouthX, mouthY, this.r * 1.2), ppc = this.world.pxPerCm();
    this.crumbBurst(sx, sy, before * ppc);
    const what = !ofHouse ? 'a fence' : f.i >= this.level.walls.length ? 'the kitchen counter' : 'a wall';
    this.game.events.emit(EV.eat, what);
    // Biting into the outside of Pepper's house takes the stairs and the dog door with it.
    if (f.i < this.houseWallN && !f.seg.inner && !this.houseGone) {
      this.houseGone = true;
      if (this.level.stairs) this.solidGrid.remove(this.level.stairs);
      if (this.doorFlap) this.solidGrid.remove(this.doorFlap);
      this.world.eatHouseBits(mouthX, mouthY, this.r * 1.2);
      this.game.events.emit(EV.toast, 'Pepper is eating her own house!');
    }
    this.afterGrow(before);
  }

  /** Everything that follows a bite: HUD, size toasts, powerup picks, the next goal, the win. */
  private afterGrow(before: number) {
    this.game.events.emit(EV.size, this.r);
    if (before < DOOR_R && this.r >= DOOR_R) {
      this.game.events.emit(EV.toast, 'Big enough! Head for the dog door in the garage.');
    } else if (!this.outside && before < WALL_R && this.r >= WALL_R) {
      this.game.events.emit(EV.toast, 'Too chunky for the doorways! Pepper can chomp right through the walls now.');
    }
    // Size goals, wherever Pepper is
    const passed = (at: number) => before < at && this.r >= at;
    const houseR = this.houseEatR(), hoodR = this.hoodEatR(), townR = this.townEatR(), cityR = this.cityEatR();
    const isleR = this.isleEatR(), mainR = this.mainlandEatR();
    if (this.outside && this.housesEaten === 0 && passed(houseR)) {
      this.game.events.emit(EV.toast, 'Pepper is big enough to eat houses, fences, everything! Go chomp.');
    }
    if (passed(STREET_R)) {
      this.game.events.emit(EV.toast, 'Too wide for the streets! Pepper can stomp right over anything she can\'t eat yet.');
    }
    if (this.hoodsEaten === 0 && passed(hoodR)) {
      this.game.events.emit(EV.toast, 'Pepper can eat whole neighborhoods now! There are some round the edge of town, each with a hedge round it.');
    }
    if (this.townsEaten === 0 && passed(townR)) {
      this.game.events.emit(EV.toast, 'Pepper can eat whole towns now! Head out into the countryside and find the biggest one.');
    }
    if (passed(ISLAND_R)) {
      this.game.events.emit(EV.toast, 'Pepper has outgrown the countryside! Head out onto the island: there are hills, mountains and ports, and cities by the sea.');
    }
    if (this.citiesEaten === 0 && passed(cityR)) {
      this.game.events.emit(EV.toast, 'Pepper can eat whole cities now! The biggest is the capital.');
    }
    if (passed(OCEAN_R)) {
      this.game.events.emit(EV.toast, 'Pepper has outgrown the island! Wade out into the ocean: there are more islands out there, and the mainland beyond.');
    }
    if (this.islesEaten === 0 && passed(isleR)) {
      this.game.events.emit(EV.toast, 'Pepper can eat whole islands now!');
    }
    if (passed(SPACE_R)) {
      this.game.events.emit(EV.toast, 'Pepper\'s head is up above the clouds. Keep growing: space is up there!');
    }
    if (this.mainlandEaten === 0 && passed(mainR)) {
      this.game.events.emit(EV.toast, 'Pepper can eat the mainland now! One more big meal and she\'ll be in space.');
    }
    if (this.outside) this.emitGoal();
    if (this.r >= WIN_R) { this.endRun('won'); return; }
    if (this.n('streak') && this.streak >= 3 && this.streak % 3 === 0) {
      this.game.events.emit(EV.toast, `Munch streak ×${this.streak}!`);
    }
    // A powerup pick for each new threshold Pepper reaches, and at no other time.
    for (const [k, r] of this.thresholds()) {
      if (this.credited.has(k) || this.r < r) continue;
      this.credited.add(k);
      this.pendingPicks++;
    }
    if (this.pendingPicks) this.emitPowers();
  }

  /** A little spray of crumbs from Pepper's mouth, in screen pixels. */
  private crumbBurst(x: number, y: number, r: number) {
    const colors = [PAL.bread, PAL.cream, PAL.mustard, PAL.white];
    const n = 5 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const a = this.heading + Math.PI + (Math.random() - 0.5) * 2.6;
      const dist = r * (0.6 + Math.random() * 0.9), size = (r * (0.12 + Math.random() * 0.1)) / 16;
      const dot = this.add.image(x, y, 'dot').setTint(hexNum(colors[i % colors.length])).setScale(size).setDepth(12);
      this.tweens.add({
        targets: dot, x: x + Math.cos(a) * dist, y: y + Math.sin(a) * dist, scale: size * 0.3, alpha: 0,
        duration: 260 + Math.random() * 160, ease: 'Quad.easeOut', onComplete: () => dot.destroy(),
      });
    }
  }

  /** A comic-book starburst for a big bite, in screen pixels. */
  private chompPop(x: number, y: number, r: number) {
    if (this.time.now - this.lastPop < 450) return;
    this.lastPop = this.time.now;
    const side = Math.random() < 0.5 ? -1 : 1, a = this.heading + side * 1.2;
    const px = x + Math.cos(a) * r * 1.4, py = y + Math.sin(a) * r * 1.4;
    const word = Math.floor(Math.random() * CHOMP_WORDS.length);
    const scale = (r * 3.4) / 260;
    const pop = this.add.image(px, py, chompKey(word)).setScale(0).setDepth(30).setRotation(side * 0.2);
    this.tweens.add({ targets: pop, scale, duration: 160, ease: 'Back.easeOut' });
    this.tweens.add({ targets: pop, alpha: 0, scale: scale * 1.15, delay: 420, duration: 220, onComplete: () => pop.destroy() });
  }

  private exitThroughDoor() {
    this.finished = true;
    const door = this.level.door!;
    this.vx = this.vy = 0;
    this.heading = 0;
    this.world.flapOpen();
    this.tweens.add({
      targets: this, x: door.x + this.r * 3, y: door.y, duration: 700, ease: 'Quad.easeIn',
      onComplete: () => this.goOutside(),
    });
  }

  /** Out the dog door and into the neighborhood, which was right there all along. */
  private goOutside() {
    this.outside = true;
    this.seen.add('hood');
    this.heading = 0;
    this.finished = false;
    // The flap swings shut behind her: back in, she could grow too big to get out again.
    this.world.setArrow('door', false);
    this.emitGoal();
    this.game.events.emit(EV.toast, `Pepper's out! The whole neighborhood is a buffet. Watch out for the dog catcher once you hit ${formatSize(CATCHER_R)}.`);
  }

  private endRun(outcome: RunStats['outcome']) {
    this.finished = true;
    const stats: RunStats = {
      outcome, seconds: (this.time.now - this.startTime) / 1000, eaten: this.eatenCount, houses: this.housesEaten, hoods: this.hoodsEaten, towns: this.townsEaten, cities: this.citiesEaten, islands: this.islesEaten,
      r: this.r, stacks: { ...this.stacks },
    };
    if (outcome === 'won') {
      // Pepper's head is in space. She keeps growing until she eats the whole world, then goes into orbit.
      this.game.events.emit(EV.toast, 'Pepper reached space! And she\'s still hungry...');
      this.challenges.hide();
      this.world.setArrow('threat', false);
      this.world.startEnding();
      this.endStats = stats;
    } else {
      this.time.delayedCall(1100, () => this.game.events.emit(EV.done, stats));
    }
  }

  // ---------- the dog catcher ----------

  /** He shows up at the street corner nearest a good distance away. */
  private spawnCatcher() {
    const spots = this.level.catcherSpawns ?? [[this.level.bounds.x, this.level.bounds.y]];
    const far = (p: Pt) => Math.abs(Math.hypot(p[0] - this.x, p[1] - this.y) - 3200);
    const [x, y] = [...spots].sort((a, b) => far(a) - far(b))[0];
    this.catcher = {
      x, y, vx: 0, vy: 0, heading: Math.atan2(this.y - y, this.x - x), gait: 0, lunge: 0, cool: 2, swing: 0,
      detour: 0, detourAng: 0, checkT: 0, lastX: x, lastY: y, cowering: false, cower: 0, t: 0, net: catcherNet(this.r), eatenT: -1, stun: 0,
    };
    this.world.catcher.show(true);
    this.emitGoal();
    this.game.events.emit(EV.toast, `Uh oh! The dog catcher spotted Pepper. Keep eating, and don't let him catch you until you're ${formatSize(this.catcherEatR())}.`);
  }

  private stepCatcher(dt: number) {
    if (!this.outside || this.catcherEaten) return;
    if (!this.catcher) { if (this.r >= CATCHER_R) this.spawnCatcher(); return; }
    const c = this.catcher;
    // Once Pepper is far too big to net, he gives up and goes home.
    if (this.r >= TOWN_R && c.eatenT < 0) {
      this.catcher = null; this.catcherEaten = true;
      this.world.catcher.show(false); this.world.setArrow('catcher', false);
      this.game.events.emit(EV.toast, 'The dog catcher gave up! Pepper is far too big for his net now.');
      this.emitGoal();
      return;
    }
    const big = this.r >= CATCHER_EAT_R;
    if (big && !c.cowering) {
      c.cowering = true; c.lunge = 0;
      this.game.events.emit(EV.toast, 'The dog catcher is shaking in his boots! Pepper is big enough to eat him now.');
    }

    const dx = this.x - c.x, dy = this.y - c.y, d = Math.hypot(dx, dy) || 1;
    let ang = Math.atan2(dy, dx);
    if (c.detour > 0) { c.detour -= dt; ang += c.detourAng; }

    // His net grows to fit Pepper, so he's a threat right up until she's big enough to eat him.
    c.t += dt;
    c.net = Math.max(c.net, catcherNet(this.r));
    const { reach, hoop } = netReach(c.net);

    // He keeps up with a growing Pepper, and lunges with the net when he's close. Once she can eat him he freezes.
    let speed = c.cowering ? 0 : Math.max(CATCHER_SPEED, 0.8 * speedFor(this.r));
    if (c.stun > 0) { c.stun -= dt; speed = 0; }
    c.cool -= dt;
    if (!c.cowering && c.lunge <= 0 && c.cool <= 0 && d < this.r + reach + hoop + 150) { c.lunge = 0.55; c.cool = 2.6; }
    if (c.lunge > 0) { c.lunge -= dt; speed *= 1.7; }
    const a = 1 - Math.exp(-dt * 8);
    c.vx += (Math.cos(ang) * speed - c.vx) * a;
    c.vy += (Math.sin(ang) * speed - c.vy) * a;
    c.x += c.vx * dt; c.y += c.vy * dt;
    this.pushOut(c, CATCHER_RAD);
    const b = this.level.bounds;
    c.x = Phaser.Math.Clamp(c.x, b.x + CATCHER_RAD, b.x + b.w - CATCHER_RAD);
    c.y = Phaser.Math.Clamp(c.y, b.y + CATCHER_RAD, b.y + b.h - CATCHER_RAD);

    // Stuck behind a fence or a house? Walk sideways for a bit.
    c.checkT += dt;
    if (c.checkT > 0.6) {
      if (Math.hypot(c.x - c.lastX, c.y - c.lastY) < speed * 0.6 * 0.3 && c.detour <= 0) {
        c.detour = 0.9; c.detourAng = (Math.random() < 0.5 ? -1 : 1) * Math.PI / 2;
      }
      c.checkT = 0; c.lastX = c.x; c.lastY = c.y;
    }
    const v = Math.hypot(c.vx, c.vy);
    // Cowering, he keeps his eyes (and his net) on Pepper.
    if (c.cowering) c.heading = Phaser.Math.Angle.RotateTo(c.heading, Math.atan2(dy, dx), dt * 6);
    else if (v > 10) c.heading = Phaser.Math.Angle.RotateTo(c.heading, Math.atan2(c.vy, c.vx), dt * 10);
    c.gait += (v / 45) * dt;

    if (big) {
      if (d < this.r + CATCHER_RAD + 5) this.eatCatcher();
      return;
    }
    // Bumping into him gets her caught, and so does the hoop of his net coming down on her.
    const hx = c.x + Math.cos(c.heading) * reach, hy = c.y + Math.sin(c.heading) * reach;
    const netted = c.lunge > 0 && c.swing > 0.5 && Math.hypot(this.x - hx, this.y - hy) < this.r * 0.6 + hoop;
    if (netted || d < this.r + CATCHER_RAD + 5) this.getCaught();
  }

  private getCaught() {
    const c = this.catcher!;
    c.swing = 1; c.lunge = 0;
    this.vx = this.vy = 0;
    this.game.events.emit(EV.toast, 'Gotcha! The dog catcher netted Pepper.');
    this.endRun('caught');
  }

  /** Pepper gulps the dog catcher down. That's not the end: next she starts on the houses. */
  private eatCatcher() {
    const c = this.catcher!;
    c.eatenT = 0;
    this.catcherEaten = true;
    this.world.setArrow('catcher', false);
    const before = this.r;
    this.grow(grownRadius(this.r, CATCHER_SIZE) ** 2 - this.r * this.r);
    this.game.events.emit(EV.eat, 'the dog catcher');
    const [sx, sy] = this.world.toScreen(c.x, c.y, 100), ppc = this.world.pxPerCm();
    this.crumbBurst(sx, sy, this.r * ppc);
    this.lastPop = 0;
    this.chompPop(sx, sy, this.r * ppc);
    this.game.events.emit(EV.toast, `Pepper ate the dog catcher, net and all! Nothing can stop her now. Houses are on the menu at ${formatSize(this.houseEatR())}.`);
    this.afterGrow(before);
  }

  /** Slides a walker (the dog catcher) out of walls, fences, buildings and furniture. */
  private pushOut(e: { x: number; y: number; vx: number; vy: number }, r: number) {
    for (const b of this.solidsNear(e.x, e.y, r)) {
      if (b !== this.doorFlap && !this.outside && canHop(r, Math.min(b.w, b.h))) continue;
      const nx = Phaser.Math.Clamp(e.x, b.x, b.x + b.w), ny = Phaser.Math.Clamp(e.y, b.y, b.y + b.h);
      const d = Math.hypot(e.x - nx, e.y - ny);
      if (d >= r || d < 0.0001) continue;
      const ox = (e.x - nx) / d, oy = (e.y - ny) / d;
      e.x = nx + ox * r; e.y = ny + oy * r;
      const vn = e.vx * ox + e.vy * oy;
      if (vn < 0) { e.vx -= vn * ox; e.vy -= vn * oy; }
    }
    for (const sg of this.segs) {
      const hit = segHit(e.x, e.y, sg), min = r + sg.t / 2;
      if (hit.d >= min || hit.d < 0.0001) continue;
      const ox = (e.x - hit.x) / hit.d, oy = (e.y - hit.y) / hit.d;
      e.x = hit.x + ox * min; e.y = hit.y + oy * min;
      const vn = e.vx * ox + e.vy * oy;
      if (vn < 0) { e.vx -= vn * ox; e.vy -= vn * oy; }
    }
  }

  private renderCatcher(dt: number) {
    const c = this.catcher;
    if (!c) { this.world.setArrow('catcher', false); return; }
    const target = c.lunge > 0 || (this.finished && c.eatenT < 0) ? 1 : 0;
    c.swing += (target - c.swing) * (1 - Math.exp(-dt * 14));
    c.cower += ((c.cowering ? 1 : 0) - c.cower) * (1 - Math.exp(-dt * 8));
    const scale = c.eatenT >= 0 ? 1 - Math.min(1, (c.eatenT += dt) / 0.3) : 1;
    this.world.catcher.pose({ x: c.x, y: c.y, heading: c.heading, gait: c.gait, swing: c.swing, scale, net: c.net, cower: c.cower, t: c.t });

    // A red arrow floating above Pepper's head points to him while he's off screen.
    const d = Math.hypot(c.x - this.x, c.y - this.y);
    const show = !this.finished && d > this.viewCm() * 0.45;
    if (!show) { this.world.setArrow('catcher', false); return; }
    const a = Math.atan2(c.y - this.y, c.x - this.x), dist = this.shownR * 2.6;
    this.world.setArrow('catcher', true, this.x + Math.cos(a) * dist, this.y + Math.sin(a) * dist, a, this.shownR * 0.5, this.shownR * 2.2);
  }

  // ---------- the big red Aussie ----------

  /** He comes bounding in from a street corner well off screen, already much bigger than Pepper. */
  private spawnShepherd() {
    const spots = this.level.catcherSpawns ?? [[this.level.bounds.x, this.level.bounds.y]];
    // Off screen, so she has a head start: the corner nearest 1.4 screens away, and never closer than one screen.
    const view = this.viewCm(), dist = (p: Pt) => Math.hypot(p[0] - this.x, p[1] - this.y);
    const score = (p: Pt) => Math.abs(dist(p) - view * 1.4) + (dist(p) < view ? 1e9 - dist(p) : 0);
    const [x, y] = [...spots].sort((a, b) => score(a) - score(b))[0];
    this.shepherd = {
      x, y, vx: 0, vy: 0, r: this.r * SHEP_START, heading: Math.atan2(this.y - y, this.x - x), gait: 0,
      pounce: 0, cool: 2, pant: 0, detour: 0, detourAng: 0, checkT: 0, lastX: x, lastY: y, scared: false, chomp: 0, bark: 2, eatenT: -1, t: 0,
    };
    this.shepSpawnR = this.r;
    this.world.shepherd.root.visible = true;
    this.emitGoal();
    this.game.events.emit(EV.toast, `RUN! A big fat red Aussie wants to eat Pepper! Outrun him and keep eating until she's bigger than him.`);
  }

  private stepShepherd(dt: number) {
    if (!this.outside || !this.catcherEaten || this.shepherdEaten || this.finished) return;
    if (!this.shepherd) {
      // The dog catcher has to be all gone first, then a short breather.
      if (this.catcher) return;
      this.shepWait -= dt;
      if (this.shepWait <= 0) this.spawnShepherd();
      return;
    }
    const h = this.shepherd;
    if (h.eatenT >= 0) return;
    h.t += dt;

    // He keeps getting bigger, and gobbles up anything loose he runs over.
    if (!h.scared) {
      h.r = Math.sqrt(h.r * h.r + SHEP_GROW * dt);
      for (const t of this.grid.near(h.x, h.y, h.r)) {
        if (t.eaten || t.def.size > h.r * EAT_RATIO) continue;
        if ((t.box ? circleBoxDist(h.x, h.y, t.box) : Math.hypot(t.x - h.x, t.y - h.y)) > h.r * 0.9) continue;
        t.eaten = true;
        this.grid.remove(t);
        if (t.box) this.solidGrid.remove(t.box);
        // Only a third as filling for him as for Pepper: he wolfs it down without chewing.
        h.r = Math.sqrt(h.r * h.r + 0.35 * GROW_K * (t.def.size / 2) ** 2);
        h.chomp = 1;
        this.world.eat(t, h.x + Math.cos(h.heading) * h.r * 1.4, h.y + Math.sin(h.heading) * h.r * 1.4, h.r);
      }
    }

    // Outgrown: he tucks his bobtail and runs for it.
    if (!h.scared && this.r >= h.r * SHEP_OUTGROW) {
      h.scared = true; h.pounce = 0; h.pant = 0;
      this.game.events.emit(EV.toast, 'Pepper outgrew the Aussie! Now he\'s the snack. Catch him!');
      this.emitGoal();
    }
    if (!h.scared && (this.shepGoalT -= dt) <= 0) { this.shepGoalT = 0.4; this.emitGoal(); }

    const dx = this.x - h.x, dy = this.y - h.y, d = Math.hypot(dx, dy) || 1;
    let ang = Math.atan2(dy, dx) + (h.scared ? Math.PI : 0);
    if (h.detour > 0) { h.detour -= dt; ang += h.detourAng; }

    // About as quick as Pepper, but not quite (Zoomies and Sugar Rush help her get away). He pounces when
    // he's close, then has to stop and pant for a moment: he is very fat.
    const pace = speedFor(this.r);
    let speed = pace * (h.scared ? SHEP_FLEE_PACE : SHEP_PACE);
    if (h.bark > 0 && !h.scared) {
      // First he plants his feet and barks at her, which gives her a moment to get going.
      h.bark -= dt; speed = 0;
      h.heading = Phaser.Math.Angle.RotateTo(h.heading, Math.atan2(dy, dx), dt * 8);
      if (Math.sin(h.t * 14) > 0.3) h.chomp = 0.8;
    }
    h.cool -= dt;
    if (!h.scared && h.bark <= 0 && h.pounce <= 0 && h.cool <= 0 && d < this.r + h.r * 1.5) {
      h.pounce = SHEP_POUNCE_T; h.cool = SHEP_POUNCE_COOL;
    }
    if (h.pounce > 0) {
      h.pounce -= dt; speed *= SHEP_POUNCE; h.chomp = 1;
      if (h.pounce <= 0) h.pant = SHEP_PANT_T;
    } else if (h.pant > 0) { h.pant -= dt; speed *= 0.35; }
    const a = 1 - Math.exp(-dt * (h.pounce > 0 ? 14 : 6));
    h.vx += (Math.cos(ang) * speed - h.vx) * a;
    h.vy += (Math.sin(ang) * speed - h.vy) * a;
    h.x += h.vx * dt; h.y += h.vy * dt;
    // He's fat but squishy: he squeezes down streets and through gaps about half his width.
    const rad = h.r * 0.5;
    this.pushOut(h, rad);
    const b = this.level.bounds;
    h.x = Phaser.Math.Clamp(h.x, b.x + rad, b.x + b.w - rad);
    h.y = Phaser.Math.Clamp(h.y, b.y + rad, b.y + b.h - rad);

    h.checkT += dt;
    if (h.checkT > 0.6) {
      if (Math.hypot(h.x - h.lastX, h.y - h.lastY) < speed * 0.6 * 0.3 && h.detour <= 0 && h.pant <= 0) {
        h.detour = 0.9; h.detourAng = (Math.random() < 0.5 ? -1 : 1) * Math.PI / 2;
      }
      h.checkT = 0; h.lastX = h.x; h.lastY = h.y;
    }
    const v = Math.hypot(h.vx, h.vy);
    if (v > 10) h.heading = Phaser.Math.Angle.RotateTo(h.heading, Math.atan2(h.vy, h.vx), dt * 9);
    h.gait += (v / h.r) * dt * 1.4;

    if (h.scared) {
      if (d < this.r + h.r * 0.8) this.eatShepherd();
    } else if (d < this.r * 0.7 + h.r * 0.65) {
      this.getGobbled();
    }
  }

  /** The Aussie catches Pepper and gulps her down. */
  private getGobbled() {
    const h = this.shepherd!;
    h.chomp = 1; h.pounce = 0;
    this.vx = this.vy = 0;
    this.gulpedT = 0;
    this.world.setArrow('shepherd', false);
    this.game.events.emit(EV.toast, 'CHOMP! The big red Aussie gobbled Pepper up.');
    this.endRun('eaten');
  }

  /** Pepper gulps the Aussie down, bobtail and all. */
  private eatShepherd() {
    const h = this.shepherd!;
    h.eatenT = 0;
    this.shepherdEaten = true;
    this.world.setArrow('shepherd', false);
    const before = this.r;
    // A dog-sized dog is a big meal: worth a good share of his body.
    this.grow(GROW_K * h.r * h.r * 1.5);
    this.game.events.emit(EV.eat, 'the big red Aussie');
    const [sx, sy] = this.world.toScreen(h.x, h.y, h.r), ppc = this.world.pxPerCm();
    this.crumbBurst(sx, sy, this.r * ppc);
    this.lastPop = 0;
    this.chompPop(sx, sy, this.r * ppc);
    this.game.events.emit(EV.toast, `Pepper ate the big red Aussie! Top dog. Houses are on the menu at ${formatSize(this.houseEatR())}.`);
    this.afterGrow(before);
  }

  private renderShepherd(dt: number) {
    const h = this.shepherd;
    if (!h) { this.world.setArrow('shepherd', false); return; }
    h.chomp *= Math.exp(-dt * (h.pounce > 0 || this.gulpedT >= 0 ? 1 : 6));
    const v = Math.hypot(h.vx, h.vy), moving = Math.min(1, v / Math.max(1, speedFor(this.r) * SHEP_PACE));
    // Scared, his bobtail goes still and tucked; chasing, it wiggles his whole rump.
    const wag = h.scared ? -0.6 : Math.sin(h.t * 11) * 0.5;
    // Barking, his jaws snap open and shut instead of easing.
    if (h.bark > 0) h.chomp = Math.sin(h.t * 14) > 0.3 ? 0.8 : 0;
    const pant = h.pant > 0 ? 0.35 + Math.sin(h.t * 30) * 0.25 : 0;
    this.world.shepherd.pose({
      x: h.x, y: h.y, heading: h.heading, r: h.r, fat: 1, moving, gait: h.gait, wag,
      chomp: Math.max(h.chomp, pant), lunge: h.pounce > 0 ? h.r * 0.15 : 0,
    });
    const scale = h.eatenT >= 0 ? Math.max(0.001, 1 - Math.min(1, (h.eatenT += dt) / 0.3)) : 1;
    this.world.shepherd.root.scale.setScalar(scale);

    // A red arrow over Pepper's head points to him while he's off screen.
    const d = Math.hypot(h.x - this.x, h.y - this.y);
    const show = !this.finished && h.eatenT < 0 && d > this.viewCm() * 0.45;
    if (!show) { this.world.setArrow('shepherd', false); return; }
    const a = Math.atan2(h.y - this.y, h.x - this.x), dist = this.shownR * 2.6;
    this.world.setArrow('shepherd', true, this.x + Math.cos(a) * dist, this.y + Math.sin(a) * dist, a, this.shownR * 0.5, this.shownR * 2.2);
  }

  // ---------- the threats after the Aussie ----------

  /** What the threats see of the game. */
  private challengeHost(): ChallengeHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const g = this;
    return {
      get x() { return g.x; },
      get y() { return g.y; },
      get vx() { return g.vx; },
      get vy() { return g.vy; },
      get r() { return g.r; },
      pace: () => speedFor(g.r),
      view: () => g.viewCm(),
      bounds: () => g.level.bounds,
      ready: () => g.outside && g.shepherdEaten && !g.shepherd,
      push: (dx, dy) => {
        const b = g.level.bounds;
        g.x = Phaser.Math.Clamp(g.x + dx, b.x + g.r, b.x + b.w - g.r);
        g.y = Phaser.Math.Clamp(g.y + dy, b.y + g.r, b.y + b.h - g.r);
      },
      toast: (msg) => g.game.events.emit(EV.toast, msg),
      goalChanged: () => g.emitGoal(),
      lose: (outcome, msg, into) => {
        if (g.finished) return;
        g.vx = g.vy = 0;
        if (into) { g.lostInto = into; g.lostT = 0; }
        g.world.setArrow('threat', false);
        g.game.events.emit(EV.toast, msg);
        g.endRun(outcome);
      },
      feed: (name, size, x, y) => g.feedOn(name, size, x, y),
      slurp: (x, y, rad, max) => {
        for (const t of g.grid.near(x, y, rad)) {
          if (t.eaten || t.def.size > max) continue;
          if ((t.box ? circleBoxDist(x, y, t.box) : Math.hypot(t.x - x, t.y - y)) > rad) continue;
          t.eaten = true;
          g.grid.remove(t);
          if (t.box) g.solidGrid.remove(t.box);
          g.world.eat(t, x, y, rad * 0.3);
        }
      },
      arrow: (show, x = 0, y = 0) => {
        if (!show) { g.world.setArrow('threat', false); return; }
        const a = Math.atan2(y - g.y, x - g.x), dist = g.shownR * 2.6;
        g.world.setArrow('threat', true, g.x + Math.cos(a) * dist, g.y + Math.sin(a) * dist, a, g.shownR * 0.5, g.shownR * 2.2);
      },
    };
  }

  /** Pepper eats something that isn't on the map (a threat, a shooting star): a bite worth `size`, at x,y. */
  private feedOn(name: string, size: number, x: number, y: number) {
    const before = this.r;
    this.grow(grownRadius(this.r, size) ** 2 - this.r * this.r);
    this.game.events.emit(EV.eat, name);
    const [sx, sy] = this.world.toScreen(x, y, this.r * 0.5), ppc = this.world.pxPerCm();
    this.crumbBurst(sx, sy, before * ppc);
    if (size >= before) { this.lastPop = 0; this.chompPop(sx, sy, before * ppc); }
    this.afterGrow(before);
  }

  // ---------- drawing Pepper ----------

  private renderDog(dt: number) {
    const v = Math.hypot(this.vx, this.vy), moving = Math.min(1, v / this.topSpeed());

    // Bite lunge: a quick hop forward and back.
    let lunge = 0;
    if (this.biteT >= 0) {
      this.biteT += dt;
      const t = this.biteT / 0.2;
      if (t >= 1) this.biteT = -1; else lunge = Math.sin(t * Math.PI) * this.shownR * 0.3;
    }

    // Tail: wags with each step, a happy idle wag, and extra wagging after a snack.
    this.happy *= Math.exp(-dt * 1.5);
    const now = this.time.now / 1000, gait = this.walkPhase * 0.6;
    const wag = Math.sin(gait * 2) * 0.45 * moving + Math.sin(now * 7) * (0.3 + this.happy * 0.5) * (1 - moving * 0.6);

    // Gobbled up: she shrinks away into the Aussie's mouth.
    let px = this.x, py = this.y, pr = this.shownR;
    const h = this.shepherd;
    if (this.gulpedT >= 0 && h) {
      this.gulpedT += dt;
      const k = Math.min(1, this.gulpedT / 0.35);
      const mx = h.x + Math.cos(h.heading) * h.r * 1.2, my = h.y + Math.sin(h.heading) * h.r * 1.2;
      px += (mx - px) * k; py += (my - py) * k; pr = Math.max(0.001, pr * (1 - k));
    }
    // Carried off by a threat: she shrinks away into it.
    if (this.lostInto) {
      this.lostT += dt;
      const k = Math.min(1, this.lostT / 0.45);
      px += (this.lostInto[0] - px) * k; py += (this.lostInto[1] - py) * k; pr = Math.max(0.001, pr * (1 - k));
    }
    this.world.posePepper({
      x: px, y: py, heading: this.heading, r: pr, fat: fatFor(this.shownR),
      moving, gait, wag, chomp: this.chomp, lunge,
    });
  }

  /** Once Pepper is big enough, an arrow on the floor points her toward the dog door. */
  private drawDoorArrow() {
    const { door } = this.level;
    if (!door || this.outside || this.r < DOOR_R || this.finished || !this.started) { this.world.setArrow('door', false); return; }
    const a = Math.atan2(door.y - this.y, door.x - this.x), dist = this.shownR * 2.3;
    this.world.setArrow('door', true, this.x + Math.cos(a) * dist, this.y + Math.sin(a) * dist, a, this.shownR * 0.45);
  }
}

/** Area of a simple polygon (shoelace formula). */
function polyArea(poly: Pt[]) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) { const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length]; a += x0 * y1 - x1 * y0; }
  return Math.abs(a) / 2;
}

function circleBoxDist(x: number, y: number, b: Box) {
  const nx = Phaser.Math.Clamp(x, b.x, b.x + b.w), ny = Phaser.Math.Clamp(y, b.y, b.y + b.h);
  return Math.hypot(x - nx, y - ny);
}

/** How far a wall segment's centre line comes to a box (0 if it crosses it). */
function segBoxDist(sg: Seg, b: Box) {
  const [ax, ay] = sg.a, [bx, by] = sg.b;
  const inside = (x: number, y: number) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  if (inside(ax, ay) || inside(bx, by)) return 0;
  const cs: Pt[] = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
  const cross = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i < 4; i++) {
    const c = cs[i], e = cs[(i + 1) % 4];
    if (cross(sg.a, sg.b, c) * cross(sg.a, sg.b, e) < 0 && cross(c, e, sg.a) * cross(c, e, sg.b) < 0) return 0;
  }
  return Math.min(circleBoxDist(ax, ay, b), circleBoxDist(bx, by, b), ...cs.map((c) => segHit(c[0], c[1], sg).d));
}

/** Closest point on a wall segment to x,y, and the distance to it. */
function segHit(x: number, y: number, sg: Seg) {
  const [ax, ay] = sg.a, [bx, by] = sg.b, dx = bx - ax, dy = by - ay;
  const t = Phaser.Math.Clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  const px = ax + dx * t, py = ay + dy * t;
  return { x: px, y: py, d: Math.hypot(x - px, y - py) };
}

/** Is x,y inside the polygon? */
function inPoly(x: number, y: number, poly: Pt[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
