import type { ItemSpawn, ItemType } from '@/lib/bottleTypes';

// Items launch from this far below the bottom edge (fraction of screen height).
// Must match LAUNCH_MARGIN in the client engine so airtime comes out as intended.
const LAUNCH_MARGIN = 0.09;
const MAX_ITEMS = 28;

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const randInt = (min: number, max: number) => Math.floor(rand(min, max + 1));

function randomSliceable(): ItemType {
  const roll = Math.random();
  if (roll < 0.34) return 'bottle';
  if (roll < 0.56) return 'mango';
  if (roll < 0.78) return 'pineapple';
  return 'grape';
}

interface Launch {
  atMs: number;
  count: number;
  airtime: number; // seconds
  bomb?: boolean;
}

function planLaunches(isFirstPlay: boolean): Launch[] {
  const pace = isFirstPlay ? 1.15 : 1;
  const launches: Launch[] = [];

  // 0-8s WARMUP: singles, gentle arcs
  for (let t = 700; t < 7800; t += rand(2000, 2500) * pace) {
    launches.push({ atMs: t, count: 1, airtime: 2.5 * pace });
  }

  // 8-18s RAMP UP: singles with some pairs
  const ramp: Launch[] = [];
  for (let t = rand(8500, 9200); t < 17600; t += rand(1550, 2000) * pace) {
    ramp.push({ atMs: t, count: 1, airtime: 2.25 * pace });
  }
  for (const i of pickIndices(ramp.length, 2)) ramp[i].count = 2;

  // 18-30s INTENSE: pairs and triples, fast arcs
  const intense: Launch[] = [];
  for (let t = 18600; t < 28200; t += rand(1300, 1500) * pace) {
    intense.push({ atMs: t, count: 2, airtime: 2 * pace });
  }
  const planned = [...launches, ...ramp, ...intense].reduce((sum, l) => sum + l.count, 0);
  const triples = Math.min(randInt(1, 2), Math.max(0, MAX_ITEMS - planned));
  for (const i of pickIndices(intense.length, triples)) intense[i].count = 3;

  if (!isFirstPlay) {
    // First bomb around second 12, never before second 10
    const first = ramp.find((l) => l.atMs >= 11300);
    if (first) first.bomb = true;

    // 1-2 more, at least two launches apart so two bombs never share the screen
    const a = randInt(0, 2);
    intense[a].bomb = true;
    if (Math.random() < 0.6) intense[randInt(a + 2, intense.length - 1)].bomb = true;
  }

  return [...launches, ...ramp, ...intense];
}

function pickIndices(length: number, count: number): number[] {
  const all = Array.from({ length }, (_, i) => i);
  for (let i = all.length - 1; i > 0; i--) {
    const j = randInt(0, i);
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, count);
}

export function generateSequence(isFirstPlay: boolean): ItemSpawn[] {
  const items: ItemSpawn[] = [];

  for (const launch of planLaunches(isFirstPlay)) {
    const bombSlot = launch.bomb ? randInt(0, launch.count - 1) : -1;
    const laneWidth = 80 / launch.count; // lanes keep simultaneous items apart

    for (let i = 0; i < launch.count; i++) {
      const laneStart = 10 + i * laneWidth;
      const inset = launch.count > 1 ? 5 : 0;
      const startX = rand(laneStart + inset, laneStart + laneWidth - inset);
      const endX = Math.min(88, Math.max(12, startX + rand(-25, 25)));
      const peak = rand(38, 70);

      items.push({
        index: items.length,
        type: i === bombSlot ? 'bomb' : randomSliceable(),
        appear_at_ms: Math.round(launch.atMs + i * 120),
        start_x_percent: Number(startX.toFixed(1)),
        velocity_x: Number(((endX - startX) / 100 / launch.airtime).toFixed(4)),
        velocity_y: Number(((-4 * (peak / 100 + LAUNCH_MARGIN)) / launch.airtime).toFixed(4)),
        peak_height_percent: Number(peak.toFixed(1)),
        rotation_speed: (Math.random() < 0.5 ? -1 : 1) * randInt(90, 360),
      });
    }
  }

  return items;
}
