#!/usr/bin/env node
// Times each handler on the test fixtures (median of N runs) and the end-to-end cold start (spawn -> listTools).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import * as build from '../src/tools/build_campaign_links.js';
import * as audit from '../src/tools/audit_campaign_links.js';
import * as snippets from '../src/tools/check_snippets.js';
import * as explain from '../src/tools/explain_search_report.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fx = (f) => fs.readFileSync(path.join(ROOT, 'test', 'fixtures', f), 'utf8');
const RUNS = Number(process.env.BENCH_RUNS) || 21;
const COLD_RUNS = Number(process.env.BENCH_COLD_RUNS) || 5;

const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

async function time(fn, runs) {
  await fn(); // warm-up
  const t = [];
  for (let i = 0; i < runs; i++) {
    const s = process.hrtime.bigint();
    await fn();
    t.push(Number(process.hrtime.bigint() - s) / 1e6);
  }
  return t;
}

const bigRows = Array.from({ length: 1000 }, (_, i) => ({
  url: `https://example.com/p${i}`, source: 'google', medium: 'cpc', campaign: `Campaign ${i % 50}`
}));
const bigSnips = Array.from({ length: 1000 }, (_, i) => ({
  url: `/p${i}`, title: `Product ${i} buying guide | Brand`, description: `Everything you need to know about product ${i}, with prices, sizes and delivery options explained.`
}));

const cases = [
  ['build_campaign_links (12-row csv)', () => build.handler({ csv: fx('links.csv') })],
  ['build_campaign_links (1000 rows)', () => build.handler({ rows: bigRows })],
  ['audit_campaign_links (3 urls)', () => audit.handler({ text: fx('urls.txt') })],
  ['check_snippets (7-row csv)', () => snippets.handler({ csv: fx('snippets.csv'), brand: 'Acme Legal' })],
  ['check_snippets (1000 rows)', () => snippets.handler({ rows: bigSnips })],
  ['explain_search_report (queries, 51 rows)', () => explain.handler({ current_csv: fx('current-Queries.csv'), previous_csv: fx('previous-Queries.csv') })],
  ['explain_search_report (pages, 22 rows)', () => explain.handler({ current_csv: fx('current-Pages.csv'), previous_csv: fx('previous-Pages.csv') })]
];

const rows = [];
for (const [label, fn] of cases) {
  const r = await fn();
  if (r.isError) throw new Error(`${label} returned an error: ${r.content[0].text}`);
  const t = await time(fn, RUNS);
  rows.push([label, `${median(t).toFixed(2)} ms`, `${Math.min(...t).toFixed(2)} ms`, `${Math.max(...t).toFixed(2)} ms`, String(RUNS)]);
}

const cold = [];
for (let i = 0; i < COLD_RUNS; i++) {
  const s = process.hrtime.bigint();
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'bin', 'server.js')], stderr: 'pipe', cwd: ROOT });
  const client = new Client({ name: 'bench', version: '0.0.0' });
  await client.connect(transport);
  await client.listTools();
  cold.push(Number(process.hrtime.bigint() - s) / 1e6);
  await client.close();
}
rows.push(['e2e cold start (spawn -> listTools)', `${median(cold).toFixed(2)} ms`, `${Math.min(...cold).toFixed(2)} ms`, `${Math.max(...cold).toFixed(2)} ms`, String(COLD_RUNS)]);

const head = ['benchmark', 'median', 'min', 'max', 'runs'];
const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
const line = (r) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  ');
console.log(`node ${process.version}`);
console.log(line(head));
console.log(w.map((n) => '-'.repeat(n)).join('  '));
rows.forEach((r) => console.log(line(r)));
