import { describe, expect, it } from 'vitest';
import { buildNudgeComment, isIncidentType, justResolved, shouldNudge, type IssueUpdatedEvent } from '../src/lib/trigger';

const event = (overrides: Partial<IssueUpdatedEvent> & { type?: string; items?: NonNullable<IssueUpdatedEvent['changelog']>['items']; category?: string }): IssueUpdatedEvent => ({
  issue: {
    key: 'ENGS-1',
    fields: {
      issuetype: { name: overrides.type ?? '[System] Incident' },
      status: { name: 'Resolved', statusCategory: { key: overrides.category ?? 'done' } },
    },
  },
  changelog: { items: overrides.items ?? [] },
});

describe('isIncidentType', () => {
  it('matches incident types but not post-incident reviews', () => {
    expect(isIncidentType('[System] Incident')).toBe(true);
    expect(isIncidentType('Major Incident')).toBe(true);
    expect(isIncidentType('[System] Post-incident review')).toBe(false);
    expect(isIncidentType('Task')).toBe(false);
    expect(isIncidentType(undefined)).toBe(false);
  });
});

describe('justResolved', () => {
  it('detects the resolution being set', () => {
    expect(justResolved(event({ items: [{ field: 'resolution', fromString: null, toString: 'Fixed' }], category: 'indeterminate' }))).toBe(true);
  });

  it('detects a status change into Done', () => {
    expect(justResolved(event({ items: [{ field: 'status', fromString: 'Work in progress', toString: 'Resolved' }] }))).toBe(true);
  });

  it('ignores unrelated edits and resolution changes on already-resolved issues', () => {
    expect(justResolved(event({ items: [{ field: 'summary', fromString: 'a', toString: 'b' }] }))).toBe(false);
    expect(justResolved(event({ items: [{ field: 'resolution', fromString: 'Fixed', toString: 'Done' }], category: 'indeterminate' }))).toBe(false);
    expect(justResolved(event({ items: [{ field: 'status', fromString: 'Open', toString: 'In progress' }], category: 'indeterminate' }))).toBe(false);
  });
});

describe('shouldNudge', () => {
  it('requires an incident that was just resolved', () => {
    const resolved = [{ field: 'status', fromString: 'In progress', toString: 'Resolved' }];
    expect(shouldNudge(event({ items: resolved }))).toBe(true);
    expect(shouldNudge(event({ items: resolved, type: 'Task' }))).toBe(false);
    expect(shouldNudge({ changelog: { items: resolved } })).toBe(false);
  });
});

describe('buildNudgeComment', () => {
  it('names the issue and the exact prompt to use', () => {
    const json = JSON.stringify(buildNudgeComment('ENGS-7'));
    expect(json).toContain('ENGS-7 is resolved');
    expect(json).toContain('Draft a blameless postmortem page for ENGS-7');
  });
});
