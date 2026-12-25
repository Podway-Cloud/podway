import { monitorEventLoopDelay } from "node:perf_hooks";

/** Watches this process's event loop. The returned check says why it is overloaded (p99 delay of the last
 * finished `windowMs` above `maxMs`), or null. p99 over 30 s = the loop was stuck for seconds, not one GC pause. */
export function eventLoopWatch(maxMs: number, windowMs = 30_000): () => string | null {
  const h = monitorEventLoopDelay({ resolution: 20 });
  h.enable();
  let p99 = 0;
  setInterval(() => {
    p99 = h.percentile(99) / 1e6;
    h.reset();
  }, windowMs).unref();
  return () => (p99 > maxMs ? `the gateway is slow (event loop p99 ${Math.round(p99)} ms)` : null);
}
