import { readFile } from 'node:fs/promises';
import { change, sql } from '../lib/services.ts';
import { seedTemplate } from '../lib/workflow.ts';

export async function initializeTemplate() {
  // Send the migration as one atomic SQL statement through the managed Neon API.
  await sql(await readFile(new URL('../db/001_harborstep.sql', import.meta.url), 'utf8'));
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
