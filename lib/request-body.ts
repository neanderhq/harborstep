import { AppError, record } from './workflow.ts';

export async function body(request: Request, max: number) {
  const length = Number(request.headers.get('content-length'));
  if (length > max) throw new AppError(413, 'This submission is too large.');
  const reader = request.body?.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > max) {
          await reader.cancel();
          throw new AppError(413, 'This submission is too large.');
        }
        parts.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  const buffer = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    buffer.set(part, offset);
    offset += part.length;
  }
  return buffer;
}

// A dense 60-task plan can include 1,770 dependency identifiers, plus task fields.
export async function readAction(request: Request, max = 2 * 1024 * 1024) {
  const bytes = await body(request, max);
  try {
    return record(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    throw new AppError(400, 'Enter valid details.');
  }
}
