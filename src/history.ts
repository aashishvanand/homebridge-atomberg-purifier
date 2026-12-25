/** Lifetime-water readings, about one per day, oldest first. Stored in the accessory cache. */
export interface Sample {
  time: number;
  litres: number;
}

const DAY = 24 * 60 * 60 * 1000;
const WINDOW = 7 * DAY;

/** Returns the same array when there is nothing new to store. */
export function record(samples: Sample[], litres: number, time: number): Sample[] {
  const last = samples.at(-1);
  // A lower count means the counter was reset; a time in the future means the clock changed.
  if (!last || litres < last.litres || time < last.time) {
    return [{ time, litres }];
  }
  if (time - last.time < DAY) {
    return samples;
  }
  const next = [...samples, { time, litres }];
  // Keep one sample that is at least 7 days old, so the average always covers a full week.
  while (next.length > 2 && time - next[1]!.time >= WINDOW) {
    next.shift();
  }
  return next;
}

/** Litres per day since the oldest sample, or undefined before a full day has passed. */
export function dailyAverage(samples: Sample[], litres: number, time: number): number | undefined {
  const first = samples[0];
  if (!first || time - first.time < DAY || litres < first.litres) {
    return undefined;
  }
  return (litres - first.litres) / ((time - first.time) / DAY);
}

/** Drops anything unusable from the accessory cache. */
export function restore(value: unknown): Sample[] {
  return Array.isArray(value)
    ? value.filter(s => Number.isFinite(s?.time) && Number.isFinite(s?.litres))
    : [];
}
