-- 星聊服务器版 D1 建表（原创）
-- 用法: wrangler d1 execute xingliao-db --remote --file=./schema.sql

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
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS friends (
  user_id INTEGER NOT NULL REFERENCES users(id),
  friend_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  sender_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL DEFAULT 'text',          -- text | image | video | voice
  content TEXT DEFAULT '',
  media_key TEXT,
  media_mime TEXT,
  media_size INTEGER DEFAULT 0,
  duration INTEGER DEFAULT 0,                  -- 语音/视频秒数
  bubble TEXT DEFAULT 'star',
  recalled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, id);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  content TEXT DEFAULT '',
  media_key TEXT,
  media_type TEXT,                             -- image | video | NULL
  media_mime TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_time ON posts(id DESC);

CREATE TABLE IF NOT EXISTS post_likes (
  post_id INTEGER NOT NULL REFERENCES posts(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS post_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON post_comments(post_id, id);

-- D1 分片媒体存储（免费方案，不用 R2）：图片/语音/视频切成 ≤900KB 分片存这里
-- 播放时按片拼接流式返回，支持 Range。D1 免费总量 5GB，长视频先压缩再发。
CREATE TABLE IF NOT EXISTS media_files (
  media_key TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  filename TEXT,
  mime TEXT,
  total_size INTEGER NOT NULL DEFAULT 0,
  part_size INTEGER NOT NULL,
  parts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'uploading',    -- uploading | done
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media_chunks (
  media_key TEXT NOT NULL REFERENCES media_files(media_key),
  part_number INTEGER NOT NULL,
  data BLOB NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY (media_key, part_number)
);
