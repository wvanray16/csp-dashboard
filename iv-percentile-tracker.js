/**
 * iv-percentile-tracker.js
 *
 * Approximates IV Percentile / IV Rank for a watchlist by recording one
 * ATM implied-volatility reading per trading day and ranking today's value
 * against the days collected so far.
 *
 * CAVEAT: Yahoo only exposes TODAY'S implied volatility, not a historical IV
 * series. This script builds that history itself, one day at a time, so the
 * percentile is only meaningful once you have a few weeks of runs and fully
 * comparable to a broker's number after ~252 trading days. Nothing in this
 * repo computes IV percentile today, so there is no shortcut to backfill from.
 *
 * Note this reads IV from Yahoo, while the dashboard reads it from Tradier
 * (see the comment in csp-data-server.js) — the two sources will not agree to
 * the decimal. Keep this history Yahoo-only so the series stays self-consistent.
 *
 * USAGE:
 *   node iv-percentile-tracker.js            # uses WATCHLIST below
 *   node iv-percentile-tracker.js NVDA AMD   # or pass tickers
 *
 * Run once per trading day (after the close). History: ./iv-history/<TICKER>.json
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import YahooFinance from 'yahoo-finance2';

const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HISTORY_DIR = path.join(__dirname, 'iv-history');
const LOOKBACK_DAYS = 252;           // ~1 trading year
const TARGET_DTE_MIN = 25;           // pick an expiration in this DTE window for a
const TARGET_DTE_MAX = 45;           // stable "30-day-ish" IV read, like most platforms
const REQUEST_DELAY_MS = 400;        // be polite to Yahoo's endpoint

const WATCHLIST = [
  'NVDA', 'AAPL', 'MSFT', 'AMZN', 'GOOGL', 'GOOG', 'SPCX', 'AVGO', 'META',
  'TSLA', 'MU', 'WMT', 'AMD', 'ASML', 'INTC', 'CSCO', 'AMAT', 'LRCX',
  'COST', 'ARM'
];

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// The date key is the exchange-local date of the last regular session close, not
// "today". A Saturday run therefore re-reports Friday's session and dedupes
// instead of appending a bogus extra day; the same holds for market holidays.
const sessionDate = (marketTime, timeZone = 'America/New_York') =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(marketTime);

function ensureHistoryDir() {
  if (!fs.existsSync(HISTORY_DIR)) fs.mkdirSync(HISTORY_DIR, { recursive: true });
}

const historyPath = (ticker) => path.join(HISTORY_DIR, `${ticker}.json`);

function loadHistory(ticker) {
  const p = historyPath(ticker);
  if (!fs.existsSync(p)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveHistory(ticker, history) {
  fs.writeFileSync(historyPath(ticker), JSON.stringify(history, null, 2));
}

function pickExpirationInWindow(expirationDates) {
  const now = Date.now();
  const msPerDay = 86400000;
  const target = (TARGET_DTE_MIN + TARGET_DTE_MAX) / 2;
  let best = null;
  let bestDiff = Infinity;

  for (const exp of expirationDates) {
    const dte = (exp.getTime() - now) / msPerDay;
    if (dte < 0) continue;
    const diff = Math.abs(dte - target);
    if (dte >= TARGET_DTE_MIN - 10 && dte <= TARGET_DTE_MAX + 15 && diff < bestDiff) {
      best = exp;
      bestDiff = diff;
    }
  }
  if (!best) {
    const future = expirationDates.filter(e => e.getTime() > now);
    best = future.sort((a, b) => a.getTime() - b.getTime())[0] || null;
  }
  return best;
}

// Average the call and put IV at the strike nearest spot. Yahoo's IV goes wild on
// deep ITM/OTM contracts (600%+ is common), so only the ATM strike is trustworthy.
function pickAtmIv(chain, spotPrice) {
  const leg = chain.options?.[0];
  if (!leg) return null;

  const closestByStrike = (list) =>
    list.reduce((best, cur) =>
      Math.abs(cur.strike - spotPrice) < Math.abs(best.strike - spotPrice) ? cur : best
    , list[0]);

  const calls = leg.calls || [];
  const puts = leg.puts || [];
  const atm = [
    calls.length ? closestByStrike(calls) : null,
    puts.length ? closestByStrike(puts) : null,
  ];

  const ivs = atm
    .filter(Boolean)
    .map(o => o.impliedVolatility)
    .filter(iv => typeof iv === 'number' && iv > 0 && iv < 5);  // 500%+ = junk quote

  if (!ivs.length) return null;
  return ivs.reduce((a, b) => a + b, 0) / ivs.length;
}

async function fetchIv(ticker) {
  const quote = await yf.quote(ticker);
  const spotPrice = quote.regularMarketPrice;
  if (!spotPrice) throw new Error(`No spot price for ${ticker}`);
  if (!quote.regularMarketTime) throw new Error(`No market timestamp for ${ticker}`);

  const initialChain = await yf.options(ticker);
  const expiration = pickExpirationInWindow(initialChain.expirationDates || []);
  if (!expiration) throw new Error(`No usable expiration for ${ticker}`);

  const chain = await yf.options(ticker, { date: expiration });
  const iv = pickAtmIv(chain, spotPrice);
  if (iv == null) throw new Error(`No usable ATM IV for ${ticker}`);

  return {
    iv,
    spotPrice,
    expiration: sessionDate(expiration, 'UTC'),
    date: sessionDate(quote.regularMarketTime, quote.exchangeTimezoneName || 'America/New_York'),
  };
}

// Rank the current reading against the PRIOR days only. Including today in its own
// denominator caps the result below 100 and badly skews a short history (with two
// days logged the highest reachable score would be 50).
function computeStats(priorIvs, currentIv) {
  if (priorIvs.length < 1) return { percentile: null, rank: null };

  const below = priorIvs.filter(v => v < currentIv).length;
  const percentile = Math.round((below / priorIvs.length) * 100);

  const all = [...priorIvs, currentIv];
  const min = Math.min(...all);
  const max = Math.max(...all);
  const rank = max === min ? 0 : Math.round(((currentIv - min) / (max - min)) * 100);

  return { percentile, rank };
}

async function processTicker(ticker) {
  let result;
  try {
    result = await fetchIv(ticker);
  } catch (err) {
    return { ticker, error: err.message };
  }

  const history = loadHistory(ticker).slice(-LOOKBACK_DAYS);
  const prior = history.filter(h => h.date !== result.date);
  const stats = computeStats(prior.map(h => h.iv), result.iv);

  if (!history.some(h => h.date === result.date)) {
    saveHistory(ticker, [...history, { date: result.date, iv: result.iv }].slice(-LOOKBACK_DAYS));
  }

  return {
    ticker,
    iv: (result.iv * 100).toFixed(1) + '%',
    session: result.date,
    expiration: result.expiration,
    daysOfHistory: prior.length + 1,
    ivPercentile: stats.percentile,
    ivRank: stats.rank,
  };
}

async function main() {
  const tickers = process.argv.length > 2 ? process.argv.slice(2) : WATCHLIST;
  ensureHistoryDir();
  const results = [];

  for (const ticker of tickers) {
    const r = await processTicker(ticker);
    results.push(r);
    if (r.error) {
      console.log(`${ticker.padEnd(6)} ERROR - ${r.error}`);
    } else {
      const pct = r.ivPercentile === null ? 'n/a (first day)' : `${r.ivPercentile}`;
      console.log(
        `${r.ticker.padEnd(6)} IV ${r.iv.padStart(6)}  percentile ${String(pct).padStart(3)}` +
        `  rank ${String(r.ivRank ?? 'n/a').padStart(3)}  history ${r.daysOfHistory}d  (session ${r.session})`
      );
    }
    await sleep(REQUEST_DELAY_MS);
  }

  const elevated = results.filter(r => typeof r.ivPercentile === 'number' && r.ivPercentile >= 60);
  console.log('\n--- IV Percentile >= 60 (richest premium for selling puts) ---');
  if (!elevated.length) {
    console.log('(none — or history is still too short to rank against)');
  } else {
    elevated
      .sort((a, b) => b.ivPercentile - a.ivPercentile)
      .forEach(r => console.log(`${r.ticker.padEnd(6)} ${r.ivPercentile}`));
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
