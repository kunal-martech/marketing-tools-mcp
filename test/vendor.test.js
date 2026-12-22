import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from './helpers.js';

test('vendored files match the sha256 recorded in vendor/SOURCES.md', () => {
  const sources = fs.readFileSync(path.join(ROOT, 'vendor', 'SOURCES.md'), 'utf8');
  for (const f of ['links.js', 'checker.js', 'widths.js', 'report.js']) {
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'vendor', f))).digest('hex');
    assert.match(sources, new RegExp(`\\| ${f} \\|.*\\| ${sha} \\|`), f);
  }
  assert.match(sources, /e0771340b52d6abd362356709476e88db357d6f7/);
  assert.match(sources, /20a9706ce0368e33f68d36f282520ce54d84b59f/);
  assert.match(sources, /54d2673d7f53e5c98ff9ba1ba92ddc78680f81a0/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor', 'package.json'), 'utf8')), { type: 'commonjs' });
});
