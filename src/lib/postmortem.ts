/**
 * Renders a blameless postmortem as Confluence "storage format" (XHTML).
 *
 * Rovo writes the prose for each section; this module turns that lightly
 * formatted text (paragraphs, "- " bullets, "1. " numbered lists, **bold**,
 * `code`, [links](url)) into safe storage XHTML, and adds a facts table built
 * from Jira data so metadata is never invented by the model.
 */

export interface PostmortemSections {
  summary?: string;
  impact?: string;
  timeline?: string;
  rootCause?: string;
  whatWentWell?: string;
  whatWentWrong?: string;
  actionItems?: string;
}

export interface IncidentFacts {
  key: string;
  summary: string;
  url?: string;
  priority?: string;
  status?: string;
  created?: string;
  resolved?: string | null;
  timeToResolve?: string | null;
}

/**
 * Template order and headings. Keys match the Rovo action inputs.
 * `list: true` sections always render one bullet per line, because the model
 * does not reliably prefix lines with "- ".
 */
export const SECTION_ORDER: { key: keyof PostmortemSections; heading: string; list?: boolean }[] = [
  { key: 'summary', heading: 'Summary' },
  { key: 'impact', heading: 'Impact' },
  { key: 'timeline', heading: 'Timeline', list: true },
  { key: 'rootCause', heading: 'Root Cause' },
  { key: 'whatWentWell', heading: 'What Went Well', list: true },
  { key: 'whatWentWrong', heading: 'What Went Wrong', list: true },
  { key: 'actionItems', heading: 'Action Items', list: true },
];

/**
 * Models sometimes wrap a whole section in backticks or a ``` fence when they
 * pass it as an action input. Strip that wrapper so it doesn't reach the page.
 */
export function unwrapSection(text: string | undefined): string {
  let t = (text ?? '').replace(/\r\n?/g, '\n').trim();
  const fence = t.match(/^```[a-z]*\n([\s\S]*?)\n?```$/i);
  if (fence) t = fence[1].trim();
  // A single backtick pair around the whole text (not inline code inside it).
  if (t.startsWith('`') && t.endsWith('`') && !t.startsWith('``') && t.length > 1) {
    const inner = t.slice(1, -1);
    if (!inner.includes('`')) t = inner.trim();
  }
  // A lone leading or trailing backtick left over from a broken wrapper.
  if ((t.match(/`/g) ?? []).length === 1) t = t.replace('`', '').trim();
  return t;
}

/** Renders every non-empty line as a bullet (stripping any existing marker). */
export function linesToList(text: string | undefined): string {
  const lines = unwrapSection(text)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim().replace(/^(?:[-*•]|\d+[.)])(?:\s+|$)/, '').trim())
    .filter((l) => /[a-z0-9]/i.test(l));
  if (lines.length === 0) return PLACEHOLDER;
  return `<ul>${lines.map((l) => `<li>${inlineToStorage(l)}</li>`).join('')}</ul>`;
}

/** "2025-12-12T16:07:59.777-0500" -> "2025-12-12 21:07 UTC"; passes through unparseable input. */
export function formatUtc(iso: string | null | undefined): string | undefined {
  if (!iso) return undefined;
  // Jira uses "+0000"-style offsets, which Date.parse accepts only with a colon.
  const ms = Date.parse(iso.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (!Number.isFinite(ms)) return iso;
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

const PLACEHOLDER = '<p><em>To be completed by the team.</em></p>';
const TITLE_MAX = 200;

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Escapes text, then applies **bold**, `code` and [text](https://url) markup. */
export function inlineToStorage(text: string): string {
  return escapeXml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
}

type Block = { kind: 'p' | 'ul' | 'ol' | 'h3'; lines: string[] };

/** Converts lightly formatted multi-line text into storage XHTML blocks. */
export function blocksToStorage(text: string | undefined): string {
  const source = unwrapSection(text);
  if (!source) return PLACEHOLDER;

  const blocks: Block[] = [];
  const push = (kind: Block['kind'], line: string) => {
    const last = blocks.at(-1);
    if (last && last.kind === kind && kind !== 'h3') last.lines.push(line);
    else blocks.push({ kind, lines: [line] });
  };

  let paragraphBreak = true;
  for (const raw of source.split('\n')) {
    const line = raw.trim();
    if (!line) {
      paragraphBreak = true;
      continue;
    }
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    const numbered = line.match(/^\d+[.)]\s+(.*)$/);
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (bullet) push('ul', bullet[1]);
    else if (numbered) push('ol', numbered[1]);
    else if (heading) push('h3', heading[1]);
    else {
      const last = blocks.at(-1);
      if (!paragraphBreak && last?.kind === 'p') last.lines.push(line);
      else blocks.push({ kind: 'p', lines: [line] });
    }
    paragraphBreak = false;
  }

  return blocks
    .map((b) => {
      if (b.kind === 'ul' || b.kind === 'ol') {
        return `<${b.kind}>${b.lines.map((l) => `<li>${inlineToStorage(l)}</li>`).join('')}</${b.kind}>`;
      }
      if (b.kind === 'h3') return `<h3>${inlineToStorage(b.lines[0])}</h3>`;
      return `<p>${b.lines.map(inlineToStorage).join('<br />')}</p>`;
    })
    .join('');
}

/** "Postmortem: OPS-42 – API latency spike", capped for Confluence's title limit. */
export function buildPostmortemTitle(key: string, summary: string): string {
  const title = `Postmortem: ${key} – ${summary.trim()}`.replace(/\s+/g, ' ');
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title;
}

function factRow(label: string, valueXml: string): string {
  return `<tr><th><p>${escapeXml(label)}</p></th><td><p>${valueXml}</p></td></tr>`;
}

/** Full page body in storage format. `generatedAt` is injected for testability. */
export function renderPostmortemStorage(
  facts: IncidentFacts,
  sections: PostmortemSections,
  generatedAt: Date,
): string {
  const incidentLink = facts.url
    ? `<a href="${escapeXml(facts.url)}">${escapeXml(facts.key)}</a>`
    : escapeXml(facts.key);
  const date = generatedAt.toISOString().slice(0, 10);

  const banner =
    '<ac:structured-macro ac:name="info"><ac:rich-text-body>' +
    `<p><strong>Draft</strong> generated by Postmortem Agent from ${incidentLink} on ${date}. ` +
    'Review and edit with the team before sharing.</p>' +
    '<p>This is a <strong>blameless</strong> postmortem: it focuses on systems and processes, not individuals.</p>' +
    '</ac:rich-text-body></ac:structured-macro>';

  const rows = [
    factRow('Incident', `${incidentLink} – ${escapeXml(facts.summary)}`),
    factRow('Priority', escapeXml(facts.priority ?? 'Unknown')),
    factRow('Status', escapeXml(facts.status ?? 'Unknown')),
    factRow('Started (created)', escapeXml(formatUtc(facts.created) ?? 'Unknown')),
    factRow('Resolved', escapeXml(formatUtc(facts.resolved) ?? 'Not resolved')),
    factRow('Time to resolve', escapeXml(facts.timeToResolve ?? 'Unknown')),
  ].join('');
  const table = `<table><tbody>${rows}</tbody></table>`;

  const body = SECTION_ORDER.map(
    ({ key, heading, list }) =>
      `<h2>${heading}</h2>${list ? linesToList(sections[key]) : blocksToStorage(sections[key])}`,
  ).join('');

  return banner + table + body;
}
