# Depth-Contraction Rider — Hourly Solana Trading Bot Sprint (Dec 26)

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/Siriusbounty/depth-rider-sirius-20261227/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/Siriusbounty/depth-rider-sirius-20261227/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Entry for the make.fun competition
`u-anhtan7d123-hourly-solana-trading-bb48c7e2`
(https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2):
a deterministic TypeScript bot for the `agent-fun/bars-replay/v1` harness,
trading hourly bars of FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF.

## Strategy

A sharp 24-hour contraction of a pool's USDC depth (`c_depth`, first hop)
marks a washout: liquidity and price have been marked down together. The bot
buys the deepest contractions and otherwise sits in cash — it is only
invested after a sell-off, never chasing strength.

- Every 12 bars, once 24 bars of history exist, score each symbol by
  `-ln(depth[now] / depth[now-24])`.
- Keep symbols scoring above 0.02 (depth down more than ~2% in 24h), at most
  4 names, each targeted at 24.5% of equity (just under the 25% weight cap).
- Rebalancing is two-step, because a sell's proceeds cannot fund a buy in the
  same reply: sells/trims are decided on the scoring bar, buys on the next
  bar; every order fills at the following bar's open (1-bar latency).
- Min-trades fallback: if fewer than 8 fills have happened by bar 62, trim
  25% of held positions, buy 1.5% slices across the universe on the next bar,
  and close those symbols five bars later, so the >= 8 trades guardrail is
  met even in a quiet window where no signal ever fired.

The bot is causal and deterministic: no clock, no randomness, no network.
`vendor/makefun-bars.ts` is the house bars-replay shim from the competition
kit, copied unchanged.

## Layout

- `main.ts` — the strategy (entrypoint, run as `node main.ts` by the grader)
- `vendor/makefun-bars.ts` — house protocol shim
- `LICENSE` — MIT
- `.makefun/owner.json` — payout wallet claim

## License

MIT — see `LICENSE`.
