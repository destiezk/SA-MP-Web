import inspector from 'node:inspector';

interface ProfileNode {
  children?: ProfileNode[];
  selfSize?: number;
}

/**
 * Test/benchmark helper: the average JS heap bytes one call allocates (Node only; the browser has no per-call counter).
 *
 * Measured with V8's sampling heap profiler in-process, counting objects that were already collected (minor and major GC), so the
 * figure is cumulative allocation, independent of when the scavenger runs (a `heapUsed` delta under-counts once a scavenge
 * happens inside the window, and the young generation of a test process is only a few MB). The profiler samples (Poisson, mean
 * 128 B) and V8 scales each sample back to an unbiased estimate, so the number is within a few percent for thousands of
 * iterations: use it for ratio and order-of-magnitude bounds, not for exact byte counts.
 */
export function bytesPerCall(fn: () => void, iterations = 20_000, warmup = 3_000): number {
  for (let i = 0; i < warmup; i++) fn();
  const session = new inspector.Session();
  session.connect();
  try {
    session.post('HeapProfiler.enable');
    session.post('HeapProfiler.startSampling', {
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
      samplingInterval: 128,
    });
    for (let i = 0; i < iterations; i++) fn();
    let total = 0;
    session.post('HeapProfiler.stopSampling', (error, result) => {
      if (error !== null) throw error;
      const visit = (node: ProfileNode): void => {
        total += node.selfSize ?? 0;
        for (const child of node.children ?? []) visit(child);
      };
      visit((result as { profile: { head: ProfileNode } }).profile.head);
    });

    return total / iterations;
  } finally {
    session.disconnect();
  }
}
