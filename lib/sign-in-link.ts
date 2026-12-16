export function readSignInLink(value: string, origin: string) {
  let link = URL.parse(value.trim());
  for (let depth = 0; link && depth < 3; depth++) {
    if (link.protocol !== 'https:' && link.origin !== origin) return;
    const continuation = URL.parse(link.searchParams.get('continueUrl') ?? '');
    const target = continuation?.origin === origin ? continuation : link;
    const code = link.searchParams.get('oobCode');
    if (code && target?.origin === origin && code.length <= 2048) {
      const query = new URLSearchParams();
      for (const param of ['invite', 'project', 'task']) {
        const value = target.searchParams.get(param);
        if (value) query.set(param, value);
      }
      return { code, query: query.toString() };
    }
    const nested = link.searchParams.get('link');
    link = nested ? URL.parse(nested) : null;
  }
}
