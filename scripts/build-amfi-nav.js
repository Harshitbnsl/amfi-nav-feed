#!/usr/bin/env node
/**
 * Builds two AMFI NAV snapshots from official NAVAll.txt:
 *   - mf-nav-all.json     : human-readable metadata + latest (nav/date) + previous (prevNav/prevDate)
 *   - mf-nav-compact.json : ultra-compact { code: [nav, date, prevNav, prevDate] }
 *
 * Per-scheme previous-day tracking preserves each fund's own last trading day
 * across weekends, holidays, and liquid funds that update on different dates.
 */
const fs = require('node:fs');
const path = require('node:path');

const AMFI_URL = 'https://www.amfiindia.com/spages/NAVAll.txt';
const MON_MAP = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

function amfiDateToIso(raw) {
  const m = String(raw || '').trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (!m) return '';
  const mo = MON_MAP[m[2].toLowerCase()];
  if (!mo) return '';
  return `${m[3]}-${mo}-${String(m[1]).padStart(2, '0')}`;
}

function parseAmfiNavAllText(text, prevSnapshot = null) {
  const prevMap = (prevSnapshot && typeof prevSnapshot === 'object' && prevSnapshot.navs)
    ? prevSnapshot.navs
    : {};
  const all = {};
  const compact = {};
  let count = 0;
  let withPrev = 0;

  let isinIdx = 1;
  let nameIdx = 3;
  let planIdx = -1;
  let optionIdx = -1;
  let navIdx = -1;
  let dateIdx = -1;

  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line || line.indexOf(';') === -1) continue;
    const cols = line.split(';').map((c) => c.trim());
    if (navIdx === -1 && /scheme code/i.test(cols[0])) {
      const iIsin = cols.findIndex((c) => /isin div payout|isin growth/i.test(c));
      if (iIsin >= 0) isinIdx = iIsin;
      const iName = cols.findIndex((c) => /scheme name/i.test(c));
      if (iName >= 0) nameIdx = iName;
      planIdx = cols.findIndex((c) => /^plan$/i.test(c));
      optionIdx = cols.findIndex((c) => /^option$/i.test(c));
      navIdx = cols.findIndex((c) => /net asset value/i.test(c));
      dateIdx = cols.findIndex((c) => /^date$/i.test(c));
      continue;
    }
    if (cols.length < 6) continue;
    const code = cols[0];
    if (!/^\d{5,7}$/.test(code)) continue;
    const nCol = navIdx >= 0 && navIdx < cols.length ? navIdx : cols.length - 2;
    const dCol = dateIdx >= 0 && dateIdx < cols.length ? dateIdx : cols.length - 1;
    const navRaw = Number(cols[nCol]);
    const dateIso = amfiDateToIso(cols[dCol]);
    if (!(navRaw > 0) || !dateIso) continue;
    const nav = +navRaw.toFixed(4);
    const name = cols[nameIdx] || '';
    const isin = cols[isinIdx] && cols[isinIdx] !== '-' ? cols[isinIdx] : '';
    const plan = planIdx >= 0 && planIdx < cols.length ? cols[planIdx] : '';
    const option = optionIdx >= 0 && optionIdx < cols.length ? cols[optionIdx] : '';

    // Per-scheme previous trading-day rollover
    const existing = prevMap[code];
    let prevNav = null;
    let prevDate = '';
    if (existing) {
      const exNav = Array.isArray(existing) ? Number(existing[0]) : Number(existing.nav);
      const exDate = Array.isArray(existing) ? String(existing[1] || '') : String(existing.date || '');
      const exPrevNav = Array.isArray(existing) ? Number(existing[2]) : Number(existing.prevNav);
      const exPrevDate = Array.isArray(existing) ? String(existing[3] || '') : String(existing.prevDate || '');
      if (exNav > 0 && exDate && dateIso > exDate) {
        prevNav = +exNav.toFixed(4);
        prevDate = exDate;
      } else if (exPrevNav > 0 && exPrevDate) {
        prevNav = +exPrevNav.toFixed(4);
        prevDate = exPrevDate;
      }
    }

    const meta = { schemeCode: code, name };
    if (plan) meta.plan = plan;
    if (option) meta.option = option;
    if (isin) meta.isin = isin;

    const hasPrev = prevNav > 0 && prevDate;
    if (hasPrev) withPrev++;
    all[code] = { ...meta, nav, date: dateIso, ...(hasPrev ? { prevNav, prevDate } : {}) };
    compact[code] = hasPrev ? [nav, dateIso, prevNav, prevDate] : [nav, dateIso];
    count++;
  }

  const generatedAt = new Date().toISOString();
  return {
    generatedAt,
    count,
    withPrev,
    navs: compact,
    all: { generatedAt, count, navs: all },
    compact: { generatedAt, count, navs: compact },
  };
}

async function main() {
  const outDir = path.resolve(process.argv[2] || process.cwd());
  const prevAllPath = path.join(outDir, 'mf-nav-all.json');
  const prevLegacyPath = path.join(outDir, 'mf-nav-latest.json');
  let prevSnapshot = null;
  for (const candidate of [prevAllPath, prevLegacyPath]) {
    if (fs.existsSync(candidate)) {
      try {
        prevSnapshot = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        break;
      } catch { /* ignore corrupt prior snapshot */ }
    }
  }

  const res = await fetch(AMFI_URL, {
    headers: { 'User-Agent': 'AMFI-NAV-Feed/1.0' },
  });
  if (!res.ok) throw new Error(`AMFI fetch failed: HTTP ${res.status}`);
  const text = await res.text();
  const parsed = parseAmfiNavAllText(text, prevSnapshot);
  if (parsed.count < 1000) {
    throw new Error(`Parsed only ${parsed.count} AMFI schemes — aborting to avoid writing bad snapshot.`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'mf-nav-all.json'), JSON.stringify(parsed.all), 'utf8');
  fs.writeFileSync(path.join(outDir, 'mf-nav-compact.json'), JSON.stringify(parsed.compact), 'utf8');

  // Rolling 14-day exact-date history snapshots (history/YYYY-MM-DD.json) for zero-CORS back-dated lookups.
  const KEEP_HISTORY_DAYS = 14;
  const histDir = path.join(outDir, 'history');
  fs.mkdirSync(histDir, { recursive: true });
  const byDate = new Map();
  for (const [code, tuple] of Object.entries(parsed.compact.navs)) {
    const nav = Number(tuple[0]);
    const dateIso = String(tuple[1] || '');
    if (nav > 0 && /^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
      if (!byDate.has(dateIso)) byDate.set(dateIso, {});
      byDate.get(dateIso)[code] = nav;
    }
    const prevNav = Number(tuple[2]);
    const prevDate = String(tuple[3] || '');
    if (prevNav > 0 && /^\d{4}-\d{2}-\d{2}$/.test(prevDate)) {
      if (!byDate.has(prevDate)) byDate.set(prevDate, {});
      byDate.get(prevDate)[code] = prevNav;
    }
  }
  const cutoffDate = new Date(Date.now() - KEEP_HISTORY_DAYS * 86400000).toISOString().slice(0, 10);
  let histFilesWritten = 0;
  for (const [dateIso, navMap] of byDate.entries()) {
    if (dateIso < cutoffDate) continue;
    const fpath = path.join(histDir, `${dateIso}.json`);
    let merged = {};
    if (fs.existsSync(fpath)) {
      try {
        const existing = JSON.parse(fs.readFileSync(fpath, 'utf8'));
        if (existing && typeof existing.navs === 'object') merged = existing.navs;
      } catch { /* overwrite corrupt file */ }
    }
    Object.assign(merged, navMap);
    fs.writeFileSync(fpath, JSON.stringify({ date: dateIso, count: Object.keys(merged).length, navs: merged }), 'utf8');
    histFilesWritten++;
  }
  // Prune files older than KEEP_HISTORY_DAYS
  for (const name of fs.readdirSync(histDir)) {
    const m = name.match(/^(\d{4}-\d{2}-\d{2})\.json$/);
    if (m && m[1] < cutoffDate) {
      fs.rmSync(path.join(histDir, name), { force: true });
    }
  }
  console.log(`Wrote ${parsed.count} schemes (${parsed.withPrev} with prevNav), updated ${histFilesWritten} history day file(s) in ${outDir}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { amfiDateToIso, parseAmfiNavAllText };
