import { isIP, SocketAddress } from 'node:net';
import { AppError, email } from './workflow.ts';

const minute = 60_000;

const limits = {
  link: { requester: 8, fallback: 30, total: 120 },
  redeem: { requester: 12, fallback: 60, total: 240 },
};

type AuthAction = keyof typeof limits;

function requester(headers: Headers) {
  // The platform only supplies this binding when its ingress owns the header.
  const header = process.env.TRUSTED_CLIENT_IP_HEADER;
  const address = header && headers.get(header);
  const version = address ? isIP(address) : 0;
  if (version === 4) return address;
  if (version === 6 && address) return new SocketAddress({ address, family: 'ipv6' }).address;
  return null;
}

function reject(): never {
  throw new AppError(429, 'Wait a moment before trying to sign in again.');
}

// Each server instance sheds work before touching the workspace or identity provider.
export function createSignInBudget() {
  const counts = new Map<string, number>();
  let window = -1;

  return function checkSignInBudget(action: AuthAction, headers: Headers, destination?: unknown) {
    const current = Math.floor(Date.now() / minute);
    if (current !== window) {
      counts.clear();
      window = current;
    }
    const source = requester(headers);
    const limit = limits[action];
    const totalKey = action + ':total';
    const sourceKey = action + ':source:' + (source ?? 'fallback');
    const total = counts.get(totalKey) ?? 0;
    const used = counts.get(sourceKey) ?? 0;
    if (total >= limit.total || used >= (source ? limit.requester : limit.fallback)) reject();
    // The total limits also bound the number of source and destination entries.
    counts.set(totalKey, total + 1);
    counts.set(sourceKey, used + 1);

    if (action === 'link') {
      const key = 'destination:' + email(destination);
      const sent = counts.get(key) ?? 0;
      if (sent >= 3) reject();
      counts.set(key, sent + 1);
    }
  };
}
