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

// ------------------------------------------------- Jira writes (Phase 3)

export interface IssueType {
  id: string;
  name: string;
  subtask?: boolean;
}

/** Issue types the user can create in a project (createmeta, paginated API). */
export async function getCreatableIssueTypes(projectKey: string): Promise<IssueType[]> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=50`);
  const data = await readJson<{ issueTypes?: IssueType[]; values?: IssueType[] }>(res, `Reading issue types of ${projectKey}`);
  return data.issueTypes ?? data.values ?? [];
}

/** Picks the requested type, else Task, else the first non-subtask, non-incident type. */
export function chooseIssueType(types: IssueType[], requested?: string): IssueType | undefined {
  const usable = types.filter((t) => !t.subtask);
  const byName = (name: string) => usable.find((t) => t.name.toLowerCase() === name.toLowerCase());
  return (
    (requested ? byName(requested) : undefined) ??
    byName('Task') ??
    usable.find((t) => !/incident/i.test(t.name)) ??
    usable[0]
  );
}

export interface BulkCreateResult {
  created: { key: string; index: number }[];
  errors: { index: number; message: string }[];
}

export async function bulkCreateIssues(issueUpdates: { fields: Record<string, unknown> }[]): Promise<BulkCreateResult> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/bulk`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ issueUpdates }),
  });
  // Bulk create returns 201 on full success and 400 with partial results otherwise.
  const body = await res.text();
  const data = (body ? JSON.parse(body) : {}) as {
    issues?: { key: string }[];
    errors?: { failedElementNumber: number; elementErrors?: { errors?: Record<string, string>; errorMessages?: string[] } }[];
    errorMessages?: string[];
  };
  if (!res.ok && !data.issues?.length && !data.errors?.length) {
    throw new ProductError(res.status, `Creating issues failed with HTTP ${res.status}: ${body.slice(0, 300)}`);
  }

  const failed = new Set((data.errors ?? []).map((e) => e.failedElementNumber));
  const createdIndexes = issueUpdates.map((_, i) => i).filter((i) => !failed.has(i));
  return {
    created: (data.issues ?? []).map((issue, n) => ({ key: issue.key, index: createdIndexes[n] ?? n })),
    errors: (data.errors ?? []).map((e) => ({
      index: e.failedElementNumber,
      message: [
        ...(e.elementErrors?.errorMessages ?? []),
        ...Object.entries(e.elementErrors?.errors ?? {}).map(([field, msg]) => `${field}: ${msg}`),
      ].join('; ') || 'unknown error',
    })),
  };
}

/** Links `fromKey` to `toKey` with the "Relates" link type. */
export async function linkRelates(fromKey: string, toKey: string): Promise<void> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: { name: 'Relates' }, inwardIssue: { key: fromKey }, outwardIssue: { key: toKey } }),
  });
  await readJson(res, `Linking ${fromKey} to ${toKey}`);
}

export async function addComment(issueKey: string, adfBody: object): Promise<void> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: adfBody }),
  });
  await readJson(res, `Commenting on ${issueKey}`);
}

// ------------------------------------------ Confluence page updates

export interface PageWithBody {
  id: string;
  title: string;
  status: string;
  version: number;
  storage: string;
  url: string;
}

export async function getPage(pageId: string): Promise<PageWithBody> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`);
  const page = await readJson<{
    id: string;
    title: string;
    status: string;
    version?: { number?: number };
    body?: { storage?: { value?: string } };
    _links?: { base?: string; webui?: string };
  }>(res, `Reading page ${pageId}`);
  return {
    id: page.id,
    title: page.title,
    status: page.status,
    version: page.version?.number ?? 1,
    storage: page.body?.storage?.value ?? '',
    url: `${page._links?.base ?? ''}${page._links?.webui ?? ''}`,
  };
}

/** Appends storage XHTML to the end of a page, bumping its version. */
export async function appendToPage(page: PageWithBody, storageXml: string, message: string): Promise<void> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${page.id}`, {
    method: 'PUT',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: page.id,
      status: page.status || 'current',
      title: page.title,
      body: { representation: 'storage', value: page.storage + storageXml },
      version: { number: page.version + 1, message },
    }),
  });
  await readJson(res, `Updating page ${page.id}`);
}
