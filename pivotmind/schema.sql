-- 《衡枢智作 PivotMind》建表 SQL（原创 © song）。worker.js 首次请求自动建表，此文件供核对。
-- 只新增 pivot_* 表，不动星聊/星视/NovaGate 现有数据。
CREATE TABLE IF NOT EXISTS pivot_users(id INTEGER PRIMARY KEY AUTOINCREMENT,phone TEXT UNIQUE NOT NULL,email TEXT DEFAULT '',name TEXT NOT NULL,pass_hash TEXT NOT NULL,salt TEXT NOT NULL,recovery_hash TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pivot_sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pivot_agents(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,name TEXT NOT NULL,category TEXT NOT NULL,descr TEXT DEFAULT '',system_prompt TEXT DEFAULT '',model TEXT DEFAULT '',base_url TEXT DEFAULT 'https://openrouter.ai/api/v1',tools TEXT DEFAULT 'knowledge,calculator,datetime',published INTEGER DEFAULT 0,runs INTEGER DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pivot_docs(id INTEGER PRIMARY KEY AUTOINCREMENT,agent_id INTEGER NOT NULL,user_id INTEGER NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pivot_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,agent_id INTEGER NOT NULL,user_id INTEGER NOT NULL,input TEXT NOT NULL,output TEXT NOT NULL,steps TEXT DEFAULT '[]',used_model TEXT DEFAULT '',created_at INTEGER NOT NULL);
