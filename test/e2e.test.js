import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT, fixture, fixturePath } from './helpers.js';

const SERVER = path.join(ROOT, 'bin', 'server.js');
let client;

before(async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER], stderr: 'pipe', cwd: ROOT });
  client = new Client({ name: 'e2e', version: '0.0.0' });
  await client.connect(transport);
});
after(async () => { await client.close(); });

const call = (name, args) => client.callTool({ name, arguments: args });

test('e2e: listTools returns exactly the four tools with schemas and read-only annotations', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(),
    ['audit_campaign_links', 'build_campaign_links', 'check_snippets', 'explain_search_report']);
  for (const t of tools) {
    assert.ok(t.title, t.name);
    assert.ok(t.description.length > 100, t.name);
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal(t.outputSchema.type, 'object', t.name);
    assert.equal(t.annotations.readOnlyHint, true, t.name);
    assert.equal(t.annotations.destructiveHint, false, t.name);
    assert.equal(t.annotations.idempotentHint, true, t.name);
    assert.equal(t.annotations.openWorldHint, false, t.name);
    for (const [k, v] of Object.entries(t.inputSchema.properties)) assert.ok(v.description, `${t.name}.${k} has a description`);
  }
  const info = client.getServerVersion();
  assert.equal(info.name, 'marketing-tools-mcp');
  assert.equal(info.version, '0.1.0');
});

test('e2e: build_campaign_links over stdio', async () => {
  const r = await call('build_campaign_links', { csv: fixture('links.csv'), convention: { separator: '_' } });
  assert.notEqual(r.isError, true);
  assert.match(r.content[0].text, /^Built 12 links: /);
  assert.equal(r.structuredContent.summary.total, 12);
  assert.equal(r.structuredContent.links[0].params.utm_term, 'project_software');
});

test('e2e: audit_campaign_links over stdio', async () => {
  const r = await call('audit_campaign_links', { file_path: fixturePath('urls.txt') });
  assert.match(r.content[0].text, /^Audited 3 URLs: 1 ok, 1 with warnings, 1 with errors\./);
  assert.deepEqual(r.structuredContent.summary, { total: 3, ok: 1, warnings: 1, errors: 1 });
});

test('e2e: check_snippets over stdio', async () => {
  const r = await call('check_snippets', { csv: fixture('snippets.csv'), brand: 'Acme Legal' });
  assert.match(r.content[0].text, /^Checked 7 pages/);
  assert.equal(r.structuredContent.summary.fail, 5);
  assert.equal(r.structuredContent.columns.title, 'Title');
});

test('e2e: explain_search_report over stdio', async () => {
  const r = await call('explain_search_report', {
    current_path: fixturePath('current-Pages.csv'), previous_path: fixturePath('previous-Pages.csv'), top: 3
  });
  assert.match(r.content[0].text, /fell 13\.0% \(from 11,241 to 9,778\)/);
  assert.equal(r.structuredContent.kind, 'pages');
  assert.equal(r.structuredContent.pages.gainers.length, 3);
});

test('e2e: bad input surfaces as isError results (SDK converts schema failures to tool errors)', async () => {
  const schemaFail = await call('build_campaign_links', { rows: 'nope' });
  assert.equal(schemaFail.isError, true);
  assert.match(schemaFail.content[0].text, /Input validation error.*rows/);
  const unknownKey = await call('build_campaign_links', { csv: 'x', convention: { sources: ['a'] } });
  assert.equal(unknownKey.isError, true);
  assert.match(unknownKey.content[0].text, /sources/);
  const enumFail = await call('explain_search_report', { current_csv: 'a', previous_csv: 'b', kind: 'both' });
  assert.equal(enumFail.isError, true);
  const none = await call('check_snippets', {});
  assert.equal(none.isError, true);
  assert.match(none.content[0].text, /No input/);
  assert.equal(none.structuredContent, undefined);
  const two = await call('audit_campaign_links', { urls: ['https://a.com'], text: 'https://b.com' });
  assert.equal(two.isError, true);
  assert.match(two.content[0].text, /Several inputs/);
  const unknownTool = await call('does_not_exist', {});
  assert.equal(unknownTool.isError, true);
  assert.match(unknownTool.content[0].text, /not found/);
});

test('e2e: stdout carries only JSON-RPC frames and the server exits cleanly when stdin closes', async () => {
  const child = spawn(process.execPath, [SERVER], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '0' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'check_snippets', arguments: { rows: [{ url: '/a', title: 'Hello world page title', description: 'x' }] } } });
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'build_campaign_links', arguments: {} } });
  await new Promise((resolve) => {
    const done = () => { clearInterval(t); clearTimeout(limit); resolve(); };
    const t = setInterval(() => { if (out.split('\n').filter(Boolean).length >= 4) done(); }, 20);
    const limit = setTimeout(done, 10000);
  });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  child.stdin.end();
  const { code } = await exited;
  assert.equal(code, 0);
  const lines = out.split('\n').filter(Boolean);
  assert.equal(lines.length, 4, out);
  for (const l of lines) {
    const msg = JSON.parse(l);
    assert.equal(msg.jsonrpc, '2.0');
    assert.ok('id' in msg);
  }
  assert.deepEqual(lines.map((l) => JSON.parse(l).id).sort(), [1, 2, 3, 4]);
  assert.match(err, /ready on stdio/);
});

test('e2e: SIGINT stops the server cleanly', async () => {
  const child = spawn(process.execPath, [SERVER], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  await new Promise((resolve) => child.stderr.on('data', (d) => { if (/ready/.test(String(d))) resolve(); }));
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  child.kill('SIGINT');
  const { code } = await exited;
  assert.equal(code, 0);
});

test('e2e: env limits reach the server process (files disabled)', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [SERVER], stderr: 'pipe', cwd: ROOT,
    env: { ...process.env, MARKETING_TOOLS_DISABLE_FILES: '1' }
  });
  const c = new Client({ name: 'e2e2', version: '0.0.0' });
  await c.connect(transport);
  try {
    const r = await c.callTool({ name: 'audit_campaign_links', arguments: { file_path: fixturePath('urls.txt') } });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /disabled on this server/);
  } finally { await c.close(); }
});
