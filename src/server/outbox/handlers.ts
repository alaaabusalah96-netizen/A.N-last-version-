import type { OutboxWorker } from './worker.js';

/**
 * Where every outbox consumer registers itself.
 *
 * Nothing is registered today, and that is deliberate: the platform has no consumer for a post-commit event yet
 * (no notification store, no outbound integration). Inventing one just to make the outbox look used would add a
 * new surface with no requirement behind it.
 *
 * That is also why the poller is off by default (OUTBOX_WORKER_ENABLED must be set to true). A poller with no
 * handlers claims real events, finds no handler, marks each one failed and retries until it is dead: it burns
 * events and hides the fact that nothing consumes them. The registry stays wired into server.ts so that when a
 * consumer exists, registering it here and flipping the flag is the whole change.
 *
 * Returns the event types it registered, so startup can refuse to poll with an empty registry.
 */
export function registerOutboxHandlers(_worker: OutboxWorker): string[] {
  const registered: string[] = [];
  // The shape a real consumer takes:
  //   worker.register('sales_invoice.posted', async (event) => { ... });
  //   registered.push('sales_invoice.posted');
  return registered;
}
