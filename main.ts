// StocksRace24Dec01 — trend-core + chop-scalp bot for the xStocks 24h race.
//
// Design (researched on the frozen dev window): short-horizon momentum and
// scalping bleed on the ~30 bps round-trip cost, rotation churns; the money is
// in riding the session's big trend with size, plus a small dip scalp that
// exists to clear the 20-trade race bar.
//
// Trend core: buy when the 60-bar return is over +25 bps AND the 90-bar
// return is over 0; 45% of equity per asset; exit the whole position when
// either window falls under -100 bps; 360-bar (6h) cooldown after a core exit.
// Chop scalp: $50 when the close dips more than 25 bps under the 10-bar EMA;
// sell at +30 bps, -40 bps stop, or after 30 bars.
//
// All math is integer (bigint): no clock, no randomness, no network, so two
// runs on the same data produce the same orders.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS: readonly string[] = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];

// Trend-core parameters (basis points and bars).
const CORE_R60_BPS = 25n;
const CORE_R90_MIN_BPS = 0n;
const CORE_EXIT_BPS = -100n;
const CORE_COOLDOWN_BARS = 360;
const CORE_WEIGHT_BPS = 4500n; // 45% of equity per asset.

// Chop-scalp parameters.
const SCALP_NOTIONAL = 50_000_000n; // $50 in quote units (USDC, 6 decimals).
const SCALP_DIP_BPS = 25n;
const SCALP_TP_BPS = 50n;
const SCALP_SL_BPS = -40n;
const SCALP_MAX_BARS = 30;

const MAX_SLIPPAGE_BPS = 100;
const MIN_NOTIONAL = 1_000_000n; // $1 in quote units.

interface SymState {
  closes: bigint[];
  ema10: bigint | null;
  core: boolean;
  cooldownUntil: number;
  scalpQty: bigint;
  scalpEntry: bigint | null;
  scalpBars: number;
  pendingScalpEntry: bigint | null;
}

function newSymState(): SymState {
  return {
    closes: [],
    ema10: null,
    core: false,
    cooldownUntil: 0,
    scalpQty: 0n,
    scalpEntry: null,
    scalpBars: 0,
    pendingScalpEntry: null,
  };
}

/** Return of closes[i] over closes[i - k], in basis points (truncated). */
function retBps(closes: readonly bigint[], k: number): bigint | null {
  if (closes.length <= k) return null;
  const now = closes[closes.length - 1]!;
  const then = closes[closes.length - 1 - k]!;
  return ((now - then) * 10_000n) / then;
}

const sym = new Map<string, SymState>();
for (const s of SYMBOLS) sym.set(s, newSymState());
let orderNo = 1;

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  // 1. Fold in this batch's fills first: they tell us what actually landed.
  for (const fill of batch.fills) {
    const st = sym.get(fill.symbol);
    if (st === undefined) continue;
    const id = fill.client_id;
    if (id.startsWith('core-')) {
      if (fill.status === 'filled') st.core = true;
    } else if (id.startsWith('scalp-')) {
      if (fill.status === 'filled') {
        st.scalpQty += BigInt(fill.qty);
        st.scalpEntry = st.pendingScalpEntry;
        st.scalpBars = 0;
      }
      st.pendingScalpEntry = null;
    } else if (id.startsWith('cx-')) {
      if (fill.status === 'filled') {
        st.core = false;
        st.cooldownUntil = state.seq + CORE_COOLDOWN_BARS;
        // A core exit flattens the whole position, scalp lot included.
        st.scalpQty = 0n;
        st.scalpEntry = null;
        st.pendingScalpEntry = null;
      }
    } else if (id.startsWith('sx-')) {
      if (fill.status === 'filled') {
        const sold = BigInt(fill.qty);
        st.scalpQty = st.scalpQty > sold ? st.scalpQty - sold : 0n;
        if (st.scalpQty === 0n) st.scalpEntry = null;
      }
    }
  }

  // 2. Record this batch's closes and update the 10-bar EMA.
  for (const bar of batch.bars) {
    const st = sym.get(bar.symbol);
    if (st === undefined) continue;
    const c = BigInt(bar.c);
    st.closes.push(c);
    if (st.closes.length > 400) st.closes.shift();
    st.ema10 = st.ema10 === null ? c : st.ema10 + (c - st.ema10) / 10n;
  }

  // 3. Age any open scalp lot by one bar.
  for (const st of sym.values()) {
    if (st.scalpQty > 0n) st.scalpBars += 1;
  }

  if (state.warmingUp) return [];

  // 4. Decide orders. Sells never fund buys in the same reply, so track the
  // cash the buys of this reply may still spend.
  const orders: OrderInput[] = [];
  let cashLeft = state.cash;

  for (const symbol of SYMBOLS) {
    const st = sym.get(symbol)!;
    const close = state.close(symbol);
    if (close === null) continue;
    const pos = state.positions.get(symbol);
    const posQty = pos === undefined ? 0n : pos.qty;
    const r60 = retBps(st.closes, 60);
    const r90 = retBps(st.closes, 90);

    // Core exit: either window under -100 bps flattens the whole position.
    if (st.core && posQty > 0n && r60 !== null && r90 !== null && (r60 < CORE_EXIT_BPS || r90 < CORE_EXIT_BPS)) {
      orders.push({ side: 'sell', symbol, qty: posQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `cx-${symbol}-${orderNo++}` });
      continue;
    }

    // Core entry: 60-bar over +25 bps and 90-bar over 0, past cooldown.
    if (!st.core && state.seq >= st.cooldownUntil && r60 !== null && r90 !== null && r60 > CORE_R60_BPS && r90 > CORE_R90_MIN_BPS) {
      const target = (state.equity * CORE_WEIGHT_BPS) / 10_000n;
      const room = state.weightRoom(symbol);
      let spend = target < room ? target : room;
      if (spend > cashLeft) spend = cashLeft;
      if (spend >= MIN_NOTIONAL) {
        orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `core-${symbol}-${orderNo++}` });
        cashLeft -= spend;
      }
    }

    // Scalp exit: +30 bps take-profit, -40 bps stop, or 30 bars held.
    if (st.scalpQty > 0n && st.scalpEntry !== null && posQty > 0n) {
      const ret = ((close - st.scalpEntry) * 10_000n) / st.scalpEntry;
      if (ret >= SCALP_TP_BPS || ret <= SCALP_SL_BPS || st.scalpBars >= SCALP_MAX_BARS) {
        const qty = st.scalpQty < posQty ? st.scalpQty : posQty;
        orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `sx-${symbol}-${orderNo++}` });
      }
    }

    // Scalp entry: close more than 25 bps under the 10-bar EMA, $50 a dip.
    // Never buy a dip while the 60-bar trend is hard down (r60 under -100
    // bps): those dips are a falling knife, not a chop scalp.
    if (st.scalpQty === 0n && st.pendingScalpEntry === null && st.ema10 !== null && st.closes.length >= 10 && (r60 === null || r60 >= -100n)) {
      const dip = ((st.ema10 - close) * 10_000n) / st.ema10;
      if (dip > SCALP_DIP_BPS) {
        const room = state.weightRoom(symbol);
        let spend = SCALP_NOTIONAL < room ? SCALP_NOTIONAL : room;
        if (spend > cashLeft) spend = cashLeft;
        if (spend >= MIN_NOTIONAL) {
          orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `scalp-${symbol}-${orderNo++}` });
          st.pendingScalpEntry = close;
          cashLeft -= spend;
        }
      }
    }
  }

  return orders;
}

await runBars({ onBatch });
