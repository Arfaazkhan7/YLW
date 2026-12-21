export type ScreenPoint = { x: number; y: number };
export type IntervalScheduler = (callback: () => void, delayMs: number) => unknown;
export type IntervalCanceller = (handle: unknown) => void;
export type LastInputReader = () => Promise<number>;

/** Cancels an interaction if the user moves the physical pointer after approval. */
export function watchPointerInterference(
  readPointer: () => ScreenPoint,
  onInterference: (movement: number) => void,
  options: {
    thresholdPixels?: number;
    intervalMs?: number;
    schedule?: IntervalScheduler;
    cancel?: IntervalCanceller;
  } = {},
): () => void {
  const start = readPointer();
  const threshold = options.thresholdPixels ?? 5;
  const schedule = options.schedule ?? ((callback, delay) => setInterval(callback, delay));
  const cancel = options.cancel ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));
  let stopped = false;
  let handle: unknown;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancel(handle);
  };
  handle = schedule(() => {
    if (stopped) return;
    const current = readPointer();
    const movement = Math.hypot(current.x - start.x, current.y - start.y);
    if (movement < threshold) return;
    stop();
    onInterference(movement);
  }, options.intervalMs ?? 40);
  return stop;
}

/** Detects keyboard and stationary-button input using Windows' last-input tick. */
export async function watchUserInputInterference(
  readLastInputTick: LastInputReader,
  onInterference: () => void,
  options: {
    intervalMs?: number;
    schedule?: IntervalScheduler;
    cancel?: IntervalCanceller;
    onUnavailable?: () => void;
  } = {},
): Promise<() => void> {
  let previous = await readLastInputTick();
  if (!Number.isSafeInteger(previous) || previous < 0) throw new Error('Windows did not return a valid last-input tick.');
  const schedule = options.schedule ?? ((callback, delayMs) => setInterval(callback, delayMs));
  const cancel = options.cancel ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));
  let stopped = false;
  let reading = false;
  let handle: unknown;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancel(handle);
  };
  handle = schedule(() => {
    if (stopped || reading) return;
    reading = true;
    void readLastInputTick().then((tick) => {
      if (stopped) return;
      if (!Number.isSafeInteger(tick) || tick < 0) {
        stop();
        options.onUnavailable?.();
      } else if (tick !== previous) {
        stop();
        onInterference();
      } else previous = tick;
    }).catch(() => {
      if (stopped) return;
      stop();
      options.onUnavailable?.();
    }).finally(() => { reading = false; });
  }, options.intervalMs ?? 200);
  return stop;
}
