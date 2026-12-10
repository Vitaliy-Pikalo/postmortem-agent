/**
 * Jira trigger: avi:jira:updated:issue
 *
 * When an incident is resolved, comment once suggesting a postmortem. Runs as
 * the app (there is no chatting user), and records an issue property so the
 * nudge is posted at most once per incident, even if it is reopened and
 * resolved again.
 */
import api, { route } from '@forge/api';
import { buildNudgeComment, NUDGE_PROPERTY_KEY, shouldNudge, type IssueUpdatedEvent } from './lib/trigger';

async function alreadyNudged(key: string): Promise<boolean> {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${key}/properties/${NUDGE_PROPERTY_KEY}`);
  return res.status === 200;
}

export async function onIssueUpdated(event: IssueUpdatedEvent): Promise<void> {
  if (!shouldNudge(event)) return;
  const key = event.issue!.key!;

  try {
    if (await alreadyNudged(key)) {
      console.log(`resolve-trigger ${key}: already nudged, skipping`);
      return;
    }

    const comment = await api.asApp().requestJira(route`/rest/api/3/issue/${key}/comment`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: buildNudgeComment(key) }),
    });
    if (!comment.ok) throw new Error(`comment failed with HTTP ${comment.status}: ${(await comment.text()).slice(0, 200)}`);

    const mark = await api.asApp().requestJira(route`/rest/api/3/issue/${key}/properties/${NUDGE_PROPERTY_KEY}`, {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ nudgedAt: new Date().toISOString() }),
    });
    if (!mark.ok) console.warn(`resolve-trigger ${key}: could not set property (HTTP ${mark.status})`);

    console.log(`resolve-trigger ${key}: posted postmortem nudge`);
  } catch (err) {
    console.error(`resolve-trigger ${key} failed`, err);
  }
}
