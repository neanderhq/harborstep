import { change } from '../lib/services.ts';
import { seedTemplate } from '../lib/workflow.ts';

if (process.argv.length !== 3 || process.argv[2] !== '--initialize') {
  console.error('Usage: node .neander/seed.mjs --initialize');
  process.exitCode = 2;
} else {
  try {
    await change(seedTemplate);
  } catch {
    console.error('Could not seed the migrated Harborstep workspace.');
    process.exitCode = 1;
  }
}
