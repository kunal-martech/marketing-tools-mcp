import * as z from 'zod/v4';
import links from '../../vendor/links.js';
import { pickSource, loadPicked, errorResult } from '../inputs.js';
import {
  ANNOTATIONS, MAX_STRUCTURED_ROWS, MAX_TEXT_ITEMS, textArg, pathArg, conventionSchema, issueSchema,
  ok, clean, issueLine, statusOf
} from '../common.js';

export const name = 'audit_campaign_links';

export const inputSchema = {
  urls: z.array(z.string().max(4096)).min(1).max(10000).optional()
    .describe('Existing URLs to audit. Use this OR text OR file_path.'),
  text: textArg('URLs one per line, or CSV/TSV text with a "url" column (also accepted: base url, link, landing page). Use this OR urls OR file_path.').optional(),
  file_path: pathArg('Path to a .txt (one URL per line) or .csv file (with a url column). Use this OR urls OR text.').optional(),
  convention: conventionSchema.optional()
    .describe('Naming convention to check sources/mediums against. If omitted the built-in default lists apply, as in the original CLI (unknown sources/mediums give warnings); set enforceAllowed to "off" to skip that check.')
};

const auditSchema = z.object({
  row: z.number().int(),
  url: z.string(),
  params: z.record(z.string(), z.string()).describe('utm_* values found on the URL.'),
  channel: z.string().describe('GA4 default channel group implied by source/medium (empty when unknown).'),
  status: z.enum(['ok', 'warning', 'error']),
  issues: z.array(issueSchema)
});

export const outputSchema = z.object({
  summary: z.object({ total: z.number(), ok: z.number(), warnings: z.number(), errors: z.number() }),
  results: z.array(auditSchema).describe('Per-URL results (first 200 only; see truncated).'),
  listIssues: z.array(issueSchema.extend({ rows: z.array(z.number()).optional() })),
  csv: z.string().describe('Result CSV (url, source, medium, campaign, channel, status, issues) for the returned rows.'),
  notes: z.array(z.string()),
  truncated: z.boolean(),
  totalUrls: z.number()
});

export const config = {
  title: 'Audit GA4 campaign links',
  description:
    'Audits URLs that already carry utm_* tags and reports GA4 problems: missing utm_source/medium/campaign, typos like utm_campain, ' +
    'duplicate or conflicting parameters, uppercase values, spaces, broken % encoding, tags placed after a # (GA4 never sees them), "&amp;" copied from HTML, ' +
    'unknown sources/mediums, and source/medium combinations that land in the wrong GA4 channel. Also flags duplicate links and inconsistent spelling across the list. ' +
    'Use when the user pastes tagged links to check. Give exactly one of urls, text (one URL per line, or CSV with a url column) or file_path. ' +
    'Returns counts and each URL with its issues (first 50 shown in text) plus structured data.',
  inputSchema,
  outputSchema,
  annotations: ANNOTATIONS
};

// Same rule as the original CLI: a first line starting with a url-like header means CSV, otherwise one URL per line.
const HAS_HEADER = /^\s*"?(url|base[ _-]?url|link|landing[ _-]?page)"?\s*([,;\t]|$)/i;

export async function handler(args = {}) {
  const picked = pickSource(args, ['urls', 'text', 'file_path'], 'the URLs');
  if (!picked.ok) return errorResult(picked.error);
  let input;
  const notes = [];
  if (picked.key === 'urls') {
    input = args.urls;
  } else {
    const loaded = await loadPicked(args, picked.key, 'file_path');
    if (!loaded.ok) return errorResult(loaded.error);
    if (loaded.note) notes.push(loaded.note);
    if (HAS_HEADER.test(loaded.text)) {
      let table;
      try {
        table = links.parseTable(loaded.text);
      } catch (e) {
        return errorResult(`Could not parse the CSV: ${e.message}`);
      }
      notes.push(...table.errors);
      if (!table.headers.includes('url')) return errorResult(`The CSV has no url column. Found columns: ${table.headers.join(', ')}.`);
      input = table.rows.map((r) => r.url || '');
    } else {
      input = loaded.text;
    }
  }
  let out;
  try {
    out = links.auditUrls(input, args.convention || {});
  } catch (e) {
    return errorResult(`Could not audit the URLs: ${e.message}`);
  }
  if (!out.results.length) return errorResult('No URLs found in the input.');
  const all = out.results.map((r, i) => ({
    row: i + 1, url: r.url, params: r.params, channel: r.channel, status: statusOf(r.issues), issues: r.issues
  }));
  const shown = all.slice(0, MAX_STRUCTURED_ROWS);
  const truncated = all.length > shown.length;
  const csv = links.toCSV(shown.map((r) => ({
    url: r.url, source: r.params.utm_source, medium: r.params.utm_medium, campaign: r.params.utm_campaign,
    channel: r.channel, status: r.status, issues: r.issues.map(issueLine).join(' | ')
  })), ['url', 'source', 'medium', 'campaign', 'channel', 'status', 'issues']);
  const s = out.summary;

  const lines = [`Audited ${s.total} URL${s.total === 1 ? '' : 's'}: ${s.ok} ok, ${s.warnings} with warnings, ${s.errors} with errors.`];
  for (const n of notes) lines.push(`Note: ${n}`);
  lines.push('');
  for (const r of all.slice(0, MAX_TEXT_ITEMS)) {
    lines.push(`${r.row}. [${r.status}] ${r.url}${r.channel ? `  (channel: ${r.channel})` : ''}`);
    for (const i of r.issues) lines.push(`     - ${issueLine(i)}`);
  }
  if (all.length > MAX_TEXT_ITEMS) lines.push(`... ${all.length - MAX_TEXT_ITEMS} more (see structuredContent.results${truncated ? `, which holds the first ${MAX_STRUCTURED_ROWS}` : ''}).`);
  if (out.listIssues.length) {
    lines.push('', 'List-level issues:');
    for (const li of out.listIssues) lines.push(`  - ${li.severity}: ${li.message}`);
  }
  return ok(lines.join('\n'), clean({
    summary: s, results: shown, listIssues: out.listIssues, csv, notes, truncated, totalUrls: all.length
  }));
}
