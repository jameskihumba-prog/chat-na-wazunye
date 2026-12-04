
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

    CREATE TABLE IF NOT EXISTS demo_learner_requests (
      id SERIAL PRIMARY KEY,
      slug VARCHAR(100) UNIQUE NOT NULL,
      full_name VARCHAR(150) NOT NULL,
      country VARCHAR(100),
      subject VARCHAR(150) NOT NULL,
      budget NUMERIC(10,2),
      currency VARCHAR(10) DEFAULT 'USD',
      languages TEXT[] DEFAULT '{}',
      availability TEXT,
      preferred_schedule TEXT,
      description TEXT,
      photo_url TEXT,
      is_sample BOOLEAN NOT NULL DEFAULT TRUE
        CHECK (is_sample = TRUE),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS learner_requests (
      id SERIAL PRIMARY KEY,
      learner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subject VARCHAR(150) NOT NULL,
      country VARCHAR(100),
      budget NUMERIC(10,2),
      currency VARCHAR(10) DEFAULT 'USD',
      languages TEXT[] DEFAULT '{}',
      availability TEXT,
      preferred_schedule TEXT,
      description TEXT,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS demo_practice_offers (
      id SERIAL PRIMARY KEY,
      demo_request_id INTEGER NOT NULL
        REFERENCES demo_learner_requests(id) ON DELETE CASCADE,
      teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'practice'
        CHECK (status = 'practice'),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (demo_request_id, teacher_id)
    );

    CREATE TABLE IF NOT EXISTS learner_offers (
      id SERIAL PRIMARY KEY,
      learner_request_id INTEGER NOT NULL
        REFERENCES learner_requests(id) ON DELETE CASCADE,
      teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      proposed_rate NUMERIC(10,2),
      status VARCHAR(30) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (learner_request_id, teacher_id)
    );

    CREATE TABLE IF NOT EXISTS saved_learners (
      id SERIAL PRIMARY KEY,
      teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      request_type VARCHAR(20) NOT NULL
        CHECK (request_type IN ('real', 'sample')),
      real_request_id INTEGER REFERENCES learner_requests(id) ON DELETE CASCADE,
      sample_request_id INTEGER REFERENCES demo_learner_requests(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      CHECK (
        (request_type = 'real' AND real_request_id IS NOT NULL AND sample_request_id IS NULL)
        OR
        (request_type = 'sample' AND sample_request_id IS NOT NULL AND real_request_id IS NULL)
      )
    );

    CREATE UNIQUE INDEX IF NOT EXISTS saved_real_learner_unique
      ON saved_learners (teacher_id, real_request_id)
      WHERE real_request_id IS NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS saved_sample_learner_unique
      ON saved_learners (teacher_id, sample_request_id)
      WHERE sample_request_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(200) NOT NULL,
      message TEXT NOT NULL,
      notification_type VARCHAR(50) DEFAULT 'general',
      related_id INTEGER,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS learner_requests_active_idx
      ON learner_requests (active, subject);

    CREATE INDEX IF NOT EXISTS demo_learner_requests_active_idx
      ON demo_learner_requests (active, subject);

    CREATE INDEX IF NOT EXISTS notifications_user_idx
      ON notifications (user_id, is_read, created_at DESC);
  `);

  const sampleLearners = [
    {
      slug: "sarah-math",
      name: "Sarah Mitchell",
      country: "United States",
      subject: "Mathematics",
      budget: 25,
      schedule: "Weekdays, evenings",
      availability: "Available this week",
      photo: "https://randomuser.me/api/portraits/women/44.jpg"
    },
    {
      slug: "james-programming",
      name: "James Wilson",
      country: "United Kingdom",
      subject: "Programming",
      budget: 35,
      schedule: "Weekends",
      availability: "Available immediately",
      photo: "https://randomuser.me/api/portraits/men/32.jpg"
    },
    {
      slug: "emily-english",
      name: "Emily Parker",
      country: "Canada",
      subject: "English",
      budget: 20,
      schedule: "Monday to Friday",
      availability: "Available this week",
      photo: "https://randomuser.me/api/portraits/women/68.jpg"
    },
    {
      slug: "oliver-business",
      name: "Oliver Brown",
      country: "Australia",
      subject: "Business",
      budget: 30,
      schedule: "Afternoons",
      availability: "Available next week",
      photo: "https://randomuser.me/api/portraits/men/46.jpg"
    },
    {
      slug: "sophia-science",
      name: "Sophia Taylor",
      country: "United States",
      subject: "Science",
      budget: 28,
      schedule: "Evenings",
      availability: "Available immediately",
      photo: "https://randomuser.me/api/portraits/women/65.jpg"
    },
    {
      slug: "ethan-computers",
      name: "Ethan Davis",
      country: "Ireland",
      subject: "Computer Skills",
      budget: 22,
      schedule: "Weekends",
      availability: "Available this week",
      photo: "https://randomuser.me/api/portraits/men/75.jpg"
    },
    {
      slug: "charlotte-french",
      name: "Charlotte Moore",
      country: "France",
      subject: "French",
      budget: 24,
      schedule: "Mornings",
      availability: "Available immediately",
      photo: "https://randomuser.me/api/portraits/women/12.jpg"
    },
    {
      slug: "william-finance",
      name: "William Anderson",
      country: "United States",
      subject: "Finance",
      budget: 40,
      schedule: "Weekdays",
      availability: "Available next week",
      photo: "https://randomuser.me/api/portraits/men/52.jpg"
    },
    {
      slug: "amelia-marketing",
      name: "Amelia Thomas",
      country: "United Kingdom",
      subject: "Digital Marketing",
      budget: 32,
      schedule: "Afternoons",
      availability: "Available this week",
      photo: "https://randomuser.me/api/portraits/women/23.jpg"
    },
    {
      slug: "henry-physics",
      name: "Henry Jackson",
      country: "Canada",
      subject: "Physics",
      budget: 30,
      schedule: "Evenings",
      availability: "Available immediately",
      photo: "https://randomuser.me/api/portraits/men/15.jpg"
    },
    {
      slug: "grace-spanish",
      name: "Grace Martin",
      country: "Spain",
      subject: "Spanish",
      budget: 21,
      schedule: "Weekends",
      availability: "Available this week",
      photo: "https://randomuser.me/api/portraits/women/54.jpg"
    },
    {
      slug: "jack-chemistry",
      name: "Jack Thompson",
      country: "Australia",
      subject: "Chemistry",
      budget: 27,
      schedule: "Weekdays, evenings",
      availability: "Available next week",
      photo: "https://randomuser.me/api/portraits/men/22.jpg"
    }
  ];

  for (const learner of sampleLearners) {
    await pool.query(
      `INSERT INTO demo_learner_requests
       (slug, full_name, country, subject, budget, currency,
        availability, preferred_schedule, description, photo_url, is_sample)
       VALUES ($1,$2,$3,$4,$5,'USD',$6,$7,$8,$9,TRUE)
       ON CONFLICT (slug) DO NOTHING`,
      [
        learner.slug,
        learner.name,
        learner.country,
        learner.subject,
        learner.budget,
        learner.availability,
        learner.schedule,
        "Sample learner profile for teacher practice and marketplace demonstration.",
        learner.photo
      ]
    );
  }

  console.log("Teach & Earn database initialized.");
}

module.exports = { pool, initDb };
