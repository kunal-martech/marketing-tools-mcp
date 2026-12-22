import * as z from 'zod/v4';
import report from '../../vendor/report.js';
import { pickSource, loadPicked, errorResult } from '../inputs.js';
import { ANNOTATIONS, textArg, pathArg, ok, clean } from '../common.js';

export const name = 'explain_search_report';

export const inputSchema = {
  current_csv: textArg('CSV text of the CURRENT period Google Search Console performance export (Queries or Pages table: first column "Top queries" or "Top pages", then Clicks, Impressions, CTR, Position). Use this OR current_path.').optional(),
  current_path: pathArg('Path to the CURRENT period export CSV. Use this OR current_csv.').optional(),
  previous_csv: textArg('CSV text of the PREVIOUS period export, same table type as the current one. Use this OR previous_path.').optional(),
  previous_path: pathArg('Path to the PREVIOUS period export CSV. Use this OR previous_csv.').optional(),
  kind: z.enum(['queries', 'pages']).optional()
    .describe('Which table the exports hold. Auto-detected from the header when omitted; set it to force a check.'),
  top: z.number().int().min(1).max(100).optional()
    .describe('How many items to list in each ranked list (gainers, losers, new, lost, almost page one, low CTR). Default 10 for gainers/losers and 20 for the other lists.')
};

const metric = z.looseObject({});
const section = z.looseObject({
  gainers: z.array(z.looseObject({})),
  losers: z.array(z.looseObject({})),
  newItems: z.array(z.looseObject({})),
  lostItems: z.array(z.looseObject({})),
  rowCount: z.object({ current: z.number(), previous: z.number() })
});

export const outputSchema = z.object({
  kind: z.enum(['queries', 'pages']),
  summary: z.object({ paragraph: z.string(), bullets: z.array(z.string()) }),
  totalsSource: z.string(),
  totals: z.looseObject({ clicks: metric, impressions: metric, ctr: metric, position: metric }),
  queries: section.extend({ almostPageOne: z.array(z.looseObject({})) }).nullable(),
  pages: section.extend({ lowCtr: z.array(z.looseObject({})) }).nullable(),
  warnings: z.array(z.string()),
  caveats: z.array(z.string())
});

export const config = {
  title: 'Explain a Search Console report',
  description:
    'Compares two Google Search Console performance exports (current period vs previous period, both the Queries table or both the Pages table) and explains the change in plain English: ' +
    'clicks, impressions, CTR and average position; the biggest gaining and losing queries/pages; new and lost items; queries stuck at positions 8-20 ("almost page one"); and pages whose CTR is low for their position. ' +
    'Use when the user shares two exports and asks why traffic changed. Export each period separately from Search Console (Compare mode exports are rejected). ' +
    'Give exactly one of current_csv or current_path, and exactly one of previous_csv or previous_path. ' +
    'Returns a plain-English summary with bullets, warnings and caveats; structured data holds the full comparison.',
  inputSchema,
  outputSchema,
  annotations: ANNOTATIONS
};

async function side(args, which, notes) {
  const csv = `${which}_csv`;
  const p = `${which}_path`;
  const picked = pickSource(args, [csv, p], `the ${which} period`);
  if (!picked.ok) return picked;
  const loaded = await loadPicked(args, picked.key, p);
  if (loaded.ok && loaded.note) notes.push(`${which}: ${loaded.note}`);
  return loaded;
}

export async function handler(args = {}) {
  const notes = [];
  const cur = await side(args, 'current', notes);
  if (!cur.ok) return errorResult(cur.error);
  const prev = await side(args, 'previous', notes);
  if (!prev.ok) return errorResult(prev.error);

  let curTable;
  let prevTable;
  try {
    curTable = report.parseTable(cur.text, args.kind);
  } catch (e) {
    return errorResult(`Current period: ${e.message}`);
  }
  try {
    prevTable = report.parseTable(prev.text, curTable.kind);
  } catch (e) {
    return errorResult(`Previous period (must be the same table type as the current one, "${curTable.kind}"): ${e.message}`);
  }
  const kind = curTable.kind;
  const inputs = kind === 'queries'
    ? { currentQueries: curTable, previousQueries: prevTable }
    : { currentPages: curTable, previousPages: prevTable };
  const opts = args.top ? { topN: args.top, listN: args.top } : {};
  let rep;
  let summary;
  try {
    rep = report.buildReport(inputs, opts);
    summary = report.summaryText(rep);
  } catch (e) {
    return errorResult(`Could not build the report: ${e.message}`);
  }
  const lines = [summary.paragraph, '', ...summary.bullets.map((b) => `- ${b}`)];
  const extra = notes.map((n) => `Note: ${n}`)
    .concat(rep.warnings.map((w) => `Warning: ${w}`), rep.caveats.map((c) => `Note: ${c}`));
  if (extra.length) lines.push('', ...extra);
  return ok(lines.join('\n'), clean({
    kind, summary, totalsSource: rep.totalsSource, totals: rep.totals, queries: rep.queries, pages: rep.pages,
    warnings: notes.concat(rep.warnings), caveats: rep.caveats
  }));
}
