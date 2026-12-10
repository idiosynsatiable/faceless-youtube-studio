import { normalizeTopic } from '@/lib/autonomy-policy';
import type { SearchHit } from '@/lib/firecrawl-research';
import type { Candidate, EvidenceProgress } from './editorial';

const HOURS = 3_600_000;
const MAX_AGE = 21 * 24 * HOURS;
const MAX_TOPICS = 16;
const MAX_ATTEMPTS = 3;

export type ResearchTopic = {
  candidate: Candidate;
  firstSeenAt: string;
  lastCheckedAt: string;
  nextCheckAt: string | null;
  attempts: number;
  issue: 'insufficient_publications' | 'insufficient_claim_support' | 'editorial_review' | 'provider_unavailable';
  progress: EvidenceProgress;
  pages: SearchHit[];
};

export function researchKey(candidate: Candidate): string {
  return normalizeTopic(candidate.topic);
}

export function activeResearch(topics: ResearchTopic[], now: number, completed: string[]): ResearchTopic[] {
  const seen = new Set(completed.map(normalizeTopic));
  return topics.filter((topic) => now - Date.parse(topic.firstSeenAt) < MAX_AGE && !seen.has(researchKey(topic.candidate)));
}

export function saveResearchTopic(topics: ResearchTopic[], topic: ResearchTopic): ResearchTopic[] {
  return [topic, ...topics.filter((other) => researchKey(other.candidate) !== researchKey(topic.candidate))].slice(0, MAX_TOPICS);
}

/** Reserve one slot for a due topic and one for a fresh topic when both are available. */
export function researchTargets(ranked: Candidate[], queue: ResearchTopic[], now: number): Candidate[] {
  const waiting = new Set(queue.map((topic) => researchKey(topic.candidate)));
  const due = queue
    .filter((topic) => topic.nextCheckAt && Date.parse(topic.nextCheckAt) <= now)
    .sort((a, b) => Date.parse(a.nextCheckAt!) - Date.parse(b.nextCheckAt!));
  const fresh = ranked.filter((candidate) => !waiting.has(researchKey(candidate)));
  return [due[0]?.candidate, fresh[0], due[1]?.candidate, fresh[1]]
    .filter((candidate): candidate is Candidate => Boolean(candidate)).slice(0, 2);
}

export function recordResearch(
  candidate: Candidate, prior: ResearchTopic | undefined, issue: ResearchTopic['issue'],
  progress: EvidenceProgress, pages: SearchHit[], now: Date, intervalMinutes: number
): ResearchTopic {
  // An outage deserves another try, without spending one of the evidence attempts.
  const attempts = (prior?.attempts ?? 0) + (issue === 'provider_unavailable' ? 0 : 1);
  const gap = Math.max(intervalMinutes * 60_000, attempts >= 2 ? 6 * HOURS : 0);
  return {
    candidate, issue, progress, pages, attempts,
    firstSeenAt: prior?.firstSeenAt ?? now.toISOString(),
    lastCheckedAt: now.toISOString(),
    nextCheckAt: attempts < MAX_ATTEMPTS ? new Date(now.getTime() + gap).toISOString() : null
  };
}

export function researchQuery(candidate: Candidate, previous?: ResearchTopic): string {
  const topic = candidate.topic.replace(/["\\\n]/g, ' ');
  const angle = candidate.angle.replace(/https?:\/\/\S+/g, '').slice(0, 160);
  if (!previous?.attempts) return `"${topic}" ${angle}`;
  if (previous.attempts === 1) {
    return `${topic} official announcement original report independent coverage ${angle}`;
  }
  const covered = [...new Set(previous.pages.map((page) => page.publisher))].slice(0, 3);
  return `${topic} ${angle} primary documents background independent reporting ${covered.map((domain) => `-site:${domain}`).join(' ')}`.trim();
}
