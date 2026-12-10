import { describe, expect, it } from 'vitest';
import {
  buildFollowUpStorage,
  buildIncidentComment,
  buildTicketDescription,
  normaliseSummary,
  parseActionItems,
  splitDuplicates,
} from '../src/lib/actions';

describe('parseActionItems', () => {
  it('extracts owner, text and due date from bullet lines', () => {
    const items = parseActionItems(
      '- [Network Engineering] Review VPN reset procedure (due 2026-12-20)\n' +
        '2. [IT Support]: Document the workaround\n' +
        '\n' +
        'Add a sync health alert (by: Q1)',
    );
    expect(items).toEqual([
      { owner: 'Network Engineering', text: 'Review VPN reset procedure', due: '2026-12-20', summary: '[Network Engineering] Review VPN reset procedure' },
      { owner: 'IT Support', text: 'Document the workaround', due: undefined, summary: '[IT Support] Document the workaround' },
      { owner: undefined, text: 'Add a sync health alert', due: 'Q1', summary: 'Add a sync health alert' },
    ]);
  });

  it('caps the number of items and the summary length', () => {
    const many = Array.from({ length: 15 }, (_, i) => `- item ${i}`).join('\n');
    expect(parseActionItems(many)).toHaveLength(10);
    const [long] = parseActionItems(`- [Ops] ${'x'.repeat(400)}`);
    expect(long.summary.length).toBe(255);
    expect(long.summary.endsWith('…')).toBe(true);
  });

  it('returns nothing for empty input', () => {
    expect(parseActionItems(undefined)).toEqual([]);
    expect(parseActionItems('  \n - \n')).toEqual([]);
  });
});

describe('duplicates', () => {
  it('normalises owner prefix, case and punctuation', () => {
    expect(normaliseSummary('[Ops] Add DB index!')).toBe('add db index');
  });

  it('skips items already linked and repeated items', () => {
    const items = parseActionItems('- [Ops] Add DB index\n- [SRE] add db index\n- [SRE] Add alert');
    const { toCreate, duplicates } = splitDuplicates(items, ['Add alert']);
    expect(toCreate.map((i) => i.summary)).toEqual(['[Ops] Add DB index']);
    expect(duplicates.map((i) => i.summary)).toEqual(['[SRE] add db index', '[SRE] Add alert']);
  });
});

describe('ADF and storage builders', () => {
  const [item] = parseActionItems('- [SRE] Add alert (due Friday)');

  it('builds a ticket description with owner, due date and page link', () => {
    const adf = buildTicketDescription(item, 'OPS-42', 'https://x/wiki/p/1');
    const json = JSON.stringify(adf);
    expect(adf.type).toBe('doc');
    expect(json).toContain('OPS-42');
    expect(json).toContain('"text":"SRE"');
    expect(json).toContain('"text":"Friday"');
    expect(json).toContain('"href":"https://x/wiki/p/1"');
  });

  it('omits optional parts when missing', () => {
    const json = JSON.stringify(buildTicketDescription({ text: 'a', summary: 'a' }, 'OPS-1'));
    expect(json).not.toContain('Owner (role)');
    expect(json).not.toContain('Postmortem: ');
  });

  it('builds the incident comment with a bullet per ticket', () => {
    const adf = buildIncidentComment([{ key: 'OPS-50', summary: '[SRE] Add alert' }], 'https://x/p');
    const list = adf.content.find((n) => (n as { type: string }).type === 'bulletList') as { content: unknown[] };
    expect(list.content).toHaveLength(1);
    expect(JSON.stringify(adf)).toContain('OPS-50');
  });

  it('builds escaped follow-up storage with browse links', () => {
    expect(buildFollowUpStorage([{ key: 'OPS-50', summary: 'Fix <a> & b' }], 'https://s.atlassian.net')).toBe(
      '<h3>Jira follow-ups</h3><ul><li><a href="https://s.atlassian.net/browse/OPS-50">OPS-50</a> – Fix &lt;a&gt; &amp; b</li></ul>',
    );
  });
});
