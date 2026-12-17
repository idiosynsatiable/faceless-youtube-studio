import type { Episode, VerifiedResearch } from './editorial';

/** Only evidence actually credited in the cut counts. Publisher domains are a proxy for diversity. */
export function sceneCoverage(scenes: Pick<Episode['scenes'][number], 'claimIds'>[],
  research: VerifiedResearch, minimum: number) {
  const claims = new Map(research.claims.map(c => [c.id, c]));
  const sources = new Map(research.sources.map(s => [s.id, s]));
  if (!Number.isInteger(minimum) || minimum < 2 || !scenes.length ||
      claims.size !== research.claims.length || sources.size !== research.sources.length) return;
  const used = new Set<string>();
  const credited = new Set<string>();
  const rows = [];
  for (const [index, scene] of scenes.entries()) {
    const ids = [...new Set(scene.claimIds)];
    if (!ids.length) return;
    const publications = new Set<string>();
    for (const id of ids) {
      const claim = claims.get(id);
      const source = claim && sources.get(claim.sourceId);
      if (!source?.publisher) return;
      used.add(id);
      credited.add(source.id);
      publications.add(source.publisher);
    }
    rows.push({ scene: index + 1, claimIds: ids, publishers: [...publications] });
  }
  const cited = research.sources.filter(s => credited.has(s.id));
  const publisherCount = new Set(cited.map(s => s.publisher)).size;
  if (used.size < 3 || publisherCount < minimum) return;
  return {
    summary: { claimCount: used.size, publisherCount, rows },
    evidence: { claims: research.claims.filter(c => used.has(c.id)), sources: cited }
  };
}
