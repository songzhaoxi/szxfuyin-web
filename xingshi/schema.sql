-- 《星视》福音短视频 v1.0 建表（原创 © song / 福音传递爱 · 星语）
-- Worker 首次请求会自动建表（ensureSchema），本文件供手动预建/核对。
-- users/sessions/media_* 与星聊同表同列：绑定星聊同一个 D1 即同账号体系，只新增 xingshi_* 表，不动星聊数据。

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  name TEXT NOT NULL,
  xingyu_no TEXT NOT NULL UNIQUE,
  avatar_key TEXT,
  bio TEXT DEFAULT '',
  bubble TEXT DEFAULT 'star',
  name_style TEXT DEFAULT 'rainbow',
  xp INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  phone TEXT,
  recovery_hash TEXT,
  recovery_salt TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone) WHERE phone IS NOT NULL AND phone<>'';
CREATE TABLE IF NOT EXISTS auth_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  channel TEXT NOT NULL,
  target TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS media_files (
  media_key TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  filename TEXT,
  mime TEXT,
  total_size INTEGER NOT NULL DEFAULT 0,
  part_size INTEGER NOT NULL,
  parts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'uploading',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS media_chunks (
  media_key TEXT NOT NULL,
  part_number INTEGER NOT NULL,
  data BLOB NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY (media_key, part_number)
);
CREATE TABLE IF NOT EXISTS xingshi_videos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  caption TEXT DEFAULT '',
  tags TEXT DEFAULT '',
  bible_ref TEXT DEFAULT '',
  effect TEXT DEFAULT '',
  media_key TEXT,
  media_type TEXT NOT NULL DEFAULT 'video',
  media_mime TEXT,
  external_url TEXT,
  views INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_xs_videos_time ON xingshi_videos(id DESC);
CREATE INDEX IF NOT EXISTS idx_xs_videos_user ON xingshi_videos(user_id, id DESC);
CREATE TABLE IF NOT EXISTS xingshi_likes (
  video_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (video_id, user_id)
);
CREATE TABLE IF NOT EXISTS xingshi_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_xs_comments ON xingshi_comments(video_id, id);
CREATE TABLE IF NOT EXISTS xingshi_follows (
  follower_id INTEGER NOT NULL,
  followee_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
);
CREATE TABLE IF NOT EXISTS xingshi_favorites (
  video_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (video_id, user_id)
);
