import {
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * 配对会话。
 * 安全设计：数据库只保存令牌/密钥的 SHA-256 哈希，数据库泄露也无法冒用二维码。
 * status: pending(等待扫码) -> scanned(已扫码,等待电脑端核对校验码) -> confirmed(已确认) | revoked
 */
export const pairings = pgTable("pairings", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull(),
  ownerKeyHash: text("owner_key_hash").notNull(),
  phoneKeyHash: text("phone_key_hash"),
  code: text("code"),
  codeAttempts: integer("code_attempts").notNull().default(0),
  status: text("status").notNull().default("pending"),
  device: jsonb("device"),
  telemetry: jsonb("telemetry"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
});

/** WebRTC 信令 / 控制指令队列 (to_role: owner=电脑, phone=手机) */
export const pairSignals = pgTable(
  "pair_signals",
  {
    id: serial("id").primaryKey(),
    pairingId: uuid("pairing_id")
      .notNull()
      .references(() => pairings.id, { onDelete: "cascade" }),
    toRole: text("to_role").notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("pair_signals_lookup").on(t.pairingId, t.toRole, t.id)],
);

export type Pairing = typeof pairings.$inferSelect;
