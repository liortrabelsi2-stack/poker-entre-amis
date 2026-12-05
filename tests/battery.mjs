// Batterie de tests du poker.
//   node --experimental-strip-types --no-warnings tests/battery.mjs [parties] [parties-serveur] [mains-évaluées]
// Lance le vrai code du serveur sur tous les cœurs et vérifie les règles après chaque action.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import os from "node:os";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(import.meta.url);

// ---------------- hasard reproductible ----------------
function rngFrom(seed) {
  let a = seed >>> 0 || 1;
  const next = () => { a ^= a << 13; a >>>= 0; a ^= a >>> 17; a ^= a << 5; a >>>= 0; return a / 4294967296; };
  return { next, int: (n) => Math.floor(next() * n), pick: (arr) => arr[Math.floor(next() * arr.length)], chance: (p) => next() < p };
}
const DECK = [];
for (const r of "23456789TJQKA") for (const s of "shdc") DECK.push(r + s);

// ---------------- évaluateur de référence (algorithme indépendant) ----------------
const RV = { T: 10, J: 11, Q: 12, K: 13, A: 14 };
const rv = (c) => RV[c[0]] ?? Number(c[0]);
function topStraight(set) {
  for (let h = 14; h >= 5; h--) {
    let ok = true;
    for (let k = 0; k < 5; k++) { const r = h - k === 1 ? 14 : h - k; if (!set.has(r)) { ok = false; break; } }
    if (ok) return h;
  }
  return 0;
}
export function ref7(cards) {
  const bySuit = { s: [], h: [], d: [], c: [] };
  const cnt = new Array(15).fill(0);
  for (const c of cards) { bySuit[c[1]].push(rv(c)); cnt[rv(c)]++; }
  let fl = null;
  for (const s in bySuit) if (bySuit[s].length >= 5) fl = bySuit[s].sort((a, b) => b - a);
  if (fl) { const sf = topStraight(new Set(fl)); if (sf) return [8, sf]; }
  const desc = [];
  for (let r = 14; r >= 2; r--) desc.push(r);
  const quads = desc.filter((r) => cnt[r] === 4);
  const trips = desc.filter((r) => cnt[r] === 3);
  const pairs = desc.filter((r) => cnt[r] === 2);
  const kick = (excl, n) => desc.filter((r) => cnt[r] > 0 && !excl.includes(r)).slice(0, n);
  if (quads.length) return [7, quads[0], ...kick([quads[0]], 1)];
  if (trips.length && (trips.length > 1 || pairs.length)) {
    const t = trips[0];
    const p = Math.max(trips[1] ?? 0, pairs[0] ?? 0);
    return [6, t, p];
  }
  if (fl) return [5, ...fl.slice(0, 5)];
  const st = topStraight(new Set(cards.map(rv)));
  if (st) return [4, st];
  if (trips.length) return [3, trips[0], ...kick([trips[0]], 2)];
  if (pairs.length >= 2) return [2, pairs[0], pairs[1], ...kick([pairs[0], pairs[1]], 1)];
  if (pairs.length) return [1, pairs[0], ...kick([pairs[0]], 3)];
  return [0, ...kick([], 5)];
}
const cmpArr = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d; } return 0; };

// ---------------- partage des pots de référence ----------------
function refPayout(N, dealer, totals, contenders, scores) {
  const contrib = totals.slice();
  const pay = {};
  const order = (arr) => arr.slice().sort((a, b) => ((a - dealer - 1 + 10 * N) % N) - ((b - dealer - 1 + 10 * N) % N));
  let guard = 0;
  while (contrib.some((x) => x > 0)) {
    if (guard++ > 20) return { error: "boucle de partage" };
    const elig = contenders.filter((i) => contrib[i] > 0);
    if (!elig.length) return { error: "jetons sans gagnant possible : " + JSON.stringify(contrib) };
    const x = Math.min(...elig.map((i) => contrib[i]));
    let pot = 0;
    for (let j = 0; j < N; j++) { const t = Math.min(contrib[j], x); pot += t; contrib[j] -= t; }
    // plus aucun joueur en lice n'a d'argent au-delà : le reste (joueurs couchés) rejoint ce pot
    if (!contenders.some((i) => contrib[i] > 0)) for (let j = 0; j < N; j++) { pot += contrib[j]; contrib[j] = 0; }
    let bestS = null;
    for (const i of elig) if (!bestS || cmpArr(scores[i], bestS) > 0) bestS = scores[i];
    const winners = order(elig.filter((i) => cmpArr(scores[i], bestS) === 0));
    const share = Math.floor(pot / winners.length);
    let rest = pot - share * winners.length;
    for (const w of winners) { pay[w] = (pay[w] ?? 0) + share + (rest > 0 ? 1 : 0); if (rest > 0) rest--; }
  }
  return { pay };
}

// ================= TRAVAIL D'UN CŒUR =================
async function worker({ suite, count, seed }) {
  const { engine: E, time, mem, dbStats, setConflictHook } = await import("./harness.mjs");
  const stats = { games: 0, hands: 0, actions: 0, invalidTried: 0, showdowns: 0, sidePots: 0, splitPots: 0, allins: 0, foldWins: 0, evals: 0, timeouts: 0, leaves: 0, rebuys: 0, conflicts: 0, blindChanges: 0, ledgerChecks: 0, bluffs: 0, returns: 0, reasons: 0, autoResumes: 0, gives: 0, categories: new Array(9).fill(0) };
  const failures = [];
  const fail = (msg, ctx) => { if (failures.length < 6) failures.push({ msg, ...ctx }); return true; };
  const J = (x) => JSON.stringify(x);
  const isOops = (e) => e instanceof E.Oops;

  // ---------- 1. évaluation des mains ----------
  if (suite === "eval") {
    const rng = rngFrom(seed);
    const fixtures = [
      ["As Ks Qs Js Ts 2d 3c", [8, 14], "Quinte flush royale"], ["5h 4h 3h 2h Ah Kd Kc", [8, 5], "Quinte flush au 5"],
      ["9c 9d 9h 9s 2c 3d 4h", [7, 9, 4], "Carré de 9"], ["Kc Kd Kh 2s 2c 3d 3h", [6, 13, 3], "Full aux rois par les 3"],
      ["Kc Kd Kh 2s 2c 2d 4h", [6, 13, 2], "Full aux rois par les 2"], ["Ac 3c 7c 9c Jc Kd Kh", [5, 14, 11, 9, 7, 3], "Couleur à l'as"],
      ["Ac 2d 3h 4s 5c Kd Qh", [4, 5], "Quinte au 5"], ["Tc Jd Qh Ks Ac 2d 3h", [4, 14], "Quinte à l'as"],
      ["Ac Ad 3h 3s 5c 5d Th", [2, 14, 5, 10], "Deux paires, as et 5"], ["Ac Ad 3h 7s 9c Jd Th", [1, 14, 11, 10, 9], "Paire d'as"],
      ["2c 4d 6h 8s Tc Qd 3h", [0, 12, 10, 8, 6, 4], "Hauteur dame"], ["Qc Qd Qh 7s 7c 2d 3h", [6, 12, 7], "Full aux dames par les 7"],
      ["6s 7s 8s 9s Ts Js 2h", [8, 11], "Quinte flush au valet"], ["2s 3s 4s 5s 7s 6h 8d", [5, 7, 5, 4, 3, 2], "Couleur au 7"],
    ];
    for (const [c, exp, name] of fixtures) {
      const v = E.best(c.split(" "));
      if (J(v) !== J(exp)) fail("main connue mal évaluée", { cards: c, got: v, exp });
      if (E.handName(v) !== name) fail("nom de main faux", { cards: c, got: E.handName(v), exp: name });
    }
    for (let k = 0; k < count; k++) {
      let cards;
      if (k % 3 === 0) { // tirage biaisé pour produire des mains rares
        const ranks = [...new Set(Array.from({ length: 3 + rng.int(3) }, () => rng.pick("23456789TJQKA")))];
        const suits = rng.chance(0.5) ? ["s"] : ["s", "h", "d", "c"];
        const pool = DECK.filter((c) => ranks.includes(c[0]) || suits.length === 1 && c[1] === "s");
        cards = []; while (cards.length < 7 && pool.length) cards.push(pool.splice(rng.int(pool.length), 1)[0]);
        if (cards.length < 7) continue;
      } else { const d = DECK.slice(); cards = []; for (let i = 0; i < 7; i++) cards.push(d.splice(rng.int(d.length), 1)[0]); }
      const a = E.best(cards), b = ref7(cards);
      stats.evals++; stats.categories[a[0]]++;
      if (J(a) !== J(b)) fail("évaluation différente de la référence", { cards, engine: a, ref: b });
      if (typeof E.handName(a) !== "string" || /undefined/.test(E.handName(a))) fail("nom de main invalide", { cards, v: a });
    }
    return { stats, failures };
  }

  // ---------- 2. parties complètes sur le moteur ----------
  if (suite === "engine") {
    const replay = process.env.REPLAY ? Number(process.env.REPLAY) : 0;
    for (let g = 0; g < (replay ? Math.min(1, count) : count); g++) {
      const gseed = replay || seed * 1_000_003 + g;
      const rng = rngFrom(gseed);
      const N = 2 + rng.int(5);
      const nPlayers = 2 + rng.int(N - 1);
      const s = E.newState(N);
      const sec = { v: 0, tokens: {}, hands: {}, deck: [] };
      const seatsIdx = [...Array(N).keys()].sort(() => rng.next() - 0.5).slice(0, nPlayers);
      for (const i of seatsIdx) {
        s.seats[i] = E.newSeat("J" + i);
        s.seats[i].stack = rng.chance(0.5) ? 1000 : rng.chance(0.15) ? 1 + rng.int(25) : 30 + rng.int(3000);
      }
      const bank = s.seats.reduce((t, p) => t + (p ? p.stack : 0), 0);
      const style = rng.int(4); // 0 prudent, 1 normal, 2 agressif, 3 fou
      let prevDealer = -1;
      const ctx = () => ({ seed: gseed, hand: s.hand, street: s.street });
      let stop = false;
      const mine = { big: 0, best: null, wins: {}, bluffs: {} }; // statistiques recalculées à part
      for (let h = 0; h < 400 && !stop; h++) {
        const before = s.seats.map((p) => (p ? p.stack : 0));
        const live = before.map((x, i) => (s.seats[i] && x > 0 ? i : -1)).filter((i) => i >= 0);
        // l'hôte change parfois les blindes : elles s'appliquent à cette main
        let wantBB = s.bb;
        if (rng.chance(0.08)) { wantBB = rng.pick(E.BB_LEVELS); s.nextBlinds = { sb: wantBB / 2, bb: wantBB }; stats.blindChanges++; }
        E.startHand(s, sec);
        if (live.length < 2) { if (s.status !== "finished") fail("la partie devrait être finie", ctx()); break; }
        if (s.status !== "playing") { fail("la main n'a pas démarré", ctx()); break; }
        if (s.bb !== wantBB || s.sb !== wantBB / 2 || s.nextBlinds) fail("blindes non appliquées", { ...ctx(), sb: s.sb, bb: s.bb, wantBB });
        const SBv = s.sb, BBv = s.bb;
        stats.hands++;
        // --- vérifications de début de main ---
        const nextLive = (from) => { for (let k = 1; k <= N; k++) { const i = (from + k) % N; if (live.includes(i)) return i; } return -1; };
        const expDealer = nextLive(prevDealer < 0 ? -1 + N : prevDealer) ;
        if (prevDealer >= 0 && s.dealer !== expDealer) fail("le bouton n'a pas tourné correctement", { ...ctx(), dealer: s.dealer, expDealer });
        prevDealer = s.dealer;
        const sb = live.length === 2 ? s.dealer : nextLive(s.dealer), bb = nextLive(sb);
        const totalsNow = s.seats.map((p) => (p ? p.total : 0));
        if (s.seats[sb].total !== Math.min(SBv, before[sb]) && !(s.toAct === -1)) fail("petite blinde fausse", { ...ctx(), got: s.seats[sb].total });
        if (s.seats[bb].total !== Math.min(BBv, before[bb]) && !(s.toAct === -1)) fail("grosse blinde fausse", { ...ctx(), got: s.seats[bb].total });
        if (totalsNow.reduce((a, b) => a + b, 0) !== Math.min(SBv, before[sb]) + Math.min(BBv, before[bb])) fail("argent en trop au début de la main", ctx());
        const holes = live.flatMap((i) => sec.hands[i] ?? []);
        if (holes.length !== live.length * 2) fail("cartes privées manquantes", ctx());
        if (new Set([...holes, ...sec.deck, ...s.board]).size !== holes.length + sec.deck.length + s.board.length) fail("carte en double au début", ctx());
        if (live.some((i) => !s.seats[i].inHand) || s.seats.some((p, i) => p && p.inHand && !live.includes(i))) fail("mauvais joueurs dans la main", ctx());
        if (s.toAct >= 0) {
          let exp = -1;
          for (let k = 1; k <= N; k++) { const i = (bb + k) % N; if (E.needs(s, i)) { exp = i; break; } }
          if (s.toAct !== exp) fail("mauvais premier joueur avant le flop", { ...ctx(), toAct: s.toAct, exp });
          if (live.length === 2 && E.needs(s, s.dealer) && s.toAct !== s.dealer) fail("en tête-à-tête le donneur doit parler en premier", ctx());
        }
        // --- actions ---
        let guard = 0;
        while (!s.nextAt) {
          if (++guard > 600) { fail("la main ne se termine jamais", ctx()); stop = true; break; }
          const i = s.toAct;
          if (i < 0) { fail("personne ne doit jouer mais la main continue", ctx()); stop = true; break; }
          const p = s.seats[i];
          const toCall = s.currentBet - p.bet;
          const max = p.bet + p.stack;
          const minTo = s.currentBet + s.minRaise;
          // tentatives illégales : l'état ne doit pas bouger
          if (rng.chance(0.12)) {
            stats.invalidTried++;
            const snap = J(s) + J(sec);
            let seat = i, type = "raise", amount;
            const kind = rng.int(6);
            if (kind === 0) { seat = (i + 1 + rng.int(N - 1)) % N; type = rng.pick(["fold", "call", "check", "raise"]); amount = minTo; }
            else if (kind === 1 && toCall > 0) type = "check";
            else if (kind === 2) amount = s.currentBet; // relance nulle
            else if (kind === 3 && max > minTo + 1) amount = minTo - 1 - rng.int(Math.max(1, s.minRaise - 1)); // relance trop petite
            else if (kind === 4) amount = rng.pick([-50, NaN, "abc", null, 0]);
            else type = rng.pick(["bluff", "", "allin"]);
            let threw = false;
            const legalSmall = type === "raise" && typeof amount === "number" && amount > s.currentBet && (amount >= minTo || amount >= max);
            if (!(seat === i && (legalSmall || (type === "check" && toCall <= 0)))) {
              try { E.act(s, sec, seat, type, amount); } catch (e) { threw = true; if (!isOops(e)) fail("erreur inattendue sur action illégale : " + e.message, ctx()); }
              if (!threw) fail("action illégale acceptée", { ...ctx(), seat, type, amount });
              if (J(s) + J(sec) !== snap) { fail("une action refusée a modifié la table", { ...ctx(), seat, type, amount }); stop = true; break; }
            }
          }
          // choix d'une action légale
          const r = rng.next();
          const foldP = [0.1, 0.15, 0.1, 0.05][style], raiseP = [0.1, 0.2, 0.35, 0.3][style], allinP = [0.02, 0.05, 0.1, 0.3][style];
          let type, amount;
          const canR = E.canRaise(s, i);
          if (canR !== (max > s.currentBet && s.seats.some((q, j) => j !== i && q && q.inHand && !q.folded && !q.allin))) fail("canRaise incohérent", ctx());
          if (!canR && rng.chance(0.2) && max > s.currentBet) {
            stats.invalidTried++;
            const snap = J(s) + J(sec);
            try { E.act(s, sec, i, "raise", max); fail("relance acceptée alors que personne ne peut suivre", ctx()); } catch (e) { if (!isOops(e)) fail("erreur inattendue", ctx()); }
            if (J(s) + J(sec) !== snap) fail("relance refusée mais table modifiée", ctx());
          }
          if (r < foldP && toCall > 0) type = "fold";
          else if (r < foldP + allinP && canR) { type = "raise"; amount = max; }
          else if (r < foldP + allinP + raiseP && canR) {
            type = "raise";
            const lo = Math.min(minTo, max);
            amount = rng.chance(0.3) ? lo : lo + rng.int(Math.max(1, Math.min(max, lo * 4) - lo + 1));
          } else type = toCall > 0 ? "call" : "check";
          const pre = structuredClone(s);
          const preStreet = s.street, preBoard = s.board.length;
          if (replay) console.log(`main ${s.hand} ${s.street} siège ${i} ${type} ${amount ?? ""} | mises ${s.seats.map((q) => (q ? q.bet + "/" + q.total + (q.folded ? "c" : "") + (q.allin ? "T" : "") : "-")).join(" ")} | à suivre ${s.currentBet}`);
          try { E.act(s, sec, i, type, amount); } catch (e) { fail("action légale refusée : " + e.message, { ...ctx(), type, amount, toCall, max, minTo }); stop = true; break; }
          stats.actions++;
          if (s.seats[i].allin && !pre.seats[i].allin) stats.allins++;
          // --- invariants ---
          const chips = s.seats.reduce((t, q) => t + (q ? q.stack + (s.nextAt ? 0 : q.total) : 0), 0);
          if (chips !== bank) { fail("des jetons ont été créés ou perdus", { ...ctx(), chips, bank }); stop = true; break; }
          for (const q of s.seats) if (q && (q.stack < 0 || !Number.isInteger(q.stack) || !Number.isInteger(q.bet) || q.bet > q.total || (q.inHand && !q.folded && q.stack === 0 && !q.allin && !s.nextAt))) fail("joueur dans un état impossible", { ...ctx(), q });
          if (type === "raise" && !s.nextAt && s.street === preStreet) {
            const inc = s.seats[i].bet - pre.currentBet;
            if (inc < pre.minRaise && !s.seats[i].allin) fail("relance trop petite acceptée", ctx());
          }
          if (!s.nextAt) {
            // la mise à suivre vaut la plus grosse mise, sauf grosse blinde incomplète (on suit alors la blinde entière)
            const mb = Math.max(...s.seats.map((q) => (q ? q.bet : 0)));
            if (s.currentBet !== mb && !(s.street === "preflop" && s.currentBet === s.bb && mb < s.bb)) fail("mise à suivre incohérente", { ...ctx(), cur: s.currentBet, mb });
            if (!E.needs(s, s.toAct)) fail("c'est au tour d'un joueur qui ne peut pas jouer", ctx());
            const nb = { preflop: 0, flop: 3, turn: 4, river: 5 }[s.street];
            if (nb !== s.board.length) fail("nombre de cartes au milieu faux", { ...ctx(), board: s.board.length });
            if (s.minRaise < s.bb) fail("relance minimum sous la grosse blinde", ctx());
          }
          // fin de tour d'enchères : tous les autres devaient avoir parlé et suivi
          const closed = s.nextAt ? contendersCount(s) > 1 : s.board.length !== preBoard;
          if (closed) {
            if (type === "raise" && !s.seats[i].allin) fail("le tour s'est fermé juste après une relance", ctx());
            for (let j = 0; j < N; j++) {
              const q = pre.seats[j];
              if (j === i || !q || !q.inHand || q.folded || q.allin) continue;
              if (!q.acted || q.bet < pre.currentBet) fail("tour d'enchères fermé alors qu'un joueur devait encore parler", { ...ctx(), j });
            }
          }
          // à l'ouverture d'une rue, le premier à parler est le premier actif après le donneur
          if (!s.nextAt && s.board.length !== preBoard) {
            let exp = -1;
            for (let k = 1; k <= N; k++) { const j = (s.dealer + k) % N; if (E.needs(s, j)) { exp = j; break; } }
            if (s.toAct !== exp) fail("mauvais premier joueur après le flop", { ...ctx(), toAct: s.toAct, exp });
          }
        }
        if (stop) break;
        // --- fin de main : comparaison avec le partage de référence ---
        const totals = s.seats.map((p) => (p ? p.total : 0));
        const potSum = totals.reduce((a, b) => a + b, 0);
        const paid = (s.results ?? []).reduce((a, r) => a + r.amount, 0);
        if (paid !== potSum) { fail("le pot n'a pas été entièrement distribué", { ...ctx(), paid, potSum }); break; }
        const cont = s.seats.map((p, i) => (p && p.inHand && !p.folded ? i : -1)).filter((i) => i >= 0);
        if (cont.length === 1) {
          stats.foldWins++;
          if (s.results.length !== 1 || s.results[0].seat !== cont[0]) fail("mauvais gagnant après abandon des autres", ctx());
        } else {
          stats.showdowns++;
          if (s.board.length !== 5) fail("abattage sans 5 cartes", ctx());
          const all = [...s.board, ...cont.flatMap((i) => sec.hands[i])];
          if (new Set(all).size !== all.length) fail("carte en double à l'abattage", ctx());
          const scores = {};
          for (const i of cont) { scores[i] = ref7([...sec.hands[i], ...s.board]); if (J(s.seats[i].shown) !== J(sec.hands[i])) fail("cartes montrées fausses", ctx()); }
          const ref = refPayout(N, s.dealer, totals, cont, scores);
          if (ref.error) fail(ref.error, ctx());
          else {
            const got = {};
            for (const r of s.results) got[r.seat] = (got[r.seat] ?? 0) + r.amount;
            if (J(Object.entries(got).sort()) !== J(Object.entries(ref.pay).map(([k, v]) => [k, v]).sort())) fail("partage du pot différent de la référence", { ...ctx(), got, exp: ref.pay, totals, cont });
            if (new Set(totals.filter((t, i) => t > 0 && cont.includes(i))).size > 1) stats.sidePots++;
            if (Object.keys(ref.pay).length > 1) stats.splitPots++;
          }
        }
        // --- explication du résultat ---
        {
          const rs = s.reason;
          if (!rs || !rs.text) fail("pas d'explication du résultat", ctx());
          else {
            if (rs.kind !== (cont.length === 1 ? "fold" : "showdown")) fail("type d'explication faux", { ...ctx(), kind: rs.kind });
            for (const r2 of s.results) if (!rs.text.includes(s.seats[r2.seat].name) && rs.kind === "fold") fail("le gagnant n'est pas nommé", ctx());
            if (rs.kind === "showdown") for (const i of cont) if (!rs.text.includes(s.seats[i].name)) fail("un joueur de l'abattage manque dans l'explication", { ...ctx(), text: rs.text });
            if (/undefined|null|NaN/.test(rs.text)) fail("explication mal écrite", { ...ctx(), text: rs.text });
            stats.reasons++;
          }
        }
        // --- statistiques de la soirée, recalculées indépendamment ---
        {
          const key = (i) => "n:" + s.seats[i].name;
          mine.big = Math.max(mine.big, potSum);
          for (const r2 of s.results) mine.wins[key(r2.seat)] = (mine.wins[key(r2.seat)] ?? 0) + 1;
          if (cont.length > 1) for (const i of cont) { const sc = E.best([...sec.hands[i], ...s.board]); if (!mine.best || E.cmp(sc, mine.best) > 0) mine.best = sc; }
          if (cont.length === 1 && s.aggr === cont[0]) {
            const [a, b] = sec.hands[cont[0]].map((c) => "23456789TJQKA".indexOf(c[0]) + 2);
            const touch = s.board.some((c) => "23456789TJQKA".indexOf(c[0]) + 2 === a || "23456789TJQKA".indexOf(c[0]) + 2 === b);
            const weak = a !== b && (s.board.length === 0 ? Math.max(a, b) <= 11 : !touch && E.best([...sec.hands[cont[0]], ...s.board])[0] < 4);
            if (weak) { mine.bluffs[key(cont[0])] = (mine.bluffs[key(cont[0])] ?? 0) + 1; stats.bluffs++; }
          }
          const st2 = s.stats;
          if (!st2 || st2.biggest?.amount !== mine.big) fail("plus gros pot faux", { ...ctx(), got: st2?.biggest?.amount, exp: mine.big });
          if (J(st2?.best?.score ?? null) !== J(mine.best)) fail("meilleure main fausse", ctx());
          if (J(Object.entries(st2?.wins ?? {}).sort()) !== J(Object.entries(mine.wins).sort())) fail("victoires mal comptées", ctx());
          if (J(Object.entries(st2?.bluffs ?? {}).sort()) !== J(Object.entries(mine.bluffs).sort())) fail("bluffs mal comptés", ctx());
          if (st2?.best && st2.best.label !== E.handName(st2.best.score)) fail("nom de la meilleure main faux", ctx());
        }
        for (const p of s.seats) if (p && !p.inHand && p.stack > 0 && live.includes(s.seats.indexOf(p))) fail("joueur sorti avec des jetons", ctx());
        s.nextAt = 1; // la prochaine main démarre tout de suite
      }
      stats.games++;
      if (failures.length >= 6) break;
    }
    return { stats, failures };
  }

  // ---------- 3. parties à travers le vrai serveur (base simulée) ----------
  if (suite === "server") {
    for (let g = 0; g < count; g++) {
      const gseed = seed * 7_000_003 + g;
      const rng = rngFrom(gseed);
      const ctx = (extra) => ({ seed: gseed, ...extra });
      const call = async (b) => { try { return await E.handle(b); } catch (e) { if (isOops(e)) return { oops: e.message }; fail("plantage du serveur : " + (e?.stack || e), ctx({ b })); return { crash: true }; } };
      const N = 2 + rng.int(5);
      const created = await call({ action: "create", name: rng.chance(0.1) ? "<script>x</script>" : "Hôte", seats: N });
      if (!created.code) { fail("création impossible", ctx()); continue; }
      const code = created.code;
      if (/</.test(created.state.seats[0].name)) fail("nom non nettoyé", ctx());
      const players = [{ token: created.token, seat: 0 }];
      const nJoin = 1 + rng.int(N - 1);
      for (let k = 0; k < nJoin; k++) { const j = await call({ action: "join", code, name: "P" + k }); if (j.token) players.push({ token: j.token, seat: j.seat }); else fail("rejoindre a échoué", ctx({ j })); }
      if (players.length === N) { const full = await call({ action: "join", code, name: "Trop" }); if (!full.oops) fail("table pleine acceptée", ctx()); }
      if ((await call({ action: "start", code, token: "faux" })).oops === undefined) fail("faux jeton accepté", ctx());
      if (players.length > 1 && !(await call({ action: "start", code, token: players[1].token })).oops) fail("un invité a pu lancer la partie", ctx());
      if (!(await call({ action: "join", code: "ZZZZ", name: "x" })).oops) fail("table inexistante acceptée", ctx());
      let r = await call({ action: "start", code, token: players[0].token });
      if (r.oops) { fail("l'hôte n'a pas pu lancer : " + r.oops, ctx()); continue; }
      const getRow = () => mem.poker_tables.get(code);
      const getSec = () => mem.poker_secrets.get(code).secret;
      let steps = 0;
      const maxSteps = 250 + rng.int(500);
      let lastHand = -1;
      while (steps++ < maxSteps) {
        const row = getRow();
        if (!row) { fail("table disparue", ctx()); break; }
        const st = row.state, sec = getSec();
        if (sec.v !== row.version) fail("version des secrets désynchronisée", ctx());
        // aucune carte privée ne doit apparaître dans l'état public (sauf cartes montrées à l'abattage)
        const pub = JSON.stringify(st);
        for (const [seat, cards] of Object.entries(sec.hands ?? {})) {
          const shown = st.seats[seat]?.shown;
          if (!shown && st.status === "playing") for (const c of cards) if (pub.includes('"' + c + '"') && !st.board.includes(c)) fail("carte privée visible publiquement", ctx({ c }));
        }
        if (st.hand !== lastHand && st.status === "playing") { lastHand = st.hand; stats.hands++; }
        if (st.status === "finished") {
          // fin : on recave les joueurs ruinés et on relance parfois
          const broke = players.filter((p) => st.seats[p.seat] && st.seats[p.seat].stack === 0);
          for (const p of broke) {
            const x = await call({ action: "rebuy", code, token: p.token });
            if (!x.oops) {
              stats.rebuys++;
              const now2 = getRow().state;
              const withChips = now2.seats.filter((q) => q && !q.left && q.stack > 0).length;
              if (withChips >= 2 && now2.status !== "playing") fail("la partie n'a pas repris après la recave", ctx());
              if (now2.status === "playing") stats.autoResumes++;
            }
          }
          const host = players.find((p) => p.seat === st.host);
          if (!host || rng.chance(0.3)) break;
          await call({ action: "start", code, token: host.token });
          continue;
        }
        if (st.status !== "playing") break;
        const holdBefore = holdings(st);
        const removedStacks = (a, b) => a.seats.reduce((t, p, i) => t + (p && !b.seats[i] ? p.stack : 0), 0);
        let rebuys = 0, returned = 0, queuedAmt = 0;
        const pendSum = (x) => Object.values(x?.pending ?? {}).reduce((t, v) => t + v, 0);
        const roll = rng.next();
        if (st.nextAt) {
          // entre deux mains : recave éventuelle puis main suivante
          for (const p of players) if (st.seats[p.seat]?.stack === 0 && rng.chance(0.5)) { const x = await call({ action: "rebuy", code, token: p.token }); if (!x.oops) { rebuys++; stats.rebuys++; } }
          if (rng.chance(0.2)) { const t = await call({ action: "tick", code }); if (getRow().state.hand !== st.hand) fail("main relancée trop tôt", ctx()); }
          time.advance(E.PAUSE_MS + 1);
          await call({ action: "tick", code });
        } else if (roll < 0.045 && roll >= 0.03) {
          // l'hôte ajoute des caves (un invité ne peut pas)
          const host = players.find((p) => p.seat === st.host), guest = players.find((p) => p.seat !== st.host);
          const target = players[rng.int(players.length)];
          if (guest) { const y = await call({ action: "give", code, token: guest.token, seat: target.seat, caves: 2 }); if (!y.oops) fail("un invité a ajouté des jetons", ctx()); }
          if (host) {
            if (!(await call({ action: "give", code, token: host.token, seat: target.seat, caves: 0 })).oops) fail("0 cave acceptée", ctx());
            const caves = 1 + rng.int(20);
            const tq = st.seats[target.seat];
            const y = await call({ action: "give", code, token: host.token, seat: target.seat, caves });
            if (y.oops) fail("ajout de jetons refusé : " + y.oops, ctx());
            else {
              stats.gives++;
              const a2 = getRow().state;
              const queued = st.status === "playing" && !st.nextAt && tq.inHand && !tq.folded && tq.allin;
              if (queued) { queuedAmt += caves * E.START; if ((a2.pending?.[target.seat] ?? 0) < caves * E.START) fail("jetons en attente absents", ctx()); }
              else { rebuys += caves; if (a2.seats[target.seat].stack !== tq.stack + caves * E.START && a2.status === st.status) fail("jetons pas ajoutés", ctx()); }
            }
          }
        } else if (roll < 0.03) {
          // l'hôte change les blindes (un invité ne peut pas)
          const bbNew = rng.chance(0.1) ? 30 : rng.pick(E.BB_LEVELS);
          const host = players.find((p) => p.seat === st.host), guest = players.find((p) => p.seat !== st.host);
          if (guest) { const y = await call({ action: "blinds", code, token: guest.token, bb: 100 }); if (!y.oops) fail("un invité a changé les blindes", ctx()); }
          if (host) {
            const y = await call({ action: "blinds", code, token: host.token, bb: bbNew });
            if (bbNew === 30) { if (!y.oops) fail("niveau de blindes inventé accepté", ctx()); }
            else if (y.oops) fail("changement de blindes refusé : " + y.oops, ctx());
            else { stats.blindChanges++; const a2 = getRow().state; if (a2.bb !== st.bb || (bbNew !== st.bb && a2.nextBlinds?.bb !== bbNew)) fail("blindes changées en pleine main", ctx()); }
          }
        } else if (roll < 0.05) {
          const x = await call({ action: "fold", code, token: "jeton-inconnu" }); if (!x.oops) fail("faux jeton accepté", ctx());
        } else if (roll < 0.1) {
          const other = players.find((p) => p.seat !== st.toAct && st.seats[p.seat]);
          if (other) { const x = await call({ action: rng.pick(["call", "check", "raise", "fold"]), code, token: other.token, amount: 500 }); if (!x.oops) fail("action hors tour acceptée", ctx()); }
        } else if (roll < 0.13) {
          time.advance(E.TURN_MS + 1); stats.timeouts++;
          await call({ action: "tick", code });
          const after = getRow().state;
          if (after.toAct === st.toAct && after.hand === st.hand && !after.nextAt && after.street === st.street && J(after.seats.map((q) => q && q.acted)) === J(st.seats.map((q) => q && q.acted))) fail("le temps écoulé n'a rien fait", ctx());
        } else if (roll < 0.145 && players.length > 2) {
          const k = rng.int(players.length); const p = players[k];
          const x = await call({ action: "leave", code, token: p.token });
          if (!x.oops) {
            players.splice(k, 1); stats.leaves++;
            const y = await call({ action: "me", code, token: p.token }); if (!y.oops) fail("un joueur parti voit encore ses cartes", ctx());
            // il revient parfois sous le même nom : il doit retrouver ses jetons, sans cave en plus
            if (rng.chance(0.5)) {
              const mid = getRow().state, lid = st.seats[p.seat].lid, led = mid.ledger[lid];
              const chips = led.out, buys = led.buys;
              const j = await call({ action: "join", code, name: st.seats[p.seat].name.toUpperCase() });
              if (j.token) {
                players.push({ token: j.token, seat: j.seat }); stats.returns++;
                const a2 = getRow().state, q = a2.seats[j.seat];
                if (q.lid !== lid) fail("le joueur revenu a une nouvelle ligne de comptes", ctx());
                if (chips > 0 && (q.stack !== chips || a2.ledger[lid].buys !== buys)) fail("le joueur revenu n'a pas retrouvé ses jetons", ctx({ chips, got: q.stack }));
                if (chips === 0 && (q.stack !== E.START || a2.ledger[lid].buys !== buys + 1)) fail("retour à zéro sans recave", ctx());
                if (a2.ledger[lid].out !== null) fail("joueur revenu encore marqué parti", ctx());
                rebuys += chips === 0 ? 1 : 0;
                if (j.seat !== p.seat) returned += chips > 0 ? chips : 0; // même place : rien n'a été retiré, rien à rajouter
              }
            }
          }
        } else if (roll < 0.17) {
          // deux téléphones qui jouent en même temps
          const cur = players.find((p) => p.seat === st.toAct);
          if (cur) {
            // une autre écriture arrive pile pendant la sauvegarde : le serveur doit réessayer
            setConflictHook(async () => { const row = getRow(); row.version++; mem.poker_secrets.get(code).secret.v++; });
            const turn = `${st.hand}:${st.seq ?? 0}`;
            const [a, b] = await Promise.all([call({ action: "call", code, token: cur.token, turn }), call({ action: "call", code, token: cur.token, turn })]);
            if (!a.oops && !b.oops && !a.crash && !b.crash) fail("la même action est passée deux fois", ctx());
            stats.conflicts++;
          }
        } else {
          const cur = players.find((p) => p.seat === st.toAct);
          if (!cur) { fail("le joueur dont c'est le tour n'a pas de jeton d'accès", ctx({ toAct: st.toAct })); break; }
          const me = await call({ action: "me", code, token: cur.token });
          if (me.oops || J(me.cards) !== J(sec.hands[cur.seat])) fail("« me » renvoie de mauvaises cartes", ctx());
          const p = st.seats[cur.seat];
          const toCall = st.currentBet - p.bet, max = p.bet + p.stack;
          const z = rng.next();
          let body;
          if (z < 0.12 && toCall > 0) body = { action: "fold" };
          else if (z < 0.22 && E.canRaise(st, cur.seat)) body = { action: "raise", amount: max };
          else if (z < 0.45 && E.canRaise(st, cur.seat)) body = { action: "raise", amount: Math.min(max, st.currentBet + st.minRaise + rng.int(200)) };
          else body = { action: toCall > 0 ? "call" : "check" };
          const x = await call({ ...body, code, token: cur.token, turn: `${st.hand}:${st.seq ?? 0}` });
          if (x.oops) fail("action légale refusée par le serveur : " + x.oops, ctx({ body }));
        }
        const after = getRow()?.state;
        if (!after) break;
        // conservation des jetons (recaves ajoutées, joueurs partis retirés)
        // jetons en attente (joueur à tapis) : comptés quand ils arrivent sur la table ;
        // ceux d'un joueur parti partent avec lui dans les comptes
        const leftPend = Object.keys(st.pending ?? {}).filter((k) => !after.pending?.[k] && st.seats[k] && (!after.seats[k] || after.seats[k].left || after.seats[k].lid !== st.seats[k].lid)).reduce((t, k) => t + st.pending[k], 0);
        const exp = holdBefore + rebuys * E.START + returned - removedStacks(st, after) + (pendSum(st) - pendSum(after)) + queuedAmt - leftPend;
        const got = holdings(after);
        if (got !== exp) fail("jetons créés ou perdus via le serveur", ctx({ got, exp, op: roll }));
        // comptes : jetons sur la table + jetons emportés par ceux partis = nombre de caves × 1 000
        {
          const led = after.ledger || [];
          const onTable = after.seats.reduce((t, p) => t + (p && !p.left ? p.stack + (after.status === "playing" && !after.nextAt ? p.total : 0) : 0), 0);
          const leftWithPot = after.seats.reduce((t, p) => t + (p && p.left && after.status === "playing" && !after.nextAt ? p.total : 0), 0);
          const outs = led.reduce((t, l) => t + (l.out ?? 0), 0) + Object.values(after.pending ?? {}).reduce((t, v) => t + v, 0);
          const bought = led.reduce((t, l) => t + l.buys, 0) * E.START;
          if (onTable + leftWithPot + outs !== bought) fail("comptes faux", ctx({ onTable, leftWithPot, outs, bought }));
          after.seats.forEach((p) => { if (p && !p.left && led[p.lid]?.out != null) fail("joueur assis marqué parti dans les comptes", ctx()); });
          stats.ledgerChecks++;
        }
        if (after.status === "playing" && !after.nextAt && !E.needs(after, after.toAct)) fail("tour attribué à un joueur qui ne peut pas jouer", ctx());
        if (after.nextAt && after.results) {
          const paid = after.results.reduce((a, r2) => a + r2.amount, 0);
          if (paid !== E.potTotal(after)) fail("pot mal distribué via le serveur", ctx());
        }
      }
      stats.games++;
      mem.poker_tables.delete(code); mem.poker_secrets.delete(code);
      if (failures.length >= 6) break;
    }
    stats.conflicts = dbStats.conflicts;
    return { stats, failures };
  }
  function holdings(st) { return st.seats.reduce((t, p) => t + (p ? p.stack + (st.status === "playing" && !st.nextAt ? p.total : 0) : 0), 0); }
  function contendersCount(st) { return st.seats.filter((p) => p && p.inHand && !p.folded).length; }
}

// ================= ORCHESTRATION =================
if (!isMainThread) {
  worker(workerData).then((r) => parentPort.postMessage(r), (e) => parentPort.postMessage({ stats: {}, failures: [{ msg: "le test a planté : " + (e?.stack || e) }] }));
} else {
  const GAMES = Number(process.argv[2] || 100000), SERVER = Number(process.argv[3] || 5000), EVALS = Number(process.argv[4] || 2000000);
  const cores = Math.max(1, os.cpus().length);
  const run = (suite, total) => Promise.all(Array.from({ length: cores }, (_, k) => new Promise((res, rej) => {
    const count = Math.floor(total / cores) + (k < total % cores ? 1 : 0);
    const w = new Worker(FILE, { workerData: { suite, count, seed: 12345 + k * 977 + suite.length * 31 }, execArgv: process.execArgv });
    w.on("message", res); w.on("error", rej);
  })));
  const merge = (parts) => {
    const out = { stats: {}, failures: [] };
    for (const p of parts) {
      for (const [k, v] of Object.entries(p.stats)) out.stats[k] = Array.isArray(v) ? (out.stats[k] ?? new Array(v.length).fill(0)).map((x, i) => x + v[i]) : (out.stats[k] ?? 0) + v;
      out.failures.push(...p.failures);
    }
    return out;
  };
  const fmt = (n) => Number(n).toLocaleString("fr-FR");
  let bad = 0;
  for (const [suite, total, label] of [["eval", EVALS, "Évaluation des mains"], ["engine", GAMES, "Parties complètes (moteur)"], ["server", SERVER, "Parties via le serveur"]]) {
    if (!total) continue;
    const t0 = Date.now();
    const r = merge(await run(suite, total));
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`\n== ${label} — ${sec} s ==`);
    const s = r.stats;
    if (suite === "eval") console.log(`mains de 7 cartes comparées à la référence : ${fmt(s.evals)} ; par catégorie (carte haute → quinte flush) : ${s.categories.map(fmt).join(" / ")}`);
    else console.log(Object.entries(s).filter(([k, v]) => !Array.isArray(v) && v).map(([k, v]) => `${k} ${fmt(v)}`).join(" · "));
    if (r.failures.length) { bad += r.failures.length; console.log(`ÉCHECS (${r.failures.length}) :`); for (const f of r.failures.slice(0, 12)) console.log("  -", JSON.stringify(f).slice(0, 600)); }
    else console.log("Aucune erreur.");
  }
  process.exit(bad ? 1 : 0);
}
