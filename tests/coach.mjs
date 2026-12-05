// Vérifie le coach : son évaluateur doit classer les mains comme le serveur,
// et ses chances doivent correspondre aux valeurs connues du poker.
import { engine as E } from "./harness.mjs";
import "../coach.js";
const C = globalThis.Coach;
let seed = 12345; const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const deck = []; for (const r of "23456789TJQKA") for (const s of "shdc") deck.push(r + s);
const draw = (n) => { const d = deck.slice(); for (let i = 0; i < n; i++) { const j = i + Math.floor(rand() * (d.length - i)); [d[i], d[j]] = [d[j], d[i]]; } return d.slice(0, n); };
let bad = 0;
for (let k = 0; k < 200000; k++) {
  const x = draw(14), a = x.slice(0, 7), b = x.slice(7);
  const s1 = Math.sign(C.best(a) - C.best(b)), s2 = Math.sign(E.cmp(E.best(a), E.best(b)));
  if (s1 !== s2) { if (bad++ < 3) console.log("désaccord", a, b); }
  if (C.category(C.best(a)) !== E.best(a)[0]) { if (bad++ < 3) console.log("catégorie", a); }
}
console.log("comparaisons de mains coach/serveur : 200 000 paires,", bad ? bad + " désaccords" : "aucun désaccord");
const known = [[["As","Ad"],1,0.85],[["Ks","Kd"],1,0.82],[["As","Ks"],1,0.67],[["7s","2d"],1,0.35],[["As","Ad"],4,0.56],[["7s","2d"],4,0.11]];
let off = 0;
for (const [h, n, exp] of known) { const e = C.equity(h, [], n, 20000, rand); const ok = Math.abs(e - exp) < 0.025; if (!ok) off++; console.log(`${h.join(" ")} contre ${n} : ${(e*100).toFixed(1)} % (attendu ≈ ${Math.round(exp*100)} %) ${ok ? "ok" : "ÉCART"}`); }
const ex = [
  { hole: ["7s","2d"], board: [], opponents: 2, toCall: 200, pot: 230, canRaise: true },
  { hole: ["As","Ad"], board: [], opponents: 2, toCall: 20, pot: 30, canRaise: true },
  { hole: ["Qh","Jh"], board: ["2h","9h","Kc"], opponents: 1, toCall: 50, pot: 200, canRaise: true },
  { hole: ["8c","3d"], board: ["Ks","Qd","Jh"], opponents: 1, toCall: 0, pot: 100, canRaise: true },
];
for (const x of ex) { const a = C.advise({ ...x, rand }); console.log(x.hole.join(" "), "|", x.board.join(" ") || "—", "→", a.act, `(${Math.round(a.eq*100)} %)`, a.draw, "·", a.why); }
// la conclusion de l'explication doit toujours dire la même chose que le conseil
let incoherent = 0;
for (let k = 0; k < 3000; k++) {
  const nb = [0, 3, 4, 5][Math.floor(rand() * 4)], x = draw(2 + nb), opp = 1 + Math.floor(rand() * 5);
  const pot = 30 + Math.floor(rand() * 600), toCall = rand() < 0.3 ? 0 : 10 + Math.floor(rand() * pot);
  const a = C.advise({ hole: x.slice(0, 2), board: x.slice(2), opponents: opp, toCall, pot, canRaise: true, stack: 2000 });
  const steps = C.explain({ hole: x.slice(0, 2), board: x.slice(2), opponents: opp, toCall, pot, eq: a.eq, price: a.price, act: a.act });
  const concl = steps.at(-1)[1];
  const says = /Couche-toi|on ne joue pas|perdre des jetons/.test(concl) ? "Couche-toi" : /relance/.test(concl) ? "Relance" : /mise pour/.test(concl) ? "Mise" : /parler est gratuit/.test(concl) ? "Parole" : "Suis";
  if (says !== a.act) { if (incoherent++ < 3) console.log("incohérent :", a.act, "≠", concl); }
  if (steps.some(([, d]) => /undefined|NaN/.test(d))) { incoherent++; console.log("texte cassé", steps); }
}
console.log("explications vérifiées : 3 000,", incoherent ? incoherent + " incohérences" : "toutes cohérentes avec le conseil");
process.exit(bad || off || incoherent ? 1 : 0);
