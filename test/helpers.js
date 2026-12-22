import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURES = path.join(ROOT, 'test', 'fixtures');
export const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
export const fixturePath = (name) => path.join(FIXTURES, name);

/** Scratch directory inside the project (never /tmp). Returns { dir, cleanup }. */
export function scratch() {
  const dir = fs.mkdtempSync(path.join(ROOT, 'test', '.tmp-'));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** Run fn with env vars set (undefined deletes), restoring afterwards. */
export async function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k];
  }
  try { return await fn(); } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
}

export const text = (r) => r.content[0].text;
