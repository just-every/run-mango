/** Reads at most `limit` bytes; undefined when the body is longer. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** The one `file` part of a multipart body, or a refusal. The client's declared type and name are ignored. */
export async function uploadedFile(request: Request, body: Uint8Array<ArrayBuffer>) {
  let form: FormData;
  try { form = await new Request(request.url, { method: 'POST', headers: { 'Content-Type': request.headers.get('Content-Type') ?? '' }, body }).formData(); }
  catch { return { error: 'multipart_file_required' as const }; }
  const entries = [...form.entries()];
  const file = form.get('file');
  if (entries.length !== 1 || typeof file === 'string' || !file) return { error: 'multipart_file_required' as const };
  return { file };
}
