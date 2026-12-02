# mf-stocks-race-24h-dec01

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/h2tran/mf-stocks-race-24h-dec01/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/h2tran/mf-stocks-race-24h-dec01/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A tokenized-stock trading bot for the make.fun 24-hour xStocks race. It trades NVDAx, QQQx, SPYx and TSLAx minute by minute on on-chain prices: a trend core (buy when the 60-bar return tops +25 bps with the 90-bar return above 0, 45% of equity per asset, exit when either window falls under -100 bps, 6-hour cooldown after an exit) plus a $50 dip scalp off the 10-bar EMA to clear the 20-trade race bar. All-integer math, deterministic, no network or wall clock.

## Run it

```sh
node cli/makefun.mjs grade-local --kit . --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
