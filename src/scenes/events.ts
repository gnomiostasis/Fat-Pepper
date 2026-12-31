import type { Stacks } from '../game/powerups';

/** Events passed between the game and the HUD on `game.events`. */
export const EV = {
  /** HUD → game: the player pressed start. */
  start: 'fp-start',
  /** game → HUD: Pepper ate something; payload is its name. */
  eat: 'fp-eat',
  /** game → HUD: Pepper's radius changed. */
  size: 'fp-size',
  /** game → HUD: show a short message. */
  toast: 'fp-toast',
  /** game → HUD: the run is over; payload is RunStats. */
  done: 'fp-done',
  /** game → HUD: what Pepper is growing toward now; payload is Goal. */
  goal: 'fp-goal',
  /** game → HUD: Pepper started a run or reached a new size threshold; payload is the PowerDef[] to choose from. */
  offer: 'fp-offer',
  /** HUD → game: the player picked a powerup; payload is its PowerId. */
  pick: 'fp-pick',
  /** game → HUD: Pepper's powerups changed; payload is PowerState. */
  powers: 'fp-powers',
  /** game → HUD: show or hide the HUD (hidden while Pepper sleeps in the intro); payload is a boolean. */
  hud: 'fp-hud',
} as const;

/** What the HUD shows about powerups. */
export interface PowerState {
  stacks: Stacks;
  /** Radius of the next pick, or null once they're all taken. */
  next: number | null;
}

export interface RunStats {
  /** How the run ended. */
  outcome: 'caught' | 'eaten' | 'heli' | 'vacuumed' | 'zapped' | 'grabbed' | 'bonked' | 'won';
  seconds: number;
  eaten: number;
  /** Houses Pepper ate. */
  houses: number;
  /** Whole neighborhoods Pepper ate in town. */
  hoods: number;
  /** Whole towns Pepper ate in the countryside. */
  towns: number;
  /** Whole cities Pepper ate on the island. */
  cities: number;
  /** Whole islands (and stretches of mainland) Pepper ate out in the ocean. */
  islands: number;
  r: number;
  stacks: Stacks;
}

/** The HUD's progress bar: from one size to the next milestone. */
export interface Goal {
  from: number;
  to: number;
  /** Shown before the milestone, followed by its size, like "Dog door at 56 cm". */
  label: string;
  /** Shown once Pepper reaches it. */
  reached: string;
}
