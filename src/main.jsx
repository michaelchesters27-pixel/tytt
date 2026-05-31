import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@supabase/supabase-js';
import { Activity, BarChart3, Brain, Crosshair, Database, Layers, Radar, RefreshCw, Server, ShieldAlert, Target, TrendingDown, TrendingUp, Zap } from 'lucide-react';
import './styles.css';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

function fmt(n, d = 2) {
  const x = Number(n);
  return Number.isFinite(x) ? x.toLocaleString(undefined, { maximumFractionDigits: d }) : '—';
}
function money(n) { return Number.isFinite(Number(n)) ? `$${fmt(Number(n), 2)}` : '—'; }
function score(n) { return Number.isFinite(Number(n)) ? `${Math.round(Number(n))}/100` : '—'; }
function badgeClass(v) {
  const s = String(v || '').toLowerCase();
  if (s.includes('bull') || s.includes('buy') || s.includes('demand') || s.includes('confirmed')) return 'good';
  if (s.includes('bear') || s.includes('sell') || s.includes('supply')) return 'bad';
  if (s.includes('wait') || s.includes('hunt') || s.includes('neutral') || s.includes('mixed')) return 'warn';
  return 'neutral';
}
function dt(v) {
  if (!v) return '—';
  try { return new Date(v).toLocaleString(); } catch { return '—'; }
}
function dist(n) { return Number.isFinite(Number(n)) ? `$${fmt(Math.abs(Number(n)), 0)} away` : '—'; }

function App() {
  const [scan, setScan] = useState(null);
  const [zones, setZones] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lastLoaded, setLastLoaded] = useState(null);

  async function load() {
    setError('');
    if (!supabase) { setError('Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Netlify to connect live dashboard data.'); return; }
    const { data: latest, error: latestError } = await supabase
      .from('btc_smart_money_scans')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latestError) setError(latestError.message);
    setScan(latest || null);

    if (latest) {
      const { data: zoneRows, error: zoneError } = await supabase
        .from('btc_smart_money_zones')
        .select('*')
        .eq('scan_id', latest.id)
        .order('type', { ascending: true })
        .order('score', { ascending: false })
        .limit(16);
      if (zoneError) setError(zoneError.message);
      setZones(zoneRows || []);
    }

    const { data: scanRows } = await supabase
      .from('btc_smart_money_scans')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(20);
    setHistory(scanRows || []);
    setLastLoaded(new Date());
  }

  async function forceServerScan() {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/.netlify/functions/scan-btc-smart-money', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Server scan failed');
      await load();
    } catch (e) {
      setError(e.message);
    }
    setLoading(false);
  }

  useEffect(() => {
    load();
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  }, []);

  const mtf = scan?.timeframe_agreement || {};
  const rows = Array.isArray(mtf.rows) ? mtf.rows : [];
  const targets = scan?.smart_money_targets || {};
  const primaryTarget = targets.primary || null;
  const sweep = scan?.liquidity_sweep || null;
  const verdict = scan?.verdict || 'NO DATA';
  const demandZones = useMemo(() => zones.filter(z => z.type === 'demand').sort((a, b) => Number(b.score || 0) - Number(a.score || 0)), [zones]);
  const supplyZones = useMemo(() => zones.filter(z => z.type === 'supply').sort((a, b) => Number(b.score || 0) - Number(a.score || 0)), [zones]);
  const activeDemandZones = useMemo(() => demandZones.filter(z => z.status === 'active'), [demandZones]);
  const activeSupplyZones = useMemo(() => supplyZones.filter(z => z.status === 'active'), [supplyZones]);
  const bestDemand = activeDemandZones[0] || demandZones[0];
  const bestSupply = activeSupplyZones[0] || supplyZones[0];

  return <div className="app">
    <header>
      <div>
        <p className="eyebrow">BTC Smart Money Machine V2.1</p>
        <h1>Institutional BTC Control Board</h1>
        <p className="sub">Server-side BTC scanner: M1 / M5 / M15 / M30 / H1 / H4 agreement, sweeps, BOS/CHoCH, balanced demand/supply zones, targets and historical zone tracking.</p>
      </div>
      <div className="headerActions">
        <div className="livePill"><Server size={15}/> server scheduled</div>
        <button onClick={forceServerScan} disabled={loading}><RefreshCw size={18} className={loading ? 'spin' : ''}/> Force server scan</button>
      </div>
    </header>

    {error && <div className="error">{error}</div>}

    <section className="hero">
      <div className="card verdictCard">
        <div className="cardHead"><Brain/><span>Machine verdict</span></div>
        <h2 className={badgeClass(verdict)}>{verdict}</h2>
        <p>{scan?.smart_money_narrative || scan?.explanation || 'No scan yet. Once the scheduled Netlify function runs, this board will fill automatically.'}</p>
        <div className="miniMeta"><span>Last scan: {dt(scan?.created_at)}</span><span>Dashboard refresh: {lastLoaded ? lastLoaded.toLocaleTimeString() : '—'}</span></div>
      </div>
      <Metric icon={<GaugeIcon />} label="Institutional confidence" value={score(scan?.institutional_confidence ?? scan?.confidence)} tone={badgeClass(verdict)} />
      <Metric icon={<Crosshair />} label="BTC price" value={money(scan?.price)} />
      <Metric icon={<ShieldAlert />} label="Invalidation" value={money(scan?.invalidation_level)} />
    </section>

    <section className="grid three">
      <div className="card targetCard">
        <h2><Target/> Smart Money Target</h2>
        <div className="targetPrice">{money(primaryTarget?.price || scan?.target_level)}</div>
        <p>{primaryTarget?.reason || scan?.target_reason || 'No clear target yet. The machine needs a fresh scan with liquidity data.'}</p>
        <div className="chips">
          <small>{primaryTarget?.objective || 'objective pending'}</small>
          <small>{dist(primaryTarget?.distance)}</small>
        </div>
      </div>
      <div className="card">
        <h2><Radar/> Latest Sweep</h2>
        {sweep ? <>
          <div className={`bigLabel ${badgeClass(sweep.direction)}`}>{sweep.type}</div>
          <div className="levels compact">
            <div><span>Timeframe</span><b>{sweep.timeframe}</b></div>
            <div><span>Swept level</span><b>{money(sweep.swept_level)}</b></div>
            <div><span>Direction</span><b className={badgeClass(sweep.direction)}>{sweep.direction}</b></div>
            <div><span>Strength</span><b>{score(sweep.strength)}</b></div>
          </div>
        </> : <p className="muted">No recent liquidity sweep detected.</p>}
      </div>
      <div className="card">
        <h2><BarChart3/> Agreement</h2>
        <div className="agreementBars">
          <Bar label="Bull" value={mtf.bullPct || scan?.bull_score || 0} tone="good" />
          <Bar label="Bear" value={mtf.bearPct || scan?.bear_score || 0} tone="bad" />
          <Bar label="Neutral" value={mtf.neutralPct || 0} tone="warn" />
        </div>
        <p className="muted">Weighted more heavily toward H1/H4 so one noisy M1 candle does not overrule the real control.</p>
      </div>
    </section>

    <section className="card">
      <h2><Activity/> Multi-Timeframe Agreement</h2>
      <div className="tfGrid">
        {rows.length === 0 && <p className="muted">No timeframe rows logged yet. Run the V2 schema and let the scheduled scan fire.</p>}
        {rows.map(row => <div className="tfBox" key={row.timeframe}>
          <div className="tfTop"><b>{row.timeframe}</b><span className={badgeClass(row.bias)}>{row.bias}</span></div>
          <div className="tfScore">{score(row.confidence)}</div>
          <p>{row.reason}</p>
          <small>{row.event || 'no structure break'} · {row.sweep || 'no sweep'}</small>
        </div>)}
      </div>
    </section>

    <section className="grid two">
      <div className="card">
        <div className="sectionHead">
          <h2><Layers/> Balanced Smart Money Zones</h2>
          <span className="balancePill">Demand {demandZones.length} · Supply {supplyZones.length}</span>
        </div>
        <div className="zoneSplit">
          <div>
            <div className="splitTitle good"><TrendingUp size={16}/> Demand zones</div>
            {demandZones.length === 0 && <p className="muted emptyNote">No demand zones logged on this scan.</p>}
            {demandZones.map((z, i) => <ZoneCard key={z.id || `d-${i}`} zone={z} index={i} />)}
          </div>
          <div>
            <div className="splitTitle bad"><TrendingDown size={16}/> Supply zones</div>
            {supplyZones.length === 0 && <p className="muted emptyNote">No supply zones logged on this scan. If BTC is above all recent swing highs, the machine should target buy-side liquidity instead of inventing fake supply.</p>}
            {supplyZones.map((z, i) => <ZoneCard key={z.id || `s-${i}`} zone={z} index={i} />)}
          </div>
        </div>
      </div>
      <div className="card">
        <h2><Zap/> Structure & Liquidity</h2>
        <div className="levels">
          <div><span>Best active demand</span><b>{activeDemandZones[0] ? `${money(activeDemandZones[0].low)}–${money(activeDemandZones[0].high)}` : bestDemand ? `No active · ${money(bestDemand.low)}–${money(bestDemand.high)}` : '—'}</b></div>
          <div><span>Best active supply</span><b>{activeSupplyZones[0] ? `${money(activeSupplyZones[0].low)}–${money(activeSupplyZones[0].high)}` : bestSupply ? `No active · ${money(bestSupply.low)}–${money(bestSupply.high)}` : '—'}</b></div>
          <div><span>M5 BOS level</span><b>{money(scan?.m5_bos_level)}</b></div>
          <div><span>M5 CHoCH level</span><b>{money(scan?.m5_choch_level)}</b></div>
          <div><span>Previous day high</span><b>{money(scan?.pdh)}</b></div>
          <div><span>Previous day low</span><b>{money(scan?.pdl)}</b></div>
          <div><span>Buy-side liquidity</span><b>{money(scan?.buy_side_liquidity)}</b></div>
          <div><span>Sell-side liquidity</span><b>{money(scan?.sell_side_liquidity)}</b></div>
        </div>
      </div>
    </section>

    <section className="card">
      <h2><Database/> Recent Server Scan History</h2>
      <table>
        <thead><tr><th>Time</th><th>Verdict</th><th>Price</th><th>Confidence</th><th>Bias</th><th>Target</th></tr></thead>
        <tbody>
          {history.map(h => <tr key={h.id}>
            <td>{dt(h.created_at)}</td>
            <td><span className={badgeClass(h.verdict)}>{h.verdict}</span></td>
            <td>{money(h.price)}</td>
            <td>{score(h.institutional_confidence ?? h.confidence)}</td>
            <td>{h.mtf_bias || h.market_state}</td>
            <td>{money(h.target_level)}</td>
          </tr>)}
        </tbody>
      </table>
    </section>
  </div>;
}


function ZoneCard({ zone: z, index }) {
  return <div className={`zone ${z.status !== 'active' ? 'zoneMuted' : ''}`}>
    <div className="zoneTop">
      <b>#{index + 1} {z.timeframe} {String(z.type).toUpperCase()}</b>
      <span className={badgeClass(z.type)}>{score(z.score)}</span>
    </div>
    <div className="priceRange">{money(z.low)} — {money(z.high)}</div>
    <p>{z.reason}</p>
    <div className="chips">
      <small>{z.reactions || 0} touches</small>
      <small>{z.successful_reactions || 0} reactions proven</small>
      <small>{z.failed_breaks || 0} breaks</small>
      <small>{z.sweep_link ? 'linked to sweep' : 'no sweep link'}</small>
      <small>{dist(z.distance_from_price)}</small>
      <small>{z.status}</small>
    </div>
  </div>;
}

function Metric({ icon, label, value, tone = '' }) {
  return <div className="card metric">
    <div className="metricIcon">{icon}</div>
    <span>{label}</span>
    <h3 className={tone}>{value}</h3>
  </div>;
}

function Bar({ label, value, tone }) {
  const clean = Math.max(0, Math.min(100, Number(value) || 0));
  return <div className="barRow">
    <div className="barLabel"><span>{label}</span><b>{Math.round(clean)}%</b></div>
    <div className="barTrack"><div className={`barFill ${tone}`} style={{ width: `${clean}%` }} /></div>
  </div>;
}

function GaugeIcon() {
  return <TrendingUp />;
}

createRoot(document.getElementById('root')).render(<App />);
