-- 002_shop_extras.sql: shop rotation support.

-- 'config' offers are managed by data/shop.json, 'manual' offers by the admin API.
ALTER TABLE shop_offers
  ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('config', 'manual'));

-- Small key/value table, e.g. which shop rotation was applied last.
CREATE TABLE shop_state (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
