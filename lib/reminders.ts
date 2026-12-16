import { CreateScheduleCommand, SchedulerClient, UpdateScheduleCommand } from '@aws-sdk/client-scheduler';
import { sign } from './identity.ts';
import { change, deliver, origin, read, setting } from './services.ts';
import { AppError, digest, queueReminders, unconfirmedReminders } from './workflow.ts';

export const schedulerAuthorization = () => sign('reminder-schedule', origin());

export async function ensureReminderSchedule() {
  const region = setting('AWS_REGION');
  const group = setting('AWS_SCHEDULER_GROUP');
  const role = setting('AWS_SCHEDULER_EXECUTION_ROLE_ARN');
  const functionArn = setting('HARBORSTEP_REMINDER_FUNCTION_ARN');
  const input = JSON.stringify({ authorization: schedulerAuthorization() });
  const fingerprint = digest(JSON.stringify([group, role, functionArn, origin(), input, 'rate(2 minutes)']));
  const { state } = await read();
  if (state.reminderSchedule?.fingerprint === fingerprint) return;
  const Name = 'harborstep-' + digest(origin()).slice(0, 40);
  const schedule = {
    Name, GroupName: group, ClientToken: fingerprint, State: 'ENABLED' as const,
    ScheduleExpression: 'rate(2 minutes)', FlexibleTimeWindow: { Mode: 'OFF' as const },
    Target: {
      Arn: functionArn, RoleArn: role, Input: input,
      RetryPolicy: { MaximumEventAgeInSeconds: 300, MaximumRetryAttempts: 2 },
    },
  };
  const client = new SchedulerClient({ region, maxAttempts: 1 });
  let ScheduleArn: string | undefined;
  try {
    try {
      ({ ScheduleArn } = await client.send(new CreateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(8000) }));
    } catch (error) {
      if ((error as { name?: string } | null)?.name !== 'ConflictException') throw error;
      ({ ScheduleArn } = await client.send(new UpdateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(8000) }));
    }
  } finally {
    client.destroy();
  }
  if (!ScheduleArn?.endsWith('/' + group + '/' + Name)) throw new AppError(502, 'Could not confirm the reminder schedule.');
  await change(workspace => {
    if (workspace.reminderSchedule?.fingerprint !== fingerprint) {
      workspace.reminderSchedule = { fingerprint, arn: ScheduleArn };
    }
  });
}

export async function runReminders(invocation: string) {
  await change((state, leads) => queueReminders(state, leads, new Date()));
  const result = await deliver(2);
  const requiresReconciliation = await change(state => {
    if (state.reminderSchedule) {
      state.reminderSchedule.lastRun = new Date().toISOString();
      state.reminderSchedule.invocation = invocation;
    }
    return unconfirmedReminders(state).some(row => row.reconcilable);
  });
  return { ...result, ...(requiresReconciliation ? { requiresReconciliation } : {}) };
}
