import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as snip from '../src/tools/check_snippets.js';
import { fixture, fixturePath, scratch, withEnv, text } from './helpers.js';

const codesOf = (r) => r.issues.map((i) => i.code);

test('snippets: csv fixture gives real counts, pixel widths and detected columns', async () => {
  const r = await snip.handler({ csv: fixture('snippets.csv'), brand: 'Acme Legal' });
  const s = r.structuredContent;
  assert.deepEqual(s.columns, { source: 'csv', url: 'URL', keyword: 'Main keyword', title: 'Title', description: 'Description' });
  assert.equal(s.summary.rows, 7);
  assert.deepEqual([s.summary.pass, s.summary.warn, s.summary.fail], [1, 1, 5]);
  assert.equal(s.summary.averageScore, 70);
  assert.equal(s.summary.titlesCut, 2);
  assert.equal(s.summary.missingDescs, 1);
  assert.equal(s.summary.duplicateDescs, 2);
  const rera = s.rows.find((x) => x.url.endsWith('/blog/rera-guide'));
  assert.equal(rera.titleChars, 94);
  assert.equal(rera.titlePx, 900);
  assert.ok(codesOf(rera).includes('title-cut'));
  assert.ok(codesOf(rera).includes('title-hype'));
  assert.ok(codesOf(rera).includes('title-year'));
  const about = s.rows.find((x) => x.url.endsWith('/about'));
  assert.ok(codesOf(about).includes('title-generic'));
  assert.ok(codesOf(about).includes('desc-missing'));
  assert.equal(about.score, 45);
  const contact = s.rows.find((x) => x.url.endsWith('/contact'));
  assert.ok(codesOf(contact).includes('desc-duplicate'));
  assert.match(text(r), /^Checked 7 pages \(title column "Title", description column "Description"/);
  assert.match(text(r), /Fine 1 \| To improve 1 \| Failing 5 \| Average score 70\/100/);
  assert.match(text(r), /Likely to be cut off in Google: 900px wide/);
  assert.equal(snip.outputSchema.safeParse(s).success, true);
});

test('snippets: without brand the brand checks are off; options change thresholds', async () => {
  const noBrand = await snip.handler({ csv: fixture('snippets.csv') });
  assert.equal(noBrand.structuredContent.rows.some((x) => codesOf(x).includes('title-brand')), false);
  const tight = await snip.handler({ csv: fixture('snippets.csv'), title_max_px: 900, title_max_chars: 100 });
  assert.equal(tight.structuredContent.summary.titlesCut, 0);
  assert.equal(tight.structuredContent.options.titleMaxPx, 900);
  const longDesc = await snip.handler({ csv: fixture('snippets.csv'), desc_max_chars: 100 });
  assert.ok(longDesc.structuredContent.summary.descsOver > 0);
});

test('snippets: rows, csv and csv_path give the same verdicts', async () => {
  const viaCsv = await snip.handler({ csv: fixture('snippets.csv'), brand: 'Acme Legal' });
  const viaPath = await snip.handler({ csv_path: fixturePath('snippets.csv'), brand: 'Acme Legal' });
  assert.deepEqual(viaPath.structuredContent, viaCsv.structuredContent);
  const rows = viaCsv.structuredContent.rows.map((x) => ({ url: x.url, keyword: x.keyword, title: x.title, description: x.description }));
  const viaRows = await snip.handler({ rows, brand: 'Acme Legal' });
  assert.deepEqual(viaRows.structuredContent.columns.source, 'rows');
  assert.deepEqual(viaRows.structuredContent.summary, viaCsv.structuredContent.summary);
  assert.deepEqual(viaRows.structuredContent.rows.map((x) => x.score), viaCsv.structuredContent.rows.map((x) => x.score));
});

test('snippets: keyword coverage and duplicates on rows input', async () => {
  const r = await snip.handler({
    rows: [
      { url: '/a', title: 'Cheap Flights to Paris | Fly Co', description: 'Compare fares and book flights to Paris with free cancellation on most tickets today.', keyword: 'paris flights' },
      { url: '/b', title: 'Hotels in Rome | Fly Co', description: 'Compare fares and book flights to Paris with free cancellation on most tickets today.', keyword: 'cheap flights rome' }
    ],
    brand: 'Fly Co'
  });
  const [a, b] = r.structuredContent.rows;
  assert.deepEqual(codesOf(a).filter((c) => c.startsWith('kw-') || c.endsWith('duplicate')), ['desc-duplicate']);
  assert.ok(codesOf(b).includes('kw-title'));
  assert.ok(codesOf(b).includes('desc-duplicate'));
  assert.equal(a.row, 1);
  assert.equal(b.row, 2);
});

test('snippets: column overrides and header-less csv', async () => {
  const csv = 'Page,Old Title,Meta Title,Blurb\n/x,Old,"A decent page title about widgets",Some blurb\n';
  const auto = await snip.handler({ csv });
  assert.equal(auto.structuredContent.columns.title, 'Meta Title'); // "Meta" column preferred over "Old"
  const forced = await snip.handler({ csv, title_col: 'Old Title', desc_col: 'Blurb' });
  assert.equal(forced.structuredContent.columns.title, 'Old Title');
  assert.equal(forced.structuredContent.columns.description, 'Blurb');
  const bad = await snip.handler({ csv, title_col: 'Nope' });
  assert.equal(bad.isError, true);
  assert.match(text(bad), /No column named "Nope".*Columns are: Page, Old Title/);
  const headerless = await snip.handler({ csv: '/x,Some title here,Some description\n' });
  assert.equal(headerless.isError, true);
  assert.match(text(headerless), /first row should name the columns/);
  const noCols = await snip.handler({ csv: 'a,b,c\n1,2,3\n' });
  assert.equal(noCols.isError, true);
});

test('snippets: error cases', async () => {
  assert.match(text(await snip.handler({})), /No input.*rows, csv, csv_path/);
  assert.match(text(await snip.handler({ csv: 'x', csv_path: 'y.csv' })), /Several inputs/);
  assert.match(text(await snip.handler({ csv: 'URL,Title\n' })), /no pages under it/);
  assert.match(text(await snip.handler({ rows: [{}] })), /Every row is empty/);
  assert.match(text(await snip.handler({ rows: [{ title: 'x' }], title_min_chars: 80, title_max_chars: 60 })), /title_min_chars \(80\) is larger/);
  // effective values include defaults: min 30 / max 60 and 70 / 160
  assert.match(text(await snip.handler({ rows: [{ title: 'x' }], title_min_chars: 70 })), /title_min_chars \(70\) is larger than title_max_chars \(60\)/);
  assert.match(text(await snip.handler({ rows: [{ title: 'x' }], title_max_chars: 20 })), /title_min_chars \(30\) is larger than title_max_chars \(20\)/);
  assert.match(text(await snip.handler({ rows: [{ title: 'x' }], desc_min_chars: 200 })), /desc_min_chars \(200\) is larger than desc_max_chars \(160\)/);
  assert.match(text(await snip.handler({ rows: [{ title: 'x' }], desc_max_chars: 50 })), /desc_min_chars \(70\) is larger than desc_max_chars \(50\)/);
  const { dir, cleanup } = scratch();
  try {
    fs.writeFileSync(path.join(dir, 'x.md'), 'URL,Title');
    assert.match(text(await snip.handler({ csv_path: path.join(dir, 'x.md') })), /only \.csv/);
    await withEnv({ MARKETING_TOOLS_FILE_ROOT: dir }, async () => {
      assert.match(text(await snip.handler({ csv_path: fixturePath('snippets.csv') })), /outside the allowed folder/);
    });
    await withEnv({ MARKETING_TOOLS_DISABLE_FILES: '1' }, async () => {
      assert.match(text(await snip.handler({ csv_path: fixturePath('snippets.csv') })), /disabled/);
    });
    await withEnv({ MARKETING_TOOLS_MAX_BYTES: '40' }, async () => {
      assert.match(text(await snip.handler({ csv_path: fixturePath('snippets.csv') })), /byte limit/);
    });
  } finally { cleanup(); }
});

test('snippets: truncation caps structured rows at 200 and text rows at 25, summary covers all', async () => {
  const rows = Array.from({ length: 700 }, (_, i) => ({ url: `/p${i}`, title: `T${i}`, description: `D${i}` }));
  const r = await snip.handler({ rows });
  const s = r.structuredContent;
  assert.equal(s.truncated, true);
  assert.equal(s.rows.length, 200);
  assert.equal(s.totalRows, 700);
  assert.equal(s.summary.rows, 700);
  assert.match(text(r), /25 of 700/);
  assert.match(text(r), /\.\.\. 675 more pages with problems/);
  assert.equal(snip.outputSchema.safeParse(s).success, true);
});

test('snippets: non-UTF-8 csv file is read as Windows-1252 and noted', async () => {
  const { dir, cleanup } = scratch();
  try {
    const p = path.join(dir, 'w.csv');
    fs.writeFileSync(p, Buffer.concat([Buffer.from('URL,Title,Description\n/x,Caf', 'latin1'), Buffer.from([0xe9]), Buffer.from(' guide for everyone here,Desc\n', 'latin1')]));
    const r = await snip.handler({ csv_path: p });
    assert.equal(r.structuredContent.rows[0].title, 'Café guide for everyone here');
    assert.match(text(r), /Windows-1252/);
  } finally { cleanup(); }
});
