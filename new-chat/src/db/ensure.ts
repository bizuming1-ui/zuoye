import { sql } from "drizzle-orm";
import { db } from "@/db";

let ready: Promise<void> | null = null;

/** 幂等建表：即使没有执行 drizzle-kit push，首次访问接口时也会自动初始化。 */
export function ensureSchema(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS pairings (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          token_hash text NOT NULL,
          owner_key_hash text NOT NULL,
          phone_key_hash text,
          code text,
          code_attempts integer NOT NULL DEFAULT 0,
          status text NOT NULL DEFAULT 'pending',
          device jsonb,
          telemetry jsonb,
          created_at timestamptz NOT NULL DEFAULT now(),
          expires_at timestamptz NOT NULL,
          confirmed_at timestamptz,
          last_seen_at timestamptz
        )
      `);
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS pair_signals (
          id serial PRIMARY KEY,
          pairing_id uuid NOT NULL REFERENCES pairings(id) ON DELETE CASCADE,
          to_role text NOT NULL,
          type text NOT NULL,
          payload jsonb,
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await db.execute(
        sql`CREATE INDEX IF NOT EXISTS pair_signals_lookup ON pair_signals (pairing_id, to_role, id)`,
      );
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}
