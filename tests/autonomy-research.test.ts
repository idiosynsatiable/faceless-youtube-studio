import { describe, expect, it, vi } from 'vitest';
import { canonicalSource, createFirecrawlResearch } from '../src/lib/firecrawl-research';
import { EMPTY_EVIDENCE, corroborate, rankCandidates, type Candidate, type Signal } from '../src/autonomy/editorial';
import { animateEditorialImage } from '../src/lib/runway-video';
import { activeResearch, recordResearch, researchQuery, researchTargets, saveResearchTopic } from '../src/autonomy/research-backlog';
import { mergeResearchSources } from '../src/autonomy/research-sources';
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
    const article = 'The museum will open a new public telescope to visitors next Saturday. A local nonprofit funded the installation after a community fundraising drive. Evening tours led by museum staff will include a lesson about the phases of the Moon and practical guidance for novice telescope users.';
    const pages = [
      { ...signal, text: article },
      { ...signal, url: 'https://news.org/report', publisher: 'news.org', text: 'The city newspaper reports the following announcement. ' + article }
    ];
    expect(mergeResearchSources([], pages)).toHaveLength(1);
    expect(await corroborate(badModel, candidate, pages, 2)).toMatchObject({
      progress: { publishers: 1, citedPublishers: 0, supportedClaims: 0 }
    });
    expect((await corroborate(badModel, candidate, [
      pages[0], { ...pages[1], text: 'A group of educators announced an illustrated exhibit showing changes in the way a sphere looks under a moving light. The workshop runs alongside a public observation program, with different presenters and a separate registration process.' }
    ], 2))).toEqual({ progress: { publishers: 2, citedPublishers: 0, supportedClaims: 0 }, verified: undefined });
  });

  it('backs off thin findings, preserves provider retries, and reserves a fresh research slot', () => {
    const now = new Date('2026-12-10T06:00:00Z');
    const initial = recordResearch(candidate, undefined, 'insufficient_publications', EMPTY_EVIDENCE, [], now, 60);
    const later = new Date(now.getTime() + 60 * 60_000);
    const fresh = { ...candidate, topic: 'Planning the first lunar telescope' };
    expect(initial.attempts).toBe(1);
    expect(researchTargets([candidate, fresh], [initial], now.getTime())).toEqual([fresh]);
    expect(researchTargets([fresh], [initial], later.getTime())).toEqual([candidate, fresh]);
    expect(researchQuery(candidate, initial)).toContain('official announcement');
    const outage = recordResearch(candidate, initial, 'provider_unavailable', EMPTY_EVIDENCE, [], later, 60);
    expect(outage.attempts).toBe(1);
    const second = recordResearch(candidate, outage, 'insufficient_claim_support', EMPTY_EVIDENCE, [], later, 60);
    expect(second.nextCheckAt).toBe('2026-12-10T13:00:00.000Z');
    expect(researchQuery(candidate, second)).toContain('primary documents');
    const final = recordResearch(candidate, second, 'editorial_review', EMPTY_EVIDENCE, [], later, 60);
    expect(final.nextCheckAt).toBeNull();
    expect(researchTargets([candidate], [final], later.getTime())).toEqual([]);
    expect(saveResearchTopic([initial], final)).toEqual([final]);
    expect(activeResearch([final], later.getTime(), [candidate.topic])).toEqual([]);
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
