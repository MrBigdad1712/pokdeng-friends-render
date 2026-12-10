CREATE TABLE IF NOT EXISTS pok_users (
  id text PRIMARY KEY, username text NOT NULL UNIQUE, password_hash text
);
CREATE TABLE IF NOT EXISTS pok_user_sessions (
  user_id text PRIMARY KEY REFERENCES pok_users(id), session_digest text NOT NULL
);
CREATE TABLE IF NOT EXISTS pok_user_profiles (
  user_id text PRIMARY KEY REFERENCES pok_users(id), display_name text NOT NULL, avatar text NOT NULL
);
CREATE TABLE IF NOT EXISTS pok_wallets (
  user_id text PRIMARY KEY REFERENCES pok_users(id), coins integer NOT NULL CHECK (coins >= 0)
);
CREATE TABLE IF NOT EXISTS pok_rooms (
  id text PRIMARY KEY, code text NOT NULL, host_id text NOT NULL REFERENCES pok_users(id),
  rules jsonb NOT NULL, touched_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS pok_rooms_code ON pok_rooms(code);
CREATE TABLE IF NOT EXISTS pok_room_members (
  room_id text NOT NULL REFERENCES pok_rooms(id), seat integer NOT NULL, player_id text NOT NULL,
  account_id text REFERENCES pok_users(id), PRIMARY KEY(room_id,player_id), UNIQUE(room_id,seat)
);
CREATE TABLE IF NOT EXISTS pok_game_rounds (
  id text PRIMARY KEY, room_id text NOT NULL REFERENCES pok_rooms(id), round_no integer NOT NULL,
  stage text NOT NULL, rules jsonb NOT NULL, UNIQUE(room_id,round_no)
);
CREATE TABLE IF NOT EXISTS pok_round_players (
  round_id text NOT NULL REFERENCES pok_game_rounds(id), player_id text NOT NULL, cards jsonb NOT NULL,
  stake integer NOT NULL CHECK(stake >= 0), PRIMARY KEY(round_id,player_id)
);
CREATE TABLE IF NOT EXISTS pok_round_actions (
  round_id text NOT NULL REFERENCES pok_game_rounds(id), action_id text NOT NULL, user_id text NOT NULL,
  action text NOT NULL, at timestamptz NOT NULL, PRIMARY KEY(round_id,action_id)
);
CREATE TABLE IF NOT EXISTS pok_match_results (
  round_id text NOT NULL REFERENCES pok_game_rounds(id), user_id text NOT NULL REFERENCES pok_users(id),
  outcome text NOT NULL, result jsonb NOT NULL, PRIMARY KEY(round_id,user_id)
);
CREATE TABLE IF NOT EXISTS pok_wallet_transactions (
  user_id text NOT NULL REFERENCES pok_wallets(user_id), event_id text NOT NULL, round_id text REFERENCES pok_game_rounds(id),
  change integer NOT NULL, balance integer NOT NULL CHECK(balance >= 0), reason text NOT NULL,
  at timestamptz NOT NULL, PRIMARY KEY(user_id,event_id)
);
CREATE INDEX IF NOT EXISTS pok_wallet_transactions_recent ON pok_wallet_transactions(user_id,at DESC);
CREATE TABLE IF NOT EXISTS pok_friendships (
  user_id text NOT NULL REFERENCES pok_users(id), friend_id text NOT NULL REFERENCES pok_users(id),
  PRIMARY KEY(user_id,friend_id), CHECK(user_id <> friend_id)
);
CREATE TABLE IF NOT EXISTS pok_chat_messages (
  room_id text NOT NULL REFERENCES pok_rooms(id), message_id text NOT NULL, user_id text NOT NULL REFERENCES pok_users(id),
  body text NOT NULL, at timestamptz NOT NULL, PRIMARY KEY(room_id,message_id)
);
CREATE TABLE IF NOT EXISTS pok_user_settings (
  user_id text PRIMARY KEY REFERENCES pok_users(id), settings jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS pok_audit_logs (
  room_id text NOT NULL REFERENCES pok_rooms(id), action_id text NOT NULL, user_id text NOT NULL REFERENCES pok_users(id),
  action text NOT NULL, at timestamptz NOT NULL, PRIMARY KEY(room_id,action_id)
);
