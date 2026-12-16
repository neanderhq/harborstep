import { migrateDatabase } from './migrate.mjs';
import { change } from '../lib/services.ts';
import { seedTemplate } from '../lib/workflow.ts';

export async function initializeTemplate() {
  await migrateDatabase();
  await change(seedTemplate);
}

if (import.meta.main) {
  if (process.argv.length !== 3 || process.argv[2] !== '--initialize') {
    console.error('Usage: node .neander/seed.mjs --initialize');
    process.exitCode = 2;
  } else {
    try {
      await initializeTemplate();
    } catch {
      console.error('Could not initialize the Harborstep workspace.');
      process.exitCode = 1;
    }
  }
}
