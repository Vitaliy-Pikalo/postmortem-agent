/**
 * Rovo action handlers for Postmortem Agent.
 *
 * - get-incident-context: gathers a Jira incident's facts, timeline, linked
 *   issues and related Confluence pages as markdown for the agent.
 * - create-postmortem-page: writes a blameless postmortem page to Confluence
 *   from section text the agent drafted, plus facts read directly from Jira.
 */
import {
  buildFollowUpStorage,
  buildIncidentComment,
  buildTicketDescription,
  parseActionItems,
  splitDuplicates,
  type CreatedTicket,
} from './lib/actions';
import { extractLinkedIssues, formatDuration, renderIncidentContext } from './lib/context';
import { buildPostmortemTitle, renderPostmortemStorage, type PostmortemSections } from './lib/postmortem';
import {
  addComment,
  appendToPage,
  bulkCreateIssues,
  chooseIssueType,
  getCreatableIssueTypes,
  getPage,
  linkRelates,
  type PageWithBody,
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
    return `Created the postmortem page "${page.title}" in space ${space.key} (pageId ${page.id}): ${page.url}`;
  } catch (err) {
    console.error(`create-postmortem-page ${key} failed`, err);
    return `Could not create the postmortem page for ${key}: ${describeError(err, key)}`;
  }
}

// ------------------------------------------------------------ Phase 3

interface ActionItemsPayload extends ContextPayload {
  actionItems?: string;
  projectKey?: string;
  issueType?: string;
  pageId?: string | number;
}

/**
 * Rovo action: create-action-items
 *
 * Creates one Jira ticket per action item, links each to the incident
 * ("relates to"), skips items that already exist as linked issues, appends the
 * tickets to the postmortem page (when pageId is given) and comments on the
 * incident. Each follow-up step is best-effort so one failure does not undo
 * tickets that were already created.
 */
export async function createActionItems(payload: ActionItemsPayload): Promise<string> {
  const key = normaliseIssueKey(payload.issueKey ?? payload.context?.jira?.issueKey);
  if (!key) return 'That is not a valid Jira issue key. Ask the user which incident these action items belong to.';

  const items = parseActionItems(payload.actionItems);
  if (items.length === 0) return 'No action items were provided. Pass one action item per line, e.g. "- [SRE] Add a latency alert".';

  try {
    const [incident, baseUrl] = await Promise.all([getIssue(key), getJiraBaseUrl()]);
    const projectKey = String(payload.projectKey ?? '').trim().toUpperCase() || key.split('-')[0];

    // Skip anything already linked to the incident (e.g. the action was re-run).
    const linkedSummaries = extractLinkedIssues(incident).map((l) => l.summary);
    const { toCreate, duplicates } = splitDuplicates(items, linkedSummaries);

    const pageId = String(payload.pageId ?? '').trim();
    let page: PageWithBody | undefined;
    const notes: string[] = [];
    if (pageId) {
      try {
        page = await getPage(pageId);
      } catch (err) {
        notes.push(`Could not read postmortem page ${pageId}, so it was not updated.`);
        console.warn('getPage failed', err);
      }
    }

    let created: CreatedTicket[] = [];
    const failures: string[] = [];
    if (toCreate.length > 0) {
      const type = chooseIssueType(await getCreatableIssueTypes(projectKey), payload.issueType);
      if (!type) return `No creatable issue types were found in project ${projectKey}. Ask the user for another projectKey.`;

      const result = await bulkCreateIssues(
        toCreate.map((item) => ({
          fields: {
            project: { key: projectKey },
            issuetype: { id: type.id },
            summary: item.summary,
            description: buildTicketDescription(item, key, page?.url),
            labels: ['postmortem-action'],
          },
        })),
      );
      created = result.created.map((c) => ({ key: c.key, summary: toCreate[c.index]?.summary ?? '' }));
      for (const e of result.errors) failures.push(`"${toCreate[e.index]?.summary}": ${e.message}`);
      console.log(`create-action-items ${key}: created ${created.length} ${type.name}(s) in ${projectKey}, ${failures.length} failed`);

      for (const ticket of created) {
        try {
          await linkRelates(ticket.key, key);
        } catch (err) {
          notes.push(`Could not link ${ticket.key} to ${key}.`);
          console.warn('link failed', err);
        }
      }
    }

    if (created.length > 0 && page) {
      try {
        await appendToPage(page, buildFollowUpStorage(created, baseUrl), 'Postmortem Agent: added Jira follow-ups');
      } catch (err) {
        notes.push(`Could not add the tickets to the postmortem page.`);
        console.warn('appendToPage failed', err);
      }
    }

    if (created.length > 0) {
      try {
        await addComment(key, buildIncidentComment(created, page?.url));
      } catch (err) {
        notes.push(`Could not comment on ${key}.`);
        console.warn('addComment failed', err);
      }
    }

    const lines: string[] = [];
    if (created.length > 0) {
      lines.push(`Created ${created.length} follow-up ticket(s) linked to ${key}:`);
      for (const t of created) lines.push(`- ${baseUrl ? `${baseUrl}/browse/${t.key}` : t.key} – ${t.summary}`);
    } else {
      lines.push('No new tickets were created.');
    }
    if (duplicates.length > 0) lines.push(`Skipped ${duplicates.length} item(s) already linked to ${key}: ${duplicates.map((d) => d.summary).join('; ')}`);
    if (failures.length > 0) lines.push(`Failed: ${failures.join(' | ')}`);
    if (page && created.length > 0 && !notes.some((n) => n.includes('postmortem page'))) lines.push(`Added the tickets to the postmortem page: ${page.url}`);
    lines.push(...notes);
    return lines.join('\n');
  } catch (err) {
    console.error(`create-action-items ${key} failed`, err);
    return `Could not create action items for ${key}: ${describeError(err, key)}`;
  }
}
