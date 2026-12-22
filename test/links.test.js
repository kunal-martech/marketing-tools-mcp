import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as build from '../src/tools/build_campaign_links.js';
import * as audit from '../src/tools/audit_campaign_links.js';
import { fixture, fixturePath, scratch, withEnv, text } from './helpers.js';

const row = (o = {}) => ({ url: 'https://example.com/p', source: 'google', medium: 'cpc', campaign: 'Spring Sale', ...o });

test('build: csv fixture gives real counts, tagged URLs and a list-level issue', async () => {
  const r = await build.handler({ csv: fixture('links.csv') });
  assert.equal(r.isError, undefined);
  const s = r.structuredContent;
  assert.deepEqual(s.summary, { total: 12, ok: 8, warnings: 3, errors: 1 });
  assert.equal(s.links[0].taggedUrl,
    'https://www.example.com/pricing?utm_source=google&utm_medium=cpc&utm_campaign=spring-sale&utm_term=project-software&utm_content=ad-a');
  assert.equal(s.links[0].channel, 'Paid Search');
  assert.equal(s.links[3].status, 'warning'); // newsletter / cpc
  assert.equal(s.links[11].status, 'error');
  assert.equal(s.links[11].taggedUrl, null);
  assert.ok(s.listIssues.some((i) => i.code === 'spelling_variants' && i.field === 'campaign'));
  assert.match(text(r), /^Built 12 links: 8 ok, 3 with warnings, 1 with errors\./);
  assert.match(text(r), /List-level issues:/);
  assert.match(s.csv, /^url,source,medium,campaign,term,content,tagged_url,channel,status,issues\r\n/);
  assert.equal(s.csv.split('\r\n').length, 13);
  assert.equal(build.outputSchema.safeParse(s).success, true);
});

test('build: rows, csv and csv_path give identical results', async () => {
  const viaCsv = await build.handler({ csv: fixture('links.csv') });
  const viaPath = await build.handler({ csv_path: fixturePath('links.csv') });
  assert.deepEqual(viaPath.structuredContent, viaCsv.structuredContent);
  const rows = (await import('../vendor/links.js')).default.parseTable(fixture('links.csv')).rows;
  const viaRows = await build.handler({ rows });
  assert.equal(viaRows.structuredContent.summary.total, 12);
  assert.deepEqual(viaRows.structuredContent.links.map((l) => l.taggedUrl), viaCsv.structuredContent.links.map((l) => l.taggedUrl));
});

test('build: header aliases (utm_source, landing page) and TSV are accepted', async () => {
  const tsv = 'landing page\tutm_source\tutm_medium\tutm_campaign\nhttps://a.com/x\tGoogle\tCPC\tBig Launch\n';
  const r = await build.handler({ csv: tsv });
  assert.equal(r.structuredContent.links[0].taggedUrl, 'https://a.com/x?utm_source=google&utm_medium=cpc&utm_campaign=big-launch');
});

test('build: convention separator, lowercase and enforceAllowed are applied', async () => {
  const base = await build.handler({ rows: [row()] });
  assert.equal(base.structuredContent.links[0].params.utm_campaign, 'spring-sale');
  const under = await build.handler({ rows: [row()], convention: { separator: '_' } });
  assert.equal(under.structuredContent.links[0].params.utm_campaign, 'spring_sale');
  const keepCase = await build.handler({ rows: [row()], convention: { lowercase: false } });
  assert.equal(keepCase.structuredContent.links[0].params.utm_campaign, 'Spring-Sale');
  const strict = await build.handler({
    rows: [row(), row({ source: 'tiktok' })],
    convention: { allowedSources: ['google'], enforceAllowed: 'error' }
  });
  assert.deepEqual(strict.structuredContent.summary, { total: 2, ok: 1, warnings: 0, errors: 1 });
  assert.equal(strict.structuredContent.links[1].taggedUrl, null);
  const warn = await build.handler({ rows: [row({ source: 'tiktok' })], convention: { allowedSources: ['google'] } });
  assert.equal(warn.structuredContent.links[0].status, 'warning');
});

test('build: existing utm tag on the URL is replaced and reported', async () => {
  const r = await build.handler({ rows: [row({ url: 'https://example.com/p?ref=nav&utm_source=old#top' })] });
  const l = r.structuredContent.links[0];
  assert.equal(l.taggedUrl, 'https://example.com/p?ref=nav&utm_source=google&utm_medium=cpc&utm_campaign=spring-sale#top');
  assert.ok(l.issues.some((i) => i.code === 'existing_utm_replaced'));
});

test('build: input errors are tool errors, never throws', async () => {
  const none = await build.handler({});
  assert.equal(none.isError, true);
  assert.match(text(none), /No input.*rows, csv, csv_path/);
  const two = await build.handler({ rows: [row()], csv: 'x' });
  assert.equal(two.isError, true);
  assert.match(text(two), /Several inputs/);
  const missing = await build.handler({ csv: 'url,source\nhttps://a.com,google\n' });
  assert.equal(missing.isError, true);
  assert.match(text(missing), /missing required column\(s\): medium, campaign/);
  assert.match(text(missing), /Found columns: url, source/);
  const empty = await build.handler({ csv: 'url,source,medium,campaign\n' });
  assert.equal(empty.isError, true);
  assert.match(text(empty), /No rows found/);
  const blank = await build.handler({ csv: '   ' });
  assert.match(text(blank), /is empty/);
});

test('build: path errors (extension, oversize, outside root, files disabled)', async () => {
  const { dir, cleanup } = scratch();
  try {
    fs.writeFileSync(path.join(dir, 'a.json'), '{}');
    assert.match(text(await build.handler({ csv_path: path.join(dir, 'a.json') })), /only \.csv, \.tsv, \.txt/);
    await withEnv({ MARKETING_TOOLS_MAX_BYTES: '50' }, async () => {
      const r = await build.handler({ csv_path: fixturePath('links.csv') });
      assert.equal(r.isError, true);
      assert.match(text(r), /over the 50-byte limit/);
      const inline = await build.handler({ csv: fixture('links.csv') });
      assert.match(text(inline), /over the 50-byte limit/);
    });
    await withEnv({ MARKETING_TOOLS_FILE_ROOT: dir }, async () => {
      assert.match(text(await build.handler({ csv_path: fixturePath('links.csv') })), /outside the allowed folder/);
    });
    await withEnv({ MARKETING_TOOLS_DISABLE_FILES: '1' }, async () => {
      assert.match(text(await build.handler({ csv_path: fixturePath('links.csv') })), /disabled on this server/);
    });
  } finally { cleanup(); }
});

test('build: large input is truncated in text (50) and structured data (200)', async () => {
  const rows = Array.from({ length: 600 }, (_, i) => row({ campaign: `c${i}` }));
  const r = await build.handler({ rows });
  const s = r.structuredContent;
  assert.equal(s.summary.total, 600);
  assert.equal(s.totalLinks, 600);
  assert.equal(s.truncated, true);
  assert.equal(s.links.length, 200);
  assert.equal(s.csv.split('\r\n').length, 201);
  assert.match(text(r), /\.\.\. 550 more/);
  assert.equal(text(r).split('\n').filter((l) => /^\d+\. \[/.test(l)).length, 50);
  assert.equal(build.outputSchema.safeParse(s).success, true);
});

test('audit: text fixture reports real issues and list-level spelling variants', async () => {
  const r = await audit.handler({ text: fixture('urls.txt') });
  const s = r.structuredContent;
  assert.deepEqual(s.summary, { total: 3, ok: 1, warnings: 1, errors: 1 });
  assert.deepEqual(s.results.map((x) => x.status), ['ok', 'warning', 'error']);
  const codes = s.results[2].issues.map((i) => i.code);
  assert.ok(codes.includes('fragment_before_query'));
  assert.ok(codes.includes('missing_utm_medium'));
  assert.ok(s.results[1].issues.some((i) => i.code === 'uppercase_value'));
  assert.equal(s.results[1].channel, 'Email');
  assert.ok(s.listIssues.some((i) => i.code === 'spelling_variants'));
  assert.match(text(r), /^Audited 3 URLs: 1 ok, 1 with warnings, 1 with errors\./);
  assert.equal(audit.outputSchema.safeParse(s).success, true);
});

test('audit: urls array, text and file_path agree; CSV with a url column works', async () => {
  const lines = fixture('urls.txt').split('\n').filter(Boolean);
  const a = await audit.handler({ urls: lines });
  const b = await audit.handler({ text: fixture('urls.txt') });
  const c = await audit.handler({ file_path: fixturePath('urls.txt') });
  assert.deepEqual(a.structuredContent, b.structuredContent);
  assert.deepEqual(a.structuredContent, c.structuredContent);
  const csv = await audit.handler({ text: 'url,note\n"https://a.com/?utm_source=google&utm_medium=cpc&utm_campain=x",hi\n' });
  const codes = csv.structuredContent.results[0].issues.map((i) => i.code);
  assert.ok(codes.includes('utm_key_typo'));
  assert.ok(codes.includes('missing_utm_campaign'));
});

test('audit: convention allowed lists change the outcome; default lists apply like the CLI', async () => {
  const u = 'https://a.com/?utm_source=tiktok&utm_medium=cpc&utm_campaign=x';
  const def = await audit.handler({ urls: [u] });
  assert.equal(def.structuredContent.results[0].status, 'ok'); // tiktok is in the default list
  const custom = await audit.handler({ urls: [u], convention: { allowedSources: ['google'], enforceAllowed: 'error' } });
  assert.equal(custom.structuredContent.results[0].status, 'error');
  const off = await audit.handler({ urls: [u], convention: { allowedSources: ['google'], enforceAllowed: 'off' } });
  assert.equal(off.structuredContent.results[0].status, 'ok');
});

test('audit: errors for no input, two inputs, CSV without url column, no URLs', async () => {
  assert.match(text(await audit.handler({})), /No input.*urls, text, file_path/);
  assert.match(text(await audit.handler({ urls: ['a'], text: 'b' })), /Several inputs/);
  assert.match(text(await audit.handler({ text: 'link,x\nhttps://a.com,1' })), /^(?!.*no url column)/s); // "link" is an accepted alias
  const noCol = await audit.handler({ text: 'url\tfoo\n', convention: {} });
  assert.equal(noCol.isError, true);
  assert.match(text(noCol), /No URLs found/);
  assert.match(text(await audit.handler({ file_path: '/nope/missing.txt' })), /file not found/);
});

test('audit: truncation caps structured results at 200', async () => {
  const urls = Array.from({ length: 520 }, (_, i) => `https://a.com/?utm_source=google&utm_medium=cpc&utm_campaign=c${i}`);
  const r = await audit.handler({ urls });
  assert.equal(r.structuredContent.truncated, true);
  assert.equal(r.structuredContent.results.length, 200);
  assert.equal(r.structuredContent.totalUrls, 520);
  assert.equal(r.structuredContent.summary.total, 520);
  assert.equal(audit.outputSchema.safeParse(r.structuredContent).success, true);
});

test('build: Excel "sep=;" first line is stripped and the semicolon CSV builds exactly one link', async () => {
  const r = await build.handler({ csv: 'sep=;\nurl;source;medium;campaign\nhttps://a.com;g;cpc;x\n' });
  assert.equal(r.isError, undefined);
  assert.equal(r.structuredContent.summary.total, 1);
  assert.equal(r.structuredContent.links[0].taggedUrl, 'https://a.com/?utm_source=g&utm_medium=cpc&utm_campaign=x');
  const { dir, cleanup } = scratch();
  try {
    fs.writeFileSync(path.join(dir, 's.csv'), '﻿sep=;\r\nurl;source;medium;campaign\r\nhttps://a.com;g;cpc;x\r\n');
    const f = await build.handler({ csv_path: path.join(dir, 's.csv') });
    assert.equal(f.structuredContent.summary.total, 1);
  } finally { cleanup(); }
});
