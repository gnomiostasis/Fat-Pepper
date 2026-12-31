// Game feel numbers. World units are centimetres; Pepper's size is her radius.

/** Starting radius of puppy Pepper. */
export const START_R = 6;
/** Pepper can eat anything whose longest side is up to this many times her radius. */
export const EAT_RATIO = 1.25;
/** How much of an item's footprint turns into Pepper (r² += GROW_K · (size/2)²). */
export const GROW_K = 0.2;
/** Radius Pepper needs to jump out of the dog door. */
export const DOOR_R = 28;
/** Radius where Pepper is too big for the house's doorways, so she starts chomping through the inside walls instead. */
export const WALL_R = 20;
/** Indoors, Pepper hops over furniture she can't eat yet once its short side is no wider than she is. */
export const canHop = (r: number, shortSide: number) => shortSide <= r * 2;

export const canEat = (r: number, size: number) => size <= r * EAT_RATIO;

export const grownRadius = (r: number, size: number) => Math.sqrt(r * r + GROW_K * (size / 2) ** 2);

/** Top speed in cm/s; grows with Pepper so she feels about as quick on screen at every size. */
export const speedFor = (r: number) => 95 * Math.pow(r / START_R, 0.85);

/** How many cm of house the camera shows across the screen's short side, so Pepper stays about the same size on screen. */
export const viewFor = (r: number) => 105 * Math.pow(r / START_R, 0.85);

/** Outdoors the camera pulls back this much further, so there's more neighborhood on screen. */
export const OUTDOOR_ZOOM = 1.35;

/** Pepper's size as shown to the player: her width, in cm or m. */
export function formatSize(r: number) {
  const cm = r * 2;
  if (cm < 100) return `${cm.toFixed(cm < 20 ? 1 : 0)} cm`;
  const m = cm / 100;
  if (m >= 1000) { const km = m / 1000; return km >= 1000 ? `${Math.round(km).toLocaleString('en-US')} km` : `${km.toFixed(km < 10 ? 2 : km < 100 ? 1 : 0)} km`; }
  return `${m.toFixed(m < 10 ? 2 : m < 100 ? 1 : 0)} m`;
}

/** Phase 2: Pepper's size when the dog catcher spots her and gives chase. */
export const CATCHER_R = 40;
/** The dog catcher's height, which is how much of a meal he makes. */
export const CATCHER_SIZE = 180;
/** Pepper's size when she can finally eat the dog catcher: 5 m across. Until then his net keeps growing to fit her. */
export const CATCHER_EAT_R = 250;
/** How much bigger than normal the dog catcher's net is for a Pepper this size, so its hoop is always about as wide as she is. */
export const catcherNet = (r: number) => Math.max(1, (r * 0.95) / 20);
/** His walking speed in cm/s; he speeds up to keep pace as Pepper grows. */
export const CATCHER_SPEED = 330;
/** His collision radius in cm. */
export const CATCHER_RAD = 35;

/** A house counts as this much of its longest side when deciding if Pepper can eat it, so smaller houses go first. */
export const HOUSE_BITE = 0.55;
/** Pepper's size when the dog catcher gives up: she's far too big for his net. */
export const TOWN_R = 700;
/**
 * Pepper's size when she's too wide for the town's streets (24 m across, sidewalks included). From then on
 * she steps over anything she can't eat yet, anywhere, so nothing in the world can ever box her in.
 */
export const STREET_R = 1100;
/** Pepper's size when she has outgrown the countryside, and the island is where the food is. */
export const ISLAND_R = 40000;
/** Pepper's size when she has outgrown the island (6.4 km across), and the open ocean is where the food is. */
export const OCEAN_R = 320000;
/** Pepper's size when her head is up above the clouds (20 km across), and the sky starts to darken. */
export const SPACE_R = 1000000;
/** Pepper's size when her head pokes out of the top of the sky (100 km across, the edge of space): the win. */
export const WIN_R = 5000000;

/**
 * How round Pepper is at each stage of the run, as [radius, fat] pairs: a little chubby leaving the house, plump
 * by the time the catcher gives up, properly round reaching the island, nearly a ball out on the ocean, and only a full ball at the edge of space.
 */
const FAT_STEPS: [number, number][] = [[START_R, 0], [DOOR_R, 0.2], [TOWN_R, 0.45], [ISLAND_R, 0.8], [OCEAN_R, 0.9], [WIN_R, 1]];

/** 0 = skinny puppy, 1 = a ball. Eases up through each stage of the run (in log size) so she never maxes out early. */
export function fatFor(r: number) {
  if (r <= START_R) return 0;
  for (let i = 1; i < FAT_STEPS.length; i++) {
    const [r1, f1] = FAT_STEPS[i];
    if (r < r1) {
      const [r0, f0] = FAT_STEPS[i - 1];
      return f0 + (f1 - f0) * (Math.log(r / r0) / Math.log(r1 / r0));
    }
  }
  return 1;
}

// ---- Phase 3½: the big red Aussie ----
/** Seconds after the dog catcher is dealt with before the Aussie shows up. */
export const SHEP_DELAY = 4;
/** He shows up this many times as big as Pepper. */
export const SHEP_START = 1.45;
/** He gets bigger as the chase goes on, adding this much to his radius² every second (cm²/s) on top of what he eats. */
export const SHEP_GROW = 1000;
/** His running pace, as a share of Pepper's top speed without powerups: she can outrun him, just. */
export const SHEP_PACE = 0.72;
/** His pounce: how much faster, for how long, and how long until the next one (seconds). He pants a moment after each. */
export const SHEP_POUNCE = 1.7;
export const SHEP_POUNCE_T = 0.4;
export const SHEP_POUNCE_COOL = 3.2;
export const SHEP_PANT_T = 0.9;
/** Pepper has outgrown him once she's this much bigger than him: he tucks his bobtail and runs, and she can eat him. */
export const SHEP_OUTGROW = 1.05;
/** Running scared, he's this much slower than she is. */
export const SHEP_FLEE_PACE = 0.72;

// ---- Phases 4 to 9: a new threat in every part of the world, right up to space ----
// Each one is sized to Pepper and lasts until she reaches its size, then it's beaten and she can eat it.
// The next one turns up a few seconds after the last is gone. Speeds are shares of Pepper's top speed
// without powerups, so Zoomies and Sugar Rush always help.

/** Seconds between one threat going and the next turning up (the first comes this long after the Aussie). */
export const THREAT_DELAY = 4;
/** Seconds a beaten threat hangs about to be eaten before it limps off. */
export const THREAT_LEAVE = 14;

/** The pound's helicopter, over the town: until Pepper is 90 m across, about when she can eat a neighborhood. */
export const HELI_END_R = 4500;
/**
 * Its top speed, a little faster than Pepper runs, and how quickly it can change speed or direction (shares of her
 * pace per second). It's heavy, so she shakes it by cutting sideways.
 */
export const HELI_SPEED = 1.15;
export const HELI_ACCEL = 1.5;
/** Its spotlight's radius, as a share of Pepper's. */
export const HELI_SPOT = 1.5;
/** Seconds in the spotlight before the net drops. It drains a bit slower than it fills. */
export const HELI_LOCK = 1.1;

/** The giant robot vacuum, over the countryside: until she outgrows the countryside. */
export const VAC_END_R = 40000;
/** Its radius as a share of Pepper's, and its suction range as a share of its own. */
export const VAC_SIZE = 1.5;
export const VAC_RANGE = 3.2;
/** Its pace, and how hard its suction drags Pepper in right up close (it fades out to nothing at the range). */
export const VAC_SPEED = 0.55;
export const VAC_PULL = 0.42;
export const VAC_TURN = 1.8;
/** Every so often its light flashes red for a moment, then it goes turbo. */
export const VAC_TURBO = 1.75;
export const VAC_TURBO_T = 1.2;
export const VAC_WARN_T = 1;

/** The thunderstorm, over the island: until she outgrows the island. */
export const STORM_END_R = 320000;
/**
 * Seconds a warning ring shows before the bolt hits (plus a bit more the slower Pepper is for her size), the ring's
 * size as a share of Pepper's, and seconds between bolts.
 */
export const STORM_WARN = 0.55;
export const STORM_RING = 1.25;
export const STORM_GAP = 2;

/** The kraken, out in the ocean: until Pepper's head is above the clouds. */
export const KRAKEN_END_R = 1000000;
/** Seconds a tentacle's shadow shows before it slams down (plus a bit more as Pepper slows), and seconds between slams. */
export const KRAKEN_WARN = 0.7;
export const KRAKEN_GAP = 2.4;
/** A tentacle's width as a share of Pepper's radius. */
export const KRAKEN_WIDTH = 1;

// The meteor shower, up to the edge of space (the win).
/** Seconds between meteors, and from a meteor's ring showing to it landing (plus a bit more as Pepper slows). */
export const METEOR_GAP = 0.6;
export const METEOR_FALL = 0.8;
/** Share of meteors that are big rocks (deadly); the rest are little shooting stars Pepper can catch. */
export const METEOR_BIG = 0.35;
