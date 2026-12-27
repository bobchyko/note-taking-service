/**
 * Demo data for trying the service by hand. server.ts calls this at startup, but only when
 * SEED_DEMO_DATA=true.
 */
import type { AppDeps } from '../deps.js';

/** Creates the demo users, teams and notes. Stub: the AUTH module owner implements it. */
export async function seedDemoData(_deps: AppDeps): Promise<void> {
  // Intentionally empty until the seed is written.
}
