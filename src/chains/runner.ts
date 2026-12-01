export interface Worker {
  id: string;
  tick(): Promise<{ caughtUp: boolean }>;
  recordError(error: unknown): Promise<void>;
}

/**
 * Runs a worker until stopped. It ticks back-to-back while there is backlog (catching up after downtime, or right
 * after a reorg rollback) and waits `intervalMs` once caught up. Failures back off exponentially up to a minute.
 */
export function runWorker(worker: Worker, { intervalMs, signal, log = console }: {
  intervalMs: number;
  signal: AbortSignal;
  log?: Pick<Console, 'error' | 'info'>;
}): Promise<void> {
  let failures = 0;

  const sleep = (ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });

  return (async () => {
    while (!signal.aborted) {
      try {
        const result = await worker.tick();
        failures = 0;
        await sleep(result.caughtUp ? intervalMs : 0);
      } catch (error) {
        failures++;
        log.error(`[${worker.id}] tick failed (${failures}):`, error instanceof Error ? error.message : error);
        await worker.recordError(error);
        await sleep(Math.min(60_000, intervalMs * 2 ** Math.min(failures, 5)));
      }
    }
  })();
}
