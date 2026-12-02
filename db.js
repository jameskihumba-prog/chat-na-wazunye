
const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL
    ? { rejectUnauthorized: false }
    : false
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      full_name VARCHAR(150) NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      phone VARCHAR(30),
      country VARCHAR(100),
      password_hash TEXT NOT NULL,
      role VARCHAR(20) NOT NULL CHECK (role IN ('tutor', 'learner')),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS tutor_profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      languages TEXT[] DEFAULT '{}',
      hourly_rate NUMERIC(10,2),
      profile_description TEXT
    );

    CREATE TABLE IF NOT EXISTS learner_profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      languages_wanted TEXT[] DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS lessons (
      id SERIAL PRIMARY KEY,
      tutor_id INTEGER NOT NULL REFERENCES users(id),
      learner_id INTEGER NOT NULL REFERENCES users(id),
      scheduled_at TIMESTAMPTZ,
      hourly_rate NUMERIC(10,2),
      status VARCHAR(30) DEFAULT 'requested',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      payer_id INTEGER REFERENCES users(id),
      tutor_id INTEGER REFERENCES users(id),
      lesson_id INTEGER REFERENCES lessons(id),
      amount NUMERIC(10,2) NOT NULL,
      currency VARCHAR(10) DEFAULT 'KES',
      status VARCHAR(30) DEFAULT 'pending',
      payment_reference TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      sid VARCHAR NOT NULL PRIMARY KEY,
      sess JSON NOT NULL,
      expire TIMESTAMP(6) NOT NULL
    );

    CREATE INDEX IF NOT EXISTS user_sessions_expire_idx
      ON user_sessions (expire);

    CREATE TABLE IF NOT EXISTS tutor_memberships (
      id SERIAL PRIMARY KEY,
      tutor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      package_name VARCHAR(20) NOT NULL
        CHECK (package_name IN ('Basic', 'Plus', 'Premium')),
      amount INTEGER NOT NULL,
      daily_limit INTEGER NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      starts_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

module.exports = { pool, initDb };
