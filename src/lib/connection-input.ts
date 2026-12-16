// Reject oversized chunked requests as well as a declared oversize payload.
// Decode just once, without ever echoing an invalid body or parser error.
export async function readConnectionInput(request: Request): Promise<Record<string,unknown> | null> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    || Number(request.headers.get('content-length')) > 2048 || !request.body) return null;
  const reader = request.body.getReader();

  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let total = 0, body = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 2048) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
    const input = JSON.parse(body + decoder.decode());
    return input && typeof input === 'object' && !Array.isArray(input) ? input : null;
  } catch { return null; }
}
