# Poker entre amis

Texas Hold'em en ligne de 2 à 6 joueurs, jetons fictifs.

- `index.html` : la page (GitHub Pages).
- `supabase/functions/poker/index.ts` : le serveur de jeu (fonction Supabase). Il distribue les cartes et garde les mains secrètes.

## Tests

```
node --experimental-strip-types --no-warnings tests/battery.mjs 150000 5000 2000000
```

Lance le vrai code du serveur sur tous les cœurs : 150 000 parties complètes avec vérification des règles après chaque action (jetons conservés, ordre de parole, relances minimum, pots partagés comparés à un calcul indépendant), 5 000 parties à travers le serveur (faux jetons, actions hors tour, temps écoulé, départs, recaves, écritures simultanées) et 2 millions de mains comparées à un évaluateur indépendant. Derniers résultats : `test-results.txt`.
