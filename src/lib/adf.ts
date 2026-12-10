/**
 * Atlassian Document Format (ADF) -> plain text.
 *
 * Jira Cloud REST v3 returns rich text (issue descriptions, comments) as ADF:
 * a JSON tree of nodes like { type: "paragraph", content: [...] }.
 * Rovo only needs readable text, so we flatten the tree and keep line breaks
 * for block-level nodes.
 */

export interface AdfNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
}

/** Node types that should end with a newline when flattened. */
const BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'rule',
  'panel',
  'tableRow',
]);

function walk(node: AdfNode, out: string[]): void {
  if (!node || typeof node !== 'object') return;

  switch (node.type) {
    case 'text':
      out.push(node.text ?? '');
      return;
    case 'hardBreak':
      out.push('\n');
      return;
    case 'mention':
      // attrs.text is "@Name" for mentions.
      out.push(String(node.attrs?.text ?? '@user'));
      return;
    case 'emoji':
      out.push(String(node.attrs?.text ?? node.attrs?.shortName ?? ''));
      return;
    case 'inlineCard':
    case 'blockCard':
      out.push(String(node.attrs?.url ?? ''));
      return;
    case 'listItem':
      out.push('- ');
      break;
    case 'tableCell':
    case 'tableHeader':
      out.push(' | ');
      break;
    default:
      break;
  }

  for (const child of node.content ?? []) walk(child, out);

  if (node.type && (BLOCK_TYPES.has(node.type) || node.type === 'listItem')) {
    out.push('\n');
  }
}

/**
 * Flattens an ADF document (or a plain string, which older payloads use) to text.
 * Collapses runs of blank lines and trims the result.
 */
export function adfToText(doc: unknown): string {
  if (doc == null) return '';
  if (typeof doc === 'string') return doc.trim();

  const out: string[] = [];
  walk(doc as AdfNode, out);
  return out
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Shortens text to `max` characters, marking the cut so the agent knows it is partial. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}
