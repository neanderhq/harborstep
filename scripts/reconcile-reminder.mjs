import { change, read } from '../lib/services.ts';
import { AppError, mailCutoff, reconcileReminder } from '../lib/workflow.ts';

const [command, mailId, outcome, evidence, acceptedAt, ...extra] = process.argv.slice(2);
try {
  if (command === 'list' && mailId === undefined) {
    const { state } = await read();
    const cutoff = mailCutoff(new Date());
    const unresolved = state.mail.filter(row =>
      row.kind === 'reminder' && !row.sent && row.reminderAttemptedAt && row.reminderAttemptedAt < cutoff);
    console.log(JSON.stringify(unresolved.map(row => ({
      id: row.id, provider: row.mailProvider ?? 'historical',
      providerReference: row.mailProvider === 'ses' ? row.id : 'harborstep-' + row.id,
      recipient: row.to, firstAttemptAt: row.reminderAttemptedAt,
    })), null, 2));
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
