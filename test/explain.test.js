import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as ex from '../src/tools/explain_search_report.js';
import { fixture, fixturePath, scratch, withEnv, text } from './helpers.js';

const Q = { current_csv: fixture('current-Queries.csv'), previous_csv: fixture('previous-Queries.csv') };

test('explain: queries fixture gives real totals, movers and plain-English text', async () => {
  const r = await ex.handler(Q);
  const s = r.structuredContent;
  assert.equal(s.kind, 'queries');
  assert.equal(s.totalsSource, 'queries');
  assert.equal(s.totals.clicks.current, 5217);
  assert.equal(s.totals.clicks.previous, 4934);
  assert.equal(s.totals.impressions.current, 152291);
  assert.equal(s.totals.impressions.previous, 156028);
  assert.equal(s.pages, null);
  assert.equal(s.queries.gainers[0].key, 'blue running shoes');
  assert.equal(s.queries.gainers[0].clickChange, 580);
  assert.equal(s.queries.losers[0].key, 'winter running shoes');
  assert.equal(s.queries.losers[0].clickChange, -765);
  assert.equal(s.queries.newItems.length, 6);
  assert.equal(s.queries.lostItems.length, 6);
  const t = text(r);
  assert.match(t, /^Compared with the previous period, clicks from organic search rose 5\.7% \(from 4,934 to 5,217\)/);
  assert.match(t, /Biggest query gain: "blue running shoes" \(\+580 clicks\)/);
  assert.match(t, /Note: Search Console exports are limited to 1,000 rows/);
  assert.equal(ex.outputSchema.safeParse(s).success, true);
});

test('explain: pages fixture is auto-detected and uses page totals', async () => {
  const r = await ex.handler({ current_csv: fixture('current-Pages.csv'), previous_csv: fixture('previous-Pages.csv') });
  const s = r.structuredContent;
  assert.equal(s.kind, 'pages');
  assert.equal(s.queries, null);
  assert.equal(s.totals.clicks.current, 9778);
  assert.equal(s.totals.clicks.previous, 11241);
  assert.equal(s.pages.gainers[0].key, 'https://www.example.com/returns/');
  assert.equal(s.pages.gainers[0].clickChange, 1639);
  assert.match(text(r), /clicks from organic search fell 13\.0%/);
  assert.equal(ex.outputSchema.safeParse(s).success, true);
});

test('explain: paths, csv and mixed sources agree; explicit kind accepted', async () => {
  const a = await ex.handler(Q);
  const b = await ex.handler({ current_path: fixturePath('current-Queries.csv'), previous_path: fixturePath('previous-Queries.csv'), kind: 'queries' });
  const c = await ex.handler({ current_path: fixturePath('current-Queries.csv'), previous_csv: fixture('previous-Queries.csv') });
  assert.deepEqual(b.structuredContent, a.structuredContent);
  assert.deepEqual(c.structuredContent, a.structuredContent);
});

test('explain: top limits every list', async () => {
  const r = await ex.handler({ ...Q, top: 2 });
  const q = r.structuredContent.queries;
  assert.equal(q.gainers.length, 2);
  assert.equal(q.losers.length, 2);
  assert.ok(q.newItems.length <= 2 && q.lostItems.length <= 2 && q.almostPageOne.length <= 2);
  assert.equal(r.structuredContent.totals.clicks.current, 5217);
});

test('explain: input errors name the problem', async () => {
  assert.match(text(await ex.handler({})), /No input for the current period.*current_csv, current_path/);
  assert.match(text(await ex.handler({ current_csv: Q.current_csv })), /No input for the previous period/);
  assert.match(text(await ex.handler({ ...Q, current_path: 'x.csv' })), /Several inputs for the current period/);
  assert.match(text(await ex.handler({ ...Q, previous_path: 'x.csv' })), /Several inputs for the previous period/);
  const mismatch = await ex.handler({ current_csv: Q.current_csv, previous_csv: fixture('previous-Pages.csv') });
  assert.equal(mismatch.isError, true);
  assert.match(text(mismatch), /Previous period.*"queries".*pages export/);
  const wrongKind = await ex.handler({ ...Q, kind: 'pages' });
  assert.match(text(wrongKind), /Current period: This looks like a queries export, but a pages export was expected/);
  const junk = await ex.handler({ current_csv: 'a,b\n1,2', previous_csv: 'a,b\n1,2' });
  assert.match(text(junk), /Could not recognise the header/);
  const compare = await ex.handler({ current_csv: 'Top queries,Clicks,Previous clicks\nx,1,2', previous_csv: Q.previous_csv });
  assert.match(text(compare), /Compare-mode export/);
});

test('explain: file safety rules apply to both sides', async () => {
  const { dir, cleanup } = scratch();
  try {
    fs.writeFileSync(path.join(dir, 'p.json'), '{}');
    assert.match(text(await ex.handler({ current_path: path.join(dir, 'p.json'), previous_csv: Q.previous_csv })), /only \.csv/);
    assert.match(text(await ex.handler({ current_csv: Q.current_csv, previous_path: path.join(dir, 'missing.csv') })), /file not found/);
    await withEnv({ MARKETING_TOOLS_FILE_ROOT: dir }, async () => {
      const r = await ex.handler({ current_path: fixturePath('current-Queries.csv'), previous_csv: Q.previous_csv });
      assert.match(text(r), /outside the allowed folder/);
    });
    await withEnv({ MARKETING_TOOLS_DISABLE_FILES: '1' }, async () => {
      assert.match(text(await ex.handler({ current_path: fixturePath('current-Queries.csv'), previous_csv: Q.previous_csv })), /disabled/);
    });
    await withEnv({ MARKETING_TOOLS_MAX_BYTES: '100' }, async () => {
      assert.match(text(await ex.handler({ current_path: fixturePath('current-Queries.csv'), previous_csv: 'x' })), /byte limit/);
    });
  } finally { cleanup(); }
});

test('explain: empty periods give the not-enough-data summary and still validate', async () => {
  const empty = 'Top queries,Clicks,Impressions,CTR,Position\nfoo,0,0,0%,0\n';
  const r = await ex.handler({ current_csv: empty, previous_csv: empty });
  assert.match(text(r), /not enough data to compare/);
  assert.equal(ex.outputSchema.safeParse(r.structuredContent).success, true);
});
