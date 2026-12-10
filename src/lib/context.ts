/**
 * Pure helpers that turn raw Jira/Confluence REST responses into a compact
 * incident-context report for the Rovo agent. No network calls here, so it
 * is fully unit-testable.
 */
import { adfToText, truncate } from './adf';

// ---------- Minimal shapes of the REST responses we read ----------

export interface JiraUser {
  displayName?: string;
}

export interface JiraIssueLink {
  type?: { name?: string; inward?: string; outward?: string };
  inwardIssue?: LinkedIssueRef;
  outwardIssue?: LinkedIssueRef;
}

export interface LinkedIssueRef {
  key: string;
  fields?: {
    summary?: string;
    status?: { name?: string };
    issuetype?: { name?: string };
  };
}

export interface JiraIssue {
  key: string;
  fields: {
    summary?: string;
    description?: unknown;
    status?: { name?: string };
    priority?: { name?: string };
    issuetype?: { name?: string };
    resolution?: { name?: string } | null;
    labels?: string[];
    components?: { name?: string }[];
    created?: string;
    updated?: string;
    resolutiondate?: string | null;
    reporter?: JiraUser | null;
    assignee?: JiraUser | null;
    issuelinks?: JiraIssueLink[];
  };
}

export interface JiraComment {
  author?: JiraUser;
  created?: string;
  body?: unknown;
}

export interface JiraChangelogEntry {
  author?: JiraUser;
  created?: string;
  items?: { field?: string; fromString?: string | null; toString?: string | null }[];
}

export interface ConfluenceSearchResult {
  title?: string;
  excerpt?: string;
  url?: string;
  content?: { id?: string; title?: string; _links?: { webui?: string } };
  lastModified?: string;
}

// ---------- Derived shapes ----------

export interface TimelineEvent {
  at: string; // ISO timestamp
  who: string;
  what: string;
}

export interface LinkedIssue {
  key: string;
  relation: string;
  summary: string;
  status: string;
  type: string;
}

export interface RelatedPage {
  title: string;
  url: string;
  excerpt: string;
}

/** Changelog fields worth putting on an incident timeline. */
const TIMELINE_FIELDS = new Set([
  'status',
  'priority',
  'assignee',
  'resolution',
  'severity',
  'labels',
  'Link',
]);

const COMMENT_MAX = 600;

function name(user?: JiraUser | null): string {
  return user?.displayName ?? 'Unknown';
}

/**
 * Builds a chronological timeline from issue creation, field changes,
 * comments and resolution.
 */
export function buildTimeline(
  issue: JiraIssue,
  comments: JiraComment[],
  changelog: JiraChangelogEntry[],
): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const f = issue.fields;

  if (f.created) {
    events.push({ at: f.created, who: name(f.reporter), what: `Created ${issue.key}: ${f.summary ?? ''}`.trim() });
  }

  for (const entry of changelog) {
    if (!entry.created) continue;
    for (const item of entry.items ?? []) {
      if (!item.field || !TIMELINE_FIELDS.has(item.field)) continue;
      const from = item.fromString ?? '∅';
      const to = item.toString ?? '∅';
      events.push({ at: entry.created, who: name(entry.author), what: `${item.field}: ${from} → ${to}` });
    }
  }

  for (const c of comments) {
    if (!c.created) continue;
    const text = truncate(adfToText(c.body).replace(/\s+/g, ' '), COMMENT_MAX);
    if (text) events.push({ at: c.created, who: name(c.author), what: `Comment: ${text}` });
  }

  // Changelog already records the status change on resolve; only add an explicit
  // event when the changelog has no resolution entry (e.g. imported issues).
  const hasResolutionChange = events.some((e) => e.what.startsWith('resolution:'));
  if (f.resolutiondate && !hasResolutionChange) {
    events.push({ at: f.resolutiondate, who: name(f.assignee), what: `Resolved (${f.resolution?.name ?? 'Done'})` });
  }

  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Flattens issuelinks into a simple list with the relation phrased from this issue's side. */
export function extractLinkedIssues(issue: JiraIssue): LinkedIssue[] {
  const result: LinkedIssue[] = [];
  for (const link of issue.fields.issuelinks ?? []) {
    const other = link.outwardIssue ?? link.inwardIssue;
    if (!other) continue;
    const relation = link.outwardIssue ? link.type?.outward : link.type?.inward;
    result.push({
      key: other.key,
      relation: relation ?? link.type?.name ?? 'relates to',
      summary: other.fields?.summary ?? '',
      status: other.fields?.status?.name ?? '',
      type: other.fields?.issuetype?.name ?? '',
    });
  }
  return result;
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'into', 'is', 'it',
  'of', 'on', 'or', 'the', 'to', 'was', 'were', 'with', 'after', 'during', 'when', 'not',
  'incident', 'issue', 'bug', 'error', 'problem', 'prod', 'production', 'sev', 'p1', 'p2', 'p3',
]);

/**
 * Picks up to `max` search keywords from the summary + labels + components,
 * dropping stop words and very short tokens. Order is preserved.
 */
export function extractKeywords(issue: JiraIssue, max = 4): string[] {
  const f = issue.fields;
  const raw = [
    f.summary ?? '',
    ...(f.labels ?? []),
    ...(f.components ?? []).map((c) => c.name ?? ''),
  ].join(' ');

  const seen = new Set<string>();
  const words: string[] = [];
  for (const token of raw.toLowerCase().split(/[^a-z0-9-]+/)) {
    const t = token.replace(/^-+|-+$/g, '');
    if (t.length < 3 || STOP_WORDS.has(t) || /^\d+$/.test(t) || seen.has(t)) continue;
    seen.add(t);
    words.push(t);
    if (words.length >= max) break;
  }
  return words;
}

/** Builds a Confluence CQL query that finds pages mentioning any keyword. */
export function buildConfluenceCql(keywords: string[]): string | null {
  if (keywords.length === 0) return null;
  const clauses = keywords.map((k) => `text ~ "${k.replace(/["\\]/g, '')}"`);
  return `type = page AND (${clauses.join(' OR ')}) ORDER BY lastmodified DESC`;
}

/** Normalises Confluence search results into title/url/excerpt triples. */
export function toRelatedPages(results: ConfluenceSearchResult[], baseUrl: string): RelatedPage[] {
  return results
    .map((r) => {
      const webui = r.content?._links?.webui ?? r.url ?? '';
      const url = webui.startsWith('http') ? webui : `${baseUrl.replace(/\/$/, '')}/wiki${webui}`;
      return {
        title: (r.content?.title ?? r.title ?? '').replace(/@@@(end)?hl@@@/g, ''),
        url,
        excerpt: truncate((r.excerpt ?? '').replace(/@@@(end)?hl@@@/g, '').replace(/\s+/g, ' ').trim(), 300),
      };
    })
    .filter((p) => p.title);
}

/** Human-readable duration between two ISO timestamps, e.g. "2h 15m". */
export function formatDuration(startIso?: string, endIso?: string | null): string | null {
  if (!startIso || !endIso) return null;
  const ms = Date.parse(endIso) - Date.parse(startIso);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const mins = Math.round(ms / 60000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return [d ? `${d}d` : '', h ? `${h}h` : '', `${m}m`].filter(Boolean).join(' ');
}

export interface IncidentContextInput {
  issue: JiraIssue;
  comments: JiraComment[];
  changelog: JiraChangelogEntry[];
  relatedPages: RelatedPage[];
  confluenceNote?: string;
}

/**
 * Renders everything as compact markdown. This string is what the Rovo agent
 * receives as the action result, so it favours facts over formatting.
 */
export function renderIncidentContext(input: IncidentContextInput): string {
  const { issue, comments, changelog, relatedPages, confluenceNote } = input;
  const f = issue.fields;
  const timeline = buildTimeline(issue, comments, changelog);
  const links = extractLinkedIssues(issue);
  const duration = formatDuration(f.created, f.resolutiondate);

  const lines: string[] = [];
  lines.push(`# Incident ${issue.key}: ${f.summary ?? ''}`.trim());
  lines.push('');
  lines.push('## Facts');
  lines.push(`- Type: ${f.issuetype?.name ?? 'Unknown'}`);
  lines.push(`- Status: ${f.status?.name ?? 'Unknown'}${f.resolution?.name ? ` (resolution: ${f.resolution.name})` : ''}`);
  lines.push(`- Priority: ${f.priority?.name ?? 'Unknown'}`);
  lines.push(`- Reporter: ${name(f.reporter)} · Assignee: ${f.assignee ? name(f.assignee) : 'Unassigned'}`);
  lines.push(`- Created: ${f.created ?? 'Unknown'}`);
  lines.push(`- Resolved: ${f.resolutiondate ?? 'Not resolved'}`);
  if (duration) lines.push(`- Time to resolve: ${duration}`);
  if (f.labels?.length) lines.push(`- Labels: ${f.labels.join(', ')}`);
  if (f.components?.length) lines.push(`- Components: ${f.components.map((c) => c.name).join(', ')}`);

  const description = adfToText(f.description);
  lines.push('');
  lines.push('## Description');
  lines.push(description ? truncate(description, 2000) : '_No description._');

  lines.push('');
  lines.push(`## Timeline (${timeline.length} events, UTC)`);
  if (timeline.length === 0) lines.push('_No events._');
  for (const e of timeline) lines.push(`- ${e.at} — ${e.who}: ${e.what}`);

  lines.push('');
  lines.push(`## Linked issues (${links.length})`);
  if (links.length === 0) lines.push('_None._');
  for (const l of links) {
    lines.push(`- ${l.relation} ${l.key} [${l.type}${l.status ? `, ${l.status}` : ''}]: ${l.summary}`);
  }

  lines.push('');
  lines.push(`## Related Confluence pages (${relatedPages.length})`);
  if (confluenceNote) lines.push(`_${confluenceNote}_`);
  else if (relatedPages.length === 0) lines.push('_None found._');
  for (const p of relatedPages) {
    lines.push(`- [${p.title}](${p.url})${p.excerpt ? ` — ${p.excerpt}` : ''}`);
  }

  return lines.join('\n');
}
