import { describe, expect, it, vi } from 'vitest';
import { canonicalSource, createFirecrawlResearch } from '../src/lib/firecrawl-research';
import { corroborate, rankCandidates, type Candidate, type Signal } from '../src/autonomy/editorial';
import { animateEditorialImage } from '../src/lib/runway-video';
import { renderJobInput, renderQueueInput } from '../src/lib/render-input';

const signal: Signal = {
  id: 'S1-1', lane: 'family', url: 'https://museum.org/story', publisher: 'museum.org', title: 'Family program', description: 'Announcement'
};
const candidate: Candidate = {
  topic: 'The new museum telescope', lane: 'family', angle: 'How guests can explore astronomy',
  audience: 'uncertain', signalIds: [signal.id], demandVideoIds: [], relevance: 93, timeliness: 89, score: 88
};

describe('autonomous research and asset boundaries', () => {
  it('calls the documented Firecrawl endpoint, keeps headings, and rejects social and off-publisher evidence', async () => {
    const markdown = 'The museum will open a new public telescope to visitors next Saturday. '.repeat(5);
    const fakeFetch = vi.fn(async () => Response.json({ success: true, data: { news: [
      { url: 'https://museum.org/story?utm_source=social#headline', title: 'Museum story', snippet: 'News snippet' },
      { url: 'https://www.youtube.com/watch?v=123', title: 'Social post', markdown }
    ], web: [
      { url: 'https://museum.org/story', title: 'Museum story', markdown, metadata: { sourceURL: 'https://museum.org/story' } },
      { url: 'https://other.org/story', title: 'Mirrored story', markdown, metadata: { sourceURL: 'https://somewhere.org/redirect' } }
    ] } }));
    const search = createFirecrawlResearch('fixture', fakeFetch);
    expect(await search('museum telescope', { region: 'US', evidence: true })).toEqual([expect.objectContaining({
      url: signal.url, publisher: signal.publisher, title: 'Museum story', text: markdown.trim()
    })]);
    expect(fakeFetch).toHaveBeenCalledWith('https://api.firecrawl.dev/v2/search', expect.objectContaining({
      method: 'POST', redirect: 'error', body: expect.stringContaining('onlyMainContent')
    }));
    expect(canonicalSource('https://writer@museum.org/story')).toBeUndefined();
    expect(canonicalSource('https://127.0.0.1/internal')).toBeUndefined();
    expect(canonicalSource('https://m.example.co.uk/hello/')).toEqual({ url: 'https://m.example.co.uk/hello', publisher: 'example.co.uk' });
  });

  it('rejects missing discovery signals, duplicates, and fabricated evidence citations', async () => {
    const raw = { candidates: [candidate, { ...candidate, lane: 'social', topic: 'Unknown signals' }] };
    expect(rankCandidates(raw, [signal], [], [])).toHaveLength(1);
    expect(rankCandidates(raw, [signal], [], [candidate.topic])).toEqual([]);
    const fact = 'The museum will open a new public telescope to visitors next Saturday.';
    const badModel = async () => ({ claims: [{ claim: fact, sourceId: 'P1', evidence: 'A sentence that the article does not actually say.' }] });
    const pages = [
      { ...signal, text: fact.repeat(10) },
      { ...signal, url: 'https://news.org/report', publisher: 'news.org', text: fact.repeat(10) }
    ];
    expect(await corroborate(badModel, candidate, pages, 2)).toBeUndefined();
    expect(await corroborate(badModel, candidate, [{ ...pages[0] }, { ...pages[1], publisher: 'museum.org' }], 2)).toBeUndefined();
  });

  it('restricts internal autonomous fields to producer jobs', () => {
    const publicJob = { kind: 'render', userId: 'autonomous-studio', projectId: 'project-review', title: 'Review demo', durationMinutes: 2, shortsCount: 1, storyboardScenes: 3, style: 'cinematic-clean' };
    expect(renderJobInput.parse({ ...publicJob, autonomousPlan: {} })).not.toHaveProperty('autonomousPlan');
    expect(renderQueueInput.safeParse({ ...publicJob, autonomousPlan: {} }).success).toBe(false);
  });

  it('polls Runway and downloads via a separate unauthenticated bounded media request', async () => {
    const endpoint = 'https://cdn-fixture.cloudfront.net/output.mp4';
    const movie = Buffer.from('....ftypfixture');
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'fixture-task-0001' }))
      .mockResolvedValueOnce(Response.json({ status: 'RUNNING' }))
      .mockResolvedValueOnce(Response.json({ status: 'SUCCEEDED', output: [endpoint] }))
      .mockResolvedValueOnce(new Response(movie));
    const bytes = await animateEditorialImage('fixture', Buffer.from('image'), 'geology diagram', fetcher, async () => {});
    expect(bytes).toEqual(movie);
    expect(fetcher.mock.calls[0][0]).toBe('https://api.dev.runwayml.com/v1/image_to_video');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ model: 'gen4_turbo', duration: 5, ratio: '1280:720' });
    expect(String(fetcher.mock.calls[3][0])).toBe(endpoint);
    expect(fetcher.mock.calls[3][1].headers).toBeUndefined();

    const unsafe = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'fixture-task-0002' }))
      .mockResolvedValueOnce(Response.json({ status: 'SUCCEEDED', output: ['https://untrusted.example/clip'] }));
    await expect(animateEditorialImage('fixture', Buffer.from('image'), 'geology diagram', unsafe, async () => {})).rejects.toThrow('unrecognized media host');
    expect(unsafe).toHaveBeenCalledTimes(2);
  });
});
