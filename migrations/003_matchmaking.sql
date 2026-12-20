-- 003_matchmaking.sql: matchmaking, sessions and game server support.

-- Game servers authenticate with a per-server token (only its SHA-256 hash is stored).
ALTER TABLE game_servers ADD COLUMN token_hash TEXT;

ALTER TABLE game_sessions
  ADD COLUMN closed_at   TIMESTAMPTZ,   -- when the lobby stopped accepting players
  ADD COLUMN end_reason  TEXT;          -- why a session was cancelled or aborted

-- Each player gets a one-time token for joining their assigned server.
ALTER TABLE session_players
  ADD COLUMN join_token TEXT NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '');

CREATE INDEX matchmaking_queue_session_idx ON matchmaking_queue (matched_session_id)
  WHERE matched_session_id IS NOT NULL;
