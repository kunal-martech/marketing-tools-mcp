import * as z from 'zod/v4';
import links from '../../vendor/links.js';
import { pickSource, loadPicked, errorResult } from '../inputs.js';
import {
  ANNOTATIONS, MAX_STRUCTURED_ROWS, MAX_TEXT_ITEMS, textArg, pathArg, conventionSchema, issueSchema,
  ok, clean, issueLine, statusOf
} from '../common.js';

export const name = 'build_campaign_links';

const rowSchema = z.object({
  url: z.string().max(4096).describe('Landing page URL, e.g. https://example.com/pricing. Existing utm_* tags on it are replaced.'),
  source: z.string().max(200).describe('utm_source: where the traffic comes from, e.g. google, newsletter, linkedin.'),
  medium: z.string().max(200).describe('utm_medium: the channel type, e.g. cpc, email, paid_social, social.'),
  campaign: z.string().max(200).describe('utm_campaign: the campaign name, e.g. spring-sale.'),
  term: z.string().max(200).optional().describe('utm_term: paid keyword (optional).'),
  content: z.string().max(200).optional().describe('utm_content: ad or link variant (optional).'),
  id: z.string().max(200).optional().describe('utm_id: campaign ID (optional).')
});

export const inputSchema = {
  rows: z.array(rowSchema).min(1).max(10000).optional()
    .describe('Rows to tag, as objects. Use this OR csv OR csv_path.'),
  csv: textArg('CSV/TSV text with a header row containing url, source, medium, campaign (term, content, id optional). Header aliases such as "utm_source" or "landing page" are accepted. Use this OR rows OR csv_path.').optional(),
  csv_path: pathArg('Path to a CSV/TSV file with the same columns as csv. Use this OR rows OR csv.').optional(),
  convention: conventionSchema.optional()
};

const linkSchema = z.object({
  row: z.number().int().describe('1-based position in the input.'),
  input: z.looseObject({}).describe('The input row as parsed.'),
  taggedUrl: z.string().nullable().describe('The URL with utm tags, or null when the row has an error.'),
  params: z.record(z.string(), z.string()).describe('Final utm_* values used.'),
  channel: z.string().describe('GA4 default channel group this source/medium falls into (empty when unknown or on error).'),
  status: z.enum(['ok', 'warning', 'error']),
  issues: z.array(issueSchema)
});

export const outputSchema = z.object({
  summary: z.object({ total: z.number(), ok: z.number(), warnings: z.number(), errors: z.number() }),
  links: z.array(linkSchema).describe('Per-row results (first 200 only; see truncated).'),
  listIssues: z.array(issueSchema.extend({ rows: z.array(z.number()).optional() }))
    .describe('Cross-row problems: duplicate links, inconsistent capitalisation, spelling variants.'),
  csv: z.string().describe('Result CSV (url, source, medium, campaign, term, content, tagged_url, channel, status, issues) for the returned rows.'),
  notes: z.array(z.string()).describe('Parser notes such as duplicate columns or unterminated quotes.'),
  truncated: z.boolean().describe('True when links/csv hold fewer rows than summary.total.'),
  totalLinks: z.number()
});

export const config = {
  title: 'Build GA4 campaign links',
  description:
    'Builds GA4/UTM-tagged campaign URLs from rows of url, source, medium, campaign (optional term, content, id). ' +
    'Normalises values (spaces to a separator, lowercase), checks them against allowed source/medium lists, classifies the GA4 default channel group, ' +
    'and reports per-row problems plus list-level problems (duplicates, inconsistent capitalisation, spelling variants). ' +
    'Use when the user wants tagged links for a campaign or a batch of links. Give exactly one of rows, csv (text) or csv_path (file). ' +
    'Returns counts, each tagged URL with its issues (first 50 shown in text) and structured data including a CSV.',
  inputSchema,
  outputSchema,
  annotations: ANNOTATIONS
};

export async function handler(args = {}) {
  const picked = pickSource(args, ['rows', 'csv', 'csv_path'], 'the campaign rows');
  if (!picked.ok) return errorResult(picked.error);
  let rows;
  const notes = [];
  if (picked.key === 'rows') {
    rows = args.rows;
  } else {
    const loaded = await loadPicked(args, picked.key, 'csv_path');
    if (!loaded.ok) return errorResult(loaded.error);
    if (loaded.note) notes.push(loaded.note);
    let table;
    try {
      table = links.parseTable(loaded.text);
    } catch (e) {
      return errorResult(`Could not parse the CSV: ${e.message}`);
    }
    notes.push(...table.errors);
    const missing = ['url', 'source', 'medium', 'campaign'].filter((c) => !table.headers.includes(c));
    if (!table.rows.length) return errorResult('No rows found in the CSV. Expected a header row (url, source, medium, campaign) followed by data.');
    if (missing.length) {
      return errorResult(
        `The CSV is missing required column(s): ${missing.join(', ')}. Found columns: ${table.headers.join(', ') || 'none'}. ` +
        'Required: url, source, medium, campaign (term, content, id optional).'
      );
    }
    rows = table.rows;
  }
  let out;
  try {
    out = links.buildLinks(rows, args.convention || {});
  } catch (e) {
    return errorResult(`Could not build links: ${e.message}`);
  }
  const all = out.results.map((r, i) => ({
    row: i + 1,
    input: r.input,
    taggedUrl: r.url,
    params: r.params,
    channel: r.channel,
    status: statusOf(r.issues),
    issues: r.issues
  }));
  const shown = all.slice(0, MAX_STRUCTURED_ROWS);
  const csvRows = shown.map((l) => ({
    url: l.input.url, source: l.input.source, medium: l.input.medium, campaign: l.input.campaign,
    term: l.input.term, content: l.input.content,
    tagged_url: l.taggedUrl, channel: l.channel, status: l.status, issues: l.issues.map(issueLine).join(' | ')
  }));
  const csv = links.toCSV(csvRows, ['url', 'source', 'medium', 'campaign', 'term', 'content', 'tagged_url', 'channel', 'status', 'issues']);
  const s = out.summary;
  const truncated = all.length > shown.length;

  const lines = [`Built ${s.total} link${s.total === 1 ? '' : 's'}: ${s.ok} ok, ${s.warnings} with warnings, ${s.errors} with errors.`];
  for (const n of notes) lines.push(`Note: ${n}`);
  lines.push('');
  for (const l of all.slice(0, MAX_TEXT_ITEMS)) {
    lines.push(`${l.row}. [${l.status}] ${l.taggedUrl || '(no link built)'}${l.channel ? `  (channel: ${l.channel})` : ''}`);
    for (const i of l.issues) lines.push(`     - ${issueLine(i)}`);
  }
  if (all.length > MAX_TEXT_ITEMS) lines.push(`... ${all.length - MAX_TEXT_ITEMS} more (see structuredContent.links${truncated ? `, which holds the first ${MAX_STRUCTURED_ROWS}` : ''}).`);
  if (out.listIssues.length) {
    lines.push('', 'List-level issues:');
    for (const li of out.listIssues) lines.push(`  - ${li.severity}: ${li.message}`);
  }
  return ok(lines.join('\n'), clean({
    summary: s, links: shown, listIssues: out.listIssues, csv, notes, truncated, totalLinks: all.length
  }));
}
