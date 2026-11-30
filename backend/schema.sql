-- 1. Users / Profiles
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  student_no TEXT UNIQUE,
  email TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL DEFAULT 'student', -- 'student' or 'admin'
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL
);

-- 2. Document Catalog
CREATE TABLE IF NOT EXISTS catalog (
  id TEXT PRIMARY KEY,
  "group" INT NOT NULL,
  name TEXT NOT NULL,
  enabled BOOLEAN DEFAULT TRUE,
  price NUMERIC,
  days INT,
  instructions TEXT DEFAULT '',
  reqs JSONB DEFAULT '[]'::jsonb
);

-- 3. Requests
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  uid UUID REFERENCES users(id),
  student_name TEXT NOT NULL,
  student_no TEXT NOT NULL,
  doc_id TEXT REFERENCES catalog(id),
  type TEXT NOT NULL,
  purpose TEXT NOT NULL,
  copies INT NOT NULL,
  price NUMERIC,
  days INT,
  reqs JSONB NOT NULL,
  files JSONB DEFAULT '{}'::jsonb,
  status TEXT NOT NULL,
  deny_reason TEXT,
  pickup JSONB,
  history JSONB NOT NULL
);

-- 4. Notifications
CREATE TABLE IF NOT EXISTS notifs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "to" TEXT NOT NULL,
  uid UUID,
  text TEXT NOT NULL,
  rid TEXT,
  at BIGINT NOT NULL,
  read BOOLEAN DEFAULT FALSE
);

-- 5. Pickup Settings (Single row config)
CREATE TABLE IF NOT EXISTS pickup_settings (
  id INT PRIMARY KEY DEFAULT 1,
  days JSONB DEFAULT '[1,2,3,4,5]'::jsonb,
  start TEXT DEFAULT '08:00',
  "end" TEXT DEFAULT '16:00',
  "limit" INT DEFAULT 40,
  closed JSONB DEFAULT '[]'::jsonb,
  extra JSONB DEFAULT '[]'::jsonb
);

INSERT INTO pickup_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

-- 6. Password Resets
CREATE TABLE IF NOT EXISTS password_resets (
  email TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);

-- 7. Enable Row Level Security (RLS) on all tables
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pickup_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;