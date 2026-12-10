/**
 * Pure helpers for turning postmortem action items into Jira follow-up tickets.
 * No network calls, so everything here is unit-tested.
 */
import { escapeXml } from './postmortem';

export interface ActionItem {
  owner?: string;
  text: string;
  due?: string;
  /** Jira summary: "[Owner] text", capped at Jira's 255-character limit. */
  summary: string;
}

export interface CreatedTicket {
  key: string;
  summary: string;
}

const SUMMARY_MAX = 255;

/**
 * Parses lines like:
 *   "- [Network Engineering] Review VPN reset procedure (due 2026-12-20)"
 * into owner / text / due date. Lines without an owner are kept as-is.
 */
export function parseActionItems(input: string | undefined, max = 10): ActionItem[] {
  const items: ActionItem[] = [];
  for (const raw of (input ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    let line = raw.trim().replace(/^(?:[-*•]|\d+[.)])(?:\s+|$)/, '').trim();
    if (!/[a-z0-9]/i.test(line)) continue;

    let owner: string | undefined;
    const ownerMatch = line.match(/^\[([^\]]{1,60})\]\s*[-:–]?\s*(.+)$/);
    if (ownerMatch) {
      owner = ownerMatch[1].trim();
      line = ownerMatch[2].trim();
    }

    let due: string | undefined;
    const dueMatch = line.match(/\s*\((?:due|by)[:\s]+([^)]+)\)\s*$/i);
    if (dueMatch) {
      due = dueMatch[1].trim();
      line = line.slice(0, dueMatch.index).trim();
    }

    if (!line) continue;
    const full = owner ? `[${owner}] ${line}` : line;
    const summary = full.length > SUMMARY_MAX ? `${full.slice(0, SUMMARY_MAX - 1).trimEnd()}…` : full;
    items.push({ owner, text: line, due, summary });
    if (items.length >= max) break;
  }
  return items;
}

/** Lowercased, punctuation-free form used to spot duplicate follow-ups. */
export function normaliseSummary(summary: string): string {
  return summary
    .toLowerCase()
    .replace(/^\[[^\]]*\]\s*/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Splits items into ones to create and ones already linked to the incident. */
export function splitDuplicates(
  items: ActionItem[],
  existingSummaries: string[],
): { toCreate: ActionItem[]; duplicates: ActionItem[] } {
  const existing = new Set(existingSummaries.map(normaliseSummary));
  const seen = new Set<string>();
  const toCreate: ActionItem[] = [];
  const duplicates: ActionItem[] = [];
  for (const item of items) {
    const n = normaliseSummary(item.summary);
    if (existing.has(n) || seen.has(n)) duplicates.push(item);
    else {
      seen.add(n);
      toCreate.push(item);
    }
  }
  return { toCreate, duplicates };
}

// ------------------------------------------------------------------ ADF

type AdfInline = { type: 'text'; text: string; marks?: { type: string; attrs?: Record<string, string> }[] };

const text = (t: string): AdfInline => ({ type: 'text', text: t });
const strong = (t: string): AdfInline => ({ type: 'text', text: t, marks: [{ type: 'strong' }] });
const link = (t: string, href: string): AdfInline => ({ type: 'text', text: t, marks: [{ type: 'link', attrs: { href } }] });
const paragraph = (...content: AdfInline[]) => ({ type: 'paragraph', content });

/** Description for a follow-up ticket, in Atlassian Document Format. */
export function buildTicketDescription(item: ActionItem, incidentKey: string, pageUrl?: string) {
  const content: object[] = [
    paragraph(text('Follow-up action from the blameless postmortem of '), strong(incidentKey), text('.')),
    paragraph(strong('Action: '), text(item.text)),
  ];
  if (item.owner) content.push(paragraph(strong('Owner (role): '), text(item.owner)));
  if (item.due) content.push(paragraph(strong('Target date: '), text(item.due)));
  if (pageUrl) content.push(paragraph(strong('Postmortem: '), link(pageUrl, pageUrl)));
  content.push(paragraph(text('Created by Postmortem Agent.')));
  return { type: 'doc', version: 1, content };
}

/** Comment posted on the incident summarising the postmortem and follow-ups. */
export function buildIncidentComment(tickets: CreatedTicket[], pageUrl?: string) {
  const content: object[] = [
    paragraph(strong('Postmortem Agent: '), text('blameless postmortem follow-ups created.')),
  ];
  if (pageUrl) content.push(paragraph(text('Postmortem page: '), link(pageUrl, pageUrl)));
  if (tickets.length > 0) {
    content.push({
      type: 'bulletList',
      content: tickets.map((t) => ({
        type: 'listItem',
        content: [paragraph(strong(t.key), text(` – ${t.summary}`))],
      })),
    });
  }
  return { type: 'doc', version: 1, content };
}

/** Storage-format block appended to the postmortem page. */
export function buildFollowUpStorage(tickets: CreatedTicket[], baseUrl?: string): string {
  const items = tickets
    .map((t) => {
      const key = baseUrl ? `<a href="${escapeXml(`${baseUrl}/browse/${t.key}`)}">${escapeXml(t.key)}</a>` : escapeXml(t.key);
      return `<li>${key} – ${escapeXml(t.summary)}</li>`;
    })
    .join('');
  return `<h3>Jira follow-ups</h3><ul>${items}</ul>`;
}
