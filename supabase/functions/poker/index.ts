// Serveur de poker Texas Hold'em entre amis (fonction Supabase "poker").
// L'état public est dans poker_tables (lisible par tous, temps réel) ;
// le paquet, les mains et les jetons d'accès restent dans poker_secrets.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const START = 1000, SB = 10, BB = 20, TURN_MS = 10000, PAUSE_MS = 12000;

class Oops extends Error {}
const reply = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// deno-lint-ignore no-explicit-any
type Any = any;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const body = await req.json();
    return reply(await handle(body));
  } catch (e) {
    if (e instanceof Oops) return reply({ error: e.message }, 400);
    console.error(e);
    return reply({ error: "Erreur du serveur, réessaie." }, 500);
  }
});

// ---------- utilitaires ----------
const rnd = (n: number) => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
const cleanName = (s: unknown) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 14) || "Joueur";
const cleanCode = (s: unknown) => String(s ?? "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 6);
function shuffle(): string[] {
  const d: string[] = [];
  for (const r of "23456789TJQKA") for (const s of "shdc") d.push(r + s);
  for (let i = d.length - 1; i > 0; i--) { const j = rnd(i + 1); [d[i], d[j]] = [d[j], d[i]]; }
  return d;
}
const log = (s: Any, m: string) => { s.log.push(m); if (s.log.length > 14) s.log.splice(0, s.log.length - 14); };
function nextIdx(s: Any, from: number, pred: (i: number) => boolean) {
  const n = s.seats.length;
  for (let k = 1; k <= n; k++) { const i = (((from + k) % n) + n) % n; if (pred(i)) return i; }
  return -1;
}

// ---------- évaluation des mains ----------
const RV: Record<string, number> = { T: 10, J: 11, Q: 12, K: 13, A: 14 };
const rv = (c: string) => RV[c[0]] ?? Number(c[0]);
const RN: Record<number, [string, string]> = {
  2: ["2", "2"], 3: ["3", "3"], 4: ["4", "4"], 5: ["5", "5"], 6: ["6", "6"], 7: ["7", "7"], 8: ["8", "8"],
  9: ["9", "9"], 10: ["10", "10"], 11: ["valet", "valets"], 12: ["dame", "dames"], 13: ["roi", "rois"], 14: ["as", "as"],
};
function eval5(cs: string[]): number[] {
  const r = cs.map(rv).sort((a, b) => b - a);
  const flush = cs.every((c) => c[1] === cs[0][1]);
  const u = [...new Set(r)];
  let high = 0;
  if (u.length === 5) {
    if (u[0] - u[4] === 4) high = u[0];
    else if (u.join() === "14,5,4,3,2") high = 5;
  }
  const cnt = new Map<number, number>();
  r.forEach((x) => cnt.set(x, (cnt.get(x) ?? 0) + 1));
  const g = [...cnt.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const ranks = g.map((x) => x[0]);
  if (high && flush) return [8, high];
  if (g[0][1] === 4) return [7, ...ranks];
  if (g[0][1] === 3 && g[1][1] === 2) return [6, ...ranks];
  if (flush) return [5, ...r];
  if (high) return [4, high];
  if (g[0][1] === 3) return [3, ...ranks];
  if (g[0][1] === 2 && g[1][1] === 2) return [2, ...ranks];
  if (g[0][1] === 2) return [1, ...ranks];
  return [0, ...r];
}
const cmp = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d; } return 0; };
function best(cards: string[]): number[] {
  let top: number[] = [-1];
  const n = cards.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++)
    for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) {
      const v = eval5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
      if (cmp(v, top) > 0) top = v;
    }
  return top;
}
function handName(v: number[]): string {
  const one = (x: number) => RN[x][0], many = (x: number) => RN[x][1];
  const de = (w: string) => (/^[aeiou]/.test(w) ? "d'" : "de ") + w;
  const au = (x: number) => (x === 14 ? "à l'as" : x === 12 ? "à la dame" : `au ${one(x)}`);
  switch (v[0]) {
    case 8: return v[1] === 14 ? "Quinte flush royale" : `Quinte flush ${au(v[1])}`;
    case 7: return `Carré ${de(many(v[1]))}`;
    case 6: return `Full aux ${many(v[1])} par les ${many(v[2])}`;
    case 5: return `Couleur ${au(v[1])}`;
    case 4: return `Quinte ${au(v[1])}`;
    case 3: return `Brelan ${de(many(v[1]))}`;
    case 2: return `Deux paires, ${many(v[1])} et ${many(v[2])}`;
    case 1: return `Paire ${de(many(v[1]))}`;
    default: return `Hauteur ${one(v[1])}`;
  }
}
function describe(cards: string[]): string {
  if (cards.length < 5) {
    // Avant le flop : paire servie ou hauteur
    const r = cards.map(rv).sort((a, b) => b - a);
    return r.length === 2 && r[0] === r[1] ? `Paire ${(/^[aeiou]/.test(RN[r[0]][1]) ? "d'" : "de ")}${RN[r[0]][1]}` : `Hauteur ${RN[r[0]][0]}`;
  }
  return handName(best(cards));
}

// ---------- moteur de jeu ----------
function newState(maxSeats: number) {
  return {
    status: "lobby", maxSeats, sb: SB, bb: BB, startStack: START, turnMs: TURN_MS, host: 0,
    seats: Array(maxSeats).fill(null), hand: 0, dealer: -1, board: [] as string[], street: null as string | null,
    toAct: -1, currentBet: 0, minRaise: BB, turnAt: 0, nextAt: 0, results: null as Any, log: [] as string[], now: 0, seq: 0,
    nextBlinds: null as Any, ledger: [] as Any[], aggr: -1,
    stats: { since: Date.now(), biggest: null as Any, best: null as Any, wins: {} as Any, bluffs: {} as Any },
  };
}
// Blindes possibles (petite = moitié de la grosse).
const BB_LEVELS = [20, 50, 100, 200, 400, 600, 1000, 2000];
// Chaque joueur a une ligne de comptes : combien de caves il a prises, et ce qu'il avait en partant.
function seatFor(s: Any, name: string) {
  s.ledger ??= [];
  s.ledger.push({ name, buys: 1, out: null });
  return { ...newSeat(name), lid: s.ledger.length - 1 };
}
const newSeat = (name: string) => ({ name, stack: START, bet: 0, total: 0, folded: false, allin: false, acted: false, inHand: false, left: false, last: "", shown: null });

function post(s: Any, i: number, amt: number) {
  const p = s.seats[i];
  const a = Math.max(0, Math.min(amt, p.stack));
  p.stack -= a; p.bet += a; p.total += a;
  if (p.stack === 0 && p.inHand) p.allin = true;
  return a;
}
const potTotal = (s: Any) => s.seats.reduce((t: number, p: Any) => t + (p ? p.total : 0), 0);
const contenders = (s: Any) => s.seats.map((p: Any, i: number) => (p && p.inHand && !p.folded ? i : -1)).filter((i: number) => i >= 0);
function fixHost(s: Any) {
  if (!s.seats[s.host] || s.seats[s.host].left) {
    const h = s.seats.findIndex((p: Any) => p && !p.left);
    s.host = h < 0 ? 0 : h;
  }
}

function startHand(s: Any, sec: Any) {
  // jetons ajoutés par l'hôte pendant que le joueur était à tapis
  for (const [k, v] of Object.entries(s.pending ?? {})) {
    const q = s.seats[Number(k)];
    if (q && !q.left) q.stack += v as number;
    else if (q?.left && s.ledger?.[q.lid]) s.ledger[q.lid].out = (s.ledger[q.lid].out ?? 0) + (v as number);
  }
  s.pending = {};
  s.turnMs = TURN_MS; // le délai par coup suit toujours la valeur du serveur
  s.seats = s.seats.map((p: Any) => (p && p.left ? null : p));
  fixHost(s);
  const live = s.seats.map((p: Any, i: number) => (p && p.stack > 0 ? i : -1)).filter((i: number) => i >= 0);
  s.board = []; s.results = null; s.reason = null; s.nextAt = 0; s.toAct = -1;
  if (live.length < 2) {
    s.status = "finished"; s.street = null;
    for (const p of s.seats) if (p) { p.inHand = false; p.bet = 0; p.total = 0; }
    if (live.length === 1) log(s, `${s.seats[live[0]].name} remporte la partie !`);
    return;
  }
  if (s.nextBlinds) {
    s.sb = s.nextBlinds.sb; s.bb = s.nextBlinds.bb; s.nextBlinds = null;
    log(s, `Nouvelles blindes : ${s.sb} / ${s.bb}`);
  }
  s.sb ??= SB; s.bb ??= BB;
  s.status = "playing"; s.hand++; s.aggr = -1;
  for (const p of s.seats) if (p) Object.assign(p, { bet: 0, total: 0, folded: false, allin: false, acted: false, last: "", shown: null, inHand: p.stack > 0 });
  s.dealer = nextIdx(s, s.dealer, (i) => s.seats[i]?.inHand);
  const deck = shuffle();
  sec.hands = {};
  for (const i of live) sec.hands[i] = [deck.pop(), deck.pop()];
  sec.deck = deck;
  const inHand = (i: number) => s.seats[i]?.inHand;
  const sbI = live.length === 2 ? s.dealer : nextIdx(s, s.dealer, inHand);
  const bbI = nextIdx(s, sbI, inHand);
  post(s, sbI, s.sb); s.seats[sbI].last = `Petite blinde ${s.seats[sbI].bet}`;
  post(s, bbI, s.bb); s.seats[bbI].last = `Grosse blinde ${s.seats[bbI].bet}`;
  s.currentBet = s.bb; s.minRaise = s.bb; s.street = "preflop";
  log(s, `Main n° ${s.hand} : donneur ${s.seats[s.dealer].name}`);
  progress(s, sec, bbI);
}

// Partie arrêtée faute d'adversaire : dès que 2 joueurs ont des jetons, on redistribue.
function autoResume(s: Any, sec: Any) {
  if (s.status !== "finished") return;
  if (s.seats.filter((q: Any) => q && !q.left && q.stack > 0).length < 2) return;
  log(s, "La partie reprend !");
  startHand(s, sec);
}

function needs(s: Any, i: number) {
  const p = s.seats[i];
  return !!p && p.inHand && !p.folded && !p.allin && (!p.acted || p.bet < s.currentBet);
}

// Relancer n'a de sens que si un autre joueur peut encore miser.
function canRaise(s: Any, seat: number) {
  const p = s.seats[seat];
  if (!p || p.bet + p.stack <= s.currentBet) return false;
  return s.seats.some((q: Any, i: number) => i !== seat && q && q.inHand && !q.folded && !q.allin);
}

function progress(s: Any, sec: Any, from: number) {
  const alive = contenders(s);
  if (alive.length === 1) return winAll(s, alive[0], sec);
  const n = nextIdx(s, from, (i) => needs(s, i));
  if (n !== -1) { s.toAct = n; s.turnAt = Date.now(); return; }
  // Fin du tour d'enchères
  for (const p of s.seats) if (p) { p.bet = 0; p.acted = false; }
  s.currentBet = 0; s.minRaise = s.bb ?? BB;
  const canAct = alive.filter((i: number) => !s.seats[i].allin);
  if (s.street === "river" || canAct.length < 2) {
    while (s.board.length < 5) { sec.deck.pop(); for (let k = s.board.length ? 1 : 3; k > 0; k--) s.board.push(sec.deck.pop()); }
    return showdown(s, sec);
  }
  sec.deck.pop(); // carte brûlée
  if (s.street === "preflop") { s.board.push(sec.deck.pop(), sec.deck.pop(), sec.deck.pop()); s.street = "flop"; }
  else if (s.street === "flop") { s.board.push(sec.deck.pop()); s.street = "turn"; }
  else { s.board.push(sec.deck.pop()); s.street = "river"; }
  for (const p of s.seats) if (p && !p.folded && !p.allin) p.last = "";
  s.toAct = nextIdx(s, s.dealer, (i) => needs(s, i));
  s.turnAt = Date.now();
}

function endHand(s: Any) {
  s.toAct = -1; s.street = "end"; s.currentBet = 0;
  s.nextAt = Date.now() + PAUSE_MS;
  for (const p of s.seats) if (p) p.bet = 0;
}

// ---------- statistiques de la soirée ----------
// Un « bluff » : le joueur a misé ou relancé en dernier, tout le monde s'est couché,
// et sa main ne valait presque rien (ses cartes ne touchent pas le tableau).
function isBluff(cards: string[], board: string[]) {
  if (!cards || cards.length !== 2) return false;
  const [a, b] = cards.map(rv);
  if (a === b) return false;
  if (board.length === 0) return Math.max(a, b) <= 11;
  if (board.some((c) => rv(c) === a || rv(c) === b)) return false;
  return best([...cards, ...board])[0] < 4;
}
function track(s: Any, sec: Any, pot: number, winners: number[], label: string | null, shown: [number, number[]][]) {
  const st = (s.stats ??= { since: Date.now(), biggest: null, best: null, wins: {}, bluffs: {} });
  const key = (i: number) => String(s.seats[i]?.lid ?? "n:" + s.seats[i]?.name);
  for (const i of winners) st.wins[key(i)] = (st.wins[key(i)] ?? 0) + 1;
  if (!st.biggest || pot > st.biggest.amount) st.biggest = { amount: pot, names: winners.map((i) => s.seats[i].name), hand: s.hand, label };
  for (const [i, sc] of shown) {
    if (!st.best || cmp(sc, st.best.score) > 0) st.best = { score: sc, name: s.seats[i].name, label: handName(sc), hand: s.hand };
  }
}
function winAll(s: Any, i: number, sec?: Any) {
  const pot = potTotal(s);
  s.seats[i].stack += pot;
  s.results = [{ seat: i, amount: pot, hand: null }];
  if (sec) {
    track(s, sec, pot, [i], null, []);
    if (s.aggr === i && isBluff(sec.hands?.[i], s.board)) {
      const k = String(s.seats[i].lid ?? "n:" + s.seats[i].name);
      s.stats.bluffs[k] = (s.stats.bluffs[k] ?? 0) + 1;
    }
  }
  log(s, `${s.seats[i].name} remporte ${pot} (tous les autres se sont couchés)`);
  const street = { preflop: "avant le flop", flop: "au flop", turn: "au tournant", river: "à la rivière" }[s.street as string] ?? "";
  s.reason = { kind: "fold", text: `Tous les autres se sont couchés ${street} : ${s.seats[i].name} gagne sans montrer ses cartes.` };
  endHand(s);
}

function showdown(s: Any, sec: Any) {
  const alive: number[] = contenders(s);
  const score: Record<number, number[]> = {};
  for (const i of alive) { s.seats[i].shown = sec.hands[i]; score[i] = best([...sec.hands[i], ...s.board]); }
  const totals = s.seats.map((p: Any) => (p ? p.total : 0));
  // Les pots sont découpés aux niveaux de tapis des joueurs encore en lice.
  // L'argent des joueurs couchés va dans ces pots ; ce qu'ils ont mis au-delà
  // du plus gros joueur en lice rejoint le dernier pot.
  const levels = [...new Set(alive.map((i) => totals[i]))].sort((a, b) => a - b) as number[];
  const won: Record<number, number> = {};
  let prev = 0;
  // ordre de distribution des jetons impairs : à partir de la gauche du donneur
  const order = (arr: number[]) => arr.slice().sort((a, b) => ((a - s.dealer - 1 + 99 * s.seats.length) % s.seats.length) - ((b - s.dealer - 1 + 99 * s.seats.length) % s.seats.length));
  levels.forEach((L, k) => {
    const upper = k === levels.length - 1 ? Infinity : L;
    let amount = 0;
    for (const t of totals) amount += Math.min(t, upper) - Math.min(t, prev);
    const elig = alive.filter((i) => totals[i] >= L);
    prev = L;
    if (!amount) return;
    let top = elig[0];
    for (const i of elig) if (cmp(score[i], score[top]) > 0) top = i;
    const winners = order(elig.filter((i) => cmp(score[i], score[top]) === 0));
    const share = Math.floor(amount / winners.length);
    let rest = amount - share * winners.length;
    for (const w of winners) { won[w] = (won[w] ?? 0) + share + (rest > 0 ? 1 : 0); if (rest > 0) rest--; }
  });
  s.results = Object.entries(won).map(([k, v]) => {
    const i = Number(k);
    s.seats[i].stack += v;
    return { seat: i, amount: v, hand: handName(score[i]) };
  });
  for (const i of alive) s.seats[i].last = handName(score[i]);
  track(s, sec, totals.reduce((a: number, b: number) => a + b, 0), s.results.map((r: Any) => r.seat), s.results.length ? handName(score[s.results[0].seat]) : null, alive.map((i) => [i, score[i]]));
  for (const r of s.results) log(s, `${s.seats[r.seat].name} gagne ${r.amount} avec ${r.hand.charAt(0).toLowerCase() + r.hand.slice(1)}`);
  // Explication : qui avait quoi, du meilleur au moins bon.
  const lc = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
  const ranked = alive.slice().sort((a, b) => cmp(score[b], score[a]));
  const winners = ranked.filter((i) => cmp(score[i], score[ranked[0]]) === 0);
  const others = ranked.filter((i) => !winners.includes(i));
  const wn = winners.map((i) => s.seats[i].name).join(" et ");
  let text = winners.length > 1
    ? `Égalité : ${wn} ont tous ${lc(handName(score[winners[0]]))}, le pot est partagé.`
    : `${wn} gagne avec ${lc(handName(score[winners[0]]))}`;
  if (others.length) {
    const vs = others.map((i) => `${s.seats[i].name} (${lc(handName(score[i]))})`).join(", ");
    text += winners.length > 1 ? ` Contre ${vs}.` : `, plus fort que ${vs}.`;
  } else if (winners.length === 1) text += ".";
  if (s.results.length > winners.length) text += " Les jetons misés au-delà de son tapis forment un pot à part, gagné par le meilleur des autres.";
  s.reason = { kind: "showdown", text };
  endHand(s);
}

function act(s: Any, sec: Any, seat: number, type: string, amount?: number) {
  if (s.status !== "playing" || s.toAct !== seat || s.nextAt) throw new Oops("Ce n'est pas ton tour.");
  const p = s.seats[seat];
  const toCall = s.currentBet - p.bet;
  if (type === "call" && toCall <= 0) type = "check";
  if (type === "fold") { p.folded = true; p.last = "Couché"; log(s, `${p.name} se couche`); }
  else if (type === "check") {
    if (toCall > 0) throw new Oops(`Il faut suivre ${toCall} ou se coucher.`);
    p.last = "Parole"; log(s, `${p.name} parle`);
  } else if (type === "call") {
    const a = post(s, seat, toCall);
    p.last = p.allin ? `Tapis ${p.total}` : `Suit ${a}`; log(s, `${p.name} suit ${a}`);
  } else if (type === "raise") {
    if (!canRaise(s, seat)) throw new Oops("Tous les autres sont à tapis : tu peux seulement suivre ou te coucher.");
    const max = p.bet + p.stack;
    let to = Math.floor(Number(amount) || 0);
    if (to > max) to = max;
    if (to <= s.currentBet) throw new Oops("La relance doit dépasser la mise actuelle.");
    const inc = to - s.currentBet;
    if (inc < s.minRaise && to < max) throw new Oops(`Relance minimum : ${s.currentBet + s.minRaise}.`);
    const wasBet = s.currentBet === 0;
    post(s, seat, to - p.bet);
    if (inc >= s.minRaise) s.minRaise = inc;
    s.currentBet = to; s.aggr = seat;
    for (const q of s.seats) if (q && q !== p) q.acted = false;
    p.last = p.allin ? `Tapis ${to}` : `${wasBet ? "Mise" : "Relance à"} ${to}`;
    log(s, `${p.name} ${p.allin ? "fait tapis" : wasBet ? "mise" : "relance à"} ${to}`);
  } else throw new Oops("Action inconnue.");
  p.acted = true;
  s.seq = (s.seq ?? 0) + 1;
  progress(s, sec, seat);
}

// ---------- accès à la base ----------
async function load(code: string) {
  for (let k = 0; k < 4; k++) {
    const [{ data: t }, { data: x }] = await Promise.all([
      db.from("poker_tables").select("state,version").eq("code", code).maybeSingle(),
      db.from("poker_secrets").select("secret").eq("code", code).maybeSingle(),
    ]);
    if (!t || !x) throw new Oops("Table introuvable. Vérifie le code.");
    if (x.secret.v === t.version) return { s: t.state, sec: x.secret, v: t.version };
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Oops("La table est occupée, réessaie.");
}
async function mutate(code: string, fn: (s: Any, sec: Any) => Any) {
  for (let k = 0; k < 6; k++) {
    const { s, sec, v } = await load(code);
    const out = fn(s, sec);
    if (out && out.skip) return { ...out, state: s, version: v };
    s.now = Date.now(); sec.v = v + 1;
    const { data, error } = await db.rpc("poker_save", { p_code: code, p_version: v, p_state: s, p_secret: sec });
    if (error) throw error;
    if (data) return { ...(out ?? {}), state: s, version: v + 1 };
    await new Promise((r) => setTimeout(r, 60 + rnd(140)));
  }
  throw new Oops("Trop de monde en même temps, réessaie.");
}
function seatOf(sec: Any, token: unknown) {
  const i = Object.entries(sec.tokens ?? {}).find(([, t]) => t === token)?.[0];
  if (i === undefined) throw new Oops("Tu n'es pas assis à cette table.");
  return Number(i);
}

// ---------- actions ----------
async function handle(b: Any) {
  const action = String(b.action ?? "");
  if (action === "create") {
    const maxSeats = Math.min(6, Math.max(2, Math.floor(Number(b.seats) || 6)));
    await db.from("poker_tables").delete().lt("updated_at", new Date(Date.now() - 3 * 864e5).toISOString());
    const s = newState(maxSeats);
    s.seats[0] = seatFor(s, cleanName(b.name));
    log(s, `${s.seats[0].name} a créé la table`);
    const token = crypto.randomUUID();
    for (let k = 0; k < 8; k++) {
      const code = Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ"[rnd(24)]).join("");
      s.now = Date.now();
      const { error } = await db.from("poker_tables").insert({ code, state: s, version: 0 });
      if (error) continue;
      const { error: e2 } = await db.from("poker_secrets").insert({ code, secret: { v: 0, tokens: { 0: token }, hands: {}, deck: [] } });
      if (e2) throw e2;
      return { code, token, seat: 0, state: s, version: 0 };
    }
    throw new Oops("Impossible de créer la table, réessaie.");
  }

  const code = cleanCode(b.code);
  if (!code) throw new Oops("Code de table manquant.");

  if (action === "join") {
    const token = crypto.randomUUID();
    const name = cleanName(b.name);
    return await mutate(code, (s, sec) => {
      const i = s.seats.findIndex((p: Any) => !p);
      if (i < 0) throw new Oops("La table est complète.");
      // Un joueur parti qui revient sous le même nom retrouve ses jetons (et sa ligne de comptes).
      s.ledger ??= [];
      const back = s.ledger.findIndex((l: Any, k: number) => l.out != null && l.name.toLowerCase() === name.toLowerCase() && !s.seats.some((p: Any) => p && !p.left && p.lid === k));
      if (back >= 0) {
        const l = s.ledger[back], chips = l.out;
        s.seats[i] = { ...newSeat(l.name), lid: back, stack: chips > 0 ? chips : START };
        if (chips <= 0) l.buys++;
        l.out = null;
        log(s, chips > 0 ? `${l.name} revient avec ses ${chips} jetons` : `${l.name} revient et se recave de ${START}`);
      } else {
        s.seats[i] = seatFor(s, name);
        log(s, `${name} s'assoit`);
      }
      sec.tokens[i] = token;
      if (s.status === "playing") s.log[s.log.length - 1] += " (jouera à la prochaine main)";
      autoResume(s, sec);
      return { token, seat: i };
    });
  }

  if (action === "me") {
    const { s, sec, v } = await load(code);
    const seat = seatOf(sec, b.token);
    const cards: string[] = s.seats[seat]?.inHand ? sec.hands[seat] ?? [] : [];
    return { seat, cards, best: cards.length ? describe([...cards, ...s.board]) : "", state: s, version: v };
  }

  if (action === "tick") {
    return await mutate(code, (s, sec) => {
      const now = Date.now();
      if (s.status === "playing" && s.nextAt && now >= s.nextAt) { startHand(s, sec); return; }
      if (s.status === "playing" && s.toAct >= 0 && !s.nextAt && now - s.turnAt > TURN_MS) {
        const i = s.toAct, p = s.seats[i];
        act(s, sec, i, s.currentBet - p.bet > 0 ? "fold" : "check");
        p.last += " (temps écoulé)";
        return;
      }
      return { skip: true };
    });
  }

  return await mutate(code, (s, sec) => {
    const seat = seatOf(sec, b.token);
    const p = s.seats[seat];
    if (!p) throw new Oops("Tu n'es plus assis à cette table.");
    switch (action) {
      case "start":
        if (seat !== s.host) throw new Oops("Seul l'hôte peut lancer la partie.");
        if (s.status === "playing") throw new Oops("La partie est déjà lancée.");
        if (s.seats.filter((q: Any) => q && !q.left && q.stack > 0).length < 2) throw new Oops("Il faut au moins 2 joueurs avec des jetons.");
        startHand(s, sec);
        return;
      case "fold": case "check": case "call": case "raise":
        // Protection contre le double appui : l'action vise un coup précis.
        if (b.turn !== undefined && b.turn !== `${s.hand}:${s.seq ?? 0}`) throw new Oops("La table a bougé entre-temps, regarde et rejoue.");
        act(s, sec, seat, action, b.amount);
        return;
      case "rebuy":
        if (p.stack > 0 || (s.status === "playing" && p.inHand && !s.nextAt)) throw new Oops("Recave possible seulement quand tu n'as plus de jetons.");
        p.stack = START;
        if (s.ledger?.[p.lid]) s.ledger[p.lid].buys++;
        log(s, `${p.name} se recave de ${START}`);
        autoResume(s, sec);
        return;
      case "give": {
        // L'hôte ajoute des caves à un joueur (y compris à lui-même).
        if (seat !== s.host) throw new Oops("Seul l'hôte peut ajouter des jetons.");
        const t = Math.floor(Number(b.seat));
        const caves = Math.floor(Number(b.caves));
        const q = s.seats[t];
        if (!q || q.left) throw new Oops("Ce joueur n'est pas à la table.");
        if (!(caves >= 1 && caves <= 500)) throw new Oops("Choisis entre 1 et 500 caves.");
        const amount = caves * START;
        if (s.ledger?.[q.lid]) s.ledger[q.lid].buys += caves;
        if (s.status === "playing" && !s.nextAt && q.inHand && !q.folded && q.allin) {
          // à tapis dans la main en cours : les jetons arrivent à la main suivante
          s.pending ??= {};
          s.pending[t] = (s.pending[t] ?? 0) + amount;
          log(s, `${q.name} recevra ${amount} jetons à la prochaine main (${caves} cave${caves > 1 ? "s" : ""})`);
        } else {
          q.stack += amount;
          log(s, `${q.name} reçoit ${amount} jetons de l'hôte (${caves} cave${caves > 1 ? "s" : ""})`);
          autoResume(s, sec);
        }
        return;
      }
      case "blinds": {
        if (seat !== s.host) throw new Oops("Seul l'hôte peut changer les blindes.");
        const bb = Number(b.bb);
        if (!BB_LEVELS.includes(bb)) throw new Oops("Niveau de blindes inconnu.");
        const nb = { sb: bb / 2, bb };
        if (s.status === "playing") {
          s.nextBlinds = nb.bb === s.bb ? null : nb;
          log(s, nb.bb === s.bb ? `Blindes maintenues à ${s.sb} / ${s.bb}` : `Blindes ${nb.sb} / ${nb.bb} à la prochaine main`);
        } else {
          s.sb = nb.sb; s.bb = nb.bb; s.nextBlinds = null; s.minRaise = bb;
          log(s, `Blindes : ${s.sb} / ${s.bb}`);
        }
        return;
      }
      case "leave": {
        delete sec.tokens[seat];
        log(s, `${p.name} quitte la table`);
        const led = s.ledger?.[p.lid];
        if (s.status === "playing" && p.inHand && !p.folded && !s.nextAt) {
          if (s.toAct === seat) act(s, sec, seat, "fold");
          else {
            p.folded = true; p.last = "Couché";
            const alive = contenders(s);
            if (alive.length === 1) winAll(s, alive[0], sec);
          }
        }
        const owed = s.pending?.[seat] ?? 0;
        if (s.pending) delete s.pending[seat];
        if (led) led.out = p.stack + owed;
        if (s.status === "playing" && p.inHand) p.left = true; else s.seats[seat] = null;
        fixHost(s);
        return;
      }
      default:
        throw new Oops("Action inconnue.");
    }
  });
}
