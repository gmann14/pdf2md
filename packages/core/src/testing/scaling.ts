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

/**
 * time(4n) / time(n) for synchronous work. About 4 for linear work, about 16
 * for quadratic work, about 1 for work that does not depend on n.
 * The 0.25 ms floor stops a near-zero time at n from producing a huge ratio.
 */
export function scalingRatio(work: (n: number) => void, n: number, repeats = 5): number {
  work(n); // warm up
  const small = medianMs(() => work(n), repeats) as number;
  const large = medianMs(() => work(n * 4), repeats) as number;
  return large / Math.max(small, 0.25);
}

/** The same for async work such as convert(). */
export async function scalingRatioAsync(work: (n: number) => Promise<void>, n: number, repeats = 3): Promise<number> {
  await work(n);
  const small = await medianMs(() => work(n), repeats);
  const large = await medianMs(() => work(n * 4), repeats);
  return large / Math.max(small, 0.25);
}

/** Best of three attempts, so one noisy run cannot fail a test. */
export function bestRatio(measure: () => number, limit = 6, attempts = 5): number {
  let best = Infinity;
  for (let i = 0; i < attempts && best >= limit; i++) best = Math.min(best, measure());
  return best;
}
