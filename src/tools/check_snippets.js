import * as z from 'zod/v4';
import checker from '../../vendor/checker.js';
import { pickSource, loadPicked, errorResult } from '../inputs.js';
import { ANNOTATIONS, MAX_STRUCTURED_ROWS, textArg, pathArg, ok, clean } from '../common.js';

export const name = 'check_snippets';

const TEXT_ROWS = 25;

const rowSchema = z.object({
  url: z.string().max(4096).optional().describe('Page URL (optional, used for labels and to identify rows).'),
  title: z.string().max(2000).optional().describe('Page title (the HTML <title>, shown as the search-result title).'),
  description: z.string().max(5000).optional().describe('Meta description.'),
  keyword: z.string().max(300).optional().describe('Main target keyword for the page (optional; enables keyword checks).')
});

const col = (what) => z.string().min(1).max(200).optional()
  .describe(`CSV only: exact header name of the ${what} column. Overrides auto-detection.`);

export const inputSchema = {
  rows: z.array(rowSchema).min(1).max(10000).optional()
    .describe('Pages to check, as objects. Use this OR csv OR csv_path.'),
  csv: textArg('CSV, semicolon- or tab-separated text with a header row naming the columns (URL, Keyword, Title, Description; "new", "after", "optimised" and meta title columns are preferred over old or current ones when several exist). Use this OR rows OR csv_path.').optional(),
  csv_path: pathArg('Path to a CSV/TSV file with the same layout as csv. Use this OR rows OR csv.').optional(),
  brand: z.string().max(100).optional().describe('Brand name. Enables checks that the brand is in each title once, not alone, with a consistent separator.'),
  title_max_chars: z.number().int().min(10).max(200).optional().describe('Title character target. Default 60.'),
  title_min_chars: z.number().int().min(1).max(100).optional().describe('Title minimum characters. Default 30.'),
  title_max_px: z.number().int().min(100).max(2000).optional().describe('Pixel width at which a title is assumed to be cut off in Google (Arial 20px estimate). Default 600.'),
  desc_max_chars: z.number().int().min(20).max(500).optional().describe('Description character target. Default 160.'),
  desc_min_chars: z.number().int().min(1).max(300).optional().describe('Description minimum characters. Default 70.'),
  url_col: col('URL'),
  keyword_col: col('keyword'),
  title_col: col('title'),
  desc_col: col('description')
};

const rowOut = z.looseObject({
  row: z.number(),
  url: z.string(),
  keyword: z.string(),
  title: z.string(),
  description: z.string(),
  titleChars: z.number(),
  descChars: z.number(),
  titlePx: z.number(),
  descPx: z.number(),
  score: z.number(),
  status: z.enum(['pass', 'warn', 'fail']),
  issues: z.array(z.object({ field: z.string(), level: z.enum(['fail', 'warn', 'info']), code: z.string(), msg: z.string() }))
});

export const outputSchema = z.object({
  summary: z.looseObject({
    rows: z.number(), pass: z.number(), warn: z.number(), fail: z.number(), issues: z.number(), averageScore: z.number(),
    titlesCut: z.number(), descsOver: z.number(), missingTitles: z.number(), missingDescs: z.number(),
    duplicateTitles: z.number(), duplicateDescs: z.number(), byCode: z.record(z.string(), z.number())
  }),
  columns: z.object({
    source: z.enum(['rows', 'csv']),
    url: z.string().nullable(), keyword: z.string().nullable(), title: z.string().nullable(), description: z.string().nullable()
  }).describe('Which input columns were used (CSV header names), null when absent.'),
  options: z.looseObject({}).describe('Resolved checker options.'),
  rows: z.array(rowOut).describe('Per-page results, original order (first 200 only; see truncated).'),
  notes: z.array(z.string()),
  truncated: z.boolean(),
  totalRows: z.number()
});

export const config = {
  title: 'Check page titles and meta descriptions',
  description:
    'Checks page titles and meta descriptions the way they are likely to show in Google: character counts, estimated pixel width against the ~600px title cut-off, ' +
    'too short/long, missing, duplicate and near-duplicate descriptions, generic titles, brand placement and separator consistency, hype claims, HTML entities, ' +
    'and main-keyword coverage. Gives each page a 0-100 score and pass/warn/fail status. ' +
    'Use when the user has a list of pages with titles/descriptions to review. Give exactly one of rows, csv (text) or csv_path (file); for CSV the columns are auto-detected and reported. ' +
    'Returns a summary, the lowest-scoring pages with their issues (first 25 in text) and all rows in structured data.',
  inputSchema,
  outputSchema,
  annotations: ANNOTATIONS
};

function optionsFrom(args) {
  return {
    brand: args.brand,
    titleMaxChars: args.title_max_chars, titleMinChars: args.title_min_chars, titleMaxPx: args.title_max_px,
    descMaxChars: args.desc_max_chars, descMinChars: args.desc_min_chars
  };
}

export async function handler(args = {}) {
  const picked = pickSource(args, ['rows', 'csv', 'csv_path'], 'the pages');
  if (!picked.ok) return errorResult(picked.error);
  const options = optionsFrom(args);
  const D = checker.DEFAULTS;
  const tMin = options.titleMinChars ?? D.titleMinChars;
  const tMax = options.titleMaxChars ?? D.titleMaxChars;
  const dMin = options.descMinChars ?? D.descMinChars;
  const dMax = options.descMaxChars ?? D.descMaxChars;
  if (tMin > tMax) return errorResult(`title_min_chars (${tMin}) is larger than title_max_chars (${tMax}); defaults are ${D.titleMinChars} and ${D.titleMaxChars}.`);
  if (dMin > dMax) return errorResult(`desc_min_chars (${dMin}) is larger than desc_max_chars (${dMax}); defaults are ${D.descMinChars} and ${D.descMaxChars}.`);

  let rows;
  let columns;
  const notes = [];
  if (picked.key === 'rows') {
    rows = args.rows
      .map((r, i) => ({ row: i + 1, url: r.url || '', keyword: r.keyword || '', title: r.title || '', description: r.description || '' }))
      .filter((r) => [r.url, r.title, r.description].some((v) => v.trim()));
    if (!rows.length) return errorResult('Every row is empty. Each row needs at least one of url, title or description.');
    columns = { source: 'rows', url: 'url', keyword: 'keyword', title: 'title', description: 'description' };
  } else {
    const loaded = await loadPicked(args, picked.key, 'csv_path');
    if (!loaded.ok) return errorResult(loaded.error);
    if (loaded.note) notes.push(loaded.note);
    const table = checker.parseDelimited(loaded.text);
    if (!table.length) return errorResult('The CSV is empty.');
    const header = table[0];
    const override = (arg, field) => {
      if (!args[arg]) return undefined;
      const i = header.findIndex((h) => h.trim().toLowerCase() === args[arg].trim().toLowerCase());
      if (i < 0) throw new Error(`No column named "${args[arg]}" (${field}). Columns are: ${header.join(', ')}`);
      return i;
    };
    let idx;
    try {
      if (!checker.looksLikeHeader(header) && !args.title_col && !args.desc_col) {
        throw new Error('The first row should name the columns (for example: URL, Keyword, Title, Description). If it does, name them with title_col and desc_col.');
      }
      const guess = checker.guessColumns(header).columns;
      idx = {
        url: override('url_col', 'url') ?? guess.url,
        keyword: override('keyword_col', 'keyword') ?? guess.keyword,
        title: override('title_col', 'title') ?? guess.title,
        description: override('desc_col', 'description') ?? guess.description
      };
      if (idx.title < 0 && idx.description < 0) {
        throw new Error(`Could not find a Title or Description column. Columns are: ${header.join(', ')}`);
      }
    } catch (e) {
      return errorResult(e.message);
    }
    rows = checker.toRows(table.slice(1), idx, 2 + (table.skipped || 0));
    if (!rows.length) return errorResult('The CSV has a header row but no pages under it.');
    const nm = (i) => (i >= 0 ? header[i] : null);
    columns = { source: 'csv', url: nm(idx.url), keyword: nm(idx.keyword), title: nm(idx.title), description: nm(idx.description) };
  }

  let result;
  try {
    result = checker.check(rows, options);
  } catch (e) {
    return errorResult(`Could not check the snippets: ${e.message}`);
  }
  notes.push(...result.notes);
  const s = result.summary;
  const shown = result.rows.slice(0, MAX_STRUCTURED_ROWS);
  const truncated = result.rows.length > shown.length;
  const colName = (c) => (c ? `"${c}"` : 'none');

  const lines = [
    `Checked ${s.rows} ${s.rows === 1 ? 'page' : 'pages'} (title column ${colName(columns.title)}, description column ${colName(columns.description)}` +
      `${columns.source === 'csv' ? `, url column ${colName(columns.url)}, keyword column ${colName(columns.keyword)}` : ''}).`,
    `Fine ${s.pass} | To improve ${s.warn} | Failing ${s.fail} | Average score ${s.averageScore}/100`,
    `Titles likely cut off: ${s.titlesCut} | Descriptions over target: ${s.descsOver} | Missing titles: ${s.missingTitles} | ` +
      `Missing descriptions: ${s.missingDescs} | Duplicate titles: ${s.duplicateTitles} | Duplicate descriptions: ${s.duplicateDescs}`
  ];
  for (const n of notes) lines.push(`Note: ${n}`);
  const worst = result.rows.filter((r) => r.status !== 'pass').sort((a, b) => a.score - b.score || a.row - b.row);
  if (worst.length) {
    lines.push('', `Pages with problems (lowest score first${worst.length > TEXT_ROWS ? `, ${TEXT_ROWS} of ${worst.length}` : ''}):`);
    for (const r of worst.slice(0, TEXT_ROWS)) {
      lines.push(`  row ${r.row} ${r.url || '(no URL)'} - ${r.score}/100 [${r.status}] (title ${r.titleChars} chars / ${r.titlePx}px, description ${r.descChars} chars)`);
      for (const i of r.issues) lines.push(`     ${i.level === 'fail' ? 'Fail' : i.level === 'warn' ? 'Fix' : 'Note'}: ${i.field === 'title' ? 'Title' : 'Description'}: ${i.msg}`);
    }
    if (worst.length > TEXT_ROWS) lines.push(`  ... ${worst.length - TEXT_ROWS} more pages with problems (see structuredContent.rows).`);
  } else {
    lines.push('', 'No problems found.');
  }
  return ok(lines.join('\n'), clean({
    summary: s, columns, options: result.options, rows: shown, notes, truncated, totalRows: result.rows.length
  }));
}
