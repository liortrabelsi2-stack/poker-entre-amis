// Coach : conseille un joueur avec SEULEMENT ce qu'il voit lui-même.
// Entrées : ses 2 cartes, les cartes du milieu, le nombre d'adversaires encore
// dans le coup, la somme à payer et le pot. Les cartes des autres ne sont jamais
// connues du téléphone (elles restent sur le serveur) : les adversaires sont
// simulés avec des cartes tirées au hasard.
(function (root) {
  const RANKS = "23456789TJQKA";
  const rv = (c) => RANKS.indexOf(c[0]) + 2;

  // Note d'une main de 5 cartes : plus grand = meilleur.
  function eval5(cs) {
    const r = cs.map(rv).sort((a, b) => b - a);
    const flush = cs.every((c) => c[1] === cs[0][1]);
    const u = [...new Set(r)];
    let straight = 0;
    if (u.length === 5) {
      if (r[0] - r[4] === 4) straight = r[0];
      else if (r[0] === 14 && r[1] === 5) straight = 5;
    }
    const cnt = {};
    for (const x of r) cnt[x] = (cnt[x] || 0) + 1;
    const groups = Object.entries(cnt).map(([k, v]) => [v, +k]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    const ks = groups.map((g) => g[1]);
    let cat;
    if (straight && flush) { cat = 8; ks.length = 0; ks.push(straight); }
    else if (groups[0][0] === 4) cat = 7;
    else if (groups[0][0] === 3 && groups[1][0] === 2) cat = 6;
    else if (flush) cat = 5;
    else if (straight) { cat = 4; ks.length = 0; ks.push(straight); }
    else if (groups[0][0] === 3) cat = 3;
    else if (groups[0][0] === 2 && groups[1][0] === 2) cat = 2;
    else if (groups[0][0] === 2) cat = 1;
    else cat = 0;
    let s = cat;
    for (let i = 0; i < 5; i++) s = s * 15 + (ks[i] || 0);
    return s;
  }
  const CAT_BASE = 15 ** 5;
  function best(cards) {
    let top = -1;
    const n = cards.length;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) {
      const v = eval5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
      if (v > top) top = v;
    }
    return top;
  }
  const category = (score) => Math.floor(score / CAT_BASE);

  // Chances de gagner (partage compté à moitié) face à n adversaires au hasard.
  function equity(hole, board, opponents, iters = 700, rand = Math.random) {
    const used = new Set([...hole, ...board]);
    const deck = [];
    for (const r of RANKS) for (const s of "shdc") if (!used.has(r + s)) deck.push(r + s);
    let win = 0;
    const need = 5 - board.length;
    for (let it = 0; it < iters; it++) {
      // tirage partiel (Fisher-Yates) : cartes du milieu restantes + mains adverses
      const take = need + 2 * opponents;
      for (let i = 0; i < take; i++) { const j = i + Math.floor(rand() * (deck.length - i)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
      const full = board.concat(deck.slice(0, need));
      const mine = best(hole.concat(full));
      let better = 0, ties = 0;
      for (let o = 0; o < opponents; o++) {
        const v = best([deck[need + 2 * o], deck[need + 2 * o + 1], ...full]);
        if (v > mine) { better = 1; break; }
        if (v === mine) ties++;
      }
      if (!better) win += 1 / (ties + 1);
    }
    return win / iters;
  }

  // Tirages visibles (couleur ou quinte à une carte), pour expliquer le conseil.
  function draws(hole, board) {
    if (board.length < 3 || board.length > 4) return "";
    const all = [...hole, ...board];
    for (const s of "shdc") {
      const n = all.filter((c) => c[1] === s).length;
      if (n === 4 && hole.some((c) => c[1] === s)) return "tirage couleur";
    }
    const set = new Set(all.map(rv));
    if (set.has(14)) set.add(1);
    for (let lo = 1; lo <= 10; lo++) {
      let have = 0;
      for (let k = 0; k < 5; k++) if (set.has(lo + k)) have++;
      if (have === 4) {
        const h = hole.map(rv);
        if (h.some((x) => x >= lo && x <= lo + 4) || (lo === 1 && h.includes(14))) return "tirage quinte";
      }
    }
    return "";
  }

  // Le conseil : on compare les chances au prix à payer (cote du pot).
  // Hasard reproductible : la même situation donne toujours le même conseil.
  function seeded(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return () => { h = (h + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function advise({ hole, board, opponents, toCall, pot, canRaise, rand, stack = Infinity }) {
    if (!hole || hole.length !== 2 || opponents < 1) return null;
    const eq = equity(hole, board, opponents, 1500, rand || seeded(hole.join("") + "|" + board.join("") + "|" + opponents));
    // seuil pour miser ou relancer : nettement au-dessus de sa part « normale » du pot
    const strong = Math.min(0.65, 1.5 / (opponents + 1));
    // Avant le flop, les autres joueurs vont souvent payer aussi : le pot final sera plus gros.
    const pre = board.length === 0;
    const price = toCall > 0 ? toCall / (pot + toCall + (pre ? toCall * (opponents - 1) : 0)) : 0;
    const pair = hole[0][0] === hole[1][0];
    let act, tone, why;
    if (toCall <= 0) {
      if (eq >= strong && canRaise) { act = "Mise"; tone = "go"; why = "ta main est forte, fais payer les autres"; }
      else { act = "Parole"; tone = "mid"; why = "c'est gratuit, regarde la suite sans miser"; }
    } else if (eq >= Math.max(strong, price + 0.15) && canRaise) {
      act = "Relance"; tone = "go"; why = "ta main est forte, monte la mise";
    } else if (eq >= price && (!pre || eq >= 1 / (opponents + 1))) {
      act = "Suis"; tone = "mid"; why = `il te faut au moins ${Math.round(price * 100)} % et tu en as ${Math.round(eq * 100)} %`;
    } else if (pre && pair && toCall <= 0.1 * stack) {
      // petite paire : on paie peu pour tenter le brelan, qui rapporte gros quand il sort
      act = "Suis"; tone = "mid"; why = "petite paire : suis pour tenter le brelan au flop (1 fois sur 8). Sans brelan, couche-toi si on mise fort";
    } else if (eq >= 1 / (opponents + 1) && toCall <= pot) {
      // meilleure que la moyenne de la table et la mise reste raisonnable
      act = "Suis"; tone = "mid"; why = "ta main vaut mieux que la moyenne, la mise reste raisonnable";
    } else if (eq >= price) {
      act = "Couche-toi"; tone = "stop"; why = `main trop faible face à ${opponents} joueurs : il faudrait au moins ${Math.round(100 / (opponents + 1))} %`;
    } else {
      act = "Couche-toi"; tone = "stop"; why = `suivre coûte trop cher : il faudrait ${Math.round(price * 100)} % de chances`;
    }
    return { act, tone, why, eq, price, draw: draws(hole, board) };
  }

  root.Coach = { eval5, best, category, equity, advise, draws };
})(typeof window !== "undefined" ? window : globalThis);
