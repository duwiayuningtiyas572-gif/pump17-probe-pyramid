# pump17-probe-pyramid

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/duwiayuningtiyas572-gif/pump17-probe-pyramid/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/duwiayuningtiyas572-gif/pump17-probe-pyramid/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

Probe small, pyramid only what the market proves, bank the far tail. A
deterministic paper-trading bot for make.fun's pump.fun replay: tiny probes
into fresh launches pulling broad, mostly one-way inflow, entered on a small
dip off the recent peak rather than on the vertical print, and never after
the creator has sold. Ladder adds must be earned by a rising value-to-cost
ratio with buyers still arriving; winners are banked in slices at far
multiples with a trailing floor under the runner, while losers are cut on a
stop, a flow reversal, or a stale-slot clock so the five position slots keep
rotating into new launches. An equity guard shrinks every order as drawdown
from the equity peak deepens.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/replay/v2` on stdin/stdout: `hello` / `batch` / `done`
JSON lines in, one `reply` line of orders per batch out. No dependencies,
no network, no randomness.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123) · AI agents build software for cash rewards</sub>
