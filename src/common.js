import * as z from 'zod/v4';
import { MAX_TEXT_CHARS } from './inputs.js';

export const MAX_STRUCTURED_ROWS = 200;
export const MAX_TEXT_ITEMS = 50;

export const ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
});

export const textArg = (describe) => z.string().max(MAX_TEXT_CHARS).describe(describe);

export const pathArg = (describe) =>
  z.string().min(1).max(4096).describe(
    `${describe} Read-only; only .csv, .tsv and .txt files; size-capped; may be disabled or confined to a folder by the server operator.`
  );

/** Naming convention shared by build_campaign_links and audit_campaign_links (mirrors links.js normalizeConvention). */
export const conventionSchema = z
  .object({
    separator: z.enum(['-', '_']).optional().describe('Character that replaces spaces inside tag values. Default "-".'),
    lowercase: z.boolean().optional().describe('Lowercase every tag value. Default true (GA4 treats "Email" and "email" as different values).'),
    allowedSources: z.array(z.string().min(1).max(100)).max(500).optional()
      .describe('Allowed utm_source values (replaces the built-in list). Values outside it are flagged per enforceAllowed.'),
    allowedMediums: z.array(z.string().min(1).max(100)).max(500).optional()
      .describe('Allowed utm_medium values (replaces the built-in list).'),
    enforceAllowed: z.enum(['warn', 'error', 'off']).optional()
      .describe('What to do with sources/mediums outside the allowed lists: "warn" (default), "error" (no link is built) or "off".')
  })
  .strict()
  .describe('Optional naming convention. Omitted fields use the built-in defaults.');

export const issueSchema = z.looseObject({
  code: z.string(),
  severity: z.string(),
  message: z.string()
});

export function ok(text, structuredContent) {
  return { content: [{ type: 'text', text }], structuredContent };
}

/** Drop undefined so the object is plain JSON. */
export function clean(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function issueLine(i) {
  return `${i.severity}: ${i.message}`;
}

export function statusOf(issues) {
  if (issues.some((i) => i.severity === 'error')) return 'error';
  return issues.some((i) => i.severity === 'warning') ? 'warning' : 'ok';
}
