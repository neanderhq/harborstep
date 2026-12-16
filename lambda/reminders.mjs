export async function handler(event, context) {
  const origin = new URL(process.env.HARBORSTEP_ORIGIN);
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' ||
      typeof event?.authorization !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(event.authorization) ||
      !/^[a-f0-9-]{36}$/.test(context?.awsRequestId ?? '')) {
    throw new Error('Invalid managed reminder invocation.');
  }
  const response = await fetch(new URL('/api/workspace/jobs/reminders', origin), {
    method: 'POST', headers: {
      Authorization: 'Bearer ' + event.authorization, 'X-Harborstep-Invocation': context.awsRequestId,
    },
    redirect: 'error', signal: AbortSignal.timeout(45_000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error('Harborstep reminder sweep needs another attempt.');
}
