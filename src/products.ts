/**
 * Thin wrappers around the Jira and Confluence REST APIs.
 *
 * Every call uses .asUser(), so results respect the permissions of the person
 * chatting with the agent. Errors are raised as ProductError with the HTTP
 * status so handlers can turn them into helpful messages.
 */
import api, { route } from '@forge/api';
import {
  buildConfluenceCql,
  extractKeywords,
  toRelatedPages,
  type ConfluenceSearchResult,
  type JiraChangelogEntry,
  type JiraComment,
  type JiraIssue,
  type RelatedPage,
} from './lib/context';

export class ProductError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type Res = { ok: boolean; status: number; text(): Promise<string> };

export async function readJson<T>(res: Res, what: string): Promise<T> {
  const body = await res.text();
  if (!res.ok) {
    throw new ProductError(res.status, `${what} failed with HTTP ${res.status}: ${body.slice(0, 300)}`);
  }
  return (body ? JSON.parse(body) : {}) as T;
}

export const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

/** Normalises and validates an issue key; returns null if invalid. */
export function normaliseIssueKey(raw: unknown): string | null {
  const key = String(raw ?? '').trim().toUpperCase();
  return ISSUE_KEY.test(key) ? key : null;
}

// ---------------------------------------------------------------- Jira

const ISSUE_FIELDS = [
  'summary', 'description', 'status', 'priority', 'issuetype', 'resolution', 'labels',
  'components', 'created', 'updated', 'resolutiondate', 'reporter', 'assignee', 'issuelinks',
].join(',');

export async function getIssue(key: string): Promise<JiraIssue> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=${ISSUE_FIELDS}`);
  return readJson<JiraIssue>(res, `Reading issue ${key}`);
}

export async function getComments(key: string): Promise<JiraComment[]> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/comment?maxResults=100&orderBy=created`);
  const data = await readJson<{ comments?: JiraComment[] }>(res, `Reading comments of ${key}`);
  return data.comments ?? [];
}

export async function getChangelog(key: string): Promise<JiraChangelogEntry[]> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/changelog?maxResults=100`);
  const data = await readJson<{ values?: JiraChangelogEntry[] }>(res, `Reading changelog of ${key}`);
  return data.values ?? [];
}

/** Site base URL (e.g. https://acme.atlassian.net), used to build browse links. */
export async function getJiraBaseUrl(): Promise<string | undefined> {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/serverInfo`);
    const info = await readJson<{ baseUrl?: string }>(res, 'Reading Jira server info');
    return info.baseUrl?.replace(/\/$/, '');
  } catch (err) {
    console.warn('serverInfo failed; links will use plain keys', err);
    return undefined;
  }
}

// ---------------------------------------------------------- Confluence

/**
 * Searches Confluence for pages related to the incident. Failures are not
 * fatal: the postmortem can still be drafted from Jira data, so we return a note.
 */
export async function searchRelatedPages(issue: JiraIssue): Promise<{ pages: RelatedPage[]; note?: string }> {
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

export interface Space {
  id: string;
  key: string;
  name: string;
}

export async function findSpaceByKey(spaceKey: string): Promise<Space | null> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}&limit=1`);
  const data = await readJson<{ results?: Space[] }>(res, `Looking up space ${spaceKey}`);
  return data.results?.[0] ?? null;
}

/** Current global spaces the user can see, for "which space?" prompts. */
export async function listSpaces(limit = 15): Promise<Space[]> {
  const res = await api.asUser().requestConfluence(
    route`/wiki/api/v2/spaces?type=global&status=current&sort=name&limit=${String(limit)}`,
  );
  const data = await readJson<{ results?: Space[] }>(res, 'Listing spaces');
  return data.results ?? [];
}

export async function pageTitleExists(spaceId: string, title: string): Promise<boolean> {
  const res = await api.asUser().requestConfluence(
    route`/wiki/api/v2/pages?space-id=${spaceId}&title=${title}&status=current&limit=1`,
  );
  const data = await readJson<{ results?: unknown[] }>(res, 'Checking for an existing page');
  return (data.results?.length ?? 0) > 0;
}

export interface CreatedPage {
  id: string;
  title: string;
  url: string;
}

export async function createPage(spaceId: string, title: string, storageXml: string): Promise<CreatedPage> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      spaceId,
      status: 'current',
      title,
      body: { representation: 'storage', value: storageXml },
    }),
  });
  const page = await readJson<{ id: string; title: string; _links?: { base?: string; webui?: string } }>(res, 'Creating the postmortem page');
  const url = `${page._links?.base ?? ''}${page._links?.webui ?? ''}`;
  return { id: page.id, title: page.title, url };
}
