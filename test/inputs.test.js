import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pickSource, checkInlineText, readTextFile, getLimits, decodeBuffer, resolveTextInput } from '../src/inputs.js';
import { scratch, fixturePath, withEnv } from './helpers.js';

test('pickSource accepts exactly one source and rejects zero or several', () => {
  assert.deepEqual(pickSource({ csv: 'a' }, ['rows', 'csv', 'csv_path']), { ok: true, key: 'csv' });
  const none = pickSource({}, ['rows', 'csv'], 'the data');
  assert.equal(none.ok, false);
  assert.match(none.error, /No input for the data.*rows, csv/);
  const two = pickSource({ rows: [], csv: 'x' }, ['rows', 'csv']);
  assert.equal(two.ok, false);
  assert.match(two.error, /Several inputs.*rows, csv/);
  assert.equal(pickSource({ csv: null, rows: [1] }, ['rows', 'csv']).key, 'rows');
});

test('limits default to 5 MB and read env at call time', async () => {
  assert.equal(getLimits({}).maxBytes, 5 * 1024 * 1024);
  assert.equal(getLimits({ MARKETING_TOOLS_MAX_BYTES: '1000' }).maxBytes, 1000);
  assert.equal(getLimits({ MARKETING_TOOLS_MAX_BYTES: 'abc' }).maxBytes, 5 * 1024 * 1024);
  assert.equal(getLimits({ MARKETING_TOOLS_DISABLE_FILES: '1' }).filesDisabled, true);
  assert.equal(getLimits({ MARKETING_TOOLS_DISABLE_FILES: '0' }).filesDisabled, false);
});

test('inline text: byte cap counts bytes not characters, BOM stripped, empty rejected', () => {
  assert.equal(checkInlineText('csv', '﻿a,b', {}).text, 'a,b');
  assert.equal(checkInlineText('csv', '   \n', {}).ok, false);
  const env = { MARKETING_TOOLS_MAX_BYTES: '10' };
  assert.equal(checkInlineText('csv', 'abcdefghij', env).ok, true);
  const over = checkInlineText('csv', 'é'.repeat(6), env); // 6 chars, 12 bytes
  assert.equal(over.ok, false);
  assert.match(over.error, /12 bytes, over the 10-byte limit/);
});

test('file read: happy path for csv, strips BOM, relative path resolves against cwd', async () => {
  const r = await readTextFile('csv_path', fixturePath('links.csv'));
  assert.equal(r.ok, true);
  assert.match(r.text, /^url,source,medium,campaign/);
  const { dir, cleanup } = scratch();
  try {
    fs.writeFileSync(path.join(dir, 'bom.csv'), '﻿url,source\nx,y\n');
    const rel = path.relative(process.cwd(), path.join(dir, 'bom.csv'));
    const b = await readTextFile('csv_path', rel);
    assert.equal(b.ok, true);
    assert.equal(b.text.charCodeAt(0), 'u'.charCodeAt(0));
  } finally { cleanup(); }
});

test('file read: extension allow-list', async () => {
  const { dir, cleanup } = scratch();
  try {
    for (const f of ['x.json', 'x.xlsx', 'noext']) fs.writeFileSync(path.join(dir, f), 'a,b');
    for (const f of ['x.json', 'x.xlsx', 'noext']) {
      const r = await readTextFile('csv_path', path.join(dir, f));
      assert.equal(r.ok, false, f);
      assert.match(r.error, /only \.csv, \.tsv, \.txt files/);
    }
    fs.writeFileSync(path.join(dir, 'ok.TSV'), 'a\tb');
    assert.equal((await readTextFile('csv_path', path.join(dir, 'ok.TSV'))).ok, true);
  } finally { cleanup(); }
});

test('file read: symlink with allowed name pointing at a disallowed file is refused', async () => {
  const { dir, cleanup } = scratch();
  try {
    fs.writeFileSync(path.join(dir, 'secret.json'), '{}');
    fs.symlinkSync(path.join(dir, 'secret.json'), path.join(dir, 'link.csv'));
    const r = await readTextFile('csv_path', path.join(dir, 'link.csv'));
    assert.equal(r.ok, false);
    assert.match(r.error, /disallowed extension/);
  } finally { cleanup(); }
});

test('file read: size cap is checked with stat before reading', async () => {
  const { dir, cleanup } = scratch();
  try {
    const p = path.join(dir, 'big.csv');
    fs.writeFileSync(p, 'a,b\n' + '1,2\n'.repeat(100));
    const r = await readTextFile('csv_path', p, { MARKETING_TOOLS_MAX_BYTES: '100' });
    assert.equal(r.ok, false);
    assert.match(r.error, /over the 100-byte limit/);
    assert.equal((await readTextFile('csv_path', p, {})).ok, true);
  } finally { cleanup(); }
});

test('file read: non-regular, missing, empty and Excel files give clear errors', async () => {
  const { dir, cleanup } = scratch();
  try {
    fs.mkdirSync(path.join(dir, 'folder.csv'));
    assert.match((await readTextFile('csv_path', path.join(dir, 'folder.csv'))).error, /not a regular file/);
    assert.match((await readTextFile('csv_path', path.join(dir, 'nope.csv'))).error, /file not found/);
    fs.writeFileSync(path.join(dir, 'empty.csv'), '');
    assert.match((await readTextFile('csv_path', path.join(dir, 'empty.csv'))).error, /is empty/);
    fs.writeFileSync(path.join(dir, 'book.csv'), Buffer.from('PK\x03\x04junk', 'latin1'));
    assert.match((await readTextFile('csv_path', path.join(dir, 'book.csv'))).error, /Excel\/zip/);
  } finally { cleanup(); }
});

test('MARKETING_TOOLS_FILE_ROOT confines realpath, including via symlink and ..', async () => {
  const { dir, cleanup } = scratch();
  try {
    const root = path.join(dir, 'root');
    const outside = path.join(dir, 'outside');
    fs.mkdirSync(root); fs.mkdirSync(outside);
    fs.writeFileSync(path.join(root, 'in.csv'), 'a,b\n1,2');
    fs.writeFileSync(path.join(outside, 'out.csv'), 'a,b\n1,2');
    fs.symlinkSync(path.join(outside, 'out.csv'), path.join(root, 'sneaky.csv'));
    const env = { MARKETING_TOOLS_FILE_ROOT: root };
    assert.equal((await readTextFile('csv_path', path.join(root, 'in.csv'), env)).ok, true);
    for (const p of [path.join(outside, 'out.csv'), path.join(root, 'sneaky.csv'), path.join(root, '..', 'outside', 'out.csv')]) {
      const r = await readTextFile('csv_path', p, env);
      assert.equal(r.ok, false, p);
      assert.match(r.error, /outside the allowed folder/);
    }
  } finally { cleanup(); }
});

test('MARKETING_TOOLS_DISABLE_FILES=1 disables path inputs but not inline text', async () => {
  const env = { MARKETING_TOOLS_DISABLE_FILES: '1' };
  const r = await readTextFile('csv_path', fixturePath('links.csv'), env);
  assert.equal(r.ok, false);
  assert.match(r.error, /disabled on this server/);
  await withEnv(env, async () => {
    const viaResolve = await resolveTextInput({ csv_path: fixturePath('links.csv') }, { inline: ['csv'], pathKey: 'csv_path', what: 'x' });
    assert.equal(viaResolve.ok, false);
    const inline = await resolveTextInput({ csv: 'a,b\n1,2' }, { inline: ['csv'], pathKey: 'csv_path', what: 'x' });
    assert.equal(inline.ok, true);
  });
});

test('decodeBuffer handles UTF-8, UTF-16LE with BOM and falls back to Windows-1252', () => {
  assert.equal(decodeBuffer(Buffer.from('café', 'utf8')).text, 'café');
  const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a,b', 'utf16le')]);
  assert.equal(decodeBuffer(u16).text, 'a,b');
  const w = decodeBuffer(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  assert.equal(w.text, 'café');
  assert.match(w.note, /Windows-1252/);
});

test('the server never imports network modules', () => {
  const files = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p);
  });
  for (const d of ['src', 'bin', 'vendor']) walk(path.join(path.dirname(fixturePath('x')), '..', '..', d));
  assert.ok(files.length >= 10);
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /from ['"]node:(http|https|net|dgram|tls|http2)['"]|require\(['"](node:)?(http|https|net|dgram|tls|http2)['"]\)|\bfetch\(/, f);
  }
});

test('leading ~/ is expanded to the home directory', async () => {
  const os = await import('node:os');
  const { dir, cleanup } = scratch();
  try {
    const home = fs.mkdtempSync(path.join(dir, 'home-'));
    fs.writeFileSync(path.join(home, 'x.csv'), 'a,b\n1,2');
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = home; process.env.USERPROFILE = home;
    try {
      assert.equal(os.homedir(), home);
      const r = await readTextFile('csv_path', '~/x.csv');
      assert.equal(r.ok, true);
      assert.equal(r.path, fs.realpathSync(path.join(home, 'x.csv')));
      assert.match((await readTextFile('csv_path', '~/missing.csv')).error, /file not found/);
    } finally {
      for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    }
  } finally { cleanup(); }
});

test('sep= line is stripped from inline text and decoded buffers', () => {
  assert.equal(checkInlineText('csv', 'sep=,\r\na,b\n', {}).text, 'a,b\n');
  assert.equal(checkInlineText('csv', 'sep=;\na;b', {}).text, 'a;b');
  assert.equal(decodeBuffer(Buffer.from('sep=\t\na\tb', 'utf8')).text, 'a\tb');
});

test('file read: bounded read returns the exact file content', async () => {
  const { dir, cleanup } = scratch();
  try {
    const p = path.join(dir, 'x.csv');
    fs.writeFileSync(p, 'a,b\n1,2\n');
    const r = await readTextFile('csv_path', p);
    assert.equal(r.ok, true);
    assert.equal(r.text, 'a,b\n1,2\n');
  } finally { cleanup(); }
});
