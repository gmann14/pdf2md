/** CPU time of this process in milliseconds (user + system). A busy machine delays the process but does not add CPU time. */
const cpuMs = (): number => {
  const usage = process.cpuUsage();
  return (usage.user + usage.system) / 1000;
};

/**
 * Fastest CPU time of `run` over `repeats` runs, in milliseconds. CPU time, not wall time, so that other
 * programs on the machine do not change the result; the minimum, because garbage collection only ever adds time.
 * (Wall-clock median moved too much when eight copies of the suite ran at once.) Async work also counts any
 * CPU used by other tasks while it waits, so keep async measurements free of parallel work.
 */
export function medianMs(run: () => void | Promise<void>, repeats = 5): number | Promise<number> {
  const times: number[] = [];
  const finish = () => Math.min(...times);
  const step = (i: number): number | Promise<number> => {
    if (i === repeats) return finish();
    const start = cpuMs();
    const result = run();
    const record = () => {
      times.push(cpuMs() - start);
      return step(i + 1);
    };
    return result instanceof Promise ? result.then(record) : record();
  };
  return step(0);
}

/** One timing must use at least this much CPU, or the ratio of two timings is mostly noise. */
const MIN_TIMED_MS = 1;
const MAX_BATCH = 2 ** 16;

/**
 * time(4n) / time(n) for synchronous work. About 4 for linear work, about 16
 * for quadratic work, about 1 for work that does not depend on n.
 * Work that is too quick to time once is run in a batch (the same number of runs at both sizes), so the
 * ratio stays true at small n. A floor on the time at n would not: it reports quadratic work as linear.
 */
export function scalingRatio(work: (n: number) => void, n: number, repeats = 5): number {
  work(n); // warm up
  const batched = (size: number, batch: number) => () => {
    for (let i = 0; i < batch; i++) work(size);
  };
  // Double the batch until the time at n is long enough to trust. The time that passes this test is the
  // one used, so code that gets faster as it warms up cannot slip back under the limit.
  let batch = 1;
  let small = medianMs(batched(n, batch), repeats) as number;
  while (small < MIN_TIMED_MS && batch < MAX_BATCH) {
    batch *= 2;
    small = medianMs(batched(n, batch), repeats) as number;
  }
  const large = medianMs(batched(n * 4, batch), repeats) as number;
  // The floor only matters for work that is still under a quarter of a millisecond after 65,536 runs.
  return large / Math.max(small, 0.25);
}

/** The same for async work such as convert(). */
export async function scalingRatioAsync(work: (n: number) => Promise<void>, n: number, repeats = 3): Promise<number> {
  await work(n);
  const batched = (size: number, batch: number) => async () => {
    for (let i = 0; i < batch; i++) await work(size);
  };
  let batch = 1;
  let small = await medianMs(batched(n, batch), repeats);
  while (small < MIN_TIMED_MS && batch < MAX_BATCH) {
    batch *= 2;
    small = await medianMs(batched(n, batch), repeats);
  }
  const large = await medianMs(batched(n * 4, batch), repeats);
  return large / Math.max(small, 0.25);
}

/**
 * Builds the input for each size once and hands back the same value afterwards. Use it for the
 * large strings a timing test feeds to the code under test: a string built inside the timed work
 * is timed too, and on some machines the cost of allocating and collecting large strings grows
 * faster than their size, which reads as a slow path that is not there.
 */
export function prebuilt<T>(build: (n: number) => T): (n: number) => T {
  const made = new Map<number, T>();
  return (n) => {
    if (!made.has(n)) made.set(n, build(n));
    return made.get(n) as T;
  };
}

/** Best of up to `attempts` measurements (it stops at the first one under `limit`), so one noisy run cannot fail a test. */
export function bestRatio(measure: () => number, limit = 6, attempts = 5): number {
  let best = Infinity;
  for (let i = 0; i < attempts && best >= limit; i++) best = Math.min(best, measure());
  return best;
}
