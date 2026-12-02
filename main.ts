// DipReel R3 — long-only mean-reversion bot for the make.fun bars replay.
//
// Idea: on 1-minute closes of CBBTC, wait until price stretches at least
// 0.35% below its own 60-minute mean, buy with most of the cash on hand,
// then sell the whole position once price reverts (+0.50% above the mean),
// a stop-loss trips, or the trade has been open too long.
//
// The bot is fully deterministic: no clocks, no randomness, no I/O.
// Indicator math is done in float64 (deterministic across runs); BigInt is
// used only for cash / quantity fields coming from and going to the SDK.

import { runBars } from './vendor/makefun-bars.ts';

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

const SYMBOL = 'CBBTC';

const WINDOW = 60; // closes kept for the rolling mean (minutes)
const ENTRY_DEV_BPS = -35; // enter when close is >= 0.35% below the mean:
// deep enough to skip ordinary noise, shallow enough to still catch dips
const EXIT_DEV_BPS = 50; // exit when close is >= 0.50% above the mean:
// bank the reversion rather than waiting for a full round trip
const STOP_LOSS_BPS = -200; // exit when price is 2.00% below entry price:
// wide enough to ride out a wick, tight enough to cap a failed dip
const MAX_HOLD_MINUTES = 240; // exit after 4 hours in a trade, whatever happens
const BUY_FRACTION_NUM = 50n; // spend 50% of available cash per entry: the
// cbBTC pool is shallow, so a smaller order pays less price impact per fill
const BUY_FRACTION_DEN = 100n;
const MAX_SLIPPAGE_BPS = 100; // tolerate up to 1% slippage on fills
const DRAWDOWN_LIMIT = 0.12; // guard trips at a 12% fall from peak equity

// ---------------------------------------------------------------------------
// Module state (the SDK calls onBatch once per minute; state lives here)
// ---------------------------------------------------------------------------

const closes: number[] = []; // rolling window of recent closes, oldest first
let entryPrice = 0; // float close at which the current entry was decided
let entryTime = 0; // batch.t of the entry bar (kept for reference)
let entryBar = 0; // barCount at the entry bar: hold time is measured in bars,
  // never in bar.t units (t is a unix timestamp, not a minute counter)
let barCount = 0; // number of batches that carried a CBBTC bar
let peakEquity = 0; // highest equity (cash + position value) seen so far
let guardTripped = false; // once true, no new entries for the rest of the run

// ---------------------------------------------------------------------------
// Indicator helpers (float64)
// ---------------------------------------------------------------------------

function mean(values: number[]): number {
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

// Deviation of a price from the window mean, in basis points.
function deviationBps(price: number, sma: number): number {
  return ((price - sma) * 10000) / sma;
}

// Current position record for our symbol, or undefined when flat.
function currentPosition(state: any): any {
  return state.positions.get(SYMBOL);
}

// Mark-to-market value of the position in micro-USDC (float approximation:
// qty valued proportionally against the cost basis using price movement).
function positionValueMicro(pos: any, price: number): number {
  if (entryPrice <= 0) return Number(pos.cost_quote_units);
  return (Number(pos.cost_quote_units) * price) / entryPrice;
}

// ---------------------------------------------------------------------------
// Batch handler
// ---------------------------------------------------------------------------

async function onBatch(state: any, batch: any): Promise<any[]> {
  // Find this minute's CBBTC bar; without one there is nothing to do and
  // the rolling window must not advance.
  let bar: any = undefined;
  for (const b of batch.bars) {
    if (b.symbol === SYMBOL) {
      bar = b;
      break;
    }
  }
  if (!bar) return [];

  const price = Number(bar.c);
  barCount += 1;
  const now = typeof bar.t === 'number' ? bar.t : barCount;

  closes.push(price);
  if (closes.length > WINDOW) closes.shift();

  const pos = currentPosition(state);
  const orders: any[] = [];

  // Warm-up: indicators are meaningless until the window is full.
  if (closes.length < WINDOW) return orders;

  const sma = mean(closes);
  const devBps = deviationBps(price, sma);

  // --- Drawdown guard ----------------------------------------------------
  // Track equity (cash plus the position marked to the current close) and
  // remember its peak. A fall of more than DRAWDOWN_LIMIT from that peak
  // means the regime has turned hostile: stop opening new positions for
  // the rest of the run. Exits are never blocked by the guard.
  const equity = Number(state.cash) + (pos ? positionValueMicro(pos, price) : 0);
  if (equity > peakEquity) peakEquity = equity;
  if (peakEquity > 0 && equity < peakEquity * (1 - DRAWDOWN_LIMIT)) {
    guardTripped = true;
  }

  if (pos) {
    // --- Exit logic ------------------------------------------------------
    // Any single trigger closes the whole position. Because a sell can be
    // refused (slippage), the same check simply runs again on the next bar
    // while the position is still there, which re-issues the order.
    let shouldExit = false;

    // 1) Reversion take-profit: price has climbed back above its mean.
    if (devBps >= EXIT_DEV_BPS) shouldExit = true;

    // 2) Stop-loss: price has fallen too far below the entry price.
    if (entryPrice > 0) {
      const lossBps = ((price - entryPrice) * 10000) / entryPrice;
      if (lossBps <= STOP_LOSS_BPS) shouldExit = true;
    }

    // 3) Max hold: the trade has been open long enough; mean reversion
    //    that has not happened by now is not coming on this trade.
    if (barCount - entryBar >= MAX_HOLD_MINUTES) shouldExit = true;

    if (shouldExit) {
      orders.push({
        side: 'sell',
        symbol: SYMBOL,
        qty: pos.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
    return orders;
  }

  // --- Entry logic -------------------------------------------------------
  // We are flat here (the holding branch returned above). If entry
  // bookkeeping is still set, the previous position has closed since the
  // last batch — clear it so a stale entry price can never leak into the
  // valuation or stop-loss of a future trade.
  if (entryPrice !== 0) {
    entryPrice = 0;
    entryTime = 0;
    entryBar = 0;
  }

  // Flat, window full, price stretched below its mean, guard not tripped.
  if (!guardTripped && devBps <= ENTRY_DEV_BPS) {
    const cash: bigint = state.cash;
    const notional = (cash * BUY_FRACTION_NUM) / BUY_FRACTION_DEN;
    if (notional > 0n) {
      entryPrice = price;
      entryTime = now;
      entryBar = barCount;
      orders.push({
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: notional,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
  }

  return orders;
}

await runBars({ onBatch });
