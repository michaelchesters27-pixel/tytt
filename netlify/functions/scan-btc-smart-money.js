import { createClient } from '@supabase/supabase-js';

const TD = 'https://api.twelvedata.com/time_series';
const SYMBOL = process.env.BTC_SYMBOL || 'BTC/USD';
const API_KEY = process.env.TWELVE_DATA_API_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SCAN_INTERVALS = ['1min', '5min', '15min', '30min', '1h', '4h'];
const TF_LABEL = { '1min': 'M1', '5min': 'M5', '15min': 'M15', '30min': 'M30', '1h': 'H1', '4h': 'H4' };
const TF_WEIGHT = { M1: 4, M5: 7, M15: 12, M30: 15, H1: 22, H4: 28 };
const OUTPUT_SIZE = Number(process.env.BTC_OUTPUT_SIZE || 220);

const supabase = SUPABASE_URL && SERVICE_KEY ? createClient(SUPABASE_URL, SERVICE_KEY) : null;

function n(v) { const x = Number(v); return Number.isFinite(x) ? x : null; }
function round(v, d = 2) { return Number.isFinite(v) ? Number(v.toFixed(d)) : null; }
function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
function avg(nums) { return nums.length ? nums.reduce((s, x) => s + x, 0) / nums.length : 0; }
function median(nums) { if (!nums.length) return 0; const s = [...nums].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
function latest(cs) { return cs?.[cs.length - 1] || null; }

async function candles(interval, count = OUTPUT_SIZE) {
  const url = `${TD}?symbol=${encodeURIComponent(SYMBOL)}&interval=${interval}&outputsize=${count}&apikey=${API_KEY}&format=JSON`;
  const response = await fetch(url);
  const json = await response.json();
  if (!json.values || !Array.isArray(json.values)) {
    throw new Error(json.message || json.status || `No candle data returned for ${interval}`);
  }
  return json.values.reverse().map(v => ({
    time: v.datetime,
    open: n(v.open),
    high: n(v.high),
    low: n(v.low),
    close: n(v.close),
  })).filter(c => [c.open, c.high, c.low, c.close].every(Number.isFinite));
}

function ema(values, period) {
  if (!values.length) return null;
  const k = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

function atr(cs, period = 14) {
  if (cs.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < cs.length; i++) {
    trs.push(Math.max(
      cs[i].high - cs[i].low,
      Math.abs(cs[i].high - cs[i - 1].close),
      Math.abs(cs[i].low - cs[i - 1].close),
    ));
  }
  return avg(trs.slice(-period));
}

function swings(cs, len = 3) {
  const highs = [];
  const lows = [];
  for (let i = len; i < cs.length - len; i++) {
    const c = cs[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - len; j <= i + len; j++) {
      if (j === i) continue;
      if (cs[j].high >= c.high) isHigh = false;
      if (cs[j].low <= c.low) isLow = false;
    }
    if (isHigh) highs.push({ price: c.high, time: c.time, index: i });
    if (isLow) lows.push({ price: c.low, time: c.time, index: i });
  }
  return { highs, lows };
}

function displacementScore(cs, index, direction) {
  const base = Math.max(1, avg(cs.slice(Math.max(0, index - 20), index).map(c => c.high - c.low)) || atr(cs, 14));
  const next = cs.slice(index + 1, index + 7);
  if (!next.length) return 0;
  const origin = cs[index]?.close || cs[index]?.open;
  const move = direction === 'up'
    ? Math.max(...next.map(c => c.high)) - origin
    : origin - Math.min(...next.map(c => c.low));
  return clamp((move / base) * 9, 0, 18);
}

function impulseAfter(cs, index, direction) {
  const next = cs.slice(index + 1, index + 5);
  if (!next.length) return false;
  const base = Math.max(1, avg(cs.slice(Math.max(0, index - 20), index).map(c => c.high - c.low)) || atr(cs, 14));
  const move = direction === 'up'
    ? Math.max(...next.map(c => c.high)) - cs[index].close
    : cs[index].close - Math.min(...next.map(c => c.low));
  return move >= base * 1.4;
}

function clusterLevels(points, tolerance) {
  if (!points.length) return [];
  const sorted = [...points].sort((a, b) => a.price - b.price);
  const clusters = [];
  let current = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const cAvg = avg(current.map(p => p.price));
    if (Math.abs(sorted[i].price - cAvg) <= tolerance) current.push(sorted[i]);
    else { clusters.push(current); current = [sorted[i]]; }
  }
  clusters.push(current);
  return clusters.map(group => ({
    price: round(avg(group.map(p => p.price)), 2),
    touches: group.length,
    first_time: group[0].time,
    last_time: group[group.length - 1].time,
  })).sort((a, b) => b.touches - a.touches);
}

function detectLiquidity(cs, label) {
  const sw = swings(cs, label === 'M1' || label === 'M5' ? 3 : 2);
  const a = Math.max(1, atr(cs, 14));
  const tolerance = a * 0.35;
  const equalHighs = clusterLevels(sw.highs.slice(-32), tolerance).filter(x => x.touches >= 2);
  const equalLows = clusterLevels(sw.lows.slice(-32), tolerance).filter(x => x.touches >= 2);
  const lastHigh = sw.highs.at(-1)?.price ?? null;
  const lastLow = sw.lows.at(-1)?.price ?? null;
  const price = latest(cs)?.close ?? null;
  const buySide = [...equalHighs.map(x => ({ ...x, type: 'equal highs' })), ...(lastHigh ? [{ price: round(lastHigh), touches: 1, type: 'swing high' }] : [])]
    .filter(x => price == null || x.price > price)
    .sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price));
  const sellSide = [...equalLows.map(x => ({ ...x, type: 'equal lows' })), ...(lastLow ? [{ price: round(lastLow), touches: 1, type: 'swing low' }] : [])]
    .filter(x => price == null || x.price < price)
    .sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price));
  return { equalHighs, equalLows, buySide: buySide[0] || null, sellSide: sellSide[0] || null, lastHigh, lastLow };
}

function detectSweep(cs, label) {
  const lookback = label === 'M1' ? 18 : label === 'M5' ? 16 : 12;
  const a = Math.max(1, atr(cs, 14));
  const start = Math.max(lookback + 3, cs.length - 40);
  const events = [];
  for (let i = start; i < cs.length; i++) {
    const c = cs[i];
    const previous = cs.slice(Math.max(0, i - lookback), i);
    if (previous.length < 5) continue;
    const prevHigh = Math.max(...previous.map(x => x.high));
    const prevLow = Math.min(...previous.map(x => x.low));
    const buySideSweep = c.high > prevHigh + a * 0.05 && c.close < prevHigh && c.close < c.open;
    const sellSideSweep = c.low < prevLow - a * 0.05 && c.close > prevLow && c.close > c.open;
    if (buySideSweep) {
      events.push({ timeframe: label, direction: 'bearish', type: 'buy-side sweep', swept_level: round(prevHigh), candle_high: round(c.high), candle_low: round(c.low), close: round(c.close), time: c.time, strength: round(clamp(((c.high - prevHigh) / a) * 35 + 55, 0, 100), 0) });
    }
    if (sellSideSweep) {
      events.push({ timeframe: label, direction: 'bullish', type: 'sell-side sweep', swept_level: round(prevLow), candle_high: round(c.high), candle_low: round(c.low), close: round(c.close), time: c.time, strength: round(clamp(((prevLow - c.low) / a) * 35 + 55, 0, 100), 0) });
    }
  }
  return events.at(-1) || null;
}

function detectStructure(cs, label) {
  const price = latest(cs)?.close ?? null;
  const { highs, lows } = swings(cs, label === 'M1' || label === 'M5' ? 3 : 2);
  const lastHigh = highs.at(-1)?.price ?? null;
  const prevHigh = highs.at(-2)?.price ?? null;
  const lastLow = lows.at(-1)?.price ?? null;
  const prevLow = lows.at(-2)?.price ?? null;
  const recent = cs.slice(-4);
  const brokeHigh = lastHigh != null && recent.some(c => c.close > lastHigh);
  const brokeLow = lastLow != null && recent.some(c => c.close < lastLow);
  let structure = 'range';
  if (lastHigh != null && prevHigh != null && lastLow != null && prevLow != null) {
    if (lastHigh > prevHigh && lastLow > prevLow) structure = 'bullish structure';
    else if (lastHigh < prevHigh && lastLow < prevLow) structure = 'bearish structure';
  }
  let event = 'none';
  if (brokeHigh) event = structure.includes('bearish') ? 'bullish CHoCH' : 'bullish BOS';
  if (brokeLow) event = structure.includes('bullish') ? 'bearish CHoCH' : 'bearish BOS';
  return { structure, event, bos_level: round(lastHigh), choch_level: round(lastLow), lastHigh: round(lastHigh), lastLow: round(lastLow), price: round(price) };
}

function analyseTimeframe(label, cs) {
  const closes = cs.map(c => c.close);
  const e20 = ema(closes.slice(-120), 20);
  const e50 = ema(closes.slice(-160), 50);
  const e200 = ema(closes.slice(-220), 200);
  const price = latest(cs)?.close ?? null;
  const slope = e20 != null && closes.length > 8 ? e20 - ema(closes.slice(-80, -5), 20) : 0;
  const structure = detectStructure(cs, label);
  const sweep = detectSweep(cs, label);
  const liquidity = detectLiquidity(cs, label);
  let bias = 'neutral';
  let reasons = [];
  let score = 50;

  if (price != null && e20 != null && e50 != null) {
    if (price > e20 && e20 > e50) { bias = 'bullish'; score += 18; reasons.push('price above EMA20/EMA50'); }
    else if (price < e20 && e20 < e50) { bias = 'bearish'; score -= 18; reasons.push('price below EMA20/EMA50'); }
    else reasons.push('EMA stack mixed');
  }
  if (e200 != null && price != null) {
    if (price > e200) { score += 5; if (bias === 'bullish') reasons.push('above EMA200'); }
    if (price < e200) { score -= 5; if (bias === 'bearish') reasons.push('below EMA200'); }
  }
  if (slope > 0) score += 3;
  if (slope < 0) score -= 3;
  if (structure.structure.includes('bullish')) { score += 7; if (bias !== 'bearish') reasons.push('higher-high / higher-low structure'); }
  if (structure.structure.includes('bearish')) { score -= 7; if (bias !== 'bullish') reasons.push('lower-high / lower-low structure'); }
  if (structure.event.includes('bullish')) { score += 8; reasons.push(structure.event); }
  if (structure.event.includes('bearish')) { score -= 8; reasons.push(structure.event); }
  if (sweep?.direction === 'bullish') { score += 9; reasons.push('sell-side liquidity swept'); }
  if (sweep?.direction === 'bearish') { score -= 9; reasons.push('buy-side liquidity swept'); }

  const confidence = round(Math.abs(score - 50) * 2, 0);
  if (score >= 58) bias = 'bullish';
  else if (score <= 42) bias = 'bearish';
  else bias = 'neutral';

  return {
    timeframe: label,
    bias,
    score: round(score, 0),
    confidence: clamp(confidence, 0, 100),
    ema20: round(e20),
    ema50: round(e50),
    ema200: round(e200),
    structure,
    sweep,
    liquidity,
    reason: reasons.slice(0, 4).join(', ') || 'mixed market conditions',
  };
}

function mtfAgreement(analyses) {
  let bull = 0;
  let bear = 0;
  let total = 0;
  const rows = analyses.map(a => {
    const w = TF_WEIGHT[a.timeframe] || 5;
    total += w;
    if (a.bias === 'bullish') bull += w;
    if (a.bias === 'bearish') bear += w;
    return { timeframe: a.timeframe, bias: a.bias, confidence: a.confidence, event: a.structure?.event || 'none', sweep: a.sweep?.type || 'none', reason: a.reason };
  });
  const bullPct = round((bull / Math.max(1, total)) * 100, 0);
  const bearPct = round((bear / Math.max(1, total)) * 100, 0);
  const neutralPct = Math.max(0, 100 - bullPct - bearPct);
  let bias = 'neutral';
  if (bullPct >= 58 && bullPct >= bearPct + 15) bias = 'bullish';
  if (bearPct >= 58 && bearPct >= bullPct + 15) bias = 'bearish';
  const agreementScore = Math.max(bullPct, bearPct);
  return { bias, bullPct, bearPct, neutralPct, agreementScore, rows };
}

function reactionStats(cs, low, high, type) {
  let touches = 0;
  let successful = 0;
  let failed = 0;
  let maxFavourableMove = 0;
  const zoneSize = Math.max(1, high - low);
  const base = Math.max(1, atr(cs, 14));
  for (let i = 0; i < cs.length - 6; i++) {
    const c = cs[i];
    const touched = c.low <= high && c.high >= low;
    if (!touched) continue;
    touches += 1;
    const future = cs.slice(i + 1, Math.min(cs.length, i + 18));
    if (!future.length) continue;
    if (type === 'demand') {
      const fav = Math.max(...future.map(x => x.high)) - high;
      const broken = future.some(x => x.close < low - base * 0.08);
      if (fav >= zoneSize * 1.15 || fav >= base * 0.9) successful += 1;
      if (broken) failed += 1;
      maxFavourableMove = Math.max(maxFavourableMove, fav);
    } else {
      const fav = low - Math.min(...future.map(x => x.low));
      const broken = future.some(x => x.close > high + base * 0.08);
      if (fav >= zoneSize * 1.15 || fav >= base * 0.9) successful += 1;
      if (broken) failed += 1;
      maxFavourableMove = Math.max(maxFavourableMove, fav);
    }
  }
  return { touches, successful, failed, maxFavourableMove: round(maxFavourableMove) };
}

function zoneFingerprint(type, timeframe, low, high) {
  const bucket = 25;
  return `${SYMBOL}:${type}:${timeframe}:${Math.round(low / bucket) * bucket}:${Math.round(high / bucket) * bucket}`;
}

function buildZonesFromTf(label, cs, executionM5, price, mtfBias, latestSweeps) {
  const { highs, lows } = swings(cs, label === 'M1' || label === 'M5' ? 3 : 2);
  const a = Math.max(20, atr(cs, 14));
  const zoneWidth = a * (label === 'H4' ? 0.55 : label === 'H1' ? 0.5 : 0.42);
  const zones = [];
  const addZone = (type, point) => {
    const low = type === 'demand' ? point.price - zoneWidth * 0.35 : point.price - zoneWidth * 0.80;
    const high = type === 'demand' ? point.price + zoneWidth * 0.80 : point.price + zoneWidth * 0.35;
    const perf = reactionStats(executionM5, low, high, type);
    const direction = type === 'demand' ? 'up' : 'down';
    const displacement = displacementScore(cs, point.index, direction);
    const freshScore = clamp(14 - perf.touches * 2.3, 0, 14);
    const reactionScore = perf.touches === 0 ? 3 : perf.touches <= 3 ? perf.touches * 5.5 : Math.max(4, 18 - (perf.touches - 3) * 4);
    const successScore = perf.successful ? clamp(perf.successful * 3 - perf.failed * 4, -8, 12) : 0;
    const mtfScore = (type === 'demand' && mtfBias === 'bullish') || (type === 'supply' && mtfBias === 'bearish') ? 13 : mtfBias === 'neutral' ? 4 : -8;
    const sweepScore = latestSweeps.some(s => (type === 'demand' && s?.direction === 'bullish') || (type === 'supply' && s?.direction === 'bearish')) ? 7 : 0;
    const distance = price != null ? Math.min(Math.abs(price - low), Math.abs(price - high)) : null;
    const distanceAtr = distance != null ? distance / Math.max(1, atr(executionM5, 14)) : 99;
    const proximityScore = clamp(10 - distanceAtr * 1.8, 0, 10);
    const broken = type === 'demand' ? price < low : price > high;
    const base = 25 + (TF_WEIGHT[label] || 6) * 0.5;
    let score = base + reactionScore + freshScore + displacement + successScore + mtfScore + sweepScore + proximityScore;
    if (broken) score -= 35;
    score = clamp(Math.round(score), 12, 94);
    const fingerprint = zoneFingerprint(type, label, low, high);
    const cleanLow = round(low);
    const cleanHigh = round(high);
    zones.push({
      zone_fingerprint: fingerprint,
      type,
      low: cleanLow,
      high: cleanHigh,
      score,
      reactions: perf.touches,
      successful_reactions: perf.successful,
      failed_breaks: perf.failed,
      max_favourable_move: perf.maxFavourableMove,
      timeframe: label,
      status: broken ? 'broken / invalidated' : 'active',
      distance_from_price: round(distance),
      freshness_score: round(freshScore, 0),
      displacement_score: round(displacement, 0),
      mtf_alignment_score: round(mtfScore, 0),
      sweep_link: sweepScore > 0,
      reason: `${label} ${type} formed from a swing ${type === 'demand' ? 'low' : 'high'} with ${perf.touches} touch(es), ${perf.successful} proven reaction(s), displacement score ${round(displacement, 0)}, and ${mtfBias === 'neutral' ? 'mixed' : mtfBias} multi-timeframe context.`,
      performance: perf,
    });
  };
  lows.slice(-7).forEach(p => addZone('demand', p));
  highs.slice(-7).forEach(p => addZone('supply', p));
  return zones;
}

function mergeNearbyZones(zones) {
  const out = [];
  const sorted = [...zones].sort((a, b) => b.score - a.score);
  for (const z of sorted) {
    const existing = out.find(x => x.type === z.type && Math.abs(((x.low + x.high) / 2) - ((z.low + z.high) / 2)) <= Math.max(35, Math.abs(z.high - z.low) * 0.8));
    if (!existing) out.push(z);
    else if (z.score > existing.score) Object.assign(existing, z, { reason: `${z.reason} Confluent with nearby ${existing.timeframe} zone.` });
  }
  return out.sort((a, b) => b.score - a.score);
}

function balancedZoneBook(zones, price, max = 16) {
  const clean = [...zones].filter(z => Number.isFinite(Number(z.low)) && Number.isFinite(Number(z.high)));
  const byScore = list => [...list].sort((a, b) => b.score - a.score);
  const active = clean.filter(z => z.status === 'active');
  const demand = byScore(clean.filter(z => z.type === 'demand'));
  const supply = byScore(clean.filter(z => z.type === 'supply'));
  const activeDemand = byScore(active.filter(z => z.type === 'demand'));
  const activeSupply = byScore(active.filter(z => z.type === 'supply'));

  // Sellable-machine rule: never let a bullish tape hide supply, and never let a bearish tape hide demand.
  // The dashboard must show both sides of the order book when both exist, even if one side is weaker.
  const selected = [];
  const addMany = (items, count) => {
    for (const z of items) {
      if (selected.length >= max) break;
      if (selected.some(x => x.zone_fingerprint === z.zone_fingerprint)) continue;
      selected.push(z);
      if (selected.filter(x => items.includes(x)).length >= count) break;
    }
  };

  addMany(activeDemand, 5);
  addMany(activeSupply, 5);

  // If BTC is trending so hard that one side has no active zones, still keep the best historical/broken side visible
  // and label it as invalidated rather than pretending it is tradable supply/demand.
  if (!selected.some(z => z.type === 'demand')) addMany(demand, 3);
  if (!selected.some(z => z.type === 'supply')) addMany(supply, 3);

  for (const z of byScore(clean)) {
    if (selected.length >= max) break;
    if (!selected.some(x => x.zone_fingerprint === z.zone_fingerprint)) selected.push(z);
  }

  const sideBalanced = [
    ...selected.filter(z => z.type === 'demand').sort((a, b) => b.score - a.score),
    ...selected.filter(z => z.type === 'supply').sort((a, b) => b.score - a.score),
  ];

  return sideBalanced.slice(0, max).map(z => {
    const note = z.type === 'supply' && price != null && price > z.high
      ? ' This is broken supply below current price, so it is logged for history but not treated as active sell-side resistance.'
      : z.type === 'demand' && price != null && price < z.low
        ? ' This is broken demand above current price, so it is logged for history but not treated as active buy-side support.'
        : '';
    return note && !String(z.reason || '').includes('broken supply below current price') && !String(z.reason || '').includes('broken demand above current price')
      ? { ...z, reason: `${z.reason}${note}` }
      : z;
  });
}

async function attachHistoricalPerformance(zones) {
  if (!supabase || !zones.length) return zones;
  const fingerprints = zones.map(z => z.zone_fingerprint);
  const { data, error } = await supabase
    .from('btc_smart_money_zone_performance')
    .select('*')
    .in('zone_fingerprint', fingerprints);
  if (error) return zones;
  const map = new Map((data || []).map(r => [r.zone_fingerprint, r]));
  return zones.map(z => {
    const h = map.get(z.zone_fingerprint);
    if (!h) return { ...z, historical_score: 0, history: null };
    const reliability = h.touches ? ((h.successful_reactions || 0) - (h.failed_breaks || 0)) / Math.max(1, h.touches) : 0;
    const historicalScore = clamp(Math.round(reliability * 12), -10, 12);
    return { ...z, score: clamp(z.score + historicalScore, 12, 96), historical_score: historicalScore, history: h };
  }).sort((a, b) => b.score - a.score);
}

async function updateHistoricalPerformance(zones) {
  if (!supabase || !zones.length) return;
  const fingerprints = zones.map(z => z.zone_fingerprint);
  const { data: existing } = await supabase
    .from('btc_smart_money_zone_performance')
    .select('*')
    .in('zone_fingerprint', fingerprints);
  const existingMap = new Map((existing || []).map(r => [r.zone_fingerprint, r]));
  const now = new Date().toISOString();
  const rows = zones.map(z => {
    const old = existingMap.get(z.zone_fingerprint) || {};
    return {
      zone_fingerprint: z.zone_fingerprint,
      symbol: SYMBOL,
      type: z.type,
      timeframe: z.timeframe,
      low: z.low,
      high: z.high,
      first_seen_at: old.first_seen_at || now,
      last_seen_at: now,
      times_seen: Number(old.times_seen || 0) + 1,
      touches: Math.max(Number(old.touches || 0), Number(z.reactions || 0)),
      successful_reactions: Math.max(Number(old.successful_reactions || 0), Number(z.successful_reactions || 0)),
      failed_breaks: Math.max(Number(old.failed_breaks || 0), Number(z.failed_breaks || 0)),
      max_favourable_move: Math.max(Number(old.max_favourable_move || 0), Number(z.max_favourable_move || 0)),
      last_score: z.score,
      last_status: z.status,
      last_reason: z.reason,
    };
  });
  await supabase.from('btc_smart_money_zone_performance').upsert(rows, { onConflict: 'zone_fingerprint' });
}

function previousDayFromH1(h1) {
  const lastTime = latest(h1)?.time;
  if (!lastTime) return { high: null, low: null };
  const d = new Date(lastTime.includes('T') ? lastTime : `${lastTime}Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  const key = d.toISOString().slice(0, 10);
  const prev = h1.filter(c => c.time.startsWith(key));
  if (!prev.length) return { high: null, low: null };
  return { high: round(Math.max(...prev.map(c => c.high))), low: round(Math.min(...prev.map(c => c.low))) };
}

function chooseTargets(price, zones, analyses, mtf) {
  const allBuy = analyses.map(a => a.liquidity?.buySide).filter(Boolean).map(x => ({ ...x, objective: 'buy-side liquidity' }));
  const allSell = analyses.map(a => a.liquidity?.sellSide).filter(Boolean).map(x => ({ ...x, objective: 'sell-side liquidity' }));
  const supplyAbove = zones.filter(z => z.type === 'supply' && z.low > price && z.status === 'active').map(z => ({ price: z.low, touches: z.reactions, objective: `${z.timeframe} supply` }));
  const demandBelow = zones.filter(z => z.type === 'demand' && z.high < price && z.status === 'active').map(z => ({ price: z.high, touches: z.reactions, objective: `${z.timeframe} demand` }));
  const buyTargets = [...allBuy, ...supplyAbove].filter(x => x.price > price).sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price));
  const sellTargets = [...allSell, ...demandBelow].filter(x => x.price < price).sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price));
  const primary = mtf.bias === 'bullish' ? buyTargets[0] : mtf.bias === 'bearish' ? sellTargets[0] : (buyTargets[0] && sellTargets[0] ? (Math.abs(buyTargets[0].price - price) < Math.abs(price - sellTargets[0].price) ? buyTargets[0] : sellTargets[0]) : buyTargets[0] || sellTargets[0] || null);
  return {
    primary: primary ? { ...primary, price: round(primary.price), distance: round(Math.abs(primary.price - price)), reason: mtf.bias === 'bullish' ? 'Bullish agreement means the machine expects price to hunt upside liquidity first.' : mtf.bias === 'bearish' ? 'Bearish agreement means the machine expects price to hunt downside liquidity first.' : 'Mixed bias: nearest high-value liquidity pool is the first objective.' } : null,
    upside: buyTargets.slice(0, 5).map(x => ({ ...x, price: round(x.price), distance: round(Math.abs(x.price - price)) })),
    downside: sellTargets.slice(0, 5).map(x => ({ ...x, price: round(x.price), distance: round(Math.abs(x.price - price)) })),
  };
}

function buildNarrative({ mtf, sweeps, price, targets, zones }) {
  const latestSweep = sweeps.find(Boolean) || null;
  const bestDemand = zones.find(z => z.type === 'demand' && z.status === 'active');
  const bestSupply = zones.find(z => z.type === 'supply' && z.status === 'active');
  const parts = [];
  if (mtf.bias === 'bullish') parts.push(`BTC is showing bullish institutional control with ${mtf.bullPct}% weighted timeframe agreement.`);
  else if (mtf.bias === 'bearish') parts.push(`BTC is showing bearish institutional control with ${mtf.bearPct}% weighted timeframe agreement.`);
  else parts.push(`BTC is mixed: bull/bear agreement is ${mtf.bullPct}% / ${mtf.bearPct}%, so the machine is treating this as a liquidity-hunt/range environment.`);
  if (latestSweep) parts.push(`${latestSweep.timeframe} printed a ${latestSweep.type} at ${latestSweep.swept_level}, which suggests institutions may have cleared ${latestSweep.direction === 'bullish' ? 'sell-side stops before repricing higher' : 'buy-side stops before repricing lower'}.`);
  if (targets.primary) parts.push(`The next likely smart-money objective is ${targets.primary.objective} around ${targets.primary.price}.`);
  if (bestDemand && mtf.bias !== 'bearish') parts.push(`Demand to defend: ${bestDemand.timeframe} ${bestDemand.low}–${bestDemand.high} scored ${bestDemand.score}/100.`);
  if (bestSupply && mtf.bias !== 'bullish') parts.push(`Supply to defend: ${bestSupply.timeframe} ${bestSupply.low}–${bestSupply.high} scored ${bestSupply.score}/100.`);
  if (price && bestDemand && bestSupply) parts.push(`Price is currently between ranked demand and supply, so confirmation comes from sweep + BOS/CHoCH rather than blind zone touching.`);
  return parts.join(' ');
}

function finalVerdict(mtf, confidence, sweeps) {
  const sweep = sweeps.find(Boolean);
  if (mtf.bias === 'bullish') return sweep?.direction === 'bullish' ? 'BUY / SELL-SIDE SWEEP CONFIRMED' : 'BUY BIAS';
  if (mtf.bias === 'bearish') return sweep?.direction === 'bearish' ? 'SELL / BUY-SIDE SWEEP CONFIRMED' : 'SELL BIAS';
  if (confidence < 45) return 'NO CLEAR INSTITUTIONAL EDGE';
  return 'LIQUIDITY HUNT / WAIT';
}

export async function handler(event) {
  try {
    if (!API_KEY) throw new Error('Missing TWELVE_DATA_API_KEY');
    if (!supabase) throw new Error('Missing Supabase server environment variables');

    const fetched = await Promise.all(SCAN_INTERVALS.map(async interval => [TF_LABEL[interval], await candles(interval)]));
    const data = Object.fromEntries(fetched);
    const price = latest(data.M1)?.close || latest(data.M5)?.close || null;
    if (!price) throw new Error('No BTC price available from Twelve Data');

    const analyses = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4'].map(tf => analyseTimeframe(tf, data[tf]));
    const mtf = mtfAgreement(analyses);
    const sweeps = analyses.map(a => a.sweep).filter(Boolean).sort((a, b) => ['M1', 'M5', 'M15', 'M30', 'H1', 'H4'].indexOf(a.timeframe) - ['M1', 'M5', 'M15', 'M30', 'H1', 'H4'].indexOf(b.timeframe));
    const allCandidateZones = mergeNearbyZones([
      ...buildZonesFromTf('M5', data.M5, data.M5, price, mtf.bias, sweeps),
      ...buildZonesFromTf('M15', data.M15, data.M5, price, mtf.bias, sweeps),
      ...buildZonesFromTf('M30', data.M30, data.M5, price, mtf.bias, sweeps),
      ...buildZonesFromTf('H1', data.H1, data.M5, price, mtf.bias, sweeps),
      ...buildZonesFromTf('H4', data.H4, data.M5, price, mtf.bias, sweeps),
    ]);
    const candidateZones = balancedZoneBook(allCandidateZones, price, 16);
    const zonesWithHistory = await attachHistoricalPerformance(candidateZones);
    const zones = balancedZoneBook(zonesWithHistory, price, 16);
    const targets = chooseTargets(price, zones, analyses, mtf);
    const strongestSideScore = mtf.bias === 'bullish' ? mtf.bullPct : mtf.bias === 'bearish' ? mtf.bearPct : Math.max(mtf.bullPct, mtf.bearPct);
    const bestZoneScore = zones[0]?.score || 45;
    const sweepBoost = sweeps.some(s => (mtf.bias === 'bullish' && s.direction === 'bullish') || (mtf.bias === 'bearish' && s.direction === 'bearish')) ? 8 : 0;
    const institutionalConfidence = clamp(Math.round(strongestSideScore * 0.48 + bestZoneScore * 0.34 + (targets.primary ? 10 : 3) + sweepBoost), 0, 100);
    const verdict = finalVerdict(mtf, institutionalConfidence, sweeps);
    const prevDay = previousDayFromH1(data.H1);
    const m5Structure = analyses.find(a => a.timeframe === 'M5')?.structure || {};
    const nearestBuy = chooseTargets(price, zones, analyses, { ...mtf, bias: 'bullish' }).primary;
    const nearestSell = chooseTargets(price, zones, analyses, { ...mtf, bias: 'bearish' }).primary;
    const invalidation = mtf.bias === 'bullish'
      ? zones.find(z => z.type === 'demand' && z.status === 'active')?.low || m5Structure.lastLow
      : mtf.bias === 'bearish'
        ? zones.find(z => z.type === 'supply' && z.status === 'active')?.high || m5Structure.lastHigh
        : null;
    const narrative = buildNarrative({ mtf, sweeps, price, targets, zones });

    const scanPayload = {
      symbol: SYMBOL,
      price: round(price),
      verdict,
      confidence: institutionalConfidence,
      institutional_confidence: institutionalConfidence,
      market_state: mtf.bias === 'neutral' ? 'Mixed / liquidity hunt' : `${mtf.bias.toUpperCase()} smart-money bias`,
      mtf_bias: mtf.bias,
      bull_score: mtf.bullPct,
      bear_score: mtf.bearPct,
      explanation: narrative,
      smart_money_narrative: narrative,
      timeframe_agreement: mtf,
      liquidity_sweep: sweeps[0] || null,
      sweep_direction: sweeps[0]?.direction || null,
      sweep_level: sweeps[0]?.swept_level || null,
      smart_money_targets: targets,
      target_level: targets.primary?.price || null,
      target_reason: targets.primary?.reason || null,
      m5_bos_level: m5Structure.bos_level || null,
      m5_choch_level: m5Structure.choch_level || null,
      invalidation_level: invalidation ? round(invalidation) : null,
      pdh: prevDay.high,
      pdl: prevDay.low,
      buy_side_liquidity: nearestBuy?.price || null,
      sell_side_liquidity: nearestSell?.price || null,
      raw: {
        mode: 'server-side-v2.1-balanced-supply-demand',
        generated_at: new Date().toISOString(),
        latest_candles: Object.fromEntries(Object.entries(data).map(([tf, cs]) => [tf, latest(cs)])),
        analyses,
      },
    };

    const { data: scan, error: scanError } = await supabase.from('btc_smart_money_scans').insert(scanPayload).select().single();
    if (scanError) throw scanError;

    if (zones.length) {
      const rows = zones.slice(0, 16).map(z => ({
        scan_id: scan.id,
        zone_fingerprint: z.zone_fingerprint,
        type: z.type,
        low: z.low,
        high: z.high,
        score: z.score,
        reactions: z.reactions,
        successful_reactions: z.successful_reactions,
        failed_breaks: z.failed_breaks,
        max_favourable_move: z.max_favourable_move,
        timeframe: z.timeframe,
        status: z.status,
        reason: z.reason,
        distance_from_price: z.distance_from_price,
        freshness_score: z.freshness_score,
        displacement_score: z.displacement_score,
        mtf_alignment_score: z.mtf_alignment_score,
        sweep_link: z.sweep_link,
        historical_score: z.historical_score || 0,
        performance: { ...z.performance, history: z.history || null },
      }));
      const { error: zoneError } = await supabase.from('btc_smart_money_zones').insert(rows);
      if (zoneError) throw zoneError;
      await updateHistoricalPerformance(zones.slice(0, 16));
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: true, version: '2.1-balanced-supply-demand', scan_id: scan.id, verdict, institutional_confidence: institutionalConfidence, mtf_bias: mtf.bias, target: targets.primary, zones_saved: zones.slice(0, 16).length, demand_zones: zones.filter(z => z.type === 'demand').length, supply_zones: zones.filter(z => z.type === 'supply').length }),
    };
  } catch (error) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: false, error: error.message }),
    };
  }
}
