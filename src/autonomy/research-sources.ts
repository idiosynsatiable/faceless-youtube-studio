import { canonicalSource, researchPublisher, type SearchHit } from '@/lib/firecrawl-research';

const MAX_PAGES = 8;
const MAX_PAGE_CHARS = 10_000;
type Article = SearchHit & { text: string };

function article(source: SearchHit): Article | undefined {
  const location = canonicalSource(source.url);
  const text = source.text?.trim().slice(0, MAX_PAGE_CHARS);
  if (!location || !researchPublisher(location.publisher) || !text || text.length < 150) return;
  return { ...location, title: source.title, description: source.description, date: source.date, text };
}

function passageWindows(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const windows = new Set<string>();
  for (let i = 0; i <= words.length - 7; i++) windows.add(words.slice(i, i + 7).join(' '));
  return windows;
}

function sharesCopy(a: Set<string>, b: Set<string>): boolean {
  const [shorter, longer] = a.size <= b.size ? [a, b] : [b, a];
  if (shorter.size < 20) return false;
  let shared = 0;
  for (const phrase of shorter) if (longer.has(phrase)) shared++;
  return shared >= shorter.size * .8;
}

/** Reuse earlier findings and reserve room for distinct publishers before taking extra pages. */
export function mergeResearchSources(previous: SearchHit[], incoming: SearchHit[]): Article[] {
  const byUrl = new Map<string, Article>();
  for (const source of [...previous, ...incoming]) {
    const page = article(source);
    if (page) byUrl.set(page.url, page);
  }
  const unique: { page: Article; body: string; phrases: Set<string> }[] = [];
  for (const page of byUrl.values()) {
    const body = page.text.toLowerCase().replace(/\s+/g, ' ');
    const phrases = passageWindows(body);
    if (!unique.some((item) => item.body === body || sharesCopy(item.phrases, phrases))) {
      unique.push({ page, body, phrases });
    }
  }

  const onePerPublisher = new Map<string, Article>();
  const extra: Article[] = [];
  for (const { page } of unique) {
    if (onePerPublisher.has(page.publisher)) extra.push(page);
    else onePerPublisher.set(page.publisher, page);
  }
  return [...onePerPublisher.values(), ...extra].slice(0, MAX_PAGES);
}
