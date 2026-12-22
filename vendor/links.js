/*!
 * Campaign Link Builder - core logic (UMD, no dependencies, no DOM, no network).
 * Browser global: CampaignLinks.  Node: require('./links.js').
 * MIT licensed.
 *
 * Design notes
 * - Query strings are handled as raw strings, not through URLSearchParams,
 *   because the URL class silently "fixes" the very things an audit has to
 *   report (duplicate keys, '+' vs %20, '#' before '?', bad % escapes).
 * - The WHATWG URL class is only used to decide whether a URL is valid.
 * - Every issue has a stable snake_case `code`; messages are for humans.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CampaignLinks = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- defaults

  const DEFAULT_CONVENTION = {
    separator: '-', // replaces whitespace runs; '-' or '_'
    lowercase: true,
    allowedSources: [
      'google', 'bing', 'yahoo', 'duckduckgo', 'facebook', 'instagram', 'linkedin',
      'twitter', 'x', 'youtube', 'tiktok', 'pinterest', 'reddit', 'snapchat',
      'newsletter', 'email', 'sms', 'partner'
    ],
    allowedMediums: [
      'cpc', 'ppc', 'paid_social', 'paid-social', 'email', 'social', 'organic',
      'referral', 'display', 'cpm', 'affiliate', 'video', 'sms', 'push', 'audio'
    ],
    enforceAllowed: 'warn' // 'warn' | 'error' | 'off'
  };

  const UTM_FIELDS = ['source', 'medium', 'campaign', 'term', 'content', 'id'];
  const REQUIRED = ['source', 'medium', 'campaign'];
  // Parameters GA4 understands. Used to tell a typo (utm_campain) from a custom key.
  const GA_KEYS = new Set([
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
    'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic'
  ]);

  function toList(v) {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') return v.split(/[\n,]+/);
    return null;
  }

  function cleanList(v, fallback) {
    const list = toList(v);
    if (!list) return fallback.slice();
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const s = String(item).trim().toLowerCase();
      if (s && !seen.has(s)) { seen.add(s); out.push(s); }
    }
    return out;
  }

  /** Merge a partial convention with the defaults and validate every field. */
  function normalizeConvention(partial) {
    const p = partial && typeof partial === 'object' ? partial : {};
    const d = DEFAULT_CONVENTION;
    return {
      separator: p.separator === '_' || p.separator === '-' ? p.separator : d.separator,
      lowercase: typeof p.lowercase === 'boolean' ? p.lowercase : d.lowercase,
      allowedSources: cleanList(p.allowedSources, d.allowedSources),
      allowedMediums: cleanList(p.allowedMediums, d.allowedMediums),
      enforceAllowed: ['warn', 'error', 'off'].includes(p.enforceAllowed) ? p.enforceAllowed : d.enforceAllowed
    };
  }

  // ------------------------------------------------------------------ helpers

  function issue(code, severity, message, field) {
    const i = { code, severity, message };
    if (field) i.field = field;
    return i;
  }

  function lc(v) { return v == null ? '' : String(v).toLowerCase().trim(); }

  /** decodeURIComponent that never throws. */
  function safeDecode(str) {
    try { return { value: decodeURIComponent(str), ok: true }; } catch (e) { return { value: str, ok: false }; }
  }

  function levenshtein(a, b) {
    const prev = [];
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      let diag = prev[0];
      prev[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const tmp = prev[j];
        prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
        diag = tmp;
      }
    }
    return prev[b.length];
  }

  function nearestGaKey(key) {
    let best = null;
    // Short keys (utm_cid, utm_ad) are often legitimate third-party params: allow 1 edit only.
    let bestDist = key.length < 10 ? 2 : 3;
    for (const k of GA_KEYS) {
      const d = levenshtein(key, k);
      if (d < bestDist) { bestDist = d; best = k; }
    }
    return best;
  }

  // ------------------------------------------------------------- normalising

  /** Trim, turn whitespace into the separator, lowercase, tidy repeated separators. */
  function normalizeValue(value, convention) {
    return normalizeWith(value, normalizeConvention(convention));
  }

  // Same, for a convention that is already normalised (avoids re-validating per cell).
  function normalizeWith(value, c) {
    let v = value == null ? '' : String(value).trim();
    v = v.replace(/\s+/g, c.separator);
    if (c.lowercase) v = v.toLowerCase();
    const sep = c.separator === '_' ? '_' : '-';
    v = v.replace(sep === '_' ? /_{2,}/g : /-{2,}/g, sep);
    const edge = sep === '_' ? /^_+|_+$/g : /^-+|-+$/g;
    return v.replace(edge, '');
  }

  // ---------------------------------------------------------------- parsing

  const HEADER_ALIASES = {
    url: 'url', 'base url': 'url', link: 'url', 'landing page': 'url',
    'landing page url': 'url', 'destination url': 'url',
    source: 'source', 'utm source': 'source',
    medium: 'medium', 'utm medium': 'medium',
    campaign: 'campaign', 'utm campaign': 'campaign', 'campaign name': 'campaign',
    term: 'term', 'utm term': 'term', keyword: 'term',
    content: 'content', 'utm content': 'content',
    id: 'id', 'utm id': 'id'
  };
  const HEADERLESS_ORDER = ['url', 'source', 'medium', 'campaign', 'term', 'content'];

  function headerKey(h) {
    return String(h).replace(/^﻿/, '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  }

  /** Count tab/comma/semicolon on the first non-empty line, ignoring quoted text. */
  function detectDelimiter(text) {
    let tab = 0, comma = 0, semi = 0, inQ = false, seenContent = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') inQ = !inQ;
      else if (!inQ) {
        if (ch === '\n' || ch === '\r') { if (seenContent) break; }
        else {
          seenContent = true;
          if (ch === '\t') tab++; else if (ch === ',') comma++; else if (ch === ';') semi++;
        }
      }
    }
    if (tab > 0) return '\t'; // pasted from Sheets / Excel
    return semi > comma ? ';' : ',';
  }

  /** RFC 4180 tokenizer (quotes, "" escapes, quoted newlines, CRLF/LF/CR). */
  function tokenize(text, delim, errors) {
    const records = [];
    let rec = [];
    let field = '';
    let inQ = false;
    let fieldStart = true;
    const endField = () => { rec.push(field.trim()); field = ''; fieldStart = true; };
    const endRecord = () => {
      endField();
      if (rec.some((c) => c !== '')) records.push(rec); // skip blank lines
      rec = [];
    };
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
        } else field += ch;
      } else if (ch === '"' && fieldStart) {
        inQ = true; fieldStart = false;
      } else if (ch === delim) {
        endField();
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        endRecord();
      } else {
        field += ch;
        if (ch !== ' ' && ch !== '\t') fieldStart = false;
      }
    }
    if (inQ) errors.push('Unterminated quote: the last cell was never closed.');
    if (field !== '' || rec.length) endRecord();
    return records;
  }

  /** Parse pasted spreadsheet text / CSV into row objects keyed url, source, medium, ... */
  function parseTable(text) {
    const errors = [];
    const src = (text == null ? '' : String(text)).replace(/^﻿/, '');
    const records = tokenize(src, detectDelimiter(src), errors);
    if (!records.length) return { headers: [], rows: [], errors };

    const first = records[0];
    const mapped = first.map((h) => HEADER_ALIASES[headerKey(h)] || null);
    let headers, dataRecords;
    if (mapped.some(Boolean)) {
      const seen = new Set();
      headers = first.map((h, i) => {
        const name = mapped[i] || headerKey(h).replace(/ /g, '_') || 'column_' + (i + 1);
        if (seen.has(name)) { errors.push('Duplicate column "' + name + '"; only the first is used.'); return null; }
        seen.add(name);
        return name;
      });
      dataRecords = records.slice(1);
    } else {
      headers = HEADERLESS_ORDER.slice();
      dataRecords = records; // first row is data
    }
    const rows = dataRecords.map((cells) => {
      const row = {};
      headers.forEach((h, i) => { if (h) row[h] = cells[i] == null ? '' : cells[i]; });
      return row;
    });
    return { headers: headers.filter(Boolean), rows, errors };
  }

  // ---------------------------------------------------------------- channels

  // Built-in site lists are a SUBSET of what GA4 uses; unknown sites fall through.
  const SEARCH_SITES = new Set(['google', 'bing', 'yahoo', 'duckduckgo', 'baidu', 'yandex', 'ecosia']);
  const SOCIAL_SITES = new Set([
    'facebook', 'instagram', 'linkedin', 'twitter', 'x', 't.co', 'pinterest', 'reddit',
    'tiktok', 'snapchat', 'threads', 'fb', 'ig', 'lnkd.in', 'x.com', 'fb.com', 'fb.me'
  ]);
  const VIDEO_SITES = new Set(['youtube', 'vimeo', 'twitch']);
  const PAID_MEDIUM = /^(.*cp.*|ppc|retargeting|paid.*)$/;
  const DISPLAY_MEDIUMS = new Set(['display', 'banner', 'expandable', 'interstitial', 'cpm']);
  const SOCIAL_MEDIUMS = new Set(['social', 'social-network', 'social-media', 'sm', 'social network', 'social media']);
  const REFERRAL_MEDIUMS = new Set(['referral', 'app', 'link']);
  // GA4's Email rule is an exact match on source or medium.
  const EMAIL_RE = /^(email|e-mail|e_mail|e mail)$/;
  // Values that look like email but may not match the exact rule above.
  const EMAIL_LIKE = /e[-_ ]?mail|newsletter/;

  /** "facebook" and "m.facebook.com" both match the facebook entry. */
  // Match a source against a site list: the exact value, or a host whose site name
  // (the label before the public suffix, e.g. "facebook" in m.facebook.com or google.co.in)
  // is on the list. Short names (x, fb, ig) only match exactly or as a listed host such as x.com,
  // so x.org or ig.example.com are not mistaken for social sites.
  function siteMatch(source, set) {
    if (!source) return false;
    if (set.has(source)) return true;
    const host = source.replace(/^(www|m|l|lm|mobile)\./, '');
    if (set.has(host)) return true;
    const labels = host.split('.').filter(Boolean);
    if (labels.length < 2) return false;
    let i = labels.length - 2;
    if (labels.length >= 3 && /^(co|com|org|net|ac|gov|edu)$/.test(labels[i])) i--;
    const name = labels[i];
    return name.length >= 4 && set.has(name);
  }

  /**
   * Best-effort GA4 default channel group for a source/medium pair
   * (simplified; rule order follows Google's documented order, and
   * campaign-name based "Cross-network" is not modelled).
   */
  function classifyChannel(source, medium) {
    const s = lc(source);
    const m = lc(medium);
    if (!s && !m) return 'Unassigned';
    if (s === '(direct)' && (m === '(none)' || m === '(not set)')) return 'Direct';
    const search = siteMatch(s, SEARCH_SITES);
    const social = siteMatch(s, SOCIAL_SITES);
    const video = siteMatch(s, VIDEO_SITES);
    const paid = PAID_MEDIUM.test(m);
    if (paid && search) return 'Paid Search';
    if (paid && social) return 'Paid Social';
    if (paid && video) return 'Paid Video';
    if (DISPLAY_MEDIUMS.has(m)) return 'Display';
    if (paid) return 'Paid Other';
    if (social || SOCIAL_MEDIUMS.has(m)) return 'Organic Social';
    if (video || /video/.test(m)) return 'Organic Video';
    if (search || m === 'organic') return 'Organic Search';
    if (REFERRAL_MEDIUMS.has(m)) return 'Referral';
    if (EMAIL_RE.test(s) || EMAIL_RE.test(m)) return 'Email';
    if (m === 'affiliate') return 'Affiliates';
    if (m === 'audio') return 'Audio';
    if (s === 'sms' || m === 'sms') return 'SMS';
    if (/push$/.test(m) || /mobile|notification/.test(m) || s === 'firebase') return 'Mobile Push Notifications';
    return 'Unassigned';
  }

  /** GA4 grouping-risk warnings for a source/medium pair. */
  function checkChannel(source, medium) {
    const s = lc(source);
    const m = lc(medium);
    if (!s || !m) return [];
    const channel = classifyChannel(s, m);
    if ((EMAIL_LIKE.test(s) || EMAIL_LIKE.test(m)) && channel !== 'Email') {
      return [issue('channel_email_mismatch', 'warning',
        '"' + s + ' / ' + m + '" looks like email, but GA4 may group it as ' + channel +
        '. GA4 only counts an exact "email" source or medium as Email; use medium "email".', 'medium')];
    }
    if (channel === 'Unassigned') {
      return [issue('channel_unassigned', 'warning',
        'GA4 may file "' + s + ' / ' + m + '" under Unassigned. Use a standard medium such as cpc, email, social or referral.', 'medium')];
    }
    if (channel === 'Paid Other') {
      return [issue('channel_paid_other', 'info',
        'Paid medium with source "' + s + '" may land in Paid Other, not Paid Search or Paid Social.', 'medium')];
    }
    return [];
  }

  // ------------------------------------------------------------------- URLs

  /**
   * Validate a base URL. Adds https:// to bare domains. Pushes issues and
   * returns { href, url } or null when the URL is unusable.
   */
  function prepareUrl(raw, issues) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) { issues.push(issue('missing_url', 'error', 'Add a landing page URL.', 'url')); return null; }
    if (/^(javascript|data|mailto|tel|file|ftp):/i.test(s)) {
      issues.push(issue('invalid_url_protocol', 'error', 'Only http and https links can be tagged.', 'url'));
      return null;
    }
    if (s.startsWith('//')) {
      s = 'https:' + s;
      issues.push(issue('url_scheme_added', 'info', 'No protocol given; assumed https://.', 'url'));
    } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      s = 'https://' + s;
      issues.push(issue('url_scheme_added', 'info', 'No protocol given; assumed https://.', 'url'));
    }
    let u;
    try { u = new URL(s); } catch (e) {
      issues.push(issue('invalid_url', 'error', 'This is not a valid URL. Check for typos.', 'url'));
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      issues.push(issue('invalid_url_protocol', 'error', 'Only http and https links can be tagged.', 'url'));
      return null;
    }
    const host = u.hostname;
    if (!host.includes('.') && host !== 'localhost' && host[0] !== '[') {
      issues.push(issue('invalid_url', 'error', 'The domain looks incomplete (no dot).', 'url'));
      return null;
    }
    if (u.protocol === 'http:') {
      issues.push(issue('url_not_https', 'warning', 'Link uses http://. Use https:// (an http-to-https redirect may drop the tags if it is set up badly).', 'url'));
    }
    if (/\s/.test(s)) {
      issues.push(issue('url_whitespace', 'warning', 'URL contains spaces. Remove them or encode as %20.', 'url'));
    }
    return { href: s, url: u };
  }

  /** Split a URL string into base, raw query (no '?') and fragment (null if none). */
  function splitUrl(href) {
    let base = href;
    let fragment = null;
    const h = base.indexOf('#');
    if (h >= 0) { fragment = base.slice(h + 1); base = base.slice(0, h); }
    let query = '';
    const q = base.indexOf('?');
    if (q >= 0) { query = base.slice(q + 1); base = base.slice(0, q); }
    return { base, query, fragment };
  }

  // ------------------------------------------------------------------ build

  function makeLists(conv) {
    return { sources: new Set(conv.allowedSources), mediums: new Set(conv.allowedMediums) };
  }

  function checkAllowed(field, value, set, mode, issues) {
    if (!value || mode === 'off' || !set.size) return;
    if (!set.has(value.toLowerCase())) {
      issues.push(issue(field + '_not_allowed', mode === 'error' ? 'error' : 'warning',
        '"' + value + '" is not on your allowed ' + field + ' list.', field));
    }
  }

  function field(row, name) {
    const v = row[name] != null ? row[name] : row['utm_' + name];
    return v == null ? '' : String(v);
  }

  function buildOne(row, conv, lists) {
    row = row || {};
    const issues = [];
    const params = {};

    // 1. tag values
    for (const f of UTM_FIELDS) {
      const raw = field(row, f).trim();
      const norm = normalizeWith(raw, conv);
      if (!norm) {
        if (REQUIRED.includes(f)) issues.push(issue('missing_' + f, 'error', 'Add a ' + f + ' value.', f));
        continue;
      }
      if (norm !== raw) {
        issues.push(issue('value_normalized', 'info', f + ' changed from "' + raw + '" to "' + norm + '".', f));
      }
      params['utm_' + f] = norm;
    }
    checkAllowed('source', params.utm_source, lists.sources, conv.enforceAllowed, issues);
    checkAllowed('medium', params.utm_medium, lists.mediums, conv.enforceAllowed, issues);

    // 2. base URL
    const prep = prepareUrl(field(row, 'url'), issues);
    let tagged = null;
    if (prep) {
      const hasError = issues.some((i) => i.severity === 'error');
      if (!hasError) {
        const parts = splitUrl(prep.href.replace(/\s/g, (c) => encodeURIComponent(c)));
        let base = parts.base;
        if (/^https?:\/\/[^/]+$/i.test(base)) base += '/'; // bare domain -> add root path
        const kept = [];
        const replaced = new Set();
        for (const pair of parts.query.split('&')) {
          if (!pair) continue;
          const eq = pair.indexOf('=');
          const key = safeDecode((eq < 0 ? pair : pair.slice(0, eq)).replace(/\+/g, ' ')).value.toLowerCase();
          const m = /^utm_(source|medium|campaign|term|content|id)$/.exec(key);
          if (m && params[key] !== undefined) replaced.add(m[1]); // new value wins
          else kept.push(pair);
        }
        for (const f of replaced) {
          issues.push(issue('existing_utm_replaced', 'warning',
            'The URL already had utm_' + f + '; it was replaced by the new value.', f));
        }
        try {
          const tags = UTM_FIELDS.filter((f) => params['utm_' + f] !== undefined)
            .map((f) => 'utm_' + f + '=' + encodeURIComponent(params['utm_' + f]));
          tagged = base + '?' + kept.concat(tags).join('&') + (parts.fragment !== null ? '#' + parts.fragment : '');
        } catch (e) {
          issues.push(issue('invalid_characters', 'error', 'A value contains characters that cannot be encoded.'));
        }
      }
    }

    // 3. channel
    let channel = '';
    if (params.utm_source && params.utm_medium) {
      channel = classifyChannel(params.utm_source, params.utm_medium);
      issues.push.apply(issues, checkChannel(params.utm_source, params.utm_medium));
    }
    if (issues.some((i) => i.severity === 'error')) { tagged = null; channel = ''; }
    return { input: row, url: tagged, params, channel, issues };
  }

  /** Build one tagged link. url is null when any error-level issue exists. */
  function buildLink(row, convention) {
    const conv = normalizeConvention(convention);
    return buildOne(row, conv, makeLists(conv));
  }

  function worst(issues) {
    let w = 'ok';
    for (const i of issues) {
      if (i.severity === 'error') return 'error';
      if (i.severity === 'warning') w = 'warning';
    }
    return w;
  }

  function summarize(results) {
    const s = { total: results.length, ok: 0, warnings: 0, errors: 0 };
    for (const r of results) {
      const w = worst(r.issues);
      if (w === 'error') s.errors++; else if (w === 'warning') s.warnings++; else s.ok++;
    }
    return s;
  }

  /**
   * Cross-row checks. items: [{ url, source, medium, campaign }] (values as used in the links).
   * Row numbers in the output are 1-based positions in the list.
   */
  function listLevelIssues(items) {
    const out = [];
    const byUrl = new Map();
    items.forEach((it, i) => {
      if (!it.url) return;
      if (!byUrl.has(it.url)) byUrl.set(it.url, []);
      byUrl.get(it.url).push(i + 1);
    });
    for (const [url, rows] of byUrl) {
      if (rows.length > 1) {
        out.push({ code: 'duplicate_url', severity: 'warning', rows, values: [url],
          message: 'The same link appears on rows ' + rows.join(', ') + '. Remove the duplicates.' });
      }
    }
    for (const f of ['source', 'medium', 'campaign']) {
      const byLower = new Map(); // lowercase -> Map(exact spelling -> rows)
      items.forEach((it, i) => {
        const v = it[f];
        if (!v) return;
        const k = v.toLowerCase();
        if (!byLower.has(k)) byLower.set(k, new Map());
        const g = byLower.get(k);
        if (!g.has(v)) g.set(v, []);
        g.get(v).push(i + 1);
      });
      const bySqueezed = new Map(); // "springsale" -> [lowercase variants]
      for (const [k, g] of byLower) {
        if (g.size > 1) {
          const rows = [].concat(...g.values()).sort((a, b) => a - b);
          out.push({ code: 'inconsistent_case', severity: 'warning', field: f, rows, values: [...g.keys()],
            message: 'The ' + f + ' is written with different capitalisation (' + [...g.keys()].join(' vs ') +
              '). GA4 reports them as separate rows.' });
        }
        const sq = k.replace(/[^\p{L}\p{N}]+/gu, '');
        if (!bySqueezed.has(sq)) bySqueezed.set(sq, []);
        bySqueezed.get(sq).push(k);
      }
      for (const variants of bySqueezed.values()) {
        if (variants.length > 1) {
          const rows = [].concat(...variants.map((k) => [].concat(...byLower.get(k).values()))).sort((a, b) => a - b);
          out.push({ code: 'spelling_variants', severity: 'warning', field: f, rows, values: variants,
            message: 'The ' + f + ' is spelled several ways (' + variants.join(' vs ') + '). Pick one.' });
        }
      }
    }
    return out;
  }

  /** Build many links. rows come from parseTable (or any array of row objects). */
  function buildLinks(rows, convention) {
    const conv = normalizeConvention(convention);
    const lists = makeLists(conv);
    const results = (rows || []).map((r) => buildOne(r, conv, lists));
    const listIssues = listLevelIssues(results.map((r) => ({
      url: r.url, source: r.params.utm_source, medium: r.params.utm_medium, campaign: r.params.utm_campaign
    })));
    return { results, summary: summarize(results), listIssues };
  }

  // ------------------------------------------------------------------ audit

  /** Inspect an existing URL's utm tags. Pass a convention to also check the allowed lists. */
  function auditUrl(input, convention) {
    const conv = convention ? normalizeConvention(convention) : null;
    const url = input == null ? '' : String(input).trim();
    const issues = [];
    const params = {};
    const prep = prepareUrl(url, issues);
    if (!prep) return { url, params, channel: '', issues };
    const s = prep.href;
    let { query, fragment } = splitUrl(s);

    // '#' before '?': the "query" lives inside the fragment, which browsers never send to GA4.
    const realQuery = s.indexOf('?') >= 0 && (s.indexOf('#') < 0 || s.indexOf('?') < s.indexOf('#'));
    if (!realQuery && fragment !== null) {
      const fq = fragment.indexOf('?');
      const fragQuery = fq >= 0 ? fragment.slice(fq + 1) : fragment;
      if (/(^|&)utm_/i.test(fragQuery)) {
        issues.push(issue('fragment_before_query', 'error',
          'The utm tags sit after the #, so GA4 will not see them. Put them in a ?query before the #.'));
        query = fragQuery;
      }
    }

    if (/&amp;utm_/i.test(query)) {
      issues.push(issue('html_entity_amp', 'error',
        'The link contains "&amp;" (copied from HTML). Replace each "&amp;" with "&".'));
      query = query.replace(/&amp;/gi, '&');
    }
    const groups = {}; // canonical key -> [{ raw, value }]
    let sawUtm = false;
    for (const pair of query.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const key = safeDecode((eq < 0 ? pair : pair.slice(0, eq)).replace(/\+/g, ' ')).value;
      const lower = key.toLowerCase();
      if (!lower.startsWith('utm')) continue;
      const raw = eq < 0 ? '' : pair.slice(eq + 1);
      const entry = { raw, value: safeDecode(raw.replace(/\+/g, ' ')).value };
      let canon = null;
      if (GA_KEYS.has(key)) canon = key;
      else if (GA_KEYS.has(lower)) {
        canon = lower;
        issues.push(issue('utm_key_case', 'warning', '"' + key + '" should be lowercase (' + lower + '); GA4 may not read it.', lower.slice(4)));
      } else {
        const norm = lower.replace(/^utm[-_.\s]*/, 'utm_'); // utm-source, utmsource
        const exact = GA_KEYS.has(norm);
        const sug = exact ? norm : nearestGaKey(norm);
        if (sug) {
          sawUtm = true;
          issues.push(issue('utm_key_typo', exact ? 'error' : 'warning',
            '"' + key + '" is not a GA4 parameter. Did you mean ' + sug + '?', sug.slice(4)));
        }
      }
      if (canon) {
        sawUtm = true;
        (groups[canon] = groups[canon] || []).push(entry);
      }
    }

    let reportedMalformed = false;
    for (const key of Object.keys(groups)) {
      const f = key.slice(4);
      const list = groups[key];
      if (list.length > 1) {
        issues.push(issue('duplicate_param', 'error', key + ' appears ' + list.length + ' times. Keep one.', f));
        if (new Set(list.map((e) => e.value)).size > 1) {
          issues.push(issue('conflicting_param', 'error', key + ' has different values (' +
            list.map((e) => '"' + e.value + '"').join(' vs ') + '). Reports may show either value.', f));
        }
      }
      params[key] = list[0].value;
      const seen = new Set();
      const once = (code, sev, msg) => { if (!seen.has(code)) { seen.add(code); issues.push(issue(code, sev, msg, f)); } };
      for (const e of list) {
        if (e.raw === '') { once('empty_param', REQUIRED.includes(f) ? 'error' : 'warning', key + ' is empty.'); continue; }
        if (/%(?![0-9a-f]{2})/i.test(e.raw)) {
          reportedMalformed = true;
          once('malformed_encoding', 'error', key + ' contains a broken % escape.');
        }
        if (/%25[0-9a-f]{2}/i.test(e.raw)) once('double_encoded', 'warning', key + ' looks double-encoded (%25xx). Encode once.');
        if (/\s/.test(e.value)) once('space_in_value', 'warning', key + ' contains spaces ("+" or %20). Use hyphens or underscores.');
        if (/["<>\\^`{|}]/.test(e.raw)) once('unencoded_chars', 'warning', key + ' contains characters that should be percent-encoded.');
        if (e.value !== e.value.toLowerCase()) once('uppercase_value', 'warning', key + ' has capital letters. GA4 treats "Email" and "email" as different values.');
      }
    }
    if (!reportedMalformed && /%(?![0-9a-f]{2})/i.test(s)) {
      issues.push(issue('malformed_encoding', 'warning', 'The URL contains a broken % escape.'));
    }

    if (!sawUtm) {
      issues.push(issue('no_utm_tags', 'info', 'No utm tags on this URL.'));
    } else {
      for (const f of REQUIRED) {
        if (!groups['utm_' + f]) issues.push(issue('missing_utm_' + f, 'error', 'utm_' + f + ' is missing.', f));
      }
    }

    if (conv) {
      const lists = makeLists(conv);
      checkAllowed('source', params.utm_source, lists.sources, conv.enforceAllowed, issues);
      checkAllowed('medium', params.utm_medium, lists.mediums, conv.enforceAllowed, issues);
    }

    let channel = '';
    if (params.utm_source && params.utm_medium) {
      channel = classifyChannel(params.utm_source, params.utm_medium);
      issues.push.apply(issues, checkChannel(params.utm_source, params.utm_medium));
    }
    return { url, params, channel, issues };
  }

  /** Audit many URLs: newline-separated text or an array of strings. */
  function auditUrls(input, convention) {
    const lines = Array.isArray(input) ? input : String(input == null ? '' : input).split(/\r?\n/);
    const urls = lines.map((l) => String(l == null ? '' : l).trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
    if (urls.length && /^(url|urls|link|links)$/i.test(urls[0])) urls.shift(); // pasted header row
    const results = urls.map((u) => auditUrl(u, convention));
    const listIssues = listLevelIssues(results.map((r) => ({
      url: r.url, source: r.params.utm_source, medium: r.params.utm_medium, campaign: r.params.utm_campaign
    })));
    return { results, summary: summarize(results), listIssues };
  }

  // -------------------------------------------------------------------- CSV

  /** RFC 4180 CSV (CRLF). Cells starting with = + - @ TAB CR get a leading ' (spreadsheet formula guard). */
  function toCSV(rows, columns) {
    const cell = (v) => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s) && !/^https?:\/\//i.test(s)) s = "'" + s;
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [columns.map(cell).join(',')];
    for (const r of rows || []) lines.push(columns.map((c) => cell(r[c])).join(','));
    return lines.join('\r\n');
  }

  return {
    DEFAULT_CONVENTION, normalizeConvention, parseTable, normalizeValue,
    classifyChannel, checkChannel, buildLink, buildLinks, auditUrl, auditUrls, toCSV
  };
});
