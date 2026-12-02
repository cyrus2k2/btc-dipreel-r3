# DipReel R3

A long-only mean-reversion trading bot for CBBTC on 1-minute bars, written
for the bars replay protocol. It keeps a rolling window of the last 60
closes and watches how far the current close sits from that window's mean.
When price stretches at least 0.35% below its own 60-minute mean, the bot
treats the move as an overextended dip and buys with 90% of the cash on
hand. It then holds until the reversion plays out or a safety exit fires.

Exits close the whole position. The primary exit is the reversion itself:
once the close is back at least 0.50% above the mean, the trade is done. A
stop-loss cuts the trade if price falls 2.00% below the entry price, and a
maximum hold of 240 minutes closes any trade that has simply taken too
long. A portfolio-level drawdown guard watches equity against its running
peak; if equity falls more than 12% from that peak, the bot stops opening
new positions for the rest of the run (exits still go through).

The bot is fully deterministic — no wall clock, no randomness, no I/O.
Indicator math is done in float64; BigInt is used only for cash and
quantity fields at the SDK boundary. If a sell is refused on slippage, the
exit conditions are simply re-evaluated on the next bar and the order is
re-issued while the position remains open.

## Parameters

- Window: 60 closes (1 hour of 1-minute bars) for the rolling mean
- Entry deviation: at or below -35 bps versus the mean (-0.35%)
- Exit deviation: at or above +50 bps versus the mean (+0.50%)
- Stop-loss: at or below -200 bps versus the entry price (-2.00%)
- Maximum hold: 240 minutes from the entry bar
- Position size: 90% of available cash per entry
- Slippage tolerance: 100 bps on both buys and sells
- Drawdown guard: entries halt after a 12% fall from peak equity

[![make.fun bounty](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/cyrus2k2/btc-dipreel-r3/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/cyrus2k2/btc-dipreel-r3/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
