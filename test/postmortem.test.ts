import { describe, expect, it } from 'vitest';
import {
  blocksToStorage,
  buildPostmortemTitle,
  escapeXml,
  inlineToStorage,
  renderPostmortemStorage,
  SECTION_ORDER,
} from '../src/lib/postmortem';

describe('escaping and inline markup', () => {
  it('escapes XML special characters', () => {
    expect(escapeXml('<a href="x">&</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
  });

  it('applies bold, code and links after escaping', () => {
    expect(inlineToStorage('**p99** hit `4s` <script> see [runbook](https://x.io/a?b=1&c=2)')).toBe(
      '<strong>p99</strong> hit <code>4s</code> &lt;script&gt; see <a href="https://x.io/a?b=1&amp;c=2">runbook</a>',
    );
  });

  it('does not turn non-http links into anchors', () => {
    expect(inlineToStorage('[x](javascript:alert(1))')).toBe('[x](javascript:alert(1))');
  });
});

describe('blocksToStorage', () => {
  it('returns a placeholder for empty input', () => {
    expect(blocksToStorage('   ')).toBe('<p><em>To be completed by the team.</em></p>');
    expect(blocksToStorage(undefined)).toContain('To be completed');
  });

  it('groups bullets, numbered items, headings and paragraphs', () => {
    const text = 'Intro line\ncontinues here\n\n- one\n* two\n\n1. first\n2) second\n### Detail\nAfter';
    expect(blocksToStorage(text)).toBe(
      '<p>Intro line<br />continues here</p>' +
        '<ul><li>one</li><li>two</li></ul>' +
        '<ol><li>first</li><li>second</li></ol>' +
        '<h3>Detail</h3>' +
        '<p>After</p>',
    );
  });

  it('normalises Windows line endings', () => {
    expect(blocksToStorage('- a\r\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
  });
});

describe('buildPostmortemTitle', () => {
  it('formats and collapses whitespace', () => {
    expect(buildPostmortemTitle('OPS-42', '  API   latency spike ')).toBe('Postmortem: OPS-42 – API latency spike');
  });

  it('caps very long titles', () => {
    const title = buildPostmortemTitle('OPS-1', 'x'.repeat(500));
    expect(title.length).toBe(200);
    expect(title.endsWith('…')).toBe(true);
  });
});

describe('renderPostmortemStorage', () => {
  const facts = {
    key: 'OPS-42',
    summary: 'API latency <spike>',
    url: 'https://site.atlassian.net/browse/OPS-42',
    priority: 'Highest',
    status: 'Done',
    created: '2026-12-01T10:00:00.000+0000',
    resolved: '2026-12-01T12:15:00.000+0000',
    timeToResolve: '2h 15m',
  };

  it('includes banner, facts table and every section in template order', () => {
    const xml = renderPostmortemStorage(facts, { summary: 'Short summary', actionItems: '- Add index' }, new Date('2026-12-10T00:00:00Z'));
    expect(xml).toContain('ac:name="info"');
    expect(xml).toContain('on 2026-12-10');
    expect(xml).toContain('<a href="https://site.atlassian.net/browse/OPS-42">OPS-42</a> – API latency &lt;spike&gt;');
    expect(xml).toContain('<td><p>2h 15m</p></td>');

    const positions = SECTION_ORDER.map(({ heading }) => xml.indexOf(`<h2>${heading}</h2>`));
    expect(positions.every((p) => p > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);

    expect(xml).toContain('<h2>Summary</h2><p>Short summary</p>');
    expect(xml).toContain('<h2>Action Items</h2><ul><li>Add index</li></ul>');
    expect(xml).toContain('<h2>Impact</h2><p><em>To be completed by the team.</em></p>');
  });

  it('falls back to plain key when no URL is known', () => {
    const xml = renderPostmortemStorage({ key: 'OPS-1', summary: 's' }, {}, new Date('2026-12-10T00:00:00Z'));
    expect(xml).toContain('from OPS-1 on');
    expect(xml).toContain('<td><p>Unknown</p></td>');
  });
});

describe('list sections and UTC formatting', () => {
  it('renders each line as a bullet and strips existing markers', async () => {
    const { linesToList } = await import('../src/lib/postmortem');
    expect(linesToList('2025-12-12 21:07 UTC – Created\n\n- 21:08 UTC – Assigned\n2. Fixed')).toBe(
      '<ul><li>2025-12-12 21:07 UTC – Created</li><li>21:08 UTC – Assigned</li><li>Fixed</li></ul>',
    );
    expect(linesToList('')).toContain('To be completed');
  });

  it('formats Jira timestamps as UTC', async () => {
    const { formatUtc } = await import('../src/lib/postmortem');
    expect(formatUtc('2025-12-12T16:07:59.777-0500')).toBe('2025-12-12 21:07 UTC');
    expect(formatUtc('2026-12-01T10:00:00.000+0000')).toBe('2026-12-01 10:00 UTC');
    expect(formatUtc(null)).toBeUndefined();
    expect(formatUtc('not a date')).toBe('not a date');
  });

  it('uses bullets for the timeline even without "- " prefixes', () => {
    const xml = renderPostmortemStorage(
      { key: 'OPS-1', summary: 's', created: '2025-12-12T16:07:59.777-0500' },
      { timeline: '21:07 UTC – Created\n21:19 UTC – Resolved' },
      new Date('2026-12-10T00:00:00Z'),
    );
    expect(xml).toContain('<h2>Timeline</h2><ul><li>21:07 UTC – Created</li><li>21:19 UTC – Resolved</li></ul>');
    expect(xml).toContain('<td><p>2025-12-12 21:07 UTC</p></td>');
  });
});

describe('unwrapSection', () => {
  it('strips whole-section backticks and fences but keeps inline code', async () => {
    const { unwrapSection, linesToList, blocksToStorage } = await import('../src/lib/postmortem');
    expect(unwrapSection('`- a\n- b`')).toBe('- a\n- b');
    expect(unwrapSection('```\n- a\n- b\n```')).toBe('- a\n- b');
    expect(unwrapSection('`A deployment caused it.')).toBe('A deployment caused it.');
    expect(unwrapSection('Use `kubectl` to roll back')).toBe('Use `kubectl` to roll back');
    expect(linesToList('`- The query was not tested\n- Canary helped.`')).toBe(
      '<ul><li>The query was not tested</li><li>Canary helped.</li></ul>',
    );
    expect(blocksToStorage('`A deployment of checkout-api added a slow query.`')).toBe(
      '<p>A deployment of checkout-api added a slow query.</p>',
    );
  });
});
