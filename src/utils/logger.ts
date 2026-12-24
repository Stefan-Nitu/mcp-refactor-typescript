/**
 * Logger utility using Pino
 * Configured to write to stderr for MCP protocol compliance
 */

import { setTimeout } from 'node:timers/promises';
import pino from 'pino';

// flush() only waits for the log to be written when there is a minLength
const destination = pino.destination({ dest: 2, sync: false, minLength: 1 });

// Pino calls this on exit, and it retries a write that fails without a limit
destination.flushSync = () => {};

export const logger = pino(
  {
    level: process.env.LOG_LEVEL || 'info',
  },
  destination,
);

/** Waits until the log is written, but not for long: nobody may be reading it */
export async function flushLogs(): Promise<void> {
  await Promise.race([
    new Promise((resolve) => destination.flush(resolve)),
    setTimeout(1000),
  ]);
}
