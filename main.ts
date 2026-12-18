// Launch-inflow pyramid for the pump.fun replay (agent-fun/replay/v2).
//
// Idea: a fresh coin that is pulling broad, mostly one-way buying has already
// told us where attention is. We do not chase the first vertical print. We
// wait for a small dip off the recent peak while that inflow is still alive,
// probe tiny, and then only pyramid into positions the market has already
// paid us on. Winners are banked in slices at far multiples and the runner
// is left alone; losers are cut on a stop, a stale clock, or a flow reversal
// so the five position slots keep rotating into new launches. A creator who
// has already sold is a hard skip. An equity guard shrinks every order as
// drawdown from the equity peak deepens, so a hostile window is traded
// small while a winning one keeps its full pyramid.
//
// Deterministic, no dependencies, no clock, no randomness. Orders are decided
// per batch (hello / batch / done JSON lines on stdin, one reply per batch).

const P = {
  win: 90, // inflow window, slots
  minAge: 6,
  maxAge: 1200, // older coins only as revivals with real size behind them
  revivalReal: 18, // SOL of real reserve for a revival entry
  minReal: 2.5,
  maxReal: 62,
  minBuySol: 1.4, // buy SOL inside the window
  minBuys: 6,
  minUniq: 7, // distinct buyers inside the window
  minShare: 0.68, // buy share of window flow
  maxSingle: 0.6, // largest single buy as a share of window buys
  minMult: 1.12, // price versus the create price
  maxMult: 7,
  minMom: 1.02, // price versus one window ago
  maxSpike15: 1.75, // refuse a vertical print in the last 15 slots
  entryDip: 0.08, // enter at least this far under the 250-slot peak
  probe: 0.012, // SOL
  probeMin: 0.01,
  maxCost: 1.5, // SOL of cost in one coin, adds included
  addRatios: [1.22, 1.6, 2.4, 3.8], // value/cost that earns each add
  addMult: [3.125, 5.625, 8.125, 11.25], // add size as a multiple of the probe
  addCooldown: 20,
  addShare: 0.58, // inflow must still be mostly buying to add
  stop: 0.72,
  staleSlots: 140,
  staleRatio: 1.08,
  stale2Slots: 340,
  stale2Ratio: 1.4,
  revShare: 0.38, // flow reversal exit
  trailStart: 2.2,
  trailFrac: 0.55,
  deadSlots: 900,
  banks: [
    [3, 0.25],
    [6, 0.3],
    [12, 0.4],
    [25, 0.5],
  ], // far-tail partial banks: [value/cost, fraction of remaining sold]
  cooldown: 350, // slots before re-entering a coin we exited
  guard1: 0.08, // drawdown from the equity peak: size at 0.6x
  guard2: 0.16, // drawdown from the equity peak: size at 0.35x
};

let capital = 10;
let maxPositions = 5;
let maxOrders = 16;
let cash = 10;
let peakEquity = 10;
let guard = 1;
let orderSeq = 0;

const coins = new Map(); // mint -> coin state
const positions = new Map(); // mint -> strategy metadata for a held position
const pending = new Map(); // client_id -> {kind, mint, frac}
const pendingMints = new Set();

function coin(mint, slot) {
  let c = coins.get(mint);
  if (!c) {
    c = {
      mint,
      created: slot,
      creator: null,
      creatorSold: false,
      complete: false,
      price: 0,
      p0: 0,
      vq: 0, // virtual quote reserve, SOL
      vt: 0, // virtual token reserve, raw units as a float
      rq: 0, // real quote reserve, SOL
      lastTrade: -100000,
      flow: [], // [slot, isBuy, sol, user]
      flowHead: 0,
      phist: [], // [slot, price]
      phistHead: 0,
      lastExit: -1000000000,
      lastEval: -1,
      tokens: 0n,
      cost: 0,
    };
    coins.set(mint, c);
  }
  return c;
}

function setReserves(c, vqLamports, vtRaw, rqLamports) {
  c.vq = Number(vqLamports) / 1e9;
  c.vt = Number(vtRaw);
  c.rq = Number(rqLamports) / 1e9;
  if (c.vt > 0) c.price = c.vq / c.vt;
}

function flowStats(c, slot, needUniq) {
  let bs = 0;
  let ss = 0;
  let bc = 0;
  let sc = 0;
  let mx = 0;
  const users = needUniq ? new Set() : null;
  for (let i = c.flow.length - 1; i >= c.flowHead; i--) {
    const t = c.flow[i];
    if (t[0] < slot - P.win) break;
    if (t[1]) {
      bs += t[2];
      bc++;
      if (users) users.add(t[3]);
      if (t[2] > mx) mx = t[2];
    } else {
      ss += t[2];
      sc++;
    }
  }
  return { bs, ss, bc, sc, uniq: users ? users.size : 0, mx };
}

function priceAgo(c, slot, ago) {
  if (c.phist.length <= c.phistHead) return 0;
  const target = slot - ago;
  let best = c.phist[c.phistHead][1];
  for (let i = c.phist.length - 1; i >= c.phistHead; i--) {
    if (c.phist[i][0] <= target) {
      best = c.phist[i][1];
      break;
    }
  }
  return best;
}

function dippedEnough(c, slot) {
  // True once a print inside the last 250 slots sits at least entryDip above
  // the current price; scanning backwards can stop at the first such print.
  const need = c.price / (1 - P.entryDip);
  for (let i = c.phist.length - 1; i >= c.phistHead; i--) {
    const t = c.phist[i];
    if (t[0] < slot - 250) break;
    if (t[1] >= need) return true;
  }
  return false;
}

function positionValue(c) {
  if (c.tokens <= 0n || c.vt <= 0) return 0;
  const tokens = Number(c.tokens);
  return (c.vq * tokens) / (c.vt + tokens) * 0.9875;
}

function refreshGuard(slot, touched) {
  let anyTouched = false;
  for (const mint of positions.keys()) {
    if (touched.has(mint)) {
      anyTouched = true;
      break;
    }
  }
  if (!anyTouched && slot % 20 !== 0) return;
  let equity = cash;
  for (const mint of positions.keys()) equity += positionValue(coins.get(mint));
  if (equity > peakEquity) peakEquity = equity;
  const dd = peakEquity > 0 ? 1 - equity / peakEquity : 0;
  guard = dd > P.guard2 ? 0.35 : dd > P.guard1 ? 0.6 : 1;
}

function buyOrder(orders, c, sol, kind) {
  const lamports = Math.floor(sol * 1e9);
  if (lamports < 1000000) return false;
  const id = 'o' + ++orderSeq;
  orders.push({
    side: 'buy',
    client_id: id,
    mint: c.mint,
    quote_lamports: String(lamports),
    max_slippage_bps: 1400,
  });
  pending.set(id, { kind, mint: c.mint, frac: 0 });
  pendingMints.add(c.mint);
  return true;
}

function sellOrder(orders, c, frac) {
  const tokens = (c.tokens * BigInt(Math.round(frac * 1000))) / 1000n;
  if (tokens <= 0n) return false;
  const id = 'o' + ++orderSeq;
  orders.push({
    side: 'sell',
    client_id: id,
    mint: c.mint,
    token_amount: tokens.toString(),
    max_slippage_bps: 3000,
  });
  pending.set(id, { kind: 'sell', mint: c.mint, frac });
  pendingMints.add(c.mint);
  return true;
}

function applyFill(fill, slot) {
  const meta = pending.get(fill.client_id);
  if (meta) {
    pending.delete(fill.client_id);
    pendingMints.delete(meta.mint);
  }
  if (fill.status !== 'filled') return;
  const c = coin(fill.mint, slot);
  if (fill.side === 'buy') {
    const spent = Number(fill.quote_lamports) / 1e9;
    const held = positions.get(fill.mint);
    if (held) {
      held.adds++;
      held.lastAdd = slot;
    } else {
      positions.set(fill.mint, {
        entry: slot,
        adds: 0,
        peakRatio: 1,
        banked: new Set(),
        lastAdd: slot,
        probe: spent,
      });
    }
  } else if (meta && meta.frac >= 0.999) {
    positions.delete(fill.mint);
    c.lastExit = slot;
  }
}

function onBatch(batch) {
  const slot = batch.slot;
  const touched = new Set();

  for (const fill of batch.fills || []) applyFill(fill, slot);

  cash = Number(batch.account.cash_lamports) / 1e9;
  const heldNow = new Set();
  for (const p of batch.account.positions || []) {
    const c = coin(p.mint, slot);
    c.tokens = BigInt(p.token_amount);
    c.cost = Number(p.cost_lamports) / 1e9;
    if (c.tokens > 0n) heldNow.add(p.mint);
  }
  for (const mint of [...positions.keys()]) {
    if (!heldNow.has(mint) && !pendingMints.has(mint)) positions.delete(mint);
  }

  for (const mark of batch.marks || []) {
    const c = coin(mark.mint, slot);
    setReserves(c, mark.virtual_quote_reserves, mark.virtual_token_reserves, mark.real_quote_reserves);
  }

  const traded = [];
  for (const e of batch.events || []) {
    const c = coin(e.mint, slot);
    touched.add(e.mint);
    if (e.event === 'CreateEvent') {
      c.created = e.slot;
      c.creator = e.creator || e.user;
      setReserves(c, e.virtual_quote_reserves, e.virtual_token_reserves, 0);
      c.p0 = c.price;
    } else if (e.event === 'CompleteEvent') {
      c.complete = true;
    } else if (e.event === 'TradeEvent') {
      setReserves(c, e.virtual_quote_reserves, e.virtual_token_reserves, e.real_quote_reserves);
      if (!c.p0) {
        c.created = e.slot;
        c.p0 = c.price;
      }
      c.lastTrade = e.slot;
      if (!e.is_buy && c.creator && e.user === c.creator) c.creatorSold = true;
      c.flow.push([e.slot, e.is_buy ? 1 : 0, Number(e.quote_amount) / 1e9, e.user]);
      while (c.flowHead < c.flow.length && c.flow[c.flowHead][0] < slot - 400) c.flowHead++;
      if (c.flowHead > 2000) {
        c.flow.splice(0, c.flowHead);
        c.flowHead = 0;
      }
      c.phist.push([e.slot, c.price]);
      while (c.phistHead < c.phist.length && c.phist[c.phistHead][0] < slot - 500) c.phistHead++;
      if (c.phistHead > 2000) {
        c.phist.splice(0, c.phistHead);
        c.phistHead = 0;
      }
      traded.push(c);
    }
  }

  refreshGuard(slot, touched);
  const orders = [];
  const orderCap = Math.min(14, maxOrders);

  // Exits first, then earned adds, on held positions.
  for (const [mint, held] of positions) {
    if (orders.length >= orderCap) break;
    if (pendingMints.has(mint)) continue;
    if (!touched.has(mint) && slot % 20 !== 0) continue;
    const c = coins.get(mint);
    if (!c || c.tokens <= 0n || c.cost <= 0) continue;
    const ratio = positionValue(c) / c.cost;
    if (ratio > held.peakRatio) held.peakRatio = ratio;
    const age = slot - held.entry;
    const f = flowStats(c, slot, false);
    const share = f.bs + f.ss > 0 ? f.bs / (f.bs + f.ss) : 0.5;

    let sell = null;
    for (let i = 0; i < P.banks.length; i++) {
      if (ratio >= P.banks[i][0] && !held.banked.has(i)) {
        held.banked.add(i);
        sell = P.banks[i][1];
        break;
      }
    }
    if (sell === null) {
      if (ratio <= P.stop && age >= 15) sell = 1;
      else if (held.peakRatio >= P.trailStart && ratio <= held.peakRatio * P.trailFrac) sell = 1;
      else if (age >= P.staleSlots && ratio < P.staleRatio && f.bs < 1) sell = 1;
      else if (age >= P.stale2Slots && ratio < P.stale2Ratio && share < 0.62) sell = 1;
      else if (age >= 60 && ratio < 1.3 && f.bs + f.ss > 1.5 && share < P.revShare) sell = 1;
      else if (slot - c.lastTrade >= P.deadSlots) sell = 1;
      else if (c.complete) sell = 1;
    }
    if (sell !== null) {
      sellOrder(orders, c, sell);
      continue;
    }

    const ai = held.adds;
    if (
      ai < P.addRatios.length &&
      slot - held.lastAdd >= P.addCooldown &&
      ratio >= P.addRatios[ai] &&
      share >= P.addShare &&
      f.bc >= 3
    ) {
      const amt = Math.min(
        held.probe * P.addMult[ai] * guard,
        c.rq * 0.01 * 0.98,
        P.maxCost - c.cost,
        cash * 0.25,
      );
      if (amt >= 0.02) buyOrder(orders, c, amt, 'add');
    }
  }

  // Fresh probes into launch inflow that has dipped, best score first.
  const committed = new Set([...positions.keys(), ...pendingMints]);
  let free = maxPositions - committed.size;
  if (free > 0 && orders.length < orderCap) {
    const candidates = [];
    for (const c of traded) {
      if (c.lastEval === slot) continue;
      c.lastEval = slot;
      if (positions.has(c.mint) || pendingMints.has(c.mint) || c.complete) continue;
      if (c.creatorSold) continue;
      const age = slot - c.created;
      if (age < P.minAge) continue;
      if (age > P.maxAge && c.rq < P.revivalReal) continue;
      if (slot - c.lastExit < P.cooldown) continue;
      if (c.rq < P.minReal || c.rq > P.maxReal) continue;
      const f = flowStats(c, slot, true);
      if (f.bs < P.minBuySol || f.bc < P.minBuys || f.uniq < P.minUniq) continue;
      const share = f.bs / (f.bs + f.ss);
      if (share < P.minShare) continue;
      if (f.mx > P.maxSingle * f.bs) continue;
      const mult = c.p0 ? c.price / c.p0 : 0;
      if (mult < P.minMult || mult > P.maxMult) continue;
      const pa = priceAgo(c, slot, P.win);
      if (pa && c.price < pa * P.minMom) continue;
      const p15 = priceAgo(c, slot, 15);
      if (p15 && c.price > p15 * P.maxSpike15) continue;
      if (!dippedEnough(c, slot)) continue;
      const score =
        Math.log1p(f.bs) + 0.35 * f.uniq + 1.2 * share + 0.25 * Math.log1p(c.rq) -
        0.12 * Math.max(0, mult - 3);
      candidates.push({ score, c, uniq: f.uniq });
    }
    candidates.sort((a, b) => b.score - a.score);
    for (const { c, uniq } of candidates) {
      if (free <= 0 || orders.length >= orderCap) break;
      let amt = Math.min(
        P.probe * guard * (0.8 + 0.1 * Math.min(4, uniq - 4)),
        c.rq * 0.01 * 0.98,
        cash * 0.2,
      );
      if (amt < P.probeMin) {
        if (c.rq * 0.01 * 0.98 >= P.probeMin) amt = P.probeMin;
        else continue;
      }
      if (buyOrder(orders, c, amt, 'probe')) free--;
    }
  }

  return orders;
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.type === 'hello') {
      capital = Number(msg.capital.lamports) / 1e9;
      cash = capital;
      peakEquity = capital;
      if (msg.caps) {
        maxPositions = msg.caps.max_open_positions || maxPositions;
        maxOrders = msg.caps.max_orders_per_batch || maxOrders;
      }
    } else if (msg.type === 'batch') {
      const orders = onBatch(msg);
      process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n');
    } else if (msg.type === 'done') {
      process.stdin.pause();
    }
  }
});
