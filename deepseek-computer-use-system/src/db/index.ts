import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzleLite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { subDir } from "../server/paths";

/**
 * Database access.
 *  - DATABASE_URL set  -> regular PostgreSQL (node-postgres)
 *  - DATABASE_URL unset -> embedded PostgreSQL (PGlite) stored in ./data/pglite
 *    (zero-config: this is what the Windows launcher uses)
 *
 * The client is created lazily so importing this module never touches the DB
 * (important during `next build`). Tables are created on first use via ensureDb().
 */

type Holder = {
  db: NodePgDatabase;
  ready?: Promise<void>;
};

const g = globalThis as typeof globalThis & { __skydiveDb?: Holder };

function create(): Holder {
  const url = process.env.DATABASE_URL;
  if (url) {
    const pool = new Pool({ connectionString: url });
    return { db: drizzlePg(pool) };
  }
  const lite = new PGlite(path.join(subDir("pglite")));
  return { db: drizzleLite(lite) as unknown as NodePgDatabase };
}

function holder(): Holder {
  if (!g.__skydiveDb) g.__skydiveDb = create();
  return g.__skydiveDb;
}

export function getDb(): NodePgDatabase {
  return holder().db;
}

/** Lazy proxy so `import { db } from "@/db"` keeps working. */
export const db: NodePgDatabase = new Proxy({} as NodePgDatabase, {
  get(_target, prop) {
    const real = getDb() as unknown as Record<string | symbol, unknown>;
    const value = real[prop];
    return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(real) : value;
  },
});

const BOOTSTRAP = [
  `CREATE TABLE IF NOT EXISTS tasks (
    id text PRIMARY KEY,
    title text NOT NULL,
    status text NOT NULL DEFAULT 'idle',
    preset text NOT NULL DEFAULT 'balanced',
    autonomy text NOT NULL DEFAULT 'balanced',
    messages jsonb NOT NULL DEFAULT '[]'::jsonb,
    summary text,
    steps integer NOT NULL DEFAULT 0,
    prompt_tokens integer NOT NULL DEFAULT 0,
    completion_tokens integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS task_events (
    id serial PRIMARY KEY,
    task_id text NOT NULL,
    seq integer NOT NULL,
    type text NOT NULL,
    data jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS task_events_task_seq_idx ON task_events (task_id, seq)`,
  `CREATE INDEX IF NOT EXISTS task_events_task_idx ON task_events (task_id)`,
  `CREATE TABLE IF NOT EXISTS settings (
    key text PRIMARY KEY,
    value text NOT NULL
  )`,
];

/** Idempotently create the tables. Await this before the first query. */
export function ensureDb(): Promise<void> {
  const h = holder();
  if (!h.ready) {
    h.ready = (async () => {
      for (const stmt of BOOTSTRAP) {
        await h.db.execute(sql.raw(stmt));
      }
    })().catch((err) => {
      h.ready = undefined;
      throw err;
    });
  }
  return h.ready;
}
