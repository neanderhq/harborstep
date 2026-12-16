import { readFile } from 'node:fs/promises';
import { change, sql } from '../lib/services.ts';
import { seedTemplate } from '../lib/workflow.ts';

export async function initializeTemplate() {
  // Run the atomic migration before the first workspace read.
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
