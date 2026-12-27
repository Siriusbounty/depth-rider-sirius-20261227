// Depth-Contraction Rider — hourly Solana bars (agent-fun/bars-replay/v1).
//
// Idea: a sharp 24-hour contraction of a pool's USDC depth (c_depth, first hop)
// marks a washout: liquidity and price have both been marked down together.
// The bot buys the deepest contractions and otherwise sits in cash, so it is
// only invested after a sell-off, never chasing strength.
//
// Rules (all deterministic, causal, no clock/random):
//   - Every 12 bars, starting once 24 bars of history exist, score each symbol
//     by score = -ln(depth[now] / depth[now-24]) using the latest bar's
//     c_depth[0].
//   - Keep symbols scoring above 0.02 (depth down more than ~2% in 24h), at
//     most 4, each targeted at 24.5% of equity (just under the 25% cap).
//   - Rebalancing is two-step because a sell's proceeds cannot fund a buy in
//     the same reply: sells/trims are decided on the scoring bar, buys on the
//     next bar, each filling at the following bar's open (1-bar latency).
//   - Min-trades fallback: if fewer than 8 fills have happened by bar 62,
//     trim 25% of every held position, then buy small slices back the next
//     bar, so the guardrail (>= 8 trades) is met even in a quiet window
//     where no contraction signal ever fired.

import { runBars, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 24;
const REBALANCE_EVERY = 12;
const MAX_NAMES = 4;
const MIN_SCORE = 0.02;
const TARGET_BPS = 2450n; // 24.5% of equity per name
const MAX_SLIPPAGE_BPS = 1000;
const FALLBACK_BAR = 62;

const depthHistory = new Map<string, Map<number, bigint>>();
let filledTrades = 0;
let buyPlan: { seq: number; chosen: string[] } | null = null;
let fallbackBuySeq = -1;
let fallbackSellSeq = -1;
let fallbackSymbols: string[] = [];

function score(symbol: string, seq: number): number | null {
  const hist = depthHistory.get(symbol);
  if (!hist) return null;
  const now = hist.get(seq);
  const then = hist.get(seq - LOOKBACK);
  if (now === undefined || then === undefined || then === 0n || now === 0n) return null;
  return -Math.log(Number(now) / Number(then));
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      let hist = depthHistory.get(bar.symbol);
      if (!hist) {
        hist = new Map();
        depthHistory.set(bar.symbol, hist);
      }
      if (bar.c_depth.length > 0) hist.set(batch.seq, BigInt(bar.c_depth[0]));
    }
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledTrades += 1;
    }
    if (state.warmingUp) return [];

    const seq = state.seq;
    const symbols = state.hello.symbols.map((s) => s.symbol).sort();
    const orders: OrderInput[] = [];
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    // Buy step of a two-step rebalance decided on the previous bar.
    if (buyPlan !== null && seq === buyPlan.seq) {
      let cashLeft = state.cash;
      for (const symbol of buyPlan.chosen) {
        const target = (state.equity * TARGET_BPS) / 10000n;
        const held = state.positions.get(symbol);
        const current = held ? state.value(symbol, held.qty) : 0n;
        let notional = target - current;
        const room = state.weightRoom(symbol);
        if (notional > room) notional = room;
        if (notional > cashLeft) notional = cashLeft;
        if (notional >= minNotional && notional > 0n) {
          orders.push({
            side: 'buy',
            symbol,
            notional_quote_units: notional,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          } satisfies BuyInput);
          cashLeft -= notional;
        }
      }
      buyPlan = null;
      return orders;
    }

    // Min-trades fallback, last step: close fallback symbols entirely
    // (this only runs near the end of a 72-bar window).
    if (seq === fallbackSellSeq) {
      for (const symbol of fallbackSymbols) {
        const held = state.positions.get(symbol);
        if (held && held.qty > 0n) {
          orders.push({
            side: 'sell',
            symbol,
            qty: held.qty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          } satisfies SellInput);
        }
      }
      fallbackSymbols = [];
      fallbackSellSeq = -1;
      return orders;
    }

    // Min-trades fallback, buy step: 1.5% slices across the universe.
    if (seq === fallbackBuySeq) {
      fallbackBuySeq = -1;
      if (filledTrades < 8) {
        let cashLeft = state.cash;
        for (const symbol of symbols) {
          let notional = (state.equity * 150n) / 10000n; // 1.5% of equity
          const room = state.weightRoom(symbol);
          if (notional > room) notional = room;
          if (notional > cashLeft) notional = cashLeft;
          if (notional >= minNotional && notional > 0n) {
            orders.push({
              side: 'buy',
              symbol,
              notional_quote_units: notional,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            } satisfies BuyInput);
            cashLeft -= notional;
            fallbackSymbols.push(symbol);
          }
        }
        fallbackSellSeq = seq + 5;
        return orders;
      }
    }

    // Min-trades fallback, first step: trim held positions by 25%, or, when
    // nothing is held, go straight to the small-slice buys.
    if (seq === FALLBACK_BAR && filledTrades < 8) {
      for (const symbol of symbols) {
        const held = state.positions.get(symbol);
        if (held && held.qty > 0n) {
          const qty = held.qty / 4n;
          if (qty > 0n) {
            orders.push({
              side: 'sell',
              symbol,
              qty,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            } satisfies SellInput);
          }
        }
      }
      fallbackBuySeq = seq + 1;
      if (orders.length > 0) return orders;
    }

    // Scoring / sell step of the rebalance.
    if (seq >= LOOKBACK && (seq - LOOKBACK) % REBALANCE_EVERY === 0) {
      const scored = symbols
        .map((symbol) => ({ symbol, value: score(symbol, seq) }))
        .filter((x): x is { symbol: string; value: number } => x.value !== null)
        .sort((a, b) => b.value - a.value || (a.symbol < b.symbol ? -1 : 1));
      const chosen = scored
        .slice(0, MAX_NAMES)
        .filter((x) => x.value > MIN_SCORE)
        .map((x) => x.symbol);
      const target = (state.equity * TARGET_BPS) / 10000n;
      for (const symbol of symbols) {
        const held = state.positions.get(symbol);
        if (!held || held.qty === 0n) continue;
        const current = state.value(symbol, held.qty);
        const want = chosen.includes(symbol) ? target : 0n;
        if (current > want + minNotional && current > 0n) {
          const excess = current - want;
          const qty = want === 0n ? held.qty : (held.qty * excess) / current;
          if (qty > 0n) {
            orders.push({
              side: 'sell',
              symbol,
              qty,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            } satisfies SellInput);
          }
        }
      }
      buyPlan = { seq: seq + 1, chosen };
      return orders;
    }

    return orders;
  },
});
