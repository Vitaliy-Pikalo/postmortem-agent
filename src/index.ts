/**
 * Rovo action handlers for Postmortem Agent.
 *
 * - get-incident-context: gathers a Jira incident's facts, timeline, linked
 *   issues and related Confluence pages as markdown for the agent.
 * - create-postmortem-page: writes a blameless postmortem page to Confluence
 *   from section text the agent drafted, plus facts read directly from Jira.
 */
import { formatDuration, renderIncidentContext } from './lib/context';
import { buildPostmortemTitle, renderPostmortemStorage, type PostmortemSections } from './lib/postmortem';
import {
  createPage,
  findSpaceByKey,
  getChangelog,
  getComments,
  getIssue,
  getJiraBaseUrl,
  listSpaces,
  normaliseIssueKey,
  pageTitleExists,
  ProductError,
  searchRelatedPages,
} from './products';

interface ContextPayload {
  issueKey?: string;
  context?: { jira?: { issueKey?: string } };
}

interface CreatePagePayload extends PostmortemSections, ContextPayload {
  spaceKey?: string;
}

function describeError(err: unknown, key: string): string {
  if (err instanceof ProductError && (err.status === 404 || err.status === 403)) {
    return `Issue ${key} was not found, or you don't have permission to view it.`;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Rovo action: get-incident-context */
export async function getIncidentContext(payload: ContextPayload): Promise<string> {
  const key = normaliseIssueKey(payload.issueKey ?? payload.context?.jira?.issueKey);
  if (!key) {
    return 'That is not a valid Jira issue key. Ask the user for the incident key, e.g. OPS-123.';
  }

  try {
    const issue = await getIssue(key);
    const [comments, changelog, related] = await Promise.all([
      getComments(key),
      getChangelog(key),
      searchRelatedPages(issue),
    ]);
    console.log(`get-incident-context ${key}: ${comments.length} comments, ${changelog.length} changelog entries, ${related.pages.length} pages`);
    return renderIncidentContext({
      issue,
      comments,
      changelog,
      relatedPages: related.pages,
      confluenceNote: related.note,
    });
  } catch (err) {
    console.error(`get-incident-context ${key} failed`, err);
    return `Could not gather context for ${key}: ${describeError(err, key)}`;
  }
}

/** Rovo action: list-confluence-spaces (read-only, so no confirmation card). */
export async function listConfluenceSpaces(): Promise<string> {
  try {
    const spaces = await listSpaces(25);
    if (spaces.length === 0) return 'No Confluence spaces are visible to this user.';
    return `Confluence spaces the user can use:\n${spaces.map((s) => `- ${s.key}: ${s.name}`).join('\n')}`;
  } catch (err) {
    console.error('list-confluence-spaces failed', err);
    return `Could not list Confluence spaces: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Rovo action: create-postmortem-page */
export async function createPostmortemPage(payload: CreatePagePayload): Promise<string> {
  const key = normaliseIssueKey(payload.issueKey ?? payload.context?.jira?.issueKey);
  if (!key) {
    return 'That is not a valid Jira issue key. Ask the user which incident the postmortem is for.';
  }

  const spaceKey = String(payload.spaceKey ?? '').trim();
  try {
    if (!spaceKey) {
      const spaces = await listSpaces();
      const list = spaces.map((s) => `${s.key} (${s.name})`).join(', ');
      return `No Confluence space was given. Ask the user which space to use, then call this action again with spaceKey. Available spaces: ${list || 'none visible to this user'}.`;
    }

    const space = await findSpaceByKey(spaceKey);
    if (!space) {
      return `Confluence space "${spaceKey}" was not found or is not visible to this user. Ask for another space key.`;
    }

    // Facts come straight from Jira so the page metadata is accurate.
    const [issue, baseUrl] = await Promise.all([getIssue(key), getJiraBaseUrl()]);
    const f = issue.fields;
    const facts = {
      key,
      summary: f.summary ?? key,
      url: baseUrl ? `${baseUrl}/browse/${key}` : undefined,
      priority: f.priority?.name,
      status: f.status?.name,
      created: f.created,
      resolved: f.resolutiondate,
      timeToResolve: formatDuration(f.created, f.resolutiondate),
    };

    const now = new Date();
    let title = buildPostmortemTitle(key, facts.summary);
    if (await pageTitleExists(space.id, title)) {
      title = `${title} (${now.toISOString().slice(0, 16).replace('T', ' ')} UTC)`;
    }

    const storage = renderPostmortemStorage(facts, payload, now);
    const page = await createPage(space.id, title, storage);
    console.log(`create-postmortem-page ${key}: created page ${page.id} in ${space.key}`);
    return `Created the postmortem page "${page.title}" in space ${space.key}: ${page.url}`;
  } catch (err) {
    console.error(`create-postmortem-page ${key} failed`, err);
    return `Could not create the postmortem page for ${key}: ${describeError(err, key)}`;
  }
}
