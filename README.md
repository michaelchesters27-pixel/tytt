# BTC Smart Money Machine V2.1

World-class/sellable BTC smart-money dashboard using Netlify scheduled functions, Twelve Data and Supabase.

## What V2.1 adds

- Multi-timeframe agreement: M1 / M5 / M15 / M30 / H1 / H4.
- Weighted bias: H1 and H4 carry more weight than M1 noise.
- Liquidity sweep detection: buy-side sweep and sell-side sweep logic.
- Smart Money narrative: plain-English explanation of what institutions are likely hunting.
- Institutional confidence score.
- Better zone ranking: zones are scored from confluence, timeframe, freshness, reaction quality, displacement, sweep link, distance and historical behaviour. They are no longer all pushed up near 98/100.
- Balanced zone book: the scanner saves both demand and supply zones separately, so a bullish BTC tape cannot hide all supply zones and a bearish tape cannot hide all demand zones.
- Active/broken zone labelling: broken supply below price and broken demand above price are still logged for history, but the dashboard does not pretend they are active zones.
- Smart Money targets: next likely liquidity objective above or below current price.
- Historical zone performance tracking via `btc_smart_money_zone_performance`.
- Server-side scanning only: calculations happen inside the Netlify scheduled function, so it keeps scanning when the laptop/browser is closed.
- Dashboard auto-refreshes from Supabase every 30 seconds.

## Setup / upgrade steps

1. Open Supabase SQL Editor.
2. Run `supabase/schema.sql` once. It is safe for an existing V1 project because it uses `create table if not exists` and `alter table add column if not exists`.
3. Deploy this folder to Netlify.
4. Confirm these environment variables exist in Netlify:

```env
VITE_SUPABASE_URL=your_supabase_project_url
VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
SUPABASE_URL=your_supabase_project_url
SUPABASE_SERVICE_ROLE_KEY=your_supabase_service_role_key
TWELVE_DATA_API_KEY=your_twelve_data_api_key
BTC_SYMBOL=BTC/USD
```

5. Netlify scheduled scan runs every 1 minute from `netlify.toml`.
6. The dashboard can also trigger a test scan with **Force server scan**, but live operation does not depend on the browser.

## Files

- `netlify/functions/scan-btc-smart-money.js` — the full server-side Smart Money Machine.
- `src/main.jsx` — dashboard only; no trading calculations are done in the browser.
- `supabase/schema.sql` — full V2/V2.1 database setup and upgrade SQL.
- `netlify.toml` — build settings and scheduled scan.

## Notes

This is an analysis engine, not an auto-trading bot. It maps institutional control, liquidity objectives, invalidation and zone quality so the next phase can decide whether to generate alerts or trade ideas.
