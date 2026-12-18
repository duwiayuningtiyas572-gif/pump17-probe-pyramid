// pump17-probe-pyramid: a paper-trading bot for make.fun's pump.fun replay
// (agent-fun/replay/v2). The grader runs `node main.ts`; hello / batch / done
// arrive as JSON lines on stdin and every batch is answered with one reply
// line carrying that batch's orders, decided at its slot.
//
// Idea, in one breath: probe mature coins that are being accumulated
// slowly below their peak, press only the probes the market itself proves
// -- on the dip after proof, never chasing strength -- and bank the far
// right tail instead of the first green tick. Frenzy buying at a peak was
// the losing pattern in every earlier version, so admission demands many
// distinct buyers arriving over hundreds of slots, inflow that is
// meaningful next to the reserve without dwarfing it, and a fall that has
// already stopped. A broad-but-not-dipped mature coin probes at half size,
// and a tiny coverage lane keeps the book turning over distinct coins
// without blocking the main lanes. Exits are a hard stop for unproven
// probes, a full bank at a large multiple (sliced far banks once a
// position has been pyramided), a trailing floor after a real run, and a
// long clock, because slow coins pay slowly. An equity guard shrinks and
// then stops adds as drawdown deepens, well before the 50% guardrail.

const SOL = 1_000_000_000;

// Tunables. Sizes are lamports unless named otherwise.
const P = {
  probeLamports: 140_000_000, // 0.14 SOL lane-A probe; lane B probes at ~half
  probeReserveBps: 90, // and never above 0.90% of the coin's real reserve
  minTicketLamports: 22_000_000, // below this the round-trip fees eat the point
  addLadder: [80_000_000, 120_000_000, 180_000_000, 260_000_000, 360_000_000],
  addProof: [1.3, 1.55, 1.9, 2.4, 3.0], // peak value/cost that must have been proven
  maxPositionCost: 2_000_000_000, // 2 SOL into one coin, ever
  addCooldownSlots: 400,
  buySlippageBps: 200, // refuse to chase a price that ran during latency
  sellSlippageBps: 800,
  bankSlippageBps: 450,
  // Probe admission. Two lanes, both slow and broad: frenzy buying at the
  // peak was the losing pattern, so a probe needs many distinct buyers
  // arriving over hundreds of slots, not a vertical minute.
  minRealSol: 2.5,
  maxRealSol: 34,
  minTrades: 24,
  windowTrades: 24, // recent-flow window, in trades on that coin
  minBuyShare: 0.58,
  minBuyers: 12,
  minRateSlots: 140, // the 24-trade window must span at least this long
  dipLow: 0.62, // lane A: price at 62-93% of its peak -- dipped, not dead
  dipHigh: 0.93,
  minMomentum: 0.93, // and no longer falling over the last 10 trades
  maxSellShareVol: 0.45,
  reentryCooldownSlots: 1000,
  // Exits. Slow coins need a long clock: the edge is the far tail, so
  // banks sit at large multiples and the trail only arms after a real run.
  probeStop: 0.82, // value/cost floor before any add has been earned
  provenStop: 0.88,
  trailGiveback: 0.6, // exit if value falls to 60% of its peak ratio
  banks: [
    { at: 1.65, frac: 1 },
  ],
  staleSlots: 14000, // held this long without proof: leave
  staleRatio: 1.08,
  hardClockSlots: 24000,
  reserveDrain: 0.58, // real reserve below 58% of its since-entry peak: leave
  // Equity guard.
  guardSoftDrawdown: 0.18, // halve adds
  guardHardDrawdown: 0.32, // no adds, probes only
};

type Tick = { slot: number; price: number; buy: boolean; sol: number; user: string };

type Coin = {
  mint: string;
  createdSlot: number | null;
  price: number; // lamports per token unit, virtual quote / virtual token
  realSol: number;
  trades: number;
  complete: boolean;
  ticks: Tick[]; // last ~140 trades, oldest first
  peakPrice: number;
  lastSlot: number;
};

type Held = {
  entrySlot: number;
  stage: number; // ladder steps already taken
  peakRatio: number;
  peakRealSol: number;
  lastAddSlot: number;
  banked: number; // banks already taken
  lane: number; // 2 = main probe, 1 = broad, 0 = tiny coverage probe
  lastBankSlot: number;
};

type Order =
  | { side: "buy"; client_id: string; mint: string; quote_lamports: string; max_slippage_bps: number }
  | { side: "sell"; client_id: string; mint: string; token_amount: string; max_slippage_bps: number };

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const pending = new Map<string, { mint: string; slot: number }>(); // client_id -> order
const pendingMint = new Set<string>();
const cooldownUntil = new Map<string, number>();
let cash = 10 * SOL;
let capital = 10 * SOL;
let maxOpen = 5;
let maxOrders = 16;
let orderSeq = 0;
let peakEquity = 10 * SOL;
let positions = new Map<string, { tokens: bigint; cost: number }>();

function coin(mint: string): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      mint, createdSlot: null, price: 0, realSol: 0, trades: 0,
      complete: false, ticks: [], peakPrice: 0, lastSlot: -1,
    };
    coins.set(mint, c);
  }
  return c;
}

function priceOf(vQuote: string, vToken: string): number {
  const t = Number(vToken);
  return t > 0 ? Number(vQuote) / t : 0;
}

// Recent-flow summary over the coin's last `n` trades.
function flow(c: Coin, n: number) {
  const t = c.ticks.slice(-n);
  let buys = 0, buySol = 0, sellSol = 0;
  const buyers = new Set<string>();
  for (const x of t) {
    if (x.buy) { buys++; buySol += x.sol; buyers.add(x.user); }
    else sellSol += x.sol;
  }
  const ago = c.ticks.length > 10 ? c.ticks[c.ticks.length - 11].price : 0;
  return {
    n: t.length,
    buyShare: t.length ? buys / t.length : 0,
    buyers: buyers.size,
    netSol: buySol - sellSol,
    volSol: buySol + sellSol,
    sellVolShare: buySol + sellSol > 0 ? sellSol / (buySol + sellSol) : 0,
    momentum: ago > 0 && c.price > 0 ? c.price / ago : 1,
    rateSlots: t.length > 1 ? t[t.length - 1].slot - t[0].slot : 0,
    fromPeak: c.peakPrice > 0 ? c.price / c.peakPrice : 1,
  };
}

function positionValue(mint: string): number {
  const pos = positions.get(mint);
  const c = coins.get(mint);
  if (!pos || !c || c.price <= 0) return 0;
  return Number(pos.tokens) * c.price;
}

function equity(): number {
  let e = cash;
  for (const mint of positions.keys()) e += positionValue(mint);
  return e;
}

function drawdown(): number {
  const e = equity();
  if (e > peakEquity) peakEquity = e;
  return peakEquity > 0 ? 1 - e / peakEquity : 0;
}

function buyOrder(mint: string, lamports: number, slot: number, orders: Order[]): boolean {
  const amount = Math.floor(Math.min(lamports, cash * 0.92));
  if (amount < P.minTicketLamports || orders.length >= maxOrders) return false;
  const id = `o${++orderSeq}`;
  orders.push({
    side: "buy", client_id: id, mint,
    quote_lamports: String(amount), max_slippage_bps: P.buySlippageBps,
  });
  pending.set(id, { mint, slot });
  pendingMint.add(mint);
  cash -= amount; // reserve locally until the fill report reconciles cash
  return true;
}

function sellOrder(mint: string, frac: number, slot: number, orders: Order[], slip: number): boolean {
  const pos = positions.get(mint);
  if (!pos || pos.tokens <= 0n || orders.length >= maxOrders) return false;
  let tokens = frac >= 1 ? pos.tokens : (pos.tokens * BigInt(Math.round(frac * 1000))) / 1000n;
  if (tokens <= 0n) tokens = pos.tokens;
  const id = `o${++orderSeq}`;
  orders.push({
    side: "sell", client_id: id, mint,
    token_amount: tokens.toString(), max_slippage_bps: slip,
  });
  pending.set(id, { mint, slot });
  pendingMint.add(mint);
  return true;
}

// Score a fresh coin as a probe candidate; -1 means "not admitted".
function probeScore(c: Coin, slot: number): number {
  if (c.complete || c.price <= 0) return -1;
  if (c.trades < P.minTrades) return -1;
  if ((cooldownUntil.get(c.mint) ?? -1) > slot) return -1;
  const f = flow(c, P.windowTrades);
  if (f.n < P.windowTrades) return -1;
  if (f.buyShare < P.minBuyShare || f.buyers < P.minBuyers) return -1;
  if (f.netSol <= 0 || f.sellVolShare > P.maxSellShareVol) return -1;
  if (f.rateSlots < P.minRateSlots) return -1; // frenzy, not accumulation
  const netRel = c.realSol > 0 ? f.netSol / c.realSol : 9;
  const volRel = c.realSol > 0 ? f.volSol / c.realSol : 9;
  // Mature coins only for real size: a long trade history, a reserve that
  // has already attracted double-digit SOL, and inflow that is meaningful
  // next to that reserve without dwarfing it (a dwarfing inflow is the
  // blowoff, not the accumulation).
  const mature = c.trades >= 140 && c.realSol >= 9 && c.realSol <= 38
    && (c.createdSlot === null || slot - c.createdSlot >= 900)
    && netRel >= 0.02 && netRel <= 0.32 && volRel <= 1.05
    && f.rateSlots <= 2600 && f.buyShare <= 0.82 && f.momentum <= 1.22;
  // Sweet-spot score: extremes of inflow, breadth and speed are penalised,
  // not rewarded -- ranking by raw inflow bought the top of every move.
  const sweet = 30
    - Math.abs(Math.log(Math.max(netRel, 0.01) / 0.15)) * 6
    - Math.abs(f.fromPeak - 0.84) * 22
    - Math.abs(Math.log(Math.max(f.rateSlots, 1) / 900)) * 3
    - Math.max(0, f.buyers - 16) * 1.2
    + Math.min(c.realSol, 24) * 0.15;
  // Lane A: mature, dipped below its peak, fall already over.
  if (mature && f.fromPeak >= P.dipLow && f.fromPeak <= P.dipHigh && f.momentum >= P.minMomentum) {
    return 100 + sweet;
  }
  // Lane B: mature and exceptionally broad even without the dip; half size.
  if (mature && f.buyers >= 14 && f.buyShare >= 0.66 && f.rateSlots >= 200 && f.fromPeak >= 0.55) {
    return 40 + sweet;
  }
  // Lane C: tiny coverage probe on any broad slow coin, so the book keeps
  // turning over enough distinct coins; short clock, tight bank.
  if (c.realSol >= 5 && c.realSol <= 35 && f.buyers >= 12 && f.buyShare >= 0.6
    && f.rateSlots >= 180 && f.fromPeak >= 0.58 && f.fromPeak <= 0.95 && f.momentum >= 0.95
    && netRel <= 0.4 && volRel <= 1.2) return sweet;
  return -1;
}

function decide(slot: number, fresh: Set<string>): Order[] {
  const orders: Order[] = [];
  const dd = drawdown();

  // 1) Manage what we hold: banks, stops, trails, clocks, ladder adds.
  for (const [mint, pos] of positions) {
    const c = coins.get(mint);
    if (!c || c.complete || pendingMint.has(mint)) continue;
    let h = held.get(mint);
    if (!h) {
      h = { entrySlot: slot, stage: 0, peakRatio: 1, peakRealSol: c.realSol, lastAddSlot: slot, banked: 0, lastBankSlot: -9999, lane: 2 };
      held.set(mint, h);
    }
    const value = positionValue(mint);
    const ratio = pos.cost > 0 ? value / pos.cost : 1;
    if (ratio > h.peakRatio) h.peakRatio = ratio;
    if (c.realSol > h.peakRealSol) h.peakRealSol = c.realSol;
    const age = slot - h.entrySlot;
    const f = flow(c, 18);

    // Bank the far tail in slices; the remainder keeps running.
    const bankTable = h.stage > 0
      ? [{ at: 1.9, frac: 0.3 }, { at: 3.0, frac: 0.35 }, { at: 5.0, frac: 0.4 }, { at: 8.0, frac: 0.5 }]
      : P.banks;
    const bank = h.lane === 0 ? (h.banked === 0 ? { at: 1.35, frac: 1 } : undefined) : bankTable[h.banked];
    if (bank && ratio >= bank.at && slot - h.lastBankSlot >= 30) {
      if (sellOrder(mint, bank.frac, slot, orders, P.bankSlippageBps)) {
        h.banked++;
        h.lastBankSlot = slot;
        continue;
      }
    }

    const stop = h.lane === 0 ? 0.85 : h.stage === 0 ? P.probeStop : P.provenStop;
    const trailFloor = h.peakRatio >= 1.55 ? h.peakRatio * P.trailGiveback : 0;
    const stale = h.lane === 0 ? (age > 2500 && ratio < 1.05) : (age > P.staleSlots && ratio < P.staleRatio);
    const clocked = age > P.hardClockSlots && !(ratio > 1.8 && f.buyShare > 0.55);
    if (ratio <= stop || (trailFloor > 0 && ratio <= trailFloor) || stale || clocked) {
      if (sellOrder(mint, 1, slot, orders, P.sellSlippageBps)) {
        cooldownUntil.set(mint, slot + P.reentryCooldownSlots);
        held.delete(mint);
      }
      continue;
    }

    // Ladder add: only a position the market has already paid for, with
    // buyers still arriving, and never past the reserve cap or cost cap.
    const step = h.stage;
    if (
      step < P.addLadder.length && h.lane >= 1 && dd < P.guardHardDrawdown &&
      h.peakRatio >= P.addProof[step] && ratio >= 1.03 && ratio <= 1.24 &&
      slot - h.lastAddSlot >= P.addCooldownSlots &&
      pos.cost < P.maxPositionCost && f.buyShare >= 0.55 && f.buyers >= 10 && f.netSol > 0 &&
      c.realSol >= P.minRealSol && c.realSol <= P.maxRealSol + 10
    ) {
      let size = P.addLadder[step];
      if (dd >= P.guardSoftDrawdown) size = Math.floor(size / 2);
      size = Math.min(size, (c.realSol * SOL * P.probeReserveBps) / 10_000 * 1.12);
      size = Math.min(size, P.maxPositionCost - pos.cost);
      if (buyOrder(mint, size, slot, orders)) {
        h.stage++;
        h.lastAddSlot = slot;
      }
    }
  }

  // 2) Fill free slots with the best fresh probes. A slot freed by an exit
  //    above is not reused this batch: the sell has not filled yet, and the
  //    open-position cap counts what the harness still sees.
  const openCount = positions.size + [...pendingMint].filter((m) => !positions.has(m)).length;
  let free = maxOpen - openCount;
  if (free > 0 && cash > capital * 0.12) {
    const ranked: { c: Coin; score: number }[] = [];
    for (const mint of fresh) {
      if (positions.has(mint) || pendingMint.has(mint)) continue;
      const c = coins.get(mint);
      if (!c) continue;
      const score = probeScore(c, slot);
      if (score >= 0) ranked.push({ c, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    let laneCOpen = [...held.values()].filter((h) => h.lane === 0).length;
    for (const { c, score } of ranked) {
      if (free <= 0) break;
      if (score < 40 && (free < 2 || laneCOpen >= 3)) continue; // keep slots for lane A/B
      const laneSize = score >= 100 ? P.probeLamports : score >= 40 ? Math.floor(P.probeLamports * 0.55) : 30_000_000;
      const size = Math.min(
        laneSize,
        (c.realSol * SOL * P.probeReserveBps) / 10_000,
      );
      if (buyOrder(c.mint, size, slot, orders)) {
        held.set(c.mint, {
          entrySlot: slot, stage: 0, peakRatio: 1, peakRealSol: c.realSol,
          lastAddSlot: slot, banked: 0, lastBankSlot: -9999,
          lane: score >= 100 ? 2 : score >= 40 ? 1 : 0,
        });
        free--;
        if (score < 40) laneCOpen++;
      }
    }
  }
  return orders;
}

function onBatch(msg: any): Order[] {
  const slot: number = msg.slot;
  // Reconcile pending orders from fills; a fill of any status settles it.
  for (const fill of msg.fills ?? []) {
    const p = pending.get(fill.client_id);
    if (p) {
      pending.delete(fill.client_id);
      if (![...pending.values()].some((x) => x.mint === p.mint)) pendingMint.delete(p.mint);
      if (fill.status !== "filled" && fill.side === "buy" && !positions.has(p.mint)) {
        held.delete(p.mint); // probe never landed; forget the placeholder
      }
    }
  }
  // Forget pending orders the harness never reported (defensive; fills
  // normally arrive within a few slots).
  for (const [id, p] of pending) {
    if (slot - p.slot > 60) {
      pending.delete(id);
      if (![...pending.values()].some((x) => x.mint === p.mint)) pendingMint.delete(p.mint);
    }
  }

  cash = Number(msg.account?.cash_lamports ?? cash);
  positions = new Map();
  for (const pos of msg.account?.positions ?? []) {
    positions.set(pos.mint, { tokens: BigInt(pos.token_amount), cost: Number(pos.cost_lamports) });
  }
  for (const mint of [...held.keys()]) {
    if (!positions.has(mint) && !pendingMint.has(mint)) held.delete(mint);
  }

  const fresh = new Set<string>();
  for (const ev of msg.events ?? []) {
    if (ev.event === "CreateEvent") {
      const c = coin(ev.mint);
      c.createdSlot = ev.slot;
      c.price = priceOf(ev.virtual_quote_reserves, ev.virtual_token_reserves);
      c.realSol = 0;
      c.lastSlot = ev.slot;
    } else if (ev.event === "TradeEvent") {
      const c = coin(ev.mint);
      c.price = priceOf(ev.virtual_quote_reserves, ev.virtual_token_reserves);
      c.realSol = Number(ev.real_quote_reserves) / SOL;
      c.trades++;
      c.lastSlot = ev.slot;
      if (c.price > c.peakPrice) c.peakPrice = c.price;
      c.ticks.push({
        slot: ev.slot, price: c.price, buy: !!ev.is_buy,
        sol: Number(ev.quote_amount ?? ev.sol_amount ?? 0) / SOL, user: String(ev.user ?? ""),
      });
      if (c.ticks.length > 140) c.ticks.splice(0, c.ticks.length - 140);
      fresh.add(ev.mint);
    } else if (ev.event === "CompleteEvent") {
      const c = coin(ev.mint);
      c.complete = true;
      held.delete(ev.mint);
    }
  }
  for (const mark of msg.marks ?? []) {
    const c = coin(mark.mint);
    const p = priceOf(mark.virtual_quote_reserves, mark.virtual_token_reserves);
    if (p > 0) c.price = p;
    c.realSol = Number(mark.real_quote_reserves) / SOL;
  }
  return decide(slot, fresh);
}

const decoder = new TextDecoder();
let buffer = "";
for await (const chunk of process.stdin) {
  buffer += decoder.decode(chunk as Uint8Array, { stream: true });
  let nl = buffer.indexOf("\n");
  while (nl >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    nl = buffer.indexOf("\n");
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.type === "hello") {
      capital = Number(msg.capital?.lamports ?? capital);
      cash = capital;
      peakEquity = capital;
      maxOpen = msg.caps?.max_open_positions ?? maxOpen;
      maxOrders = msg.caps?.max_orders_per_batch ?? maxOrders;
    } else if (msg.type === "batch") {
      const orders = onBatch(msg);
      process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
    } else if (msg.type === "done") {
      process.exit(0);
    }
  }
}
