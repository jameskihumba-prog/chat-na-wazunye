
const { Pool, Client } = require("pg");

const connectionOptions = {
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL
    ? { rejectUnauthorized: false }
    : false,
  connectionTimeoutMillis: 20000
};

// Hyperdrive already pools origin connections. Cloudflare Workers must not
// keep a node-postgres Pool (or its sockets) in global scope across requests:
// a client retained by a previous invocation can become stale and fail with
// "Connection terminated". Use a fresh Client for each query/transaction;
// Hyperdrive reuses the underlying origin connections.
function createWorkerClient() {
  const client = new Client(connectionOptions);
  client.on("error", (error) => {
    console.error("Unexpected Worker database client error:", error.message);
  });
  client.release = () => client.end();
  return client;
}

function createWorkerPoolAdapter() {
  return {
    query(...args) {
      const callback = typeof args[args.length - 1] === "function" ? args.pop() : null;
      const run = (async () => {
        const client = createWorkerClient();
        await client.connect();
        try {
          return await client.query(...args);
        } finally {
          await client.end().catch(() => {});
        }
      })();

      if (callback) {
        run.then((result) => callback(null, result), (error) => callback(error));
        return;
      }
      return run;
    },

    connect(callback) {
      const run = (async () => {
        const client = createWorkerClient();
        await client.connect();
        return client;
      })();

      if (typeof callback === "function") {
        run.then(
          (client) => callback(null, client, () => client.release()),
          (error) => callback(error)
        );
        return;
      }
      return run;
    },

    // Keep the small Pool-compatible surface used by the app and session store.
    on() {
      return this;
    },

    end() {
      return Promise.resolve();
    }
  };
}

const isCloudflareWorker = process.env.CLOUDFLARE_WORKER === "1";
const pool = isCloudflareWorker
  ? createWorkerPoolAdapter()
  : new Pool({
      ...connectionOptions,
      max: 10,
      idleTimeoutMillis: 30000
    });

if (!isCloudflareWorker) {
  pool.on("error", (error) => {
    console.error("Unexpected database pool error:", error);
  });
}

async function initDb() {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await client.query(`
      -- =================================================
      -- USERS
      -- =================================================

      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        full_name VARCHAR(150) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        phone VARCHAR(30),
        country VARCHAR(100),
        password_hash TEXT NOT NULL,
        role VARCHAR(20) NOT NULL
          CHECK (role IN ('tutor', 'learner')),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS users_role_idx
        ON users (role);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_photo TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS county VARCHAR(100);

      -- Manually assigned teacher codes, unique across teacher accounts.
      ALTER TABLE users ADD COLUMN IF NOT EXISTS teacher_code VARCHAR(40);
      CREATE UNIQUE INDEX IF NOT EXISTS users_teacher_code_unique_idx
        ON users (UPPER(teacher_code))
        WHERE teacher_code IS NOT NULL AND BTRIM(teacher_code) <> '';

      -- Account approval gate. Existing accounts are reviewed by an administrator;
      -- the platform owner's designated teacher account is always approved.
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'approved'
        CHECK (approval_status IN ('pending','approved','rejected'));
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS approval_reviewed_at TIMESTAMPTZ;
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS approval_reviewed_by TEXT;

      -- Approval is retired: activate every existing tutor and learner account.
      ALTER TABLE users ALTER COLUMN approval_status SET DEFAULT 'approved';
      UPDATE users SET approval_status = 'approved' WHERE approval_status <> 'approved';

      CREATE INDEX IF NOT EXISTS users_approval_status_idx
        ON users (role, approval_status);

      CREATE TABLE IF NOT EXISTS platform_settings (
        setting_key TEXT PRIMARY KEY,
        setting_value JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      INSERT INTO platform_settings (setting_key, setting_value)
      VALUES ('auto_approve_accounts', 'false'::jsonb)
      ON CONFLICT (setting_key) DO NOTHING;

      -- =================================================
      -- TEACHER PROFILES
      -- =================================================

      CREATE TABLE IF NOT EXISTS tutor_profiles (
        user_id INTEGER PRIMARY KEY
          REFERENCES users(id) ON DELETE CASCADE,
        languages TEXT[] DEFAULT '{}',
        hourly_rate NUMERIC(10,2),
        profile_description TEXT,
        teaching_experience TEXT,
        availability TEXT,
        availability_options TEXT[] NOT NULL DEFAULT '{}'
      );

      ALTER TABLE tutor_profiles
        ADD COLUMN IF NOT EXISTS teaching_experience TEXT;

      ALTER TABLE tutor_profiles
        ADD COLUMN IF NOT EXISTS availability TEXT;

      ALTER TABLE tutor_profiles
        ADD COLUMN IF NOT EXISTS availability_options TEXT[] NOT NULL DEFAULT '{}';

      -- =================================================
      -- LEARNER PROFILES
      -- =================================================

      CREATE TABLE IF NOT EXISTS learner_profiles (
        user_id INTEGER PRIMARY KEY
          REFERENCES users(id) ON DELETE CASCADE,
        languages_wanted TEXT[] DEFAULT '{}'
      );

      ALTER TABLE learner_profiles
        ADD COLUMN IF NOT EXISTS bio TEXT;

      ALTER TABLE learner_profiles
        ADD COLUMN IF NOT EXISTS intended_budget_usd NUMERIC(10,2);

      ALTER TABLE learner_profiles
        ADD COLUMN IF NOT EXISTS availability_options TEXT[] NOT NULL DEFAULT '{}';

      -- =================================================
      -- LESSONS
      -- =================================================

      CREATE TABLE IF NOT EXISTS lessons (
        id SERIAL PRIMARY KEY,
        tutor_id INTEGER NOT NULL REFERENCES users(id),
        learner_id INTEGER NOT NULL REFERENCES users(id),
        scheduled_at TIMESTAMPTZ,
        hourly_rate NUMERIC(10,2),
        status VARCHAR(30) DEFAULT 'requested',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS lessons_tutor_idx
        ON lessons (tutor_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS lessons_learner_idx
        ON lessons (learner_id, created_at DESC);

      -- =================================================
      -- GENERAL LESSON PAYMENTS
      -- =================================================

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

      CREATE INDEX IF NOT EXISTS payments_payer_idx
        ON payments (payer_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS payments_tutor_idx
        ON payments (tutor_id, created_at DESC);

      -- =================================================
      -- USER SESSIONS
      -- =================================================

      CREATE TABLE IF NOT EXISTS user_sessions (
        sid VARCHAR NOT NULL PRIMARY KEY,
        sess JSON NOT NULL,
        expire TIMESTAMP(6) NOT NULL
      );

      CREATE INDEX IF NOT EXISTS user_sessions_expire_idx
        ON user_sessions (expire);

      -- =================================================
      -- TEACHER MEMBERSHIPS
      -- =================================================

      CREATE TABLE IF NOT EXISTS tutor_memberships (
        id SERIAL PRIMARY KEY,
        tutor_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        package_name VARCHAR(20) NOT NULL
          CHECK (package_name IN ('Basic', 'Plus', 'Premium')),
        amount INTEGER NOT NULL,
        daily_limit INTEGER NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        starts_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS tutor_memberships_tutor_idx
        ON tutor_memberships (tutor_id, created_at DESC);

      -- =================================================
      -- DEMONSTRATION LEARNER REQUESTS
      -- =================================================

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

      -- =================================================
      -- REAL LEARNER REQUESTS
      -- =================================================

      CREATE TABLE IF NOT EXISTS learner_requests (
        id SERIAL PRIMARY KEY,
        learner_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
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

      CREATE INDEX IF NOT EXISTS learner_requests_active_idx
        ON learner_requests (active, subject);

      CREATE INDEX IF NOT EXISTS learner_requests_learner_idx
        ON learner_requests (learner_id, created_at DESC);

      -- =================================================
      -- PRACTICE OFFERS
      -- =================================================

      CREATE TABLE IF NOT EXISTS demo_practice_offers (
        id SERIAL PRIMARY KEY,
        demo_request_id INTEGER NOT NULL
          REFERENCES demo_learner_requests(id) ON DELETE CASCADE,
        teacher_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        message TEXT,
        status VARCHAR(20) NOT NULL DEFAULT 'practice'
          CHECK (status = 'practice'),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (demo_request_id, teacher_id)
      );

      -- =================================================
      -- REAL LEARNER OFFERS
      -- =================================================

      CREATE TABLE IF NOT EXISTS learner_offers (
        id SERIAL PRIMARY KEY,
        learner_request_id INTEGER NOT NULL
          REFERENCES learner_requests(id) ON DELETE CASCADE,
        teacher_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        message TEXT NOT NULL,
        proposed_rate NUMERIC(10,2),
        status VARCHAR(30) NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (learner_request_id, teacher_id)
      );

      CREATE INDEX IF NOT EXISTS learner_offers_teacher_idx
        ON learner_offers (teacher_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS tutor_marketplace_invitations (
        id SERIAL PRIMARY KEY,
        learner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tutor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        message TEXT NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (learner_id, tutor_id)
      );

      CREATE INDEX IF NOT EXISTS tutor_marketplace_invitations_learner_idx
        ON tutor_marketplace_invitations (learner_id, created_at DESC);

      -- =================================================
      -- SAVED LEARNERS
      -- =================================================

      CREATE TABLE IF NOT EXISTS saved_learners (
        id SERIAL PRIMARY KEY,
        teacher_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        request_type VARCHAR(20) NOT NULL
          CHECK (request_type IN ('real', 'sample')),
        real_request_id INTEGER
          REFERENCES learner_requests(id) ON DELETE CASCADE,
        sample_request_id INTEGER
          REFERENCES demo_learner_requests(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        CHECK (
          (
            request_type = 'real'
            AND real_request_id IS NOT NULL
            AND sample_request_id IS NULL
          )
          OR
          (
            request_type = 'sample'
            AND sample_request_id IS NOT NULL
            AND real_request_id IS NULL
          )
        )
      );

      CREATE UNIQUE INDEX IF NOT EXISTS saved_real_learner_unique
        ON saved_learners (teacher_id, real_request_id)
        WHERE real_request_id IS NOT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS saved_sample_learner_unique
        ON saved_learners (teacher_id, sample_request_id)
        WHERE sample_request_id IS NOT NULL;

      -- =================================================
      -- NOTIFICATIONS
      -- =================================================

      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        title VARCHAR(200) NOT NULL,
        message TEXT NOT NULL,
        notification_type VARCHAR(50) DEFAULT 'general',
        related_id INTEGER,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS notifications_user_idx
        ON notifications (user_id, is_read, created_at DESC);

      -- =================================================
      -- DIRECT LEARNER-TO-TEACHER LESSON REQUESTS
      -- =================================================

      -- =================================================
      -- PREMIUM TEACHER LESSON PLANS
      -- Each saved course contains exactly five 60-minute lessons.
      -- =================================================

      CREATE TABLE IF NOT EXISTS tutor_lesson_plans (
        id SERIAL PRIMARY KEY,
        tutor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title VARCHAR(120) NOT NULL,
        language VARCHAR(80) NOT NULL,
        level VARCHAR(20) NOT NULL CHECK (level IN ('Beginner','Intermediate','Advanced')),
        template_key VARCHAR(30) NOT NULL CHECK (template_key IN ('foundations','conversation','fluency')),
        lessons JSONB NOT NULL CHECK (
          jsonb_typeof(lessons) = 'array'
          AND jsonb_array_length(lessons) = 5
        ),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS tutor_lesson_plans_owner_idx
        ON tutor_lesson_plans (tutor_id, updated_at DESC);

      -- Teacher-owned chat starters for private classroom conversations.
      CREATE TABLE IF NOT EXISTS tutor_chat_templates (
        id SERIAL PRIMARY KEY,
        tutor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title VARCHAR(120) NOT NULL,
        subject VARCHAR(20) NOT NULL CHECK (subject IN ('English','Kiswahili')),
        level VARCHAR(20) NOT NULL CHECK (level IN ('Beginner','Intermediate','Advanced')),
        message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 3000),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS tutor_chat_templates_owner_idx
        ON tutor_chat_templates (tutor_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS tutor_lesson_requests (
        id SERIAL PRIMARY KEY,
        learner_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        tutor_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        language VARCHAR(100) NOT NULL,
        learning_goals TEXT,
        preferred_schedule TEXT,
        availability_options TEXT[] NOT NULL DEFAULT '{}',
        budget_usd NUMERIC(12,2),
        message TEXT,
        status VARCHAR(20) NOT NULL DEFAULT 'pending'
          CHECK (
            status IN ('pending', 'offered', 'accepted', 'declined')
          ),
        payment_method VARCHAR(30),
        payment_terms VARCHAR(80),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE tutor_lesson_requests
        ADD COLUMN IF NOT EXISTS availability_options TEXT[] NOT NULL DEFAULT '{}';

      ALTER TABLE tutor_lesson_requests
        ADD COLUMN IF NOT EXISTS budget_usd NUMERIC(12,2);

      ALTER TABLE tutor_lesson_requests ADD COLUMN IF NOT EXISTS payment_method VARCHAR(30);
      ALTER TABLE tutor_lesson_requests ADD COLUMN IF NOT EXISTS payment_terms VARCHAR(80);
      ALTER TABLE tutor_lesson_requests ADD COLUMN IF NOT EXISTS class_started_at TIMESTAMPTZ;
      ALTER TABLE tutor_lesson_requests ADD COLUMN IF NOT EXISTS teacher_completed_at TIMESTAMPTZ;
      ALTER TABLE tutor_lesson_requests ADD COLUMN IF NOT EXISTS learner_completed_at TIMESTAMPTZ;
      ALTER TABLE tutor_lesson_requests ADD COLUMN IF NOT EXISTS learner_payment_confirmed_at TIMESTAMPTZ;
      ALTER TABLE tutor_lesson_requests ADD COLUMN IF NOT EXISTS class_completed_at TIMESTAMPTZ;
      ALTER TABLE tutor_lesson_requests ADD COLUMN IF NOT EXISTS class_paused_at TIMESTAMPTZ;
      ALTER TABLE tutor_lesson_requests ADD COLUMN IF NOT EXISTS class_paused_total_ms BIGINT NOT NULL DEFAULT 0;
      ALTER TABLE tutor_lesson_requests DROP CONSTRAINT IF EXISTS tutor_lesson_requests_status_check;
      ALTER TABLE tutor_lesson_requests ADD CONSTRAINT tutor_lesson_requests_status_check
        CHECK (status IN ('pending', 'offered', 'accepted', 'declined'));

      CREATE INDEX IF NOT EXISTS tutor_lesson_requests_tutor_idx
        ON tutor_lesson_requests (tutor_id, status, created_at DESC);

      CREATE INDEX IF NOT EXISTS tutor_lesson_requests_learner_idx
        ON tutor_lesson_requests (learner_id, created_at DESC);

      -- Link tutor-initiated marketplace requests to the classroom created
      -- only after the learner accepts. Existing marketplace rows are preserved.
      ALTER TABLE tutor_marketplace_invitations
        ADD COLUMN IF NOT EXISTS lesson_request_id INTEGER
        REFERENCES tutor_lesson_requests(id) ON DELETE SET NULL;
      ALTER TABLE learner_offers
        ADD COLUMN IF NOT EXISTS lesson_request_id INTEGER
        REFERENCES tutor_lesson_requests(id) ON DELETE SET NULL;

      -- =================================================
      -- PRIVATE CLASSROOM CHAT
      -- One conversation per accepted teacher-learner request.
      -- Access is enforced by the API against the request participants.
      -- =================================================

      CREATE TABLE IF NOT EXISTS lesson_chat_messages (
        id BIGSERIAL PRIMARY KEY,
        lesson_request_id INTEGER NOT NULL
          REFERENCES tutor_lesson_requests(id) ON DELETE CASCADE,
        sender_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        message TEXT NOT NULL
          CHECK (char_length(message) BETWEEN 1 AND 3000),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      ALTER TABLE lesson_chat_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;

      CREATE INDEX IF NOT EXISTS lesson_chat_messages_request_idx
        ON lesson_chat_messages (lesson_request_id, created_at ASC, id ASC);

      -- =================================================
      -- PRE-CLASS PREPARATION AND RECURRING LESSON BOOKINGS
      -- =================================================
      CREATE TABLE IF NOT EXISTS lesson_preparation (
        lesson_request_id INTEGER PRIMARY KEY
          REFERENCES tutor_lesson_requests(id) ON DELETE CASCADE,
        outline_required BOOLEAN NOT NULL DEFAULT FALSE,
        schedule_required BOOLEAN NOT NULL DEFAULT FALSE,
        learner_reason TEXT,
        teacher_outline_available BOOLEAN,
        teacher_schedule_available BOOLEAN,
        course_outline TEXT,
        lesson_schedule TEXT,
        proposed_start_at TIMESTAMPTZ,
        confirmed_start_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS lesson_class_sessions (
        id BIGSERIAL PRIMARY KEY,
        lesson_request_id INTEGER NOT NULL
          REFERENCES tutor_lesson_requests(id) ON DELETE CASCADE,
        session_number INTEGER NOT NULL CHECK (session_number > 0),
        proposed_start_at TIMESTAMPTZ,
        confirmed_start_at TIMESTAMPTZ,
        started_at TIMESTAMPTZ,
        status VARCHAR(20) NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending','scheduled','started','completed')),
        learner_completed_at TIMESTAMPTZ,
        teacher_completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (lesson_request_id, session_number)
      );
      ALTER TABLE lesson_class_sessions ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
      ALTER TABLE lesson_class_sessions ADD COLUMN IF NOT EXISTS teacher_proposed BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE lesson_class_sessions DROP CONSTRAINT IF EXISTS lesson_class_sessions_status_check;
      ALTER TABLE lesson_class_sessions ADD CONSTRAINT lesson_class_sessions_status_check
        CHECK (status IN ('pending','scheduled','started','completed','declined'));
      CREATE INDEX IF NOT EXISTS lesson_class_sessions_request_idx
        ON lesson_class_sessions (lesson_request_id, session_number DESC);


      -- =================================================
      -- TEACHER WALLET
      -- =================================================

      CREATE TABLE IF NOT EXISTS wallet_transactions (
        id SERIAL PRIMARY KEY,
        tutor_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        transaction_type VARCHAR(40) NOT NULL,
        amount NUMERIC(12,2) NOT NULL,
        currency VARCHAR(10) NOT NULL DEFAULT 'USD',
        status VARCHAR(20) NOT NULL DEFAULT 'locked'
          CHECK (
            status IN (
              'locked',
              'available',
              'reserved',
              'completed',
              'reversed'
            )
          ),
        reference VARCHAR(150) UNIQUE NOT NULL,
        description TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS wallet_transactions_tutor_idx
        ON wallet_transactions (tutor_id, created_at DESC);

      CREATE UNIQUE INDEX IF NOT EXISTS one_membership_reward_per_teacher
        ON wallet_transactions (tutor_id)
        WHERE transaction_type = 'membership_reward';

      -- =================================================
      -- PACKAGE PAYMENT RECORDS
      -- =================================================

      CREATE TABLE IF NOT EXISTS membership_payments (
        id SERIAL PRIMARY KEY,
        tutor_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        package_name VARCHAR(20) NOT NULL
          CHECK (package_name IN ('Basic', 'Plus', 'Premium')),
        amount_kes INTEGER NOT NULL,
        phone VARCHAR(20) NOT NULL,
        merchant_request_id TEXT,
        checkout_request_id TEXT UNIQUE,
        mpesa_receipt_number VARCHAR(100),
        status VARCHAR(20) NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'success', 'failed')),
        membership_id INTEGER
          REFERENCES tutor_memberships(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        verified_at TIMESTAMPTZ
      );

      CREATE INDEX IF NOT EXISTS membership_payments_tutor_idx
        ON membership_payments (tutor_id, created_at DESC);

      -- =================================================
      -- SAFARICOM DARAJA CALLBACK STORAGE
      -- These ALTER statements MUST come after the table.
      -- =================================================

      ALTER TABLE membership_payments
        ADD COLUMN IF NOT EXISTS callback_payload JSONB;

      ALTER TABLE membership_payments
        ADD COLUMN IF NOT EXISTS callback_attempts INTEGER NOT NULL DEFAULT 0;

      ALTER TABLE membership_payments
        ADD COLUMN IF NOT EXISTS callback_last_error TEXT;

      ALTER TABLE membership_payments
        ADD COLUMN IF NOT EXISTS callback_processed_at TIMESTAMPTZ;

      ALTER TABLE membership_payments
        ADD COLUMN IF NOT EXISTS callback_next_retry_at TIMESTAMPTZ;

      CREATE INDEX IF NOT EXISTS membership_payments_callback_retry_idx
        ON membership_payments (callback_next_retry_at, created_at)
        WHERE status = 'pending'
          AND callback_payload IS NOT NULL
          AND callback_processed_at IS NULL;

      -- =================================================
      -- WITHDRAWAL REQUESTS
      -- =================================================

      CREATE TABLE IF NOT EXISTS withdrawal_requests (
        id SERIAL PRIMARY KEY,
        tutor_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        amount NUMERIC(12,2) NOT NULL
          CHECK (amount > 0),
        currency VARCHAR(10) NOT NULL DEFAULT 'USD',
        method VARCHAR(40) NOT NULL,
        account_details JSONB NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending'
          CHECK (
            status IN (
              'pending',
              'approved',
              'paid',
              'rejected',
              'cancelled'
            )
          ),
        reference VARCHAR(150) UNIQUE NOT NULL,
        admin_note TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE withdrawal_requests
        ADD COLUMN IF NOT EXISTS balance_at_attempt NUMERIC(12,2),
        ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS reviewed_by TEXT;

      ALTER TABLE withdrawal_requests
        DROP CONSTRAINT IF EXISTS withdrawal_requests_status_check;
      ALTER TABLE withdrawal_requests
        ADD CONSTRAINT withdrawal_requests_status_check
        CHECK (status IN ('pending','approved','paid','complete','rejected','cancelled','insufficient_funds'));

      CREATE INDEX IF NOT EXISTS withdrawal_requests_tutor_idx
        ON withdrawal_requests (tutor_id, created_at DESC);

      -- =================================================
      -- TEACHER SAVED PAYMENT METHODS
      -- Private payout details belong only to the teacher.
      -- No payment method is marked as a default.
      -- =================================================

      CREATE TABLE IF NOT EXISTS tutor_payment_methods (
        id SERIAL PRIMARY KEY,
        tutor_id INTEGER NOT NULL
          REFERENCES users(id) ON DELETE CASCADE,
        method VARCHAR(40) NOT NULL
          CHECK (
            method IN (
              'paypal',
              'wise',
              'payoneer',
              'skrill',
              'international_bank',
              'international_mobile_money',
              'mpesa',
              'bitcoin',
              'usdt_trc20',
              'usdt_erc20',
              'usdc'
            )
          ),
        details JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS tutor_payment_methods_tutor_idx
        ON tutor_payment_methods (tutor_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS admin_password_recovery (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        used_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS website_page_views (
        id BIGSERIAL PRIMARY KEY,
        path TEXT NOT NULL,
        viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS admin_activity_events (
        id BIGSERIAL PRIMARY KEY,
        actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        actor_name TEXT NOT NULL DEFAULT 'Guest visitor',
        actor_email TEXT,
        actor_role TEXT NOT NULL DEFAULT 'guest',
        method VARCHAR(10) NOT NULL,
        route VARCHAR(240) NOT NULL,
        status_code INTEGER NOT NULL,
        event_group VARCHAR(60) NOT NULL DEFAULT 'Website activity',
        location TEXT NOT NULL DEFAULT 'Location unavailable',
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE admin_activity_events ADD COLUMN IF NOT EXISTS location TEXT NOT NULL DEFAULT 'Location unavailable';
      CREATE INDEX IF NOT EXISTS admin_activity_created_idx ON admin_activity_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS admin_activity_unread_idx ON admin_activity_events(is_read, created_at DESC);

    `);

    /*
      TEACH & EARN LANGUAGE PRACTICE PROFILES

      32 fictional practice profiles.
      Genuine learner requests remain separate.
    */

    const languageLearners = [
      {
        slug: "europe-switzerland-swahili",
        name: "Olivia Bennett",
        country: "Switzerland",
        language: "Swahili",
        budget: 25,
        schedule: "Weekdays, evenings",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/women/44.jpg"
      },
      {
        slug: "europe-germany-swahili-practice-2",
        name: "Clara Hoffmann",
        country: "Germany",
        language: "Swahili",
        budget: 27,
        schedule: "Weekdays, evenings",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/83.jpg"
      },
      {
        slug: "europe-france-swahili-practice-3",
        name: "Louis Moreau",
        country: "France",
        language: "Swahili",
        budget: 30,
        schedule: "Weekends",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/men/81.jpg"
      },
      {
        slug: "europe-sweden-luganda",
        name: "Elias Andersson",
        country: "Sweden",
        language: "Luganda",
        budget: 24,
        schedule: "Weekends",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/men/75.jpg"
      },
      {
        slug: "europe-spain-luganda-practice-2",
        name: "Elena Martin",
        country: "Spain",
        language: "Luganda",
        budget: 24,
        schedule: "Afternoons",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/76.jpg"
      },
      {
        slug: "europe-uk-luganda-practice-3",
        name: "Oliver Clarke",
        country: "United Kingdom",
        language: "Luganda",
        budget: 29,
        schedule: "Weekdays",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/men/85.jpg"
      },
      {
        slug: "europe-belgium-yoruba",
        name: "Mila Peeters",
        country: "Belgium",
        language: "Yoruba",
        budget: 27,
        schedule: "Afternoons",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/23.jpg"
      },
      {
        slug: "europe-netherlands-yoruba-practice-2",
        name: "Lotte Visser",
        country: "Netherlands",
        language: "Yoruba",
        budget: 26,
        schedule: "Evenings",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/79.jpg"
      },
      {
        slug: "europe-italy-yoruba-practice-3",
        name: "Matteo Greco",
        country: "Italy",
        language: "Yoruba",
        budget: 28,
        schedule: "Weekends",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/men/86.jpg"
      },
      {
        slug: "europe-netherlands-zulu",
        name: "Sophie de Vries",
        country: "Netherlands",
        language: "Zulu",
        budget: 30,
        schedule: "Afternoons",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/women/65.jpg"
      },
      {
        slug: "europe-belgium-zulu-practice-2",
        name: "Amelie Dubois",
        country: "Belgium",
        language: "Zulu",
        budget: 25,
        schedule: "Mornings",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/88.jpg"
      },
      {
        slug: "europe-denmark-zulu-practice-3",
        name: "Mikkel Jensen",
        country: "Denmark",
        language: "Zulu",
        budget: 31,
        schedule: "Evenings",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/men/82.jpg"
      },
      {
        slug: "europe-italy-kalenjin",
        name: "Luca Romano",
        country: "Italy",
        language: "Kalenjin",
        budget: 28,
        schedule: "Evenings",
        availability: "Available next week",
        photo: "https://randomuser.me/api/portraits/men/46.jpg"
      },
      {
        slug: "europe-portugal-kalenjin-practice-2",
        name: "Beatriz Ferreira",
        country: "Portugal",
        language: "Kalenjin",
        budget: 23,
        schedule: "Weekends",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/90.jpg"
      },
      {
        slug: "europe-sweden-kalenjin-practice-3",
        name: "Viktor Berg",
        country: "Sweden",
        language: "Kalenjin",
        budget: 30,
        schedule: "Weekdays, evenings",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/men/87.jpg"
      },
      {
        slug: "europe-portugal-sheng",
        name: "Tiago Costa",
        country: "Portugal",
        language: "Sheng",
        budget: 20,
        schedule: "Weekdays",
        availability: "Available next week",
        photo: "https://randomuser.me/api/portraits/men/52.jpg"
      },
      {
        slug: "europe-ireland-sheng-practice-2",
        name: "Sophie Murphy",
        country: "Ireland",
        language: "Sheng",
        budget: 25,
        schedule: "Weekday evenings",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/84.jpg"
      },
      {
        slug: "europe-austria-sheng-practice-3",
        name: "Felix Weber",
        country: "Austria",
        language: "Sheng",
        budget: 28,
        schedule: "Weekends",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/men/89.jpg"
      },
      {
        slug: "europe-spain-kikuyu",
        name: "Emma Wilson",
        country: "Spain",
        language: "Kikuyu",
        budget: 22,
        schedule: "Weekends",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/women/68.jpg"
      },
      {
        slug: "europe-ireland-igbo",
        name: "Aoife Murphy",
        country: "Ireland",
        language: "Igbo",
        budget: 26,
        schedule: "Weekdays, evenings",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/women/12.jpg"
      },
      {
        slug: "europe-germany-chinese",
        name: "Noah Fischer",
        country: "Germany",
        language: "Mandarin Chinese",
        budget: 32,
        schedule: "Weekdays",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/men/32.jpg"
      },
      {
        slug: "europe-austria-japanese",
        name: "Leon Meier",
        country: "Austria",
        language: "Japanese",
        budget: 35,
        schedule: "Weekdays",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/men/15.jpg"
      },
      {
        slug: "europe-poland-korean",
        name: "Anna Gruber",
        country: "Poland",
        language: "Korean",
        budget: 29,
        schedule: "Evenings",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/54.jpg"
      },
      {
        slug: "europe-norway-hindi",
        name: "Jakub Nowak",
        country: "Norway",
        language: "Hindi",
        budget: 21,
        schedule: "Weekends",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/men/22.jpg"
      },
      {
        slug: "europe-denmark-amharic",
        name: "Ingrid Hansen",
        country: "Denmark",
        language: "Amharic",
        budget: 31,
        schedule: "Mornings",
        availability: "Available next week",
        photo: "https://randomuser.me/api/portraits/women/11.jpg"
      },
      {
        slug: "europe-finland-somali",
        name: "Freja Nielsen",
        country: "Finland",
        language: "Somali",
        budget: 23,
        schedule: "Weekdays",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/25.jpg"
      },
      {
        slug: "europe-greece-hausa",
        name: "Aino Korhonen",
        country: "Greece",
        language: "Hausa",
        budget: 25,
        schedule: "Evenings",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/women/34.jpg"
      },
      {
        slug: "europe-czechia-wolof",
        name: "Eleni Papadopoulos",
        country: "Czech Republic",
        language: "Wolof",
        budget: 19,
        schedule: "Weekends",
        availability: "Available next week",
        photo: "https://randomuser.me/api/portraits/women/48.jpg"
      },
      {
        slug: "europe-romania-cantonese",
        name: "Tereza Novak",
        country: "Romania",
        language: "Cantonese",
        budget: 33,
        schedule: "Weekdays",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/49.jpg"
      },
      {
        slug: "europe-hungary-tamil",
        name: "Andrei Popescu",
        country: "Hungary",
        language: "Tamil",
        budget: 22,
        schedule: "Afternoons",
        availability: "Available this week",
        photo: "https://randomuser.me/api/portraits/men/56.jpg"
      },
      {
        slug: "europe-france-french",
        name: "Eszter Nagy",
        country: "France",
        language: "French",
        budget: 24,
        schedule: "Weekdays",
        availability: "Available immediately",
        photo: "https://randomuser.me/api/portraits/women/37.jpg"
      },
      {
        slug: "europe-uk-vietnamese",
        name: "Maya Laurent",
        country: "United Kingdom",
        language: "Vietnamese",
        budget: 30,
        schedule: "Evenings",
        availability: "Available next week",
        photo: "https://randomuser.me/api/portraits/women/67.jpg"
      }
    ];

    // Seed the 32 practice learners.
    // Existing real learner requests are not affected.

    for (const learner of languageLearners) {
      await client.query(
        `INSERT INTO demo_learner_requests
         (
           slug,
           full_name,
           country,
           subject,
           budget,
           currency,
           availability,
           preferred_schedule,
           description,
           photo_url,
           is_sample,
           active
         )
         VALUES (
           $1, $2, $3, $4, $5, 'USD', $6, $7, $8, $9, TRUE, TRUE
         )
         ON CONFLICT (slug) DO UPDATE SET
           full_name = EXCLUDED.full_name,
           country = EXCLUDED.country,
           subject = EXCLUDED.subject,
           budget = EXCLUDED.budget,
           currency = EXCLUDED.currency,
           availability = EXCLUDED.availability,
           preferred_schedule = EXCLUDED.preferred_schedule,
           description = EXCLUDED.description,
           photo_url = EXCLUDED.photo_url,
           is_sample = TRUE,
           active = TRUE`,
        [
          learner.slug,
          learner.name,
          learner.country,
          learner.language,
          learner.budget,
          learner.availability,
          learner.schedule,
          "Fictional language-learning practice profile for marketplace demonstration. This is not a genuine learner request.",
          learner.photo
        ]
      );
    }

    // Hide old practice profiles that are not in the current list.
    // This affects only the demonstration profiles table.

    const activeSlugs = languageLearners.map(
      learner => learner.slug
    );

    await client.query(
      `UPDATE demo_learner_requests
       SET active = FALSE
       WHERE NOT (slug = ANY($1::text[]))`,
      [activeSlugs]
    );


    // =================================================
    // OWNER-MANAGED WEBSITE ADVERTISEMENTS
    // =================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS website_ads (
        id BIGSERIAL PRIMARY KEY,
        title VARCHAR(90) NOT NULL,
        message VARCHAR(240) NOT NULL,
        link_url TEXT,
        media_url TEXT,
        icon VARCHAR(12) NOT NULL DEFAULT '✨',
        placements TEXT[] NOT NULL DEFAULT ARRAY['homepage']::TEXT[],
        speed VARCHAR(12) NOT NULL DEFAULT 'normal' CHECK (speed IN ('slow','normal','fast')),
        background VARCHAR(7) NOT NULL DEFAULT '#142b68',
        accent VARCHAR(7) NOT NULL DEFAULT '#ffd447',
        text_color VARCHAR(7) NOT NULL DEFAULT '#ffffff',
        is_active BOOLEAN NOT NULL DEFAULT FALSE,
        last_displayed_at TIMESTAMPTZ,
        last_displayed_placement TEXT,
        starts_at TIMESTAMPTZ,
        ends_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE website_ads ADD COLUMN IF NOT EXISTS last_displayed_at TIMESTAMPTZ;
      ALTER TABLE website_ads ADD COLUMN IF NOT EXISTS last_displayed_placement TEXT;
      ALTER TABLE website_ads ADD COLUMN IF NOT EXISTS run_duration_hours INTEGER NOT NULL DEFAULT 24;
      UPDATE website_ads SET run_duration_hours=24 WHERE run_duration_hours IS NULL OR run_duration_hours NOT IN (24,72,168);
      CREATE INDEX IF NOT EXISTS website_ads_active_idx
        ON website_ads (is_active, starts_at, ends_at);
    `);

    await client.query("COMMIT");

    console.log(
      "Teach & Earn database initialized successfully."
    );

    console.log(
      "32 practice profiles, lesson requests, wallet, rewards, memberships, M-Pesa callback tracking and withdrawals are ready."
    );
  } catch (error) {
    await client.query("ROLLBACK");

    console.error("Database initialization failed:", error);

    throw error;
  } finally {
    client.release();
  }
}

module.exports = { pool, initDb };
