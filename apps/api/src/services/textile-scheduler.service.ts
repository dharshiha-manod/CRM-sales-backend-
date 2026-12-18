// FILE: api/src/services/textile-scheduler.service.ts
// Runs the Textile automation for every organization on a timer, so nobody has to open the Automation Center.
// Idempotent (see textile_automation_log), so running on several instances is safe.
// TEXTILE_AUTOMATION=off disables it. TEXTILE_AUTOMATION_MINUTES changes the interval (default 60).
import { logger } from '../lib/logger.js';
import { listScopes, runTextileForScope } from './textile-automation.service.js';

const INTERVAL_MS = Math.max(5, Number(process.env.TEXTILE_AUTOMATION_MINUTES ?? 60)) * 60_000;
let timer: NodeJS.Timeout | null = null;
let running = false;

export async function runTextileScheduler() {
  if (running) return; // never overlap two runs
  running = true;
  try {
    for (const s of await listScopes()) {
      try { logger.info({ ...s, result: await runTextileForScope(s.org, s.it) }, 'Textile automation run'); }
      catch (err) { logger.error({ err, ...s }, 'Textile automation failed for scope'); }
    }
  } finally { running = false; }
}

export function startTextileScheduler() {
  if (timer) return;
  if (process.env.TEXTILE_AUTOMATION === 'off') { logger.info('Textile automation disabled.'); return; }
  logger.info({ everyMinutes: INTERVAL_MS / 60_000 }, 'Starting Textile automation');
  setTimeout(() => void runTextileScheduler(), 60_000).unref();
  timer = setInterval(() => void runTextileScheduler(), INTERVAL_MS);
  timer.unref();
}