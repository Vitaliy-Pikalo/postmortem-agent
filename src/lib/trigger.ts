/**
 * Pure logic for the "incident resolved" Jira trigger.
 *
 * When an incident is resolved, the app comments on it suggesting the team ask
 * Postmortem Agent for a draft. It deliberately does NOT create the page by
 * itself: a human reviews the draft before anything is written to Confluence.
 */

export interface IssueUpdatedEvent {
  issue?: {
    key?: string;
    fields?: {
      issuetype?: { name?: string };
      status?: { name?: string; statusCategory?: { key?: string } };
      resolution?: { name?: string } | null;
      summary?: string;
    };
  };
  changelog?: { items?: { field?: string; fieldId?: string; fromString?: string | null; toString?: string | null }[] };
}

/** True for "Incident", "[System] Incident", "Major incident", etc. */
export function isIncidentType(name: string | undefined): boolean {
  return /incident/i.test(name ?? '') && !/post-incident/i.test(name ?? '');
}

/**
 * True when this update is the moment the incident became resolved:
 * the resolution field was set, or the status moved into the Done category.
 */
export function justResolved(event: IssueUpdatedEvent): boolean {
  const items = event.changelog?.items ?? [];
  const resolutionSet = items.some(
    (i) => (i.field === 'resolution' || i.fieldId === 'resolution') && !i.fromString && !!i.toString,
  );
  const statusChanged = items.some((i) => i.field === 'status' || i.fieldId === 'status');
  const nowDone = event.issue?.fields?.status?.statusCategory?.key === 'done';
  return resolutionSet || (statusChanged && nowDone);
}

export function shouldNudge(event: IssueUpdatedEvent): boolean {
  return Boolean(event.issue?.key) && isIncidentType(event.issue?.fields?.issuetype?.name) && justResolved(event);
}

/** ADF comment telling the team how to get a postmortem draft. */
export function buildNudgeComment(issueKey: string) {
  const text = (t: string, marks?: { type: string }[]) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
  const strong = [{ type: 'strong' }];
  const code = [{ type: 'code' }];
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [
          text('Postmortem Agent: ', strong),
          text(`${issueKey} is resolved. Ready for a blameless postmortem?`),
        ],
      },
      {
        type: 'paragraph',
        content: [
          text('Open Rovo chat, pick '),
          text('Postmortem Agent', strong),
          text(' and ask: '),
          text(`Draft a blameless postmortem page for ${issueKey}`, code),
        ],
      },
      {
        type: 'paragraph',
        content: [
          text('It gathers the timeline, linked issues and related pages, drafts the page for your review, then creates follow-up tickets for the action items.'),
        ],
      },
    ],
  };
}

export const NUDGE_PROPERTY_KEY = 'postmortem-agent-nudge';
