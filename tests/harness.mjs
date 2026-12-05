// Charge le vrai fichier du serveur (supabase/functions/poker/index.ts) dans Node,
// avec une fausse base de données en mémoire et une horloge contrôlable.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, "../supabase/functions/poker/index.ts"), "utf8");
const IMPORT = 'import { createClient } from "npm:@supabase/supabase-js@2";';
if (!src.includes(IMPORT)) throw new Error("ligne d'import introuvable dans le serveur");
const body = src.replace(IMPORT, 'const createClient = (globalThis as any).__mockCreateClient;') +
  "\nexport { isBluff, BB_LEVELS, seatFor, canRaise, newState, newSeat, startHand, act, needs, progress, best, eval5, cmp, handName, describe, handle, contenders, potTotal, Oops, START, SB, BB, TURN_MS, PAUSE_MS };\n";
const out = path.join(here, `.engine-${process.pid}-${Math.random().toString(36).slice(2)}.ts`);

// ----- horloge -----
let clock = 1_800_000_000_000;
export const time = { now: () => clock, advance: (ms) => { clock += ms; } };
Date.now = () => clock;
// Les pauses de réessai du serveur passent instantanément pendant les tests.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, _ms, ...args) => realSetTimeout(f, 0, ...args);

// ----- fausse base Supabase -----
export const mem = { poker_tables: new Map(), poker_secrets: new Map() };
export const dbStats = { saves: 0, conflicts: 0 };
let conflictHook = null; // permet d'injecter une écriture concurrente
export const setConflictHook = (f) => { conflictHook = f; };
const clone = (x) => structuredClone(x);
function from(table) {
  const filters = [];
  let op = "select";
  const api = {
    select() { return api; },
    eq(c, v) { filters.push((r) => r[c] === v); return api; },
    lt(c, v) { filters.push((r) => r[c] < v); return api; },
    maybeSingle() {
      const rows = [...mem[table].values()].filter((r) => filters.every((f) => f(r)));
      return Promise.resolve({ data: rows[0] ? clone(rows[0]) : null, error: null });
    },
    insert(obj) {
      if (mem[table].has(obj.code)) return Promise.resolve({ error: { message: "duplicate" } });
      mem[table].set(obj.code, { ...clone(obj), updated_at: new Date(clock).toISOString() });
      return Promise.resolve({ error: null });
    },
    delete() { op = "delete"; return api; },
    then(res, rej) {
      if (op === "delete") for (const [k, r] of [...mem[table]]) if (filters.every((f) => f(r))) { mem[table].delete(k); mem.poker_secrets.delete(k); }
      return Promise.resolve({ error: null }).then(res, rej);
    },
  };
  return api;
}
async function rpc(name, a) {
  if (name !== "poker_save") throw new Error("rpc inconnue " + name);
  if (conflictHook) { const h = conflictHook; conflictHook = null; await h(a.p_code); }
  const t = mem.poker_tables.get(a.p_code);
  if (!t || t.version !== a.p_version) { dbStats.conflicts++; return { data: false, error: null }; }
  t.state = clone(a.p_state); t.version++; t.updated_at = new Date(clock).toISOString();
  mem.poker_secrets.get(a.p_code).secret = clone(a.p_secret);
  dbStats.saves++;
  return { data: true, error: null };
}
globalThis.__mockCreateClient = () => ({ from, rpc });
globalThis.Deno = { env: { get: () => "x" }, serve: () => {} };

fs.writeFileSync(out, body);
let E;
try { E = await import(pathToFileURL(out).href); } finally { fs.unlinkSync(out); }
export const engine = E;
