
const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL
    ? { rejectUnauthorized: false }
    : false,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on("error", (error) => {
  console.error("Unexpected database pool error:", error);
});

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

      -- Account approval gate. Existing accounts are reviewed by an administrator;
      -- the platform owner's designated teacher account is always approved.
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (approval_status IN ('pending','approved','rejected'));
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS approval_reviewed_at TIMESTAMPTZ;
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS approval_reviewed_by TEXT;

      UPDATE users
      SET approval_status = 'approved',
          approval_reviewed_at = COALESCE(approval_reviewed_at, NOW()),
          approval_reviewed_by = COALESCE(approval_reviewed_by, 'system-special-account')
      WHERE LOWER(email) = 'jameskihumba@gmail.com';

      CREATE INDEX IF NOT EXISTS users_approval_status_idx
        ON users (role, approval_status);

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
            status IN ('pending', 'accepted', 'declined')
          ),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE tutor_lesson_requests
        ADD COLUMN IF NOT EXISTS availability_options TEXT[] NOT NULL DEFAULT '{}';

      ALTER TABLE tutor_lesson_requests
        ADD COLUMN IF NOT EXISTS budget_usd NUMERIC(12,2);

      CREATE INDEX IF NOT EXISTS tutor_lesson_requests_tutor_idx
        ON tutor_lesson_requests (tutor_id, status, created_at DESC);

      CREATE INDEX IF NOT EXISTS tutor_lesson_requests_learner_idx
        ON tutor_lesson_requests (learner_id, created_at DESC);

      -- Agreed-price lesson workflow. A learner's budget is only a proposal;
      -- a lesson is created only after the learner accepts the teacher's price.
      ALTER TABLE tutor_lesson_requests
        DROP CONSTRAINT IF EXISTS tutor_lesson_requests_status_check;
      ALTER TABLE tutor_lesson_requests
        ADD CONSTRAINT tutor_lesson_requests_status_check
        CHECK (status IN ('pending','price_proposed','accepted','declined','cancelled'));
      ALTER TABLE tutor_lesson_requests
        ADD COLUMN IF NOT EXISTS proposed_price_usd NUMERIC(12,2),
        ADD COLUMN IF NOT EXISTS proposed_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS agreed_price_usd NUMERIC(12,2),
        ADD COLUMN IF NOT EXISTS agreed_at TIMESTAMPTZ;

      ALTER TABLE lessons
        ADD COLUMN IF NOT EXISTS request_id INTEGER REFERENCES tutor_lesson_requests(id),
        ADD COLUMN IF NOT EXISTS agreed_price_usd NUMERIC(12,2),
        ADD COLUMN IF NOT EXISTS payment_verified_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS tutor_completed_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS learner_completed_at TIMESTAMPTZ;

      CREATE UNIQUE INDEX IF NOT EXISTS lessons_request_id_unique
        ON lessons (request_id) WHERE request_id IS NOT NULL;

      ALTER TABLE payments
        ADD COLUMN IF NOT EXISTS payment_method_id INTEGER,
        ADD COLUMN IF NOT EXISTS proof_image BYTEA,
        ADD COLUMN IF NOT EXISTS proof_mime_type VARCHAR(40),
        ADD COLUMN IF NOT EXISTS reviewed_by INTEGER REFERENCES users(id),
        ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS review_note TEXT;

      CREATE INDEX IF NOT EXISTS payments_lesson_idx
        ON payments (lesson_id, created_at DESC);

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

      -- Unlock the one-time $3 welcome reward only after BOTH conditions are met:
      -- the teacher's lesson is marked completed and its customer payment is verified.
      -- These triggers support either event happening first.
      CREATE OR REPLACE FUNCTION unlock_teacher_welcome_reward_for_lesson(p_tutor_id INTEGER)
      RETURNS VOID AS $$
      BEGIN
        UPDATE wallet_transactions w
        SET status = 'available',
            description = 'One-time $3 welcome reward. Unlocked after the first completed job receives verified customer payment.'
        WHERE w.tutor_id = p_tutor_id
          AND w.transaction_type = 'membership_reward'
          AND w.status = 'locked'
          AND EXISTS (
            SELECT 1
            FROM payments p
            JOIN lessons l ON l.id = p.lesson_id
            WHERE p.tutor_id = p_tutor_id
              AND p.lesson_id IS NOT NULL
              AND p.status = 'success'
              AND l.status = 'completed'
          );
      END;
      $$ LANGUAGE plpgsql;

      CREATE OR REPLACE FUNCTION check_paid_job_unlock_from_payment()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.tutor_id IS NOT NULL AND NEW.lesson_id IS NOT NULL AND NEW.status = 'success' THEN
          PERFORM unlock_teacher_welcome_reward_for_lesson(NEW.tutor_id);
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS payments_unlock_teacher_welcome_reward ON payments;
      CREATE TRIGGER payments_unlock_teacher_welcome_reward
        AFTER INSERT OR UPDATE OF status, lesson_id ON payments
        FOR EACH ROW
        EXECUTE FUNCTION check_paid_job_unlock_from_payment();

      CREATE OR REPLACE FUNCTION check_paid_job_unlock_from_lesson()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.status = 'completed' THEN
          PERFORM unlock_teacher_welcome_reward_for_lesson(NEW.tutor_id);
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS lessons_unlock_teacher_welcome_reward ON lessons;
      CREATE TRIGGER lessons_unlock_teacher_welcome_reward
        AFTER UPDATE OF status ON lessons
        FOR EACH ROW
        EXECUTE FUNCTION check_paid_job_unlock_from_lesson();

      -- Backfill only teachers who already have a completed lesson with a verified payment.
      UPDATE wallet_transactions w
      SET status = 'available',
          description = 'One-time $3 welcome reward. Unlocked after the first completed job receives verified customer payment.'
      WHERE w.transaction_type = 'membership_reward'
        AND w.status = 'locked'
        AND EXISTS (
          SELECT 1
          FROM payments p
          JOIN lessons l ON l.id = p.lesson_id
          WHERE p.tutor_id = w.tutor_id
            AND p.lesson_id IS NOT NULL
            AND p.status = 'success'
            AND l.status = 'completed'
        );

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
