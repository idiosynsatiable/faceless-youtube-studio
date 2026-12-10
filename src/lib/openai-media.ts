import { config } from './config';

export type OpenAIFetch = typeof fetch;
const API = 'https://api.openai.com/v1';

function auth(extra: Record<string, string> = {}): Record<string, string> {
  if (!config.ai.enabled) throw new Error('OPENAI_API_KEY is not configured');
  return { Authorization: `Bearer ${config.ai.apiKey}`, ...extra };
}

export async function generateNarration(text: string, fetchImpl: OpenAIFetch = fetch): Promise<Buffer> {
  if (text.length > 4096) throw new Error('narration segment exceeds 4096 characters');
  const res = await fetchImpl(`${API}/audio/speech`, {
    method: 'POST',
    signal: AbortSignal.timeout(110_000),
    headers: auth({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ model: config.ai.ttsModel, voice: config.ai.ttsVoice, input: text, response_format: 'wav' })
  });
  if (!res.ok) throw new Error(`speech generation failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

export async function generateEditorialImage(prompt: string, fetchImpl: OpenAIFetch = fetch): Promise<Buffer> {
  const res = await fetchImpl(`${API}/images/generations`, {
    method: 'POST',
    signal: AbortSignal.timeout(110_000),
    headers: auth({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      model: config.ai.imageModel,
      prompt: `${prompt}. Premium editorial composition, faceless, no watermarks, no embedded text.`,
      size: '1536x1024',
      quality: 'medium',
      output_format: 'png'
    })
  });
  const payload = await res.json().catch(() => null) as { data?: { b64_json?: string }[] } | null;
  const encoded = payload?.data?.[0]?.b64_json;
  if (!res.ok || !encoded) throw new Error(`image generation failed (${res.status})`);
  return Buffer.from(encoded, 'base64');
}
