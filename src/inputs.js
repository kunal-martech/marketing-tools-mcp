// Shared helpers for tool inputs: "one of several sources" validation and safe, read-only file loading.
//
// Environment variables (read on every call):
//   MARKETING_TOOLS_MAX_BYTES      max size of any text input or file, default 5 MB
//   MARKETING_TOOLS_FILE_ROOT      if set, file paths must resolve (realpath) inside this directory
//   MARKETING_TOOLS_DISABLE_FILES  "1" disables every *_path input
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
export const ALLOWED_EXTENSIONS = ['.csv', '.tsv', '.txt'];

export function getLimits(env = process.env) {
  const n = Number(env.MARKETING_TOOLS_MAX_BYTES);
  return {
    maxBytes: Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_BYTES,
    fileRoot: env.MARKETING_TOOLS_FILE_ROOT ? env.MARKETING_TOOLS_FILE_ROOT : null,
    filesDisabled: env.MARKETING_TOOLS_DISABLE_FILES === '1'
  };
}

/** Upper bound (in characters) for zod .max() on inline text; the byte check is done again at call time. */
export const MAX_TEXT_CHARS = getLimits().maxBytes;

const fail = (error) => ({ ok: false, error });

/** Names of the arguments the caller actually supplied (null/undefined count as absent). */
export function suppliedKeys(args, names) {
  return names.filter((k) => args && args[k] !== undefined && args[k] !== null);
}

/**
 * Require exactly one of `names`. Returns { ok:true, key } or { ok:false, error }.
 * `what` is a human label such as "the campaign data".
 */
export function pickSource(args, names, what = 'the data') {
  const given = suppliedKeys(args, names);
  if (given.length === 0) return fail(`No input for ${what}. Provide exactly one of: ${names.join(', ')}.`);
  if (given.length > 1) {
    return fail(`Several inputs for ${what} (${given.join(', ')}). Provide exactly one of: ${names.join(', ')}.`);
  }
  return { ok: true, key: given[0] };
}

/** Inline text must be non-empty and within the byte cap. */
export function checkInlineText(name, text, env = process.env) {
  if (typeof text !== 'string') return fail(`${name} must be a string.`);
  const { maxBytes } = getLimits(env);
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > maxBytes) return fail(`${name} is ${bytes} bytes, over the ${maxBytes}-byte limit (MARKETING_TOOLS_MAX_BYTES).`);
  const clean = stripBom(text);
  if (clean.trim() === '') return fail(`${name} is empty.`);
  return { ok: true, text: clean };
}

/** Strip a UTF-8 BOM and an Excel "sep=;" first line (the vendored parsers auto-detect the delimiter). */
export function stripBom(text) {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return t.replace(/^sep=.\r?\n/i, '');
}

function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Decode file bytes: UTF-8 (BOM stripped), UTF-16 with BOM, else Windows-1252 for older Excel CSVs. */
export function decodeBuffer(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: stripBom(new TextDecoder('utf-16le').decode(buf)), note: null };
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: stripBom(new TextDecoder('utf-16be').decode(buf)), note: null };
  try {
    return { text: stripBom(new TextDecoder('utf-8', { fatal: true }).decode(buf)), note: null };
  } catch {
    return {
      text: new TextDecoder('windows-1252').decode(buf),
      note: 'The file is not valid UTF-8, so it was read as Windows-1252. If letters look wrong, save it as "CSV UTF-8".'
    };
  }
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Read a text file under the safety rules. Read-only, extension allow-list, size cap checked with stat
 * before reading, optional root confinement, can be disabled entirely.
 * Returns { ok:true, text, note, path } or { ok:false, error }.
 */
export async function readTextFile(name, filePath, env = process.env) {
  const { maxBytes, fileRoot, filesDisabled } = getLimits(env);
  if (filesDisabled) {
    return fail(`${name}: file path inputs are disabled on this server (MARKETING_TOOLS_DISABLE_FILES=1). Pass the data inline instead.`);
  }
  if (typeof filePath !== 'string' || filePath.trim() === '') return fail(`${name} must be a non-empty path.`);
  if (filePath.includes('\0')) return fail(`${name} contains an invalid character.`);
  const given = filePath.trim();
  const ext = path.extname(given).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return fail(`${name}: only ${ALLOWED_EXTENSIONS.join(', ')} files can be read (got "${ext || 'no extension'}"). Export the data as CSV and try again.`);
  }
  const resolved = path.resolve(process.cwd(), expandHome(given));
  let real;
  try {
    real = await fs.promises.realpath(resolved);
  } catch (e) {
    return fail(`${name}: cannot open "${given}" (${e.code === 'ENOENT' ? 'file not found' : e.code || e.message}).`);
  }
  if (!ALLOWED_EXTENSIONS.includes(path.extname(real).toLowerCase())) {
    return fail(`${name}: "${given}" resolves to a file with a disallowed extension; only ${ALLOWED_EXTENSIONS.join(', ')} can be read.`);
  }
  if (fileRoot) {
    let realRoot;
    try {
      realRoot = await fs.promises.realpath(path.resolve(process.cwd(), fileRoot));
    } catch {
      return fail(`${name}: the configured MARKETING_TOOLS_FILE_ROOT does not exist.`);
    }
    if (!isInside(realRoot, real)) {
      return fail(`${name}: "${given}" is outside the allowed folder (MARKETING_TOOLS_FILE_ROOT=${fileRoot}).`);
    }
  }
  let buf;
  let fh;
  try {
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    fh = await fs.promises.open(real, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const st = await fh.stat();
    if (!st.isFile()) return fail(`${name}: "${given}" is not a regular file.`);
    if (st.size > maxBytes) {
      return fail(`${name}: "${given}" is ${st.size} bytes, over the ${maxBytes}-byte limit (MARKETING_TOOLS_MAX_BYTES).`);
    }
    // Bounded read: at most size + 1 bytes (size <= cap), so a file growing after the stat is detected, not slurped.
    const chunk = Buffer.allocUnsafe(st.size + 1);
    let filled = 0;
    while (filled < chunk.length) {
      const { bytesRead } = await fh.read(chunk, filled, chunk.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    if (filled > st.size) return fail(`${name}: "${given}" changed while it was being read; try again.`);
    buf = chunk.subarray(0, filled);
  } catch (e) {
    return fail(`${name}: cannot read "${given}" (${e.code || e.message}).`);
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
  if (buf.subarray(0, 2).toString('latin1') === 'PK') {
    return fail(`${name}: "${given}" looks like an Excel/zip file. Save it as "CSV UTF-8" first.`);
  }
  const { text, note } = decodeBuffer(buf);
  if (text.trim() === '') return fail(`${name}: "${given}" is empty.`);
  return { ok: true, text, note, path: real };
}

/**
 * Resolve one text source among inline keys and one path key.
 * Returns { ok:true, key, text, note } or { ok:false, error }.
 */
export async function resolveTextInput(args, { inline, pathKey, what }, env = process.env) {
  const picked = pickSource(args, [...inline, pathKey], what);
  if (!picked.ok) return picked;
  return loadPicked(args, picked.key, pathKey, env);
}

export async function loadPicked(args, key, pathKey, env = process.env) {
  if (key === pathKey) {
    const r = await readTextFile(key, args[key], env);
    return r.ok ? { ok: true, key, text: r.text, note: r.note } : r;
  }
  const r = checkInlineText(key, args[key], env);
  return r.ok ? { ok: true, key, text: r.text, note: null } : r;
}

/** Standard MCP error result. */
export function errorResult(message) {
  return { isError: true, content: [{ type: 'text', text: message }] };
}
