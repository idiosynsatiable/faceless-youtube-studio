import { z } from 'zod';

const endpoint = 'https://api.firecrawl.dev/v2/search';
const result = z.object({
  url: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  snippet: z.string().optional(),
  date: z.string().optional(),
  markdown: z.string().optional(),
  metadata: z.object({ sourceURL: z.string().optional(), title: z.string().optional() }).optional()
});
const response = z.object({
  success: z.literal(true),
  data: z.object({ web: z.array(z.unknown()).optional(), news: z.array(z.unknown()).optional() })
});

export type SearchHit = {
  url: string; publisher: string; title: string; description: string; date?: string; text?: string;
};

// Social signals can suggest what to cover. Direct social posts never count as corroboration.
const socialHosts = ['youtube.com', 'youtu.be', 'tiktok.com', 'x.com', 'twitter.com', 'facebook.com', 'instagram.com', 'reddit.com', 'twitch.tv', 'threads.net'];

export function canonicalSource(value: string): { url: string; publisher: string } | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hostname === 'localhost') return;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || /\.(internal|local|test|example|invalid)$/.test(host)) return;
    const parts = host.split('.');
    const suffix = parts.slice(-2).join('.');
    const domain = /^(co|com|org|net|gov|edu|ac)\.[a-z]{2}$/.test(suffix)
      ? parts.slice(-3).join('.') : suffix;
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_[ce]id$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return { url: url.toString(), publisher: domain };
  } catch { return; }
}

export function researchPublisher(publisher: string): boolean {
  return !socialHosts.includes(publisher);
}

export type SearchWindow = 'all' | 'year' | 'month' | 'week';
const when = {year: 'qdr:y', month: 'qdr:m', week: 'qdr:w'} as const;

export function createFirecrawlResearch(apiKey: string, fetcher: typeof fetch = fetch) {
  return async (query: string, options: { region: string; evidence?: boolean; window?: SearchWindow }): Promise<SearchHit[]> => {
    // Apply only explicitly chosen date filters. Archived evidence stays eligible.
    const period = options.window ?? 'all';
    const count = options.evidence ? 8 : options.window ? 10 : 4;
    const request = await fetcher(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(50_000),
      body: JSON.stringify({
        query,
        sources: ['web', 'news'],
        limit: count,
        country: options.region,
        timeout: 40_000,
        ...(options.evidence
          ? { scrapeOptions: { formats: ['markdown'], onlyMainContent: true, timeout: 25_000 } }
          : period === 'all' ? {} : { tbs: when[period] })
      })
    });
    if (!request.ok) throw new Error(`Firecrawl search returned HTTP ${request.status}`);
    const { data } = response.parse(await request.json());
    const hits = new Map<string, SearchHit>();
    for (const raw of [...(data.news ?? []), ...(data.web ?? [])]) {
      const parsed = result.safeParse(raw);
      if (!parsed.success) continue;
      const item = parsed.data;
      const source = canonicalSource(item.url);
      const scraped = item.metadata?.sourceURL ? canonicalSource(item.metadata.sourceURL) : source;
      const title = (item.title || item.metadata?.title || '').trim().slice(0, 220);
      if (!source || !scraped || !title || source.publisher !== scraped.publisher) continue;
      const text = item.markdown?.trim().slice(0, 10000);
      if (options.evidence && (!researchPublisher(source.publisher) || !text || text.length < 150)) continue;
      const existing = hits.get(source.url);
      if (existing?.text || (existing && !text)) continue;
      hits.set(source.url, {
        ...source, title, text,
        description: (item.description || item.snippet || '').trim().slice(0, 360),
        date: item.date?.slice(0, 65)
      });
    }
    return [...hits.values()].slice(0, options.evidence ? 8 : options.window ? 10 : 6);
  };
}
