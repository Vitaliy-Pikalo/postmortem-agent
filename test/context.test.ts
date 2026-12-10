import { describe, expect, it } from 'vitest';
import { adfToText, truncate } from '../src/lib/adf';
import {
  buildConfluenceCql,
  buildTimeline,
  extractKeywords,
  extractLinkedIssues,
  formatDuration,
  renderIncidentContext,
  toRelatedPages,
  type JiraIssue,
} from '../src/lib/context';

const adf = (text: string) => ({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const issue: JiraIssue = {
  key: 'OPS-42',
  fields: {
    summary: 'API latency spike on checkout service',
    description: adf('p99 latency rose to 4s after deploy.'),
    status: { name: 'Done' },
    priority: { name: 'Highest' },
    issuetype: { name: 'Incident' },
    resolution: { name: 'Fixed' },
    labels: ['checkout', 'latency'],
    components: [{ name: 'payments-api' }],
    created: '2026-12-01T10:00:00.000+0000',
    resolutiondate: '2026-12-01T12:15:00.000+0000',
    reporter: { displayName: 'Ana' },
    assignee: { displayName: 'Ben' },
    issuelinks: [
      {
        type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
        outwardIssue: { key: 'OPS-43', fields: { summary: 'Add DB index', status: { name: 'To Do' }, issuetype: { name: 'Task' } } },
      },
      {
        type: { name: 'Relates', inward: 'relates to', outward: 'relates to' },
        inwardIssue: { key: 'DEV-7', fields: { summary: 'Deploy 1.4.2', status: { name: 'Done' }, issuetype: { name: 'Story' } } },
      },
    ],
  },
};

describe('adfToText', () => {
  it('flattens paragraphs, mentions, lists and hard breaks', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Paged ' }, { type: 'mention', attrs: { text: '@Ben' } }] },
        { type: 'bulletList', content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }, { type: 'hardBreak' }, { type: 'text', text: 'more' }] }] },
        ] },
      ],
    };
    expect(adfToText(doc)).toBe('Paged @Ben\n- one\n\n- two\nmore');
  });

  it('handles null and plain strings', () => {
    expect(adfToText(null)).toBe('');
    expect(adfToText('  plain  ')).toBe('plain');
  });

  it('truncates with an ellipsis', () => {
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('abc', 4)).toBe('abc');
  });
});

describe('buildTimeline', () => {
  it('merges creation, changelog, comments and sorts chronologically', () => {
    const timeline = buildTimeline(
      issue,
      [{ author: { displayName: 'Ben' }, created: '2026-12-01T10:30:00.000+0000', body: adf('Rolled back deploy') }],
      [
        { author: { displayName: 'Ben' }, created: '2026-12-01T10:05:00.000+0000', items: [{ field: 'status', fromString: 'Open', toString: 'In Progress' }, { field: 'description', fromString: 'x', toString: 'y' }] },
        { author: { displayName: 'Ben' }, created: '2026-12-01T12:15:00.000+0000', items: [{ field: 'resolution', fromString: null, toString: 'Fixed' }] },
      ],
    );
    expect(timeline.map((e) => e.what)).toEqual([
      'Created OPS-42: API latency spike on checkout service',
      'status: Open → In Progress',
      'Comment: Rolled back deploy',
      'resolution: ∅ → Fixed',
    ]);
  });

  it('adds a resolved event when the changelog has none', () => {
    const timeline = buildTimeline(issue, [], []);
    expect(timeline.at(-1)?.what).toBe('Resolved (Fixed)');
  });
});

describe('extractLinkedIssues', () => {
  it('phrases relations from this issue side', () => {
    expect(extractLinkedIssues(issue)).toEqual([
      { key: 'OPS-43', relation: 'blocks', summary: 'Add DB index', status: 'To Do', type: 'Task' },
      { key: 'DEV-7', relation: 'relates to', summary: 'Deploy 1.4.2', status: 'Done', type: 'Story' },
    ]);
  });
});

describe('keywords and CQL', () => {
  it('drops stop words and duplicates', () => {
    expect(extractKeywords(issue)).toEqual(['api', 'latency', 'spike', 'checkout']);
  });

  it('builds an OR query and strips quotes', () => {
    expect(buildConfluenceCql(['api', 'la"tency'])).toBe(
      'type = page AND (text ~ "api" OR text ~ "latency") ORDER BY lastmodified DESC',
    );
    expect(buildConfluenceCql([])).toBeNull();
  });
});

describe('toRelatedPages', () => {
  it('builds absolute URLs and strips highlight markers', () => {
    const pages = toRelatedPages(
      [{ content: { title: 'Checkout runbook', _links: { webui: '/spaces/OPS/pages/1' } }, excerpt: 'Scale the @@@hl@@@checkout@@@endhl@@@ pods' }],
      'https://site.atlassian.net/',
    );
    expect(pages).toEqual([{ title: 'Checkout runbook', url: 'https://site.atlassian.net/wiki/spaces/OPS/pages/1', excerpt: 'Scale the checkout pods' }]);
  });
});

describe('formatDuration', () => {
  it('formats days/hours/minutes', () => {
    expect(formatDuration('2026-12-01T10:00:00Z', '2026-12-01T12:15:00Z')).toBe('2h 15m');
    expect(formatDuration('2026-12-01T10:00:00Z', '2026-12-03T10:05:00Z')).toBe('2d 5m');
    expect(formatDuration('2026-12-01T10:00:00Z', null)).toBeNull();
  });
});

describe('renderIncidentContext', () => {
  it('includes every section', () => {
    const md = renderIncidentContext({ issue, comments: [], changelog: [], relatedPages: [] });
    for (const heading of ['# Incident OPS-42', '## Facts', '## Description', '## Timeline', '## Linked issues (2)', '## Related Confluence pages (0)']) {
      expect(md).toContain(heading);
    }
    expect(md).toContain('Time to resolve: 2h 15m');
    expect(md).toContain('p99 latency rose to 4s after deploy.');
  });

  it('shows a note when Confluence search failed', () => {
    const md = renderIncidentContext({ issue, comments: [], changelog: [], relatedPages: [], confluenceNote: 'Confluence search unavailable (403).' });
    expect(md).toContain('_Confluence search unavailable (403)._');
  });
});
