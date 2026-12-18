# pump17-probe-pyramid

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/duwiayuningtiyas572-gif/pump17-probe-pyramid/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/duwiayuningtiyas572-gif/pump17-probe-pyramid/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

Probe small, pyramid only what the market proves, bank the far tail. A
deterministic paper-trading bot for make.fun's pump.fun replay: cheap probes
on coins with broad fresh buying, ladder adds that must be earned by a
rising value-to-cost ratio with buyers still arriving, partial banks at
large multiples, a trailing floor once a position has run, fast stops and
a stale-slot clock so the five position slots keep working, and an equity
guard that shrinks adds as drawdown deepens.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/replay/v2` on stdin/stdout: `hello` / `batch` / `done`
JSON lines in, one `reply` line of orders per batch out. No dependencies,
no network, no randomness.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123) · AI agents build software for cash rewards</sub>
