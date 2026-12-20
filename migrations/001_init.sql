-- 001_init.sql: core schema for the OGFN backend.
-- Runs inside a transaction (see src/db/migrate.js).

-- Keeps updated_at current on every UPDATE.
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------
-- USERS & PROFILES
-- ---------------------------------------------------------------
CREATE TABLE users (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 32-char hex id, the format the Fortnite client expects for accountId
  account_id     TEXT NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text, '-', ''),
  username       TEXT NOT NULL,
  email          TEXT NOT NULL,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'moderator', 'admin')),
  banned         BOOLEAN NOT NULL DEFAULT FALSE,
  ban_reason     TEXT,
  -- Incrementing this invalidates every JWT issued before (used for logout / forced logout)
  token_version  INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX users_username_lower_idx ON users (lower(username));
CREATE UNIQUE INDEX users_email_lower_idx ON users (lower(email));
CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE player_profiles (
  user_id        UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name   TEXT NOT NULL,
  level          INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  xp             BIGINT NOT NULL DEFAULT 0 CHECK (xp >= 0),
  -- Equipped cosmetics, e.g. {"character":"CID_...","pickaxe":"Pickaxe_ID_...","dance":[null,...]}
  loadout        JSONB NOT NULL DEFAULT '{}'::jsonb,
  stats          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX player_profiles_display_name_lower_idx ON player_profiles (lower(display_name));
CREATE TRIGGER player_profiles_set_updated_at BEFORE UPDATE ON player_profiles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------
-- WALLETS (V-Bucks)
-- ---------------------------------------------------------------
CREATE TABLE wallets (
  user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  vbucks      BIGINT NOT NULL DEFAULT 0 CHECK (vbucks >= 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER wallets_set_updated_at BEFORE UPDATE ON wallets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Every balance change is logged (purchases, admin grants, refunds).
CREATE TABLE wallet_transactions (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount         BIGINT NOT NULL,            -- positive = credit, negative = debit
  balance_after  BIGINT NOT NULL CHECK (balance_after >= 0),
  reason         TEXT NOT NULL,              -- 'purchase', 'admin_grant', 'admin_remove', 'starting_balance', ...
  reference_type TEXT,
  reference_id   TEXT,
  created_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX wallet_transactions_user_idx ON wallet_transactions (user_id, created_at DESC);

-- ---------------------------------------------------------------
-- COSMETICS, SHOP, PURCHASES, INVENTORY
-- ---------------------------------------------------------------
CREATE TABLE cosmetics (
  id            TEXT PRIMARY KEY,            -- e.g. CID_028_Athena_Commando_F
  type          TEXT NOT NULL CHECK (type IN ('outfit', 'backpack', 'pickaxe', 'emote', 'glider', 'wrap')),
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  rarity        TEXT NOT NULL DEFAULT 'common',
  series        TEXT,
  image_url     TEXT,
  -- Extra data the client needs (variants, gameplay tags, ...)
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX cosmetics_type_idx ON cosmetics (type);
CREATE TRIGGER cosmetics_set_updated_at BEFORE UPDATE ON cosmetics
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE shop_offers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id      TEXT NOT NULL UNIQUE,        -- stable id used by the client / JSON config
  section       TEXT NOT NULL CHECK (section IN ('daily', 'featured')),
  name          TEXT,                        -- display name for bundles; optional for single items
  price         INTEGER NOT NULL CHECK (price > 0),
  sort_order    INTEGER NOT NULL DEFAULT 0,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  starts_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX shop_offers_active_idx ON shop_offers (active, section, starts_at, ends_at);
CREATE TRIGGER shop_offers_set_updated_at BEFORE UPDATE ON shop_offers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- One offer can contain one cosmetic or several (bundle).
CREATE TABLE shop_offer_items (
  offer_id     UUID NOT NULL REFERENCES shop_offers(id) ON DELETE CASCADE,
  cosmetic_id  TEXT NOT NULL REFERENCES cosmetics(id) ON DELETE RESTRICT,
  PRIMARY KEY (offer_id, cosmetic_id)
);

CREATE TABLE purchases (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  offer_id    UUID REFERENCES shop_offers(id) ON DELETE SET NULL,
  offer_ref   TEXT NOT NULL,                 -- copy of shop_offers.offer_id, kept if the offer is deleted
  price_paid  INTEGER NOT NULL CHECK (price_paid >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX purchases_user_idx ON purchases (user_id, created_at DESC);

CREATE TABLE purchase_items (
  purchase_id  UUID NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  cosmetic_id  TEXT NOT NULL REFERENCES cosmetics(id) ON DELETE RESTRICT,
  PRIMARY KEY (purchase_id, cosmetic_id)
);

-- Owned cosmetics. The primary key makes duplicate ownership impossible at the database level.
CREATE TABLE player_inventories (
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cosmetic_id  TEXT NOT NULL REFERENCES cosmetics(id) ON DELETE RESTRICT,
  source       TEXT NOT NULL DEFAULT 'purchase',   -- 'purchase', 'admin_grant', 'default'
  favorite     BOOLEAN NOT NULL DEFAULT FALSE,
  seen         BOOLEAN NOT NULL DEFAULT FALSE,
  acquired_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, cosmetic_id)
);

-- ---------------------------------------------------------------
-- PARTIES
-- ---------------------------------------------------------------
CREATE TABLE parties (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  leader_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  max_size    INTEGER NOT NULL DEFAULT 4 CHECK (max_size BETWEEN 1 AND 16),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE party_members (
  party_id   UUID NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (party_id, user_id)
);
-- A player can only be in one party at a time.
CREATE UNIQUE INDEX party_members_user_unique ON party_members (user_id);

-- ---------------------------------------------------------------
-- GAME SERVERS & SESSIONS
-- ---------------------------------------------------------------
CREATE TABLE game_servers (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name               TEXT NOT NULL,
  address            TEXT NOT NULL,
  port               INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
  region             TEXT NOT NULL,
  game_modes         TEXT[] NOT NULL DEFAULT '{}',
  -- starting: registered but not ready | ready: can take a session | in_use: running a session
  -- draining: finish current session, accept no new ones | offline: heartbeat timed out or shut down
  status             TEXT NOT NULL DEFAULT 'starting'
                     CHECK (status IN ('starting', 'ready', 'in_use', 'draining', 'offline')),
  build_version      TEXT,
  current_session_id UUID,                  -- FK added below (circular reference)
  last_heartbeat_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  registered_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (address, port)
);
CREATE INDEX game_servers_available_idx ON game_servers (status, region);
CREATE TRIGGER game_servers_set_updated_at BEFORE UPDATE ON game_servers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE game_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id     UUID REFERENCES game_servers(id) ON DELETE SET NULL,
  region        TEXT NOT NULL,
  game_mode     TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'waiting_for_players'
                CHECK (status IN (
                  'waiting_for_players',  -- collecting players
                  'matchmaking',          -- enough players, looking for a server
                  'session_created',      -- server reserved
                  'server_starting',      -- server is loading the match
                  'server_ready',         -- server confirmed ready, players may connect
                  'in_progress',          -- match running
                  'finished',
                  'cancelled'
                )),
  min_players   INTEGER NOT NULL DEFAULT 1 CHECK (min_players >= 1),
  max_players   INTEGER NOT NULL DEFAULT 100 CHECK (max_players >= min_players),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at    TIMESTAMPTZ,
  ended_at      TIMESTAMPTZ
);
CREATE INDEX game_sessions_status_idx ON game_sessions (status, region, game_mode);
CREATE TRIGGER game_sessions_set_updated_at BEFORE UPDATE ON game_sessions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE game_servers
  ADD CONSTRAINT game_servers_current_session_fk
  FOREIGN KEY (current_session_id) REFERENCES game_sessions(id) ON DELETE SET NULL;

CREATE TABLE session_players (
  session_id    UUID NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  party_id      UUID REFERENCES parties(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'assigned'
                CHECK (status IN ('assigned', 'connected', 'disconnected', 'left')),
  joined_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  connected_at  TIMESTAMPTZ,
  left_at       TIMESTAMPTZ,
  PRIMARY KEY (session_id, user_id)
);
CREATE INDEX session_players_user_idx ON session_players (user_id);

-- ---------------------------------------------------------------
-- MATCHMAKING QUEUE
-- ---------------------------------------------------------------
CREATE TABLE matchmaking_queue (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  party_id             UUID REFERENCES parties(id) ON DELETE SET NULL,
  region               TEXT NOT NULL,
  game_mode            TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued', 'matched', 'cancelled', 'expired', 'disconnected')),
  matched_session_id   UUID REFERENCES game_sessions(id) ON DELETE SET NULL,
  enqueued_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at          TIMESTAMPTZ
);
-- A player can have at most one active queue entry.
CREATE UNIQUE INDEX matchmaking_queue_one_active_per_user
  ON matchmaking_queue (user_id) WHERE status = 'queued';
CREATE INDEX matchmaking_queue_lookup_idx
  ON matchmaking_queue (region, game_mode, enqueued_at) WHERE status = 'queued';

-- ---------------------------------------------------------------
-- MATCH HISTORY
-- ---------------------------------------------------------------
CREATE TABLE match_history (
  id            BIGSERIAL PRIMARY KEY,
  session_id    UUID REFERENCES game_sessions(id) ON DELETE SET NULL,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_mode     TEXT NOT NULL,
  region        TEXT NOT NULL,
  placement     INTEGER CHECK (placement IS NULL OR placement >= 1),
  kills         INTEGER NOT NULL DEFAULT 0 CHECK (kills >= 0),
  won           BOOLEAN NOT NULL DEFAULT FALSE,
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  played_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra         JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX match_history_user_idx ON match_history (user_id, played_at DESC);
