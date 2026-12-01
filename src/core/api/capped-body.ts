/** Reads the stream up to the limit even when Content-Length is absent. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (!body) return new Uint8Array();
  const reader = body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) { await reader.cancel(); return undefined; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export async function uploadedFile(request: Request, body: Uint8Array<ArrayBuffer>) {
  let form: FormData;
  try { form = await new Request(request.url, { method: 'POST', headers: { 'Content-Type': request.headers.get('Content-Type') ?? '' }, body }).formData(); }
  catch { return { error: 'multipart_file_required' as const }; }
  const file = form.get('file');
  if ([...form.keys()].length !== 1 || typeof file === 'string' || !file) return { error: 'multipart_file_required' as const };
  return { file };
}
