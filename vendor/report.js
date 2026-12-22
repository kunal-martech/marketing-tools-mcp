(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.SearchReportExplainer = factory(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------
  // ASSUMPTION: illustrative click-through-rate curve, not Google data.
  var EXPECTED_CTR_CURVE = [
    { position: 1, ctr: 0.28 },
    { position: 2, ctr: 0.15 },
    { position: 3, ctr: 0.10 },
    { position: 4, ctr: 0.07 },
    { position: 5, ctr: 0.05 },
    { position: 6, ctr: 0.04 },
    { position: 7, ctr: 0.03 },
    { position: 8, ctr: 0.025 },
    { position: 9, ctr: 0.02 },
    { position: 10, ctr: 0.018 },
    { position: '11-20', ctr: 0.01 }
  ];
  var BEYOND_CURVE_CTR = 0.005;
  var CURVE_NOTE = 'The expected click-through rate by position is an illustrative assumption used to flag pages that may under-perform. It is not Google data and varies by query type, device and search features.';

  var QUERY_KEYS = ['query', 'queries', 'top queries', 'search query', 'search queries'];
  var PAGE_KEYS = ['page', 'pages', 'top pages', 'url', 'urls', 'landing page', 'landing pages'];
  var CLICK_KEYS = ['clicks', 'click'];
  var IMPR_KEYS = ['impressions', 'impression', 'impr', 'impr.'];
  var CTR_KEYS = ['ctr', 'click-through rate', 'click through rate'];
  var POS_KEYS = ['position', 'average position', 'avg. position', 'avg position', 'avg. pos.'];

  // ---------------------------------------------------------------
  // Formatting helpers
  // ---------------------------------------------------------------
  function isNum(n) { return typeof n === 'number' && isFinite(n); }

  function formatNumber(n, decimals) {
    if (!isNum(n)) return 'n/a';
    var d = decimals || 0;
    var s = Math.abs(n).toFixed(d);
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    var out = parts.join('.');
    var negative = n < 0 && /[1-9]/.test(s);
    return (negative ? '-' : '') + out;
  }

  function formatPct(fraction, decimals) {
    if (!isNum(fraction)) return 'n/a';
    var d = decimals === undefined ? 1 : decimals;
    var s = (Math.abs(fraction) * 100).toFixed(d);
    var negative = fraction < 0 && /[1-9]/.test(s);
    return (negative ? '-' : '') + s + '%';
  }

  // ---------------------------------------------------------------
  // CSV / number parsing
  // ---------------------------------------------------------------
  function stripBom(text) {
    return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  }

  function detectDelimiter(text) {
    var counts = { '\t': 0, ',': 0, ';': 0 };
    var inQ = false;
    var started = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (c === '"') { inQ = !inQ; started = true; continue; }
      if (inQ) continue;
      if (c === '\n' || c === '\r') {
        if (started) break;
        continue;
      }
      if (c === ' ' ) continue;
      started = true;
      if (c in counts) counts[c]++;
    }
    var best = ',';
    var bestCount = counts[','];
    if (counts['\t'] > bestCount) { best = '\t'; bestCount = counts['\t']; }
    if (counts[';'] > bestCount) { best = ';'; bestCount = counts[';']; }
    return best;
  }

  function parseCSV(text) {
    if (typeof text !== 'string') return [];
    text = stripBom(text);
    var d = detectDelimiter(text);
    var rows = [];
    var row = [];
    var field = '';
    var inQ = false;
    var i = 0;
    var n = text.length;
    function endField() { row.push(field); field = ''; }
    function endRow() {
      endField();
      var blank = true;
      for (var k = 0; k < row.length; k++) { if (row[k].trim() !== '') { blank = false; break; } }
      if (!blank) rows.push(row);
      row = [];
    }
    while (i < n) {
      var c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"' && field.trim() === '') { inQ = true; field = ''; i++; continue; }
      if (c === d) { endField(); i++; continue; }
      if (c === '\r') { endRow(); i += text[i + 1] === '\n' ? 2 : 1; continue; }
      if (c === '\n') { endRow(); i++; continue; }
      field += c; i++;
    }
    if (field !== '' || row.length > 0) endRow();
    return rows;
  }

  function parseNumber(str, decimalComma) {
    if (typeof str === 'number') return isFinite(str) ? str : null;
    if (typeof str !== 'string') return null;
    var s = str.replace(/[   \s]/g, '').replace(/%$/, '');
    if (s === '' || s === '-') return null;
    if (decimalComma) s = s.replace(/\./g, '').replace(/,/g, '.');
    else s = s.replace(/,/g, '');
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
    var v = parseFloat(s);
    return isFinite(v) ? v : null;
  }

  function normHeader(h) {
    return stripBom(String(h)).replace(/[ \s]+/g, ' ').trim().toLowerCase();
  }

  function findCol(headers, names) {
    for (var i = 0; i < headers.length; i++) {
      if (names.indexOf(headers[i]) !== -1) return i;
    }
    return -1;
  }

  function parseTable(text, kind) {
    if (typeof text !== 'string' || text.trim() === '') {
      throw new Error('No data found. Paste or upload an export that includes a header row.');
    }
    var all = parseCSV(text);
    if (!all.length) throw new Error('No data found. Paste or upload an export that includes a header row.');
    var headers = all[0].map(normHeader);
    var qCol = findCol(headers, QUERY_KEYS);
    var pCol = findCol(headers, PAGE_KEYS);
    var keyCol;
    if (kind === 'queries') {
      if (qCol === -1) throw new Error(pCol !== -1 ? 'This looks like a pages export, but a queries export was expected.' : 'Could not find a Query column in the header. Expected a header like: Top queries, Clicks, Impressions, CTR, Position.');
      keyCol = qCol;
    } else if (kind === 'pages') {
      if (pCol === -1) throw new Error(qCol !== -1 ? 'This looks like a queries export, but a pages export was expected.' : 'Could not find a Page column in the header. Expected a header like: Top pages, Clicks, Impressions, CTR, Position.');
      keyCol = pCol;
    } else {
      if (qCol === -1 && pCol === -1) throw new Error('Could not recognise the header. Expected a first column named Top queries or Top pages, followed by Clicks, Impressions, CTR, Position.');
      if (qCol !== -1 && (pCol === -1 || qCol < pCol)) { kind = 'queries'; keyCol = qCol; } else { kind = 'pages'; keyCol = pCol; }
    }
    var cCol = findCol(headers, CLICK_KEYS);
    var iCol = findCol(headers, IMPR_KEYS);
    var posCol = findCol(headers, POS_KEYS);
    if (cCol === -1 || iCol === -1) {
      if (headers.some(function (h) { return /previous|difference|^last \d/.test(h); })) {
        throw new Error('This looks like a Compare-mode export (both periods in one file). Export each period separately: the current period first, then change the date range and export the previous period.');
      }
      throw new Error('Could not find the Clicks and Impressions columns in the header.');
    }

    // Decimal-comma exports (for example "3,2" or "12,5%" in European locales):
    // a position or CTR cell with a comma followed by 1-2 digits cannot be a thousands separator.
    var ctrCol = findCol(headers, CTR_KEYS);
    var decimalComma = false;
    var dcRe = /^\d+,\d{1,2}\s*%?$/;
    for (var z = 1; z < all.length && !decimalComma; z++) {
      var pc = posCol === -1 ? '' : String(all[z][posCol] || '').trim();
      var cc = ctrCol === -1 ? '' : String(all[z][ctrCol] || '').trim();
      if (dcRe.test(pc) || dcRe.test(cc)) decimalComma = true;
    }

    var warnings = [];
    if (decimalComma) warnings.push('Numbers in this file use a comma as the decimal mark (for example 3,2); they were read that way.');
    var skippedNoKey = 0;
    var nullMetric = 0;
    var dupes = 0;
    var map = Object.create(null);
    var order = [];
    for (var r = 1; r < all.length; r++) {
      var cells = all[r];
      var key = (cells[keyCol] || '').replace(/ /g, ' ').trim();
      if (!key) { skippedNoKey++; continue; }
      var clicks = parseNumber(cells[cCol], decimalComma);
      var impr = parseNumber(cells[iCol], decimalComma);
      var pos = posCol === -1 ? null : parseNumber(cells[posCol], decimalComma);
      if (clicks === null || impr === null) nullMetric++;
      if (clicks === null) clicks = 0;
      if (impr === null) impr = 0;
      var acc = map[key];
      if (!acc) {
        acc = map[key] = { key: key, clicks: clicks, impressions: impr, firstPos: pos, posNum: 0, posDen: 0, merged: false };
        order.push(acc);
        if (pos !== null) { acc.posNum = pos * impr; acc.posDen = impr; }
      } else {
        dupes++;
        acc.merged = true;
        acc.clicks += clicks;
        acc.impressions += impr;
        if (acc.firstPos === null) acc.firstPos = pos;
        if (pos !== null) { acc.posNum += pos * impr; acc.posDen += impr; }
      }
    }
    var rows = order.map(function (a) {
      var position;
      if (!a.merged) position = a.firstPos;
      else position = a.posDen > 0 ? a.posNum / a.posDen : a.firstPos;
      return {
        key: a.key,
        clicks: a.clicks,
        impressions: a.impressions,
        ctr: a.impressions > 0 ? a.clicks / a.impressions : null,
        position: position
      };
    });
    var label = kind === 'queries' ? 'query' : 'page';
    if (!rows.length) warnings.push('This ' + label + ' export has a header but no data rows. Check the date range and filters in Search Console.');
    if (skippedNoKey) warnings.push('Skipped ' + skippedNoKey + ' row(s) with no ' + label + ' value.');
    if (nullMetric) warnings.push(nullMetric + ' row(s) had missing clicks or impressions and were treated as 0.');
    if (dupes) warnings.push('Merged ' + dupes + ' duplicate ' + label + ' row(s) by summing clicks and impressions.');
    return { kind: kind, rows: rows, warnings: warnings };
  }

  // ---------------------------------------------------------------
  // Maths
  // ---------------------------------------------------------------
  function expectedCtr(position) {
    if (!isNum(position)) return null;
    var p = Math.round(position);
    if (p < 1) p = 1;
    if (p <= 10) return EXPECTED_CTR_CURVE[p - 1].ctr;
    if (p <= 20) return EXPECTED_CTR_CURVE[10].ctr;
    return BEYOND_CURVE_CTR;
  }

  function totals(rows) {
    var clicks = 0, impressions = 0, num = 0, den = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      clicks += r.clicks;
      impressions += r.impressions;
      if (r.impressions > 0 && isNum(r.position)) { num += r.position * r.impressions; den += r.impressions; }
    }
    return {
      clicks: clicks,
      impressions: impressions,
      ctr: impressions > 0 ? clicks / impressions : null,
      position: den > 0 ? num / den : null
    };
  }

  function delta(cur, prev) {
    if (!isNum(cur) || !isNum(prev)) return null;
    return cur - prev;
  }

  function metricCompare(cur, prev) {
    var change = delta(cur, prev);
    return {
      current: isNum(cur) ? cur : null,
      previous: isNum(prev) ? prev : null,
      change: change,
      pct: change !== null && prev !== 0 ? change / prev : null
    };
  }

  function compareTotals(cur, prev) {
    cur = cur || {}; prev = prev || {};
    var ctrChange = delta(cur.ctr, prev.ctr);
    var posChange = delta(cur.position, prev.position);
    return {
      clicks: metricCompare(cur.clicks, prev.clicks),
      impressions: metricCompare(cur.impressions, prev.impressions),
      ctr: {
        current: isNum(cur.ctr) ? cur.ctr : null,
        previous: isNum(prev.ctr) ? prev.ctr : null,
        changePts: ctrChange === null ? null : ctrChange * 100
      },
      position: {
        current: isNum(cur.position) ? cur.position : null,
        previous: isNum(prev.position) ? prev.position : null,
        change: posChange,
        improved: posChange === null ? null : posChange < 0
      }
    };
  }

  function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  function diffRows(curRows, prevRows) {
    var prevMap = Object.create(null);
    var i;
    for (i = 0; i < prevRows.length; i++) prevMap[prevRows[i].key] = prevRows[i];
    var seen = Object.create(null);
    var out = [];
    function entry(key, cur, prev) {
      return {
        key: key,
        current: cur,
        previous: prev,
        clickChange: (cur ? cur.clicks : 0) - (prev ? prev.clicks : 0),
        imprChange: (cur ? cur.impressions : 0) - (prev ? prev.impressions : 0),
        positionChange: cur && prev && isNum(cur.position) && isNum(prev.position) ? cur.position - prev.position : null,
        status: cur && prev ? 'both' : cur ? 'new' : 'lost'
      };
    }
    for (i = 0; i < curRows.length; i++) {
      var c = curRows[i];
      seen[c.key] = true;
      out.push(entry(c.key, c, prevMap[c.key] || null));
    }
    for (i = 0; i < prevRows.length; i++) {
      var p = prevRows[i];
      if (!seen[p.key]) out.push(entry(p.key, null, p));
    }
    return out;
  }

  function topMovers(diff, n) {
    n = n === undefined ? 10 : n;
    function cmp(sign) {
      return function (a, b) {
        if (a.clickChange !== b.clickChange) return sign * (b.clickChange - a.clickChange);
        var ai = Math.abs(a.imprChange), bi = Math.abs(b.imprChange);
        if (ai !== bi) return bi - ai;
        return cmpStr(a.key, b.key);
      };
    }
    var gainers = diff.filter(function (d) { return d.clickChange > 0; }).sort(cmp(1)).slice(0, n);
    var losers = diff.filter(function (d) { return d.clickChange < 0; }).sort(cmp(-1)).slice(0, n);
    return { gainers: gainers, losers: losers };
  }

  function newAndLost(diff, n) {
    n = n === undefined ? 20 : n;
    function sorter(side) {
      return function (a, b) {
        var x = a[side], y = b[side];
        if (x.clicks !== y.clicks) return y.clicks - x.clicks;
        if (x.impressions !== y.impressions) return y.impressions - x.impressions;
        return cmpStr(a.key, b.key);
      };
    }
    return {
      newItems: diff.filter(function (d) { return d.status === 'new'; }).sort(sorter('current')).slice(0, n),
      lostItems: diff.filter(function (d) { return d.status === 'lost'; }).sort(sorter('previous')).slice(0, n)
    };
  }

  // nearest-rank percentile on an ascending array
  function percentile(sortedAsc, p) {
    if (!sortedAsc.length) return 0;
    var idx = Math.ceil(p * sortedAsc.length) - 1;
    if (idx < 0) idx = 0;
    return sortedAsc[idx];
  }

  function median(sortedAsc) {
    var n = sortedAsc.length;
    if (!n) return 0;
    var m = n >> 1;
    return n % 2 ? sortedAsc[m] : (sortedAsc[m - 1] + sortedAsc[m]) / 2;
  }

  function sortedImpressions(rows) {
    return rows.map(function (r) { return r.impressions; }).sort(function (a, b) { return a - b; });
  }

  function almostPageOne(rows, opts) {
    opts = opts || {};
    var minPos = opts.minPos === undefined ? 8 : opts.minPos;
    var maxPos = opts.maxPos === undefined ? 20 : opts.maxPos;
    var n = opts.n === undefined ? 15 : opts.n;
    var minImpr = opts.minImpressions === undefined
      ? Math.max(100, percentile(sortedImpressions(rows), 0.75))
      : opts.minImpressions;
    return rows
      .filter(function (r) { return isNum(r.position) && r.position >= minPos && r.position <= maxPos && r.impressions >= minImpr; })
      .sort(function (a, b) { return b.impressions - a.impressions || cmpStr(a.key, b.key); })
      .slice(0, n);
  }

  function lowCtrPages(rows, opts) {
    opts = opts || {};
    var n = opts.n === undefined ? 15 : opts.n;
    var ratio = opts.ratio === undefined ? 0.5 : opts.ratio;
    var minImpr = opts.minImpressions === undefined
      ? Math.max(100, median(sortedImpressions(rows)))
      : opts.minImpressions;
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!isNum(r.position) || r.position > 20 || r.impressions < minImpr || r.impressions <= 0) continue;
      var exp = expectedCtr(r.position);
      var ctr = r.clicks / r.impressions;
      if (ctr < ratio * exp) {
        out.push({
          key: r.key,
          impressions: r.impressions,
          clicks: r.clicks,
          ctr: ctr,
          position: r.position,
          expectedCtr: exp,
          missedClicks: Math.round(r.impressions * exp - r.clicks)
        });
      }
    }
    out.sort(function (a, b) { return b.missedClicks - a.missedClicks || cmpStr(a.key, b.key); });
    return out.slice(0, n);
  }

  // ---------------------------------------------------------------
  // Report
  // ---------------------------------------------------------------
  function toTable(input, kind) {
    if (input === undefined || input === null || input === '') return null;
    if (typeof input === 'string') {
      if (input.trim() === '') return null;
      return parseTable(input, kind);
    }
    if (input && Array.isArray(input.rows)) return input;
    throw new Error('Unsupported input for ' + kind + ': expected CSV text or a parsed table.');
  }

  function buildReport(inputs, opts) {
    inputs = inputs || {};
    opts = opts || {};
    var topN = opts.topN === undefined ? 10 : opts.topN;
    var listN = opts.listN === undefined ? 20 : opts.listN;
    var cq = toTable(inputs.currentQueries, 'queries');
    var pq = toTable(inputs.previousQueries, 'queries');
    var cp = toTable(inputs.currentPages, 'pages');
    var pp = toTable(inputs.previousPages, 'pages');
    var hasQ = !!(cq && pq);
    var hasP = !!(cp && pp);
    if (!hasQ && !hasP) {
      throw new Error('Provide at least one complete pair: current and previous Queries, or current and previous Pages.');
    }
    var warnings = [];
    function collect(label, t) { if (t) t.warnings.forEach(function (w) { warnings.push(label + ': ' + w); }); }
    if (hasQ) { collect('Current queries', cq); collect('Previous queries', pq); }
    else if (cq || pq) warnings.push('Only one period of queries was provided, so the queries section was left out.');
    if (hasP) { collect('Current pages', cp); collect('Previous pages', pp); }
    else if (cp || pp) warnings.push('Only one period of pages was provided, so the pages section was left out.');

    var totalsSource = hasP ? 'pages' : 'queries';
    var curTot = totals(hasP ? cp.rows : cq.rows);
    var prevTot = totals(hasP ? pp.rows : pq.rows);

    var queries = null;
    if (hasQ) {
      var qd = diffRows(cq.rows, pq.rows);
      var qm = topMovers(qd, topN);
      var qn = newAndLost(qd, listN);
      queries = {
        gainers: qm.gainers,
        losers: qm.losers,
        newItems: qn.newItems,
        lostItems: qn.lostItems,
        almostPageOne: almostPageOne(cq.rows, { n: listN }),
        rowCount: { current: cq.rows.length, previous: pq.rows.length }
      };
    }
    var pages = null;
    if (hasP) {
      var pd = diffRows(cp.rows, pp.rows);
      var pm = topMovers(pd, topN);
      var pn = newAndLost(pd, listN);
      pages = {
        gainers: pm.gainers,
        losers: pm.losers,
        newItems: pn.newItems,
        lostItems: pn.lostItems,
        lowCtr: lowCtrPages(cp.rows, { n: listN }),
        rowCount: { current: cp.rows.length, previous: pp.rows.length }
      };
    }

    var caveats = [
      'Search Console exports are limited to 1,000 rows per table, so an item marked new or lost may simply have moved across that limit rather than appeared or disappeared.',
      'Search Console hides anonymised queries, so totals summed from queries understate the true site totals. Totals here come from the ' + totalsSource + ' export' + (hasP ? '.' : ', so treat them as a lower bound.'),
      CURVE_NOTE
    ];
    return {
      totalsSource: totalsSource,
      totals: compareTotals(curTot, prevTot),
      queries: queries,
      pages: pages,
      warnings: warnings,
      caveats: caveats
    };
  }

  // ---------------------------------------------------------------
  // Text output
  // ---------------------------------------------------------------
  function changePhrase(m, noun) {
    if (m.change === null) return noun + ' could not be compared';
    if (m.change === 0) return noun + ' stayed flat at ' + formatNumber(m.current);
    var dir = m.change > 0 ? 'rose' : 'fell';
    var s = noun + ' ' + dir + (m.pct !== null ? ' ' + formatPct(Math.abs(m.pct)) : '') + ' (from ' + formatNumber(m.previous) + ' to ' + formatNumber(m.current) + ')';
    if (m.pct === null) s += ', with no percentage because the previous figure was zero';
    return s;
  }

  function summaryText(report) {
    var t = report && report.totals;
    var noData = !t || ((t.clicks.current || 0) === 0 && (t.clicks.previous || 0) === 0 &&
      (t.impressions.current || 0) === 0 && (t.impressions.previous || 0) === 0);
    if (noData) {
      return {
        paragraph: 'There is not enough data to compare these two periods: both exports show no clicks and no impressions.',
        bullets: ['Not enough data. Check that the exports contain rows and cover the right date ranges.']
      };
    }
    var parts = [];
    parts.push('Compared with the previous period, ' + changePhrase(t.clicks, 'clicks from organic search') + ' and ' + changePhrase(t.impressions, 'impressions') + '.');
    var ctr = t.ctr;
    if (ctr.current !== null && ctr.previous !== null) {
      var pts = Math.abs(ctr.changePts);
      var ctrMove = formatPct(ctr.current) === formatPct(ctr.previous) ? 'was unchanged' :
        (ctr.changePts > 0 ? 'improved' : 'declined');
      parts.push('Click-through rate (CTR), the share of impressions that led to a click, ' + (ctrMove === 'was unchanged' ? 'was unchanged at ' + formatPct(ctr.current) :
        ctrMove + ' from ' + formatPct(ctr.previous) + ' to ' + formatPct(ctr.current) + ' (' + formatNumber(pts, pts < 0.05 ? 2 : 1) + ' percentage points)') + '.');
    } else {
      parts.push('Click-through rate (CTR), the share of impressions that led to a click, could not be calculated for both periods.');
    }
    var pos = t.position;
    if (pos.current !== null && pos.previous !== null) {
      if (formatNumber(pos.current, 1) === formatNumber(pos.previous, 1)) {
        parts.push('Average position was essentially unchanged at ' + formatNumber(pos.current, 1) + '.');
      } else {
        parts.push('Average position ' + (pos.improved ? 'improved' : 'slipped') + ' from ' + formatNumber(pos.previous, 1) + ' to ' + formatNumber(pos.current, 1) + ' (lower is better).');
      }
    }
    var bullets = [];
    function moverBullet(section, label, list, word) {
      if (!list.length) return;
      var top = list[0];
      bullets.push('Biggest ' + label + ' ' + word + ': "' + top.key + '" (' + (top.clickChange > 0 ? '+' : '-') + formatNumber(Math.abs(top.clickChange)) + ' clicks).');
    }
    if (report.queries) {
      var q = report.queries;
      if (!q.gainers.length && !q.losers.length) bullets.push('No query changed its click count between the periods.');
      moverBullet('queries', 'query', q.gainers, 'gain');
      moverBullet('queries', 'query', q.losers, 'loss');
      bullets.push(formatNumber(q.newItems.length) + ' new and ' + formatNumber(q.lostItems.length) + ' lost queries are listed in the full report (they may only have crossed the 1,000-row export limit).');
      if (q.almostPageOne.length) {
        bullets.push(formatNumber(q.almostPageOne.length) + ' high-impression queries sit at positions 8 to 20; the largest is "' + q.almostPageOne[0].key + '" at position ' + formatNumber(q.almostPageOne[0].position, 1) + '.');
      } else {
        bullets.push('No high-impression queries were found at positions 8 to 20.');
      }
    }
    if (report.pages) {
      var p = report.pages;
      if (!p.gainers.length && !p.losers.length) bullets.push('No page changed its click count between the periods.');
      moverBullet('pages', 'page', p.gainers, 'gain');
      moverBullet('pages', 'page', p.losers, 'loss');
      if (p.lowCtr.length) {
        var w = p.lowCtr[0];
        bullets.push(formatNumber(p.lowCtr.length) + ' page(s) get fewer clicks than the illustrative curve suggests; the largest gap is ' + w.key + ' (CTR ' + formatPct(w.ctr) + ' at position ' + formatNumber(w.position, 1) + ', about ' + formatNumber(w.missedClicks) + ' clicks short).');
      } else {
        bullets.push('No pages were flagged as having a low CTR for their position.');
      }
    }
    return { paragraph: parts.join(' '), bullets: bullets };
  }

  function mdCell(v) {
    return String(v === null || v === undefined ? '' : v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n|\r/g, ' ');
  }

  function mdTable(headers, rows) {
    if (!rows.length) return '_None._\n';
    var out = ['| ' + headers.join(' | ') + ' |', '| ' + headers.map(function () { return '---'; }).join(' | ') + ' |'];
    rows.forEach(function (r) { out.push('| ' + r.map(mdCell).join(' | ') + ' |'); });
    return out.join('\n') + '\n';
  }

  function moverRows(list) {
    return list.map(function (d) {
      return [d.key, d.previous ? formatNumber(d.previous.clicks) : '0', d.current ? formatNumber(d.current.clicks) : '0',
        (d.clickChange > 0 ? '+' : '') + formatNumber(d.clickChange),
        d.positionChange === null ? 'n/a' : (d.positionChange > 0 ? '+' : '') + formatNumber(d.positionChange, 1)];
    });
  }
  function listRows(list, side) {
    return list.map(function (d) {
      var r = d[side];
      return [d.key, formatNumber(r.clicks), formatNumber(r.impressions), formatPct(r.ctr), formatNumber(r.position, 1)];
    });
  }

  function toMarkdown(report) {
    var s = summaryText(report);
    var t = report.totals;
    var md = [];
    md.push('# Search performance report', '');
    md.push('## Summary', '', s.paragraph, '');
    s.bullets.forEach(function (b) { md.push('- ' + b); });
    md.push('', '## Totals', '', 'Source: ' + report.totalsSource + ' export.', '');
    md.push(mdTable(['Metric', 'Current', 'Previous', 'Change'], [
      ['Clicks', formatNumber(t.clicks.current), formatNumber(t.clicks.previous), t.clicks.change === null ? 'n/a' : (t.clicks.change > 0 ? '+' : '') + formatNumber(t.clicks.change) + (t.clicks.pct === null ? '' : ' (' + (t.clicks.pct > 0 ? '+' : '') + formatPct(t.clicks.pct) + ')')],
      ['Impressions', formatNumber(t.impressions.current), formatNumber(t.impressions.previous), t.impressions.change === null ? 'n/a' : (t.impressions.change > 0 ? '+' : '') + formatNumber(t.impressions.change) + (t.impressions.pct === null ? '' : ' (' + (t.impressions.pct > 0 ? '+' : '') + formatPct(t.impressions.pct) + ')')],
      ['CTR', formatPct(t.ctr.current), formatPct(t.ctr.previous), t.ctr.changePts === null ? 'n/a' : (t.ctr.changePts > 0 ? '+' : '') + formatNumber(t.ctr.changePts, 2) + ' pts'],
      ['Average position', formatNumber(t.position.current, 1), formatNumber(t.position.previous, 1), t.position.change === null ? 'n/a' : (t.position.change > 0 ? '+' : '') + formatNumber(t.position.change, 1)]
    ]));
    var moveHead = ['Key', 'Previous clicks', 'Current clicks', 'Change', 'Position change'];
    var listHead = ['Key', 'Clicks', 'Impressions', 'CTR', 'Position'];
    if (report.queries) {
      var q = report.queries;
      md.push('## Queries', '');
      md.push('### Top gainers', '', mdTable(moveHead, moverRows(q.gainers)));
      md.push('### Top losers', '', mdTable(moveHead, moverRows(q.losers)));
      md.push('### New queries', '', mdTable(listHead, listRows(q.newItems, 'current')));
      md.push('### Lost queries', '', mdTable(listHead, listRows(q.lostItems, 'previous')));
      md.push('### Almost on page one (positions 8 to 20)', '', mdTable(listHead, q.almostPageOne.map(function (r) { return [r.key, formatNumber(r.clicks), formatNumber(r.impressions), formatPct(r.ctr), formatNumber(r.position, 1)]; })));
    }
    if (report.pages) {
      var p = report.pages;
      md.push('## Pages', '');
      md.push('### Top gainers', '', mdTable(moveHead, moverRows(p.gainers)));
      md.push('### Top losers', '', mdTable(moveHead, moverRows(p.losers)));
      md.push('### New pages', '', mdTable(listHead, listRows(p.newItems, 'current')));
      md.push('### Lost pages', '', mdTable(listHead, listRows(p.lostItems, 'previous')));
      md.push('### Low click-through rate for their position', '', mdTable(['Key', 'Impressions', 'Clicks', 'CTR', 'Position', 'Expected CTR', 'Missed clicks'],
        p.lowCtr.map(function (r) { return [r.key, formatNumber(r.impressions), formatNumber(r.clicks), formatPct(r.ctr), formatNumber(r.position, 1), formatPct(r.expectedCtr), formatNumber(r.missedClicks)]; })));
    }
    md.push('## Notes and caveats', '');
    report.caveats.forEach(function (c) { md.push('- ' + c); });
    report.warnings.forEach(function (w) { md.push('- Warning: ' + w); });
    return md.join('\n') + '\n';
  }

  function csvCell(v) {
    if (v === null || v === undefined) return '';
    var s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCSV(report) {
    var cols = ['section', 'key', 'current_clicks', 'previous_clicks', 'click_change', 'current_impressions', 'previous_impressions', 'current_ctr', 'previous_ctr', 'current_position', 'previous_position', 'expected_ctr'];
    var lines = [cols.join(',')];
    function num(v) { return isNum(v) ? String(v) : ''; }
    function pct(v) { return isNum(v) ? formatPct(v, 2) : ''; }
    function pos(v) { return isNum(v) ? v.toFixed(2) : ''; }
    function add(section, key, cur, prev, clickChange, exp) {
      lines.push([
        csvCell(section), csvCell(key),
        num(cur ? cur.clicks : null), num(prev ? prev.clicks : null), num(clickChange),
        num(cur ? cur.impressions : null), num(prev ? prev.impressions : null),
        pct(cur ? cur.ctr : null), pct(prev ? prev.ctr : null),
        pos(cur ? cur.position : null), pos(prev ? prev.position : null),
        pct(exp)
      ].join(','));
    }
    var t = report.totals;
    add('totals', report.totalsSource,
      { clicks: t.clicks.current, impressions: t.impressions.current, ctr: t.ctr.current, position: t.position.current },
      { clicks: t.clicks.previous, impressions: t.impressions.previous, ctr: t.ctr.previous, position: t.position.previous },
      t.clicks.change, null);
    function diffSection(name, list) {
      list.forEach(function (d) { add(name, d.key, d.current, d.previous, d.clickChange, d.current ? expectedCtr(d.current.position) : null); });
    }
    function rowSection(name, list) {
      list.forEach(function (r) { add(name, r.key, r, null, null, expectedCtr(r.position)); });
    }
    if (report.queries) {
      diffSection('queries_gainers', report.queries.gainers);
      diffSection('queries_losers', report.queries.losers);
      diffSection('queries_new', report.queries.newItems);
      diffSection('queries_lost', report.queries.lostItems);
      rowSection('queries_almost_page_one', report.queries.almostPageOne);
    }
    if (report.pages) {
      diffSection('pages_gainers', report.pages.gainers);
      diffSection('pages_losers', report.pages.losers);
      diffSection('pages_new', report.pages.newItems);
      diffSection('pages_lost', report.pages.lostItems);
      report.pages.lowCtr.forEach(function (r) { add('pages_low_ctr', r.key, r, null, null, r.expectedCtr); });
    }
    return lines.join('\r\n') + '\r\n';
  }

  // ---------------------------------------------------------------
  // ZIP reader (stored + deflate, central directory)
  // ---------------------------------------------------------------
  var ZIP_HELP = 'Could not read this ZIP file here. Unzip the file and upload Queries.csv and Pages.csv.';

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined' || typeof Blob === 'undefined') {
      throw new Error(ZIP_HELP);
    }
    try {
      var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) {
      throw new Error(ZIP_HELP);
    }
  }

  async function readZip(buf) {
    var bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (!bytes || bytes.length < 22) throw new Error(ZIP_HELP);
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var eocd = -1;
    for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd === -1) throw new Error(ZIP_HELP);
    var count = dv.getUint16(eocd + 10, true);
    var pos = dv.getUint32(eocd + 16, true);
    var decoder = new TextDecoder('utf-8');
    var out = [];
    for (var e = 0; e < count; e++) {
      if (pos + 46 > bytes.length || dv.getUint32(pos, true) !== 0x02014b50) throw new Error(ZIP_HELP);
      var flags = dv.getUint16(pos + 8, true);
      var method = dv.getUint16(pos + 10, true);
      var compSize = dv.getUint32(pos + 20, true);
      var nameLen = dv.getUint16(pos + 28, true);
      var extraLen = dv.getUint16(pos + 30, true);
      var commentLen = dv.getUint16(pos + 32, true);
      var localOff = dv.getUint32(pos + 42, true);
      var name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;
      if (name.charAt(name.length - 1) === '/' || /(^|\/)(__MACOSX|\.DS_Store)/.test(name)) continue;
      if (!/\.(csv|tsv|txt)$/i.test(name)) continue;
      if (flags & 1) throw new Error('This ZIP file is encrypted. Unzip it and upload Queries.csv and Pages.csv.');
      if (dv.getUint32(localOff, true) !== 0x04034b50) throw new Error(ZIP_HELP);
      var start = localOff + 30 + dv.getUint16(localOff + 26, true) + dv.getUint16(localOff + 28, true);
      var raw = bytes.subarray(start, start + compSize);
      var data;
      if (method === 0) data = raw;
      else if (method === 8) data = await inflateRaw(raw);
      else throw new Error(ZIP_HELP);
      out.push({ name: name, text: decoder.decode(data) });
    }
    return out;
  }

  return {
    parseCSV: parseCSV,
    parseNumber: parseNumber,
    parseTable: parseTable,
    EXPECTED_CTR_CURVE: EXPECTED_CTR_CURVE,
    CURVE_NOTE: CURVE_NOTE,
    expectedCtr: expectedCtr,
    totals: totals,
    compareTotals: compareTotals,
    diffRows: diffRows,
    topMovers: topMovers,
    newAndLost: newAndLost,
    almostPageOne: almostPageOne,
    lowCtrPages: lowCtrPages,
    buildReport: buildReport,
    summaryText: summaryText,
    toMarkdown: toMarkdown,
    toCSV: toCSV,
    readZip: readZip,
    formatNumber: formatNumber,
    formatPct: formatPct
  };
});
