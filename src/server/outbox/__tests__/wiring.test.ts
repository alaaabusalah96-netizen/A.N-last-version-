import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { OutboxWorker } from '../worker.js';
import { registerOutboxHandlers } from '../handlers.js';

/**
 * AN-OUTBOX-NO-CONSUMER-1
 *
 * The poller used to run by default while no handler was registered anywhere outside tests: every real event was
 * claimed, found no handler, and was retried until it went dead. The fix is not to invent a consumer; it is to
 * keep the worker off until a real one exists, and to refuse to start it with an empty registry.
 */
const root = process.cwd();
const serverSource = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');

describe('outbox wiring', () => {
  it('is off unless OUTBOX_WORKER_ENABLED is explicitly true', () => {
    expect(serverSource).toMatch(/OUTBOX_WORKER_ENABLED \|\| 'false'/);
    expect(serverSource).not.toMatch(/OUTBOX_WORKER_ENABLED \|\| 'true'/);
  });

  it('registers handlers at startup and refuses to poll with none', () => {
    expect(serverSource).toContain('registerOutboxHandlers(outboxWorker)');
    expect(serverSource).toMatch(/registeredTypes\.length === 0/);
  });

  it('ships no invented consumer', () => {
    const worker = { register: () => {} } as unknown as OutboxWorker;
    expect(registerOutboxHandlers(worker)).toEqual([]);
  });
});
