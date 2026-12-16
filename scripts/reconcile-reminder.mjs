import { change, read } from '../lib/services.ts';
import { AppError, reconcileReminder, unconfirmedReminders } from '../lib/workflow.ts';

const [command, mailId, outcome, evidence, acceptedAt, ...extra] = process.argv.slice(2);
try {
  if (command === 'list' && mailId === undefined) {
    const { state } = await read();
    console.log(JSON.stringify(unconfirmedReminders(state), null, 2));
  } else if (command === 'resolve' && /^[a-f0-9]{64}$/.test(mailId ?? '') && outcome && evidence && !extra.length) {
    await change(state => reconcileReminder(state, mailId, outcome, evidence, acceptedAt));
    console.log('Reminder reconciled.');
  } else {
    console.error('Usage: reconcile-reminder.mjs list | resolve <id> <accepted|not-accepted> <evidence-id> [accepted-at-utc]');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof AppError ? error.message : 'Reconciliation could not finish.');
  process.exitCode = 1;
}
