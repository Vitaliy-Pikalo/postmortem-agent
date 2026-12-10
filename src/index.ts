/**
 * Rovo action handlers for Postmortem Agent.
 *
 * get-incident-context: given a Jira issue key, gathers the issue, its comments,
 * changelog, linked issues and related Confluence pages, and returns a compact
 * markdown report that the Rovo agent reasons over.
 *
 * All product calls use .asUser() so the agent only sees what the person
 * chatting with it is allowed to see (Jira/Confluence permissions apply).
 */
import api, { route } from '@forge/api';
import {
  buildConfluenceCql,
  extractKeywords,
  renderIncidentContext,
  toRelatedPages,
  type ConfluenceSearchResult,
  type JiraChangelogEntry,
  type JiraComment,
  type JiraIssue,
  type RelatedPage,
} from './lib/context';

/** Shape of the payload Forge passes to a Rovo action function. */
interface ActionPayload {
  issueKey?: string;
  context?: { jira?: { issueKey?: string } };
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const ISSUE_FIELDS = [
  'summary', 'description', 'status', 'priority', 'issuetype', 'resolution', 'labels',
  'components', 'created', 'updated', 'resolutiondate', 'reporter', 'assignee', 'issuelinks',
].join(',');

class ProductError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Throws a readable error for non-2xx responses so Rovo can relay it. */
async function readJson<T>(res: { ok: boolean; status: number; text(): Promise<string> }, what: string): Promise<T> {
  const body = await res.text();
  if (!res.ok) {
    throw new ProductError(res.status, `${what} failed with HTTP ${res.status}: ${body.slice(0, 300)}`);
  }
  return JSON.parse(body) as T;
}

async function getIssue(key: string): Promise<JiraIssue> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=${ISSUE_FIELDS}`);
  return readJson<JiraIssue>(res, `Reading issue ${key}`);
}

async function getComments(key: string): Promise<JiraComment[]> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/comment?maxResults=100&orderBy=created`);
  const data = await readJson<{ comments?: JiraComment[] }>(res, `Reading comments of ${key}`);
  return data.comments ?? [];
}

async function getChangelog(key: string): Promise<JiraChangelogEntry[]> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/changelog?maxResults=100`);
  const data = await readJson<{ values?: JiraChangelogEntry[] }>(res, `Reading changelog of ${key}`);
  return data.values ?? [];
}

/**
 * Searches Confluence for pages related to the incident. Failures here are not
 * fatal: the postmortem can still be drafted from Jira data, so we return a note.
 */
async function getRelatedPages(issue: JiraIssue): Promise<{ pages: RelatedPage[]; note?: string }> {
  const cql = buildConfluenceCql(extractKeywords(issue));
  if (!cql) return { pages: [], note: 'No search keywords could be derived from the issue.' };

  try {
    const res = await api.asUser().requestConfluence(route`/wiki/rest/api/search?cql=${cql}&limit=5`);
    const data = await readJson<{ results?: ConfluenceSearchResult[]; _links?: { base?: string } }>(res, 'Confluence search');
    const base = (data._links?.base ?? '').replace(/\/wiki$/, '');
    return { pages: toRelatedPages(data.results ?? [], base) };
  } catch (err) {
    console.warn('Confluence search failed', err);
    const status = err instanceof ProductError ? ` (HTTP ${err.status})` : '';
    return { pages: [], note: `Confluence search unavailable${status}; continue with Jira data only.` };
  }
}

/** Rovo action: get-incident-context */
export async function getIncidentContext(payload: ActionPayload): Promise<string> {
  const key = (payload.issueKey ?? payload.context?.jira?.issueKey ?? '').trim().toUpperCase();
  if (!ISSUE_KEY.test(key)) {
    return `"${key || '(empty)'}" is not a valid Jira issue key. Ask the user for the incident key, e.g. OPS-123.`;
  }

  try {
    const issue = await getIssue(key);
    const [comments, changelog, related] = await Promise.all([
      getComments(key),
      getChangelog(key),
      getRelatedPages(issue),
    ]);

    const report = renderIncidentContext({
      issue,
      comments,
      changelog,
      relatedPages: related.pages,
      confluenceNote: related.note,
    });
    console.log(`get-incident-context ${key}: ${comments.length} comments, ${changelog.length} changelog entries, ${related.pages.length} pages`);
    return report;
  } catch (err) {
    console.error(`get-incident-context ${key} failed`, err);
    if (err instanceof ProductError && (err.status === 404 || err.status === 403)) {
      return `Issue ${key} was not found, or you don't have permission to view it.`;
    }
    return `Could not gather context for ${key}: ${err instanceof Error ? err.message : String(err)}`;
  }
}
