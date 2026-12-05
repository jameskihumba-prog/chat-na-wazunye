
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const connectPgSimple = require("connect-pg-simple");
const { pool, initDb } = require("./db");

const PgSession = connectPgSimple(session);
const app = express();
const port = process.env.PORT || 3000;

const SESSION_LIFETIME = 7 * 24 * 60 * 60 * 1000;

const PACKAGES = {
  Basic: { amount: 100, dailyLimit: 3 },
  Plus: { amount: 300, dailyLimit: 7 },
  Premium: { amount: 600, dailyLimit: 15 }
};

const REWARD_USD = 3;

// =====================================================
// BASIC CONFIGURATION
// =====================================================

if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET is missing from environment variables.");
}

app.set("trust proxy", 1);
app.use(express.json({ limit: "20kb" }));

app.use(session({
  name: "teachEarn.sid",
  store: new PgSession({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true,
    ttl: 7 * 24 * 60 * 60,
    pruneSessionInterval: 15 * 60
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_LIFETIME
  }
}));

app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// =====================================================
// GENERAL HELPERS
// =====================================================

function cleanText(value, maxLength = 500) {
  return String(value || "").trim().slice(0, maxLength);
}

function validId(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function makeReference(prefix) {
  return prefix + "-" + crypto.randomUUID();
}

function cleanLanguages(value) {
  if (Array.isArray(value)) {
    return value
      .map(item => cleanText(item, 50))
      .filter(Boolean)
      .slice(0, 20);
  }

  if (typeof value === "string") {
    return value
      .split(",")
      .map(item => cleanText(item, 50))
      .filter(Boolean)
      .slice(0, 20);
  }

  return [];
}

function requireLogin(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: "Please log in first.",
      redirectTo: "/login.html"
    });
  }

  next();
}

function requireTutor(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: "Please log in first."
    });
  }

  if (req.session.user.role !== "tutor") {
    return res.status(403).json({
      error: "Only teachers can perform this action."
    });
  }

  next();
}

function requireLearner(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: "Please log in first."
    });
  }

  if (req.session.user.role !== "learner") {
    return res.status(403).json({
      error: "Only learners can perform this action."
    });
  }

  next();
}

// =====================================================
// ACTIVE MEMBERSHIP CHECK
// =====================================================

async function requireActiveTutor(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: "Please log in first."
    });
  }

  if (req.session.user.role !== "tutor") {
    return res.status(403).json({
      error: "Only teachers can perform this action."
    });
  }

  try {
    const result = await pool.query(
      `SELECT id, package_name, expires_at, daily_limit
       FROM tutor_memberships
       WHERE tutor_id = $1
         AND status = 'active'
         AND expires_at > NOW()
       ORDER BY expires_at DESC
       LIMIT 1`,
      [req.session.user.id]
    );

    if (!result.rows.length) {
      return res.status(402).json({
        error: "Please purchase a package to unlock this feature.",
        membershipActive: false,
        redirectTo: "/packages.html"
      });
    }

    req.membership = result.rows[0];
    next();

  } catch (error) {
    console.error("Membership check error:", error.message);

    res.status(500).json({
      error: "Unable to verify your membership."
    });
  }
}

// =====================================================
// WALLET HELPERS
// =====================================================

async function getWallet(tutorId) {
  const result = await pool.query(
    `SELECT
       COALESCE(SUM(
         CASE WHEN status = 'available'
         THEN amount ELSE 0 END
       ), 0) AS available_balance,

       COALESCE(SUM(
         CASE WHEN status = 'locked'
         THEN amount ELSE 0 END
       ), 0) AS locked_balance,

       COALESCE(SUM(
         CASE WHEN status = 'reserved'
         THEN amount ELSE 0 END
       ), 0) AS reserved_balance

     FROM wallet_transactions
     WHERE tutor_id = $1`,
    [tutorId]
  );

  return result.rows[0];
}

async function getMembership(tutorId) {
  const result = await pool.query(
    `SELECT id, package_name, amount, daily_limit,
            starts_at, expires_at
     FROM tutor_memberships
     WHERE tutor_id = $1
       AND status = 'active'
       AND expires_at > NOW()
     ORDER BY expires_at DESC
     LIMIT 1`,
    [tutorId]
  );

  return result.rows[0] || null;
}

async function getReward(tutorId) {
  const result = await pool.query(
    `SELECT id, amount, currency, status,
            description, created_at
     FROM wallet_transactions
     WHERE tutor_id = $1
       AND transaction_type = 'membership_reward'
     LIMIT 1`,
    [tutorId]
  );

  return result.rows[0] || null;
}

// =====================================================
// REGISTRATION
// =====================================================

app.post("/api/register", async (req, res) => {
  const {
    fullName,
    email,
    phone,
    country,
    password,
    role,
    languages,
    hourlyRate,
    profileDescription,
    teachingExperience,
    availability
  } = req.body || {};

  const name = cleanText(fullName, 150);
  const normalizedEmail = cleanText(email, 255).toLowerCase();
  const userRole = cleanText(role, 20).toLowerCase();
  const userCountry = cleanText(country, 100);
  const userPhone = cleanText(phone, 30);

  if (!name) {
    return res.status(400).json({ error: "Enter your full name." });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }

  if (
    typeof password !== "string" ||
    password.length < 8 ||
    Buffer.byteLength(password, "utf8") > 72
  ) {
    return res.status(400).json({
      error: "Password must be at least 8 characters."
    });
  }

  if (!["tutor", "learner"].includes(userRole)) {
    return res.status(400).json({
      error: "Choose either tutor or learner."
    });
  }

  const languageList = cleanLanguages(languages);
  let rate = null;

  if (userRole === "tutor" && hourlyRate !== undefined && hourlyRate !== "") {
    rate = Number(hourlyRate);

    if (!Number.isFinite(rate) || rate <= 0 || rate > 1000000) {
      return res.status(400).json({
        error: "Enter a valid hourly rate."
      });
    }
  }

  const client = await pool.connect();

  try {
    const passwordHash = await bcrypt.hash(password, 12);

    await client.query("BEGIN");

    const result = await client.query(
      `INSERT INTO users
       (full_name, email, phone, country, password_hash, role)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, full_name, email, country, role`,
      [
        name,
        normalizedEmail,
        userPhone || null,
        userCountry || null,
        passwordHash,
        userRole
      ]
    );

    const user = result.rows[0];

    if (userRole === "tutor") {
      await client.query(
        `INSERT INTO tutor_profiles
         (user_id, languages, hourly_rate, profile_description,
          teaching_experience, availability)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          user.id,
          languageList,
          rate,
          cleanText(profileDescription, 2000),
          cleanText(teachingExperience, 2000),
          cleanText(availability, 500)
        ]
      );

      await client.query(
        `INSERT INTO wallet_transactions
         (tutor_id, transaction_type, amount, currency,
          status, reference, description)
         VALUES ($1, 'membership_reward', $2, 'USD',
                 'locked', $3, $4)
         ON CONFLICT (reference) DO NOTHING`,
        [
          user.id,
          REWARD_USD,
          "MEMBERSHIP-REWARD-" + user.id,
          "One-time new teacher membership reward. Locked until first successful package payment."
        ]
      );

    } else {
      await client.query(
        `INSERT INTO learner_profiles
         (user_id, languages_wanted)
         VALUES ($1, $2)`,
        [user.id, languageList]
      );
    }

    await client.query("COMMIT");

    return res.status(201).json({
      message: "Your Teach & Earn account has been created.",
      user,
      reward: userRole === "tutor"
        ? {
            amount: 3,
            currency: "USD",
            status: "locked",
            message: "Your $3 membership reward is waiting in your wallet. Purchase your first package to unlock withdrawal."
          }
        : null
    });

  } catch (error) {
    await client.query("ROLLBACK");

    if (error.code === "23505") {
      return res.status(409).json({
        error: "An account with this email already exists."
      });
    }

    console.error("Registration error:", error.message);

    return res.status(500).json({
      error: "Registration failed. Please try again."
    });

  } finally {
    client.release();
  }
});

// =====================================================
// LOGIN
// =====================================================

app.post("/api/login", async (req, res) => {
  try {
    const email = cleanText(req.body.email, 255).toLowerCase();
    const password = req.body.password;

    if (!email || typeof password !== "string") {
      return res.status(400).json({
        error: "Enter your email and password."
      });
    }

    const result = await pool.query(
      `SELECT id, full_name, email, country, role, password_hash
       FROM users
       WHERE email = $1`,
      [email]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        error: "Incorrect email or password."
      });
    }

    const user = result.rows[0];

    const passwordMatches = await bcrypt.compare(
      password,
      user.password_hash
    );

    if (!passwordMatches) {
      return res.status(401).json({
        error: "Incorrect email or password."
      });
    }

    req.session.regenerate(err => {
      if (err) {
        console.error("Session regeneration error:", err);

        return res.status(500).json({
          error: "Unable to start your session."
        });
      }

      req.session.user = {
        id: user.id,
        fullName: user.full_name,
        email: user.email,
        country: user.country,
        role: user.role
      };

      req.session.save(async saveError => {
        if (saveError) {
          console.error("Session save error:", saveError);

          return res.status(500).json({
            error: "Unable to save your login session."
          });
        }

        let membership = null;
        let reward = null;

        if (user.role === "tutor") {
          try {
            membership = await getMembership(user.id);
            reward = await getReward(user.id);
          } catch (error) {
            console.error("Login account details error:", error.message);
          }
        }

        return res.json({
          message: "Login successful.",
          user: req.session.user,
          membershipActive: Boolean(membership),
          membership,
          reward
        });
      });
    });

  } catch (error) {
    console.error("Login error:", error.message);

    res.status(500).json({
      error: "Login failed. Please try again."
    });
  }
});

// =====================================================
// CHECK LOGIN AND MEMBERSHIP
// =====================================================

app.get("/api/me", async (req, res) => {
  if (!req.session.user) {
    return res.json({ loggedIn: false });
  }

  try {
    const user = req.session.user;

    if (user.role !== "tutor") {
      return res.json({
        loggedIn: true,
        user,
        membershipActive: false
      });
    }

    const membership = await getMembership(user.id);
    const reward = await getReward(user.id);
    const wallet = await getWallet(user.id);

    res.json({
      loggedIn: true,
      user,
      membershipActive: Boolean(membership),
      membership,
      reward,
      wallet
    });

  } catch (error) {
    console.error("Account status error:", error.message);

    res.status(500).json({
      error: "Unable to check account status."
    });
  }
});

// =====================================================
// LOGOUT
// =====================================================

app.post("/api/logout", (req, res) => {
  req.session.destroy(err => {
    if (err) {
      console.error("Logout error:", err);

      return res.status(500).json({
        error: "Could not log out."
      });
    }

    res.clearCookie("teachEarn.sid", {
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/"
    });

    res.json({
      message: "You have logged out successfully."
    });
  });
});

// =====================================================
// PUBLIC TEACHER DIRECTORY
// Learners can browse teachers without a package.
// =====================================================

app.get("/api/teachers", async (req, res) => {
  try {
    const language = cleanText(req.query.language, 100);
    const country = cleanText(req.query.country, 100);

    const result = await pool.query(
      `SELECT
         u.id,
         u.full_name,
         u.country,
         tp.languages,
         tp.hourly_rate,
         tp.profile_description,
         tp.teaching_experience,
         tp.availability
       FROM users u
       JOIN tutor_profiles tp ON tp.user_id = u.id
       WHERE u.role = 'tutor'
         AND ($1::text IS NULL OR EXISTS (
           SELECT 1
           FROM unnest(tp.languages) AS language_name
           WHERE language_name ILIKE '%' || $1 || '%'
         ))
         AND ($2::text IS NULL OR COALESCE(u.country, '') ILIKE '%' || $2 || '%')
       ORDER BY u.created_at DESC
       LIMIT 100`,
      [language || null, country || null]
    );

    res.json({ teachers: result.rows });

  } catch (error) {
    console.error("Teacher directory error:", error.message);

    res.status(500).json({
      error: "Unable to load teachers."
    });
  }
});

// =====================================================
// VIEW ONE PUBLIC TEACHER PROFILE
// =====================================================

app.get("/api/teachers/:id", async (req, res) => {
  const teacherId = validId(req.params.id);

  if (!teacherId) {
    return res.status(400).json({
      error: "Invalid teacher profile."
    });
  }

  try {
    const result = await pool.query(
      `SELECT
         u.id,
         u.full_name,
         u.country,
         tp.languages,
         tp.hourly_rate,
         tp.profile_description,
         tp.teaching_experience,
         tp.availability
       FROM users u
       JOIN tutor_profiles tp ON tp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'tutor'`,
      [teacherId]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        error: "Teacher profile not found."
      });
    }

    res.json({ teacher: result.rows[0] });

  } catch (error) {
    console.error("Teacher profile error:", error.message);

    res.status(500).json({
      error: "Unable to load teacher profile."
    });
  }
});

// =====================================================
// LEARNER SENDS DIRECT LESSON REQUEST
// Free for learners. Does not require teacher membership.
// =====================================================

app.post(
  "/api/teachers/:id/requests",
  requireLearner,
  async (req, res) => {
    const teacherId = validId(req.params.id);

    if (!teacherId) {
      return res.status(400).json({
        error: "Invalid teacher."
      });
    }

    const language = cleanText(req.body.language, 100);
    const goals = cleanText(req.body.learningGoals, 2000);
    const schedule = cleanText(req.body.preferredSchedule, 500);
    const message = cleanText(req.body.message, 2000);

    if (!language) {
      return res.status(400).json({
        error: "Choose the language you want to learn."
      });
    }

    if (teacherId === Number(req.session.user.id)) {
      return res.status(400).json({
        error: "You cannot send a request to yourself."
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const teacherResult = await client.query(
        `SELECT id
         FROM users
         WHERE id = $1 AND role = 'tutor'
         FOR SHARE`,
        [teacherId]
      );

      if (!teacherResult.rows.length) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          error: "Teacher not found."
        });
      }

      const requestResult = await client.query(
        `INSERT INTO tutor_lesson_requests
         (learner_id, tutor_id, language, learning_goals,
          preferred_schedule, message)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, status, created_at`,
        [
          req.session.user.id,
          teacherId,
          language,
          goals,
          schedule,
          message
        ]
      );

      const request = requestResult.rows[0];

      await client.query(
        `INSERT INTO notifications
         (user_id, title, message, notification_type, related_id)
         VALUES ($1,$2,$3,$4,$5)`,
        [
          teacherId,
          "New lesson request",
          req.session.user.fullName +
            " has requested lessons in " + language + ".",
          "tutor_lesson_request",
          request.id
        ]
      );

      await client.query("COMMIT");

      res.status(201).json({
        message: "Your lesson request has been sent to the teacher.",
        request
      });

    } catch (error) {
      await client.query("ROLLBACK");

      console.error("Direct lesson request error:", error.message);

      res.status(500).json({
        error: "Unable to send your lesson request."
      });

    } finally {
      client.release();
    }
  }
);

// =====================================================
// LEARNER VIEWS THEIR OWN DIRECT LESSON REQUESTS
// =====================================================

app.get(
  "/api/learner/lesson-requests",
  requireLearner,
  async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT
           r.id,
           r.language,
           r.learning_goals,
           r.preferred_schedule,
           r.message,
           r.status,
           r.created_at,
           r.updated_at,
           u.full_name AS teacher_name,
           u.country AS teacher_country
         FROM tutor_lesson_requests r
         JOIN users u ON u.id = r.tutor_id
         WHERE r.learner_id = $1
         ORDER BY r.created_at DESC`,
        [req.session.user.id]
      );

      res.json({ requests: result.rows });

    } catch (error) {
      console.error("Learner request history error:", error.message);

      res.status(500).json({
        error: "Unable to load your lesson requests."
      });
    }
  }
);

// =====================================================
// TEACHER VIEWS THEIR OWN PROFILE
// Free feature.
// =====================================================

app.get("/api/tutor/profile", requireTutor, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         u.id,
         u.full_name,
         u.country,
         tp.languages,
         tp.hourly_rate,
         tp.profile_description,
         tp.teaching_experience,
         tp.availability
       FROM users u
       LEFT JOIN tutor_profiles tp ON tp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'tutor'`,
      [req.session.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        error: "Teacher profile not found."
      });
    }

    res.json({ profile: result.rows[0] });

  } catch (error) {
    console.error("Own profile error:", error.message);

    res.status(500).json({
      error: "Unable to load your profile."
    });
  }
});

// =====================================================
// TEACHER EDITS THEIR PROFILE
// Free feature. No package required.
// =====================================================

app.put("/api/tutor/profile", requireTutor, async (req, res) => {
  const languages = cleanLanguages(req.body.languages);
  const description = cleanText(req.body.profileDescription, 2000);
  const experience = cleanText(req.body.teachingExperience, 2000);
  const availability = cleanText(req.body.availability, 500);

  let hourlyRate = null;

  if (
    req.body.hourlyRate !== undefined &&
    req.body.hourlyRate !== null &&
    req.body.hourlyRate !== ""
  ) {
    hourlyRate = Number(req.body.hourlyRate);

    if (
      !Number.isFinite(hourlyRate) ||
      hourlyRate <= 0 ||
      hourlyRate > 1000000
    ) {
      return res.status(400).json({
        error: "Enter a valid hourly rate."
      });
    }
  }

  try {
    const result = await pool.query(
      `INSERT INTO tutor_profiles
       (user_id, languages, hourly_rate, profile_description,
        teaching_experience, availability)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id)
       DO UPDATE SET
         languages = EXCLUDED.languages,
         hourly_rate = EXCLUDED.hourly_rate,
         profile_description = EXCLUDED.profile_description,
         teaching_experience = EXCLUDED.teaching_experience,
         availability = EXCLUDED.availability
       RETURNING *`,
      [
        req.session.user.id,
        languages,
        hourlyRate,
        description,
        experience,
        availability
      ]
    );

    res.json({
      message: "Your teacher profile has been updated.",
      profile: result.rows[0]
    });

  } catch (error) {
    console.error("Profile update error:", error.message);

    res.status(500).json({
      error: "Unable to update your teacher profile."
    });
  }
});

// =====================================================
// TEACHER VIEWS INCOMING LESSON REQUESTS
// Free feature. No package required.
// =====================================================

app.get(
  "/api/tutor/lesson-requests",
  requireTutor,
  async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT
           r.id,
           r.language,
           r.learning_goals,
           r.preferred_schedule,
           r.message,
           r.status,
           r.created_at,
           r.updated_at,
           u.full_name AS learner_name,
           u.country AS learner_country
         FROM tutor_lesson_requests r
         JOIN users u ON u.id = r.learner_id
         WHERE r.tutor_id = $1
         ORDER BY
           CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END,
           r.created_at DESC`,
        [req.session.user.id]
      );

      res.json({ requests: result.rows });

    } catch (error) {
      console.error("Teacher incoming requests error:", error.message);

      res.status(500).json({
        error: "Unable to load learner requests."
      });
    }
  }
);

// =====================================================
// TEACHER ACCEPTS OR DECLINES A REQUEST
// Free feature. No package required.
// =====================================================

app.patch(
  "/api/tutor/lesson-requests/:id",
  requireTutor,
  async (req, res) => {
    const requestId = validId(req.params.id);
    const status = cleanText(req.body.status, 20).toLowerCase();

    if (!requestId) {
      return res.status(400).json({
        error: "Invalid lesson request."
      });
    }

    if (!["accepted", "declined"].includes(status)) {
      return res.status(400).json({
        error: "Choose accepted or declined."
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const updateResult = await client.query(
        `UPDATE tutor_lesson_requests
         SET status = $1,
             updated_at = NOW()
         WHERE id = $2
           AND tutor_id = $3
           AND status = 'pending'
         RETURNING id, learner_id, language, status`,
        [status, requestId, req.session.user.id]
      );

      if (!updateResult.rows.length) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          error: "Pending lesson request not found."
        });
      }

      const request = updateResult.rows[0];

      const title = status === "accepted"
        ? "Your lesson request was accepted"
        : "Your lesson request was declined";

      const message = status === "accepted"
        ? "Your request to learn " + request.language +
          " has been accepted. Please contact the teacher through the platform to agree on lesson arrangements."
        : "Your request to learn " + request.language +
          " was declined. You can browse other teachers.";

      await client.query(
        `INSERT INTO notifications
         (user_id, title, message, notification_type, related_id)
         VALUES ($1,$2,$3,$4,$5)`,
        [
          request.learner_id,
          title,
          message,
          "lesson_request_response",
          request.id
        ]
      );

      await client.query("COMMIT");

      res.json({
        message: "Lesson request " + status + ".",
        request
      });

    } catch (error) {
      await client.query("ROLLBACK");

      console.error("Lesson request response error:", error.message);

      res.status(500).json({
        error: "Unable to update lesson request."
      });

    } finally {
      client.release();
    }
  }
);

// =====================================================
// MARKETPLACE: PUBLIC LEARNER REQUEST BROWSING
// =====================================================

app.get("/api/marketplace", async (req, res) => {
  try {
    const subject = cleanText(req.query.subject, 150);
    const country = cleanText(req.query.country, 100);

    const minBudget =
      req.query.minBudget === undefined ||
      req.query.minBudget === ""
        ? null : Number(req.query.minBudget);

    const maxBudget =
      req.query.maxBudget === undefined ||
      req.query.maxBudget === ""
        ? null : Number(req.query.maxBudget);

    if (
      (minBudget !== null && !Number.isFinite(minBudget)) ||
      (maxBudget !== null && !Number.isFinite(maxBudget))
    ) {
      return res.status(400).json({
        error: "Enter valid budget filters."
      });
    }

    const values = [
      subject || null,
      country || null,
      minBudget,
      maxBudget
    ];

    const realResult = await pool.query(
      `SELECT
         lr.id,
         u.full_name,
         lr.subject,
         COALESCE(lr.country, u.country) AS country,
         lr.budget,
         lr.currency,
         lr.languages,
         lr.availability,
         lr.preferred_schedule,
         lr.description,
         lr.created_at,
         'real' AS profile_type
       FROM learner_requests lr
       JOIN users u ON u.id = lr.learner_id
       WHERE lr.active = TRUE
         AND ($1::text IS NULL OR lr.subject ILIKE '%' || $1 || '%')
         AND ($2::text IS NULL OR COALESCE(lr.country, u.country) ILIKE '%' || $2 || '%')
         AND ($3::numeric IS NULL OR lr.budget >= $3)
         AND ($4::numeric IS NULL OR lr.budget <= $4)
       ORDER BY lr.created_at DESC`,
      values
    );

    const sampleResult = await pool.query(
      `SELECT
         id,
         full_name,
         subject,
         country,
         budget,
         currency,
         languages,
         availability,
         preferred_schedule,
         description,
         photo_url,
         created_at,
         'sample' AS profile_type,
         TRUE AS is_sample
       FROM demo_learner_requests
       WHERE active = TRUE
         AND ($1::text IS NULL OR subject ILIKE '%' || $1 || '%')
         AND ($2::text IS NULL OR country ILIKE '%' || $2 || '%')
         AND ($3::numeric IS NULL OR budget >= $3)
         AND ($4::numeric IS NULL OR budget <= $4)
       ORDER BY created_at DESC`,
      values
    );

    res.json({
      realLearners: realResult.rows,
      practiceProfiles: sampleResult.rows,
      message: "Real learner requests and practice profiles are kept separate."
    });

  } catch (error) {
    console.error("Marketplace error:", error.message);

    res.status(500).json({
      error: "Unable to load the marketplace."
    });
  }
});

// =====================================================
// LEARNER CREATES A REAL MARKETPLACE REQUEST
// =====================================================

app.post("/api/learner-requests", requireLearner, async (req, res) => {
  try {
    const {
      subject,
      country,
      budget,
      currency,
      languages,
      availability,
      preferredSchedule,
      description
    } = req.body || {};

    const cleanSubject = cleanText(subject, 150);

    if (!cleanSubject) {
      return res.status(400).json({
        error: "Enter the subject you want to learn."
      });
    }

    let cleanBudget = null;

    if (budget !== undefined && budget !== null && budget !== "") {
      cleanBudget = Number(budget);

      if (!Number.isFinite(cleanBudget) || cleanBudget < 0) {
        return res.status(400).json({
          error: "Enter a valid budget."
        });
      }
    }

    const languageList = cleanLanguages(languages);

    const result = await pool.query(
      `INSERT INTO learner_requests
       (learner_id, subject, country, budget, currency, languages,
        availability, preferred_schedule, description)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        req.session.user.id,
        cleanSubject,
        cleanText(country, 100) || null,
        cleanBudget,
        cleanText(currency || "USD", 10),
        languageList,
        cleanText(availability, 200),
        cleanText(preferredSchedule, 200),
        cleanText(description, 2000)
      ]
    );

    res.status(201).json({
      message: "Your learner request is now available to teachers.",
      request: result.rows[0]
    });

  } catch (error) {
    console.error("Learner request error:", error.message);

    res.status(500).json({
      error: "Could not publish your learner request."
    });
  }
});

// =====================================================
// TEACHER OFFERS
// PAID MEMBERSHIP REQUIRED
// =====================================================

app.post(
  "/api/marketplace/:type/:id/offer",
  requireActiveTutor,
  async (req, res) => {
    const type = req.params.type;
    const id = validId(req.params.id);

    if (!id || !["real", "sample"].includes(type)) {
      return res.status(400).json({
        error: "Invalid learner profile."
      });
    }

    const message = cleanText(req.body.message, 1500);

    if (!message) {
      return res.status(400).json({
        error: "Write a short introduction for the learner."
      });
    }

    try {
      if (type === "sample") {
        const profile = await pool.query(
          `SELECT id FROM demo_learner_requests
           WHERE id = $1 AND active = TRUE`,
          [id]
        );

        if (!profile.rows.length) {
          return res.status(404).json({
            error: "Practice profile not found."
          });
        }

        const result = await pool.query(
          `INSERT INTO demo_practice_offers
           (demo_request_id, teacher_id, message)
           VALUES ($1,$2,$3)
           ON CONFLICT (demo_request_id, teacher_id)
           DO UPDATE SET message = EXCLUDED.message
           RETURNING id`,
          [id, req.session.user.id, message]
        );

        return res.status(201).json({
          message: "Practice offer saved. It does not contact a real learner.",
          offer: result.rows[0]
        });
      }

      const profile = await pool.query(
        `SELECT id, learner_id
         FROM learner_requests
         WHERE id = $1 AND active = TRUE`,
        [id]
      );

      if (!profile.rows.length) {
        return res.status(404).json({
          error: "Real learner request not found."
        });
      }

      const learnerId = profile.rows[0].learner_id;

      if (Number(learnerId) === Number(req.session.user.id)) {
        return res.status(400).json({
          error: "You cannot send an offer to your own request."
        });
      }

      const result = await pool.query(
        `INSERT INTO learner_offers
         (learner_request_id, teacher_id, message)
         VALUES ($1,$2,$3)
         ON CONFLICT (learner_request_id, teacher_id)
         DO UPDATE SET message = EXCLUDED.message,
                       status = 'pending'
         RETURNING id`,
        [id, req.session.user.id, message]
      );

      await pool.query(
        `INSERT INTO notifications
         (user_id, title, message, notification_type, related_id)
         VALUES ($1,$2,$3,$4,$5)`,
        [
          learnerId,
          "A teacher is interested in teaching you",
          "A teacher has sent you an offer. Log in to review it.",
          "learner_offer",
          result.rows[0].id
        ]
      );

      res.status(201).json({
        message: "Your offer has been sent to the real learner.",
        offer: result.rows[0]
      });

    } catch (error) {
      console.error("Offer error:", error.message);

      res.status(500).json({
        error: "Unable to send your offer."
      });
    }
  }
);

// =====================================================
// SAVE A LEARNER
// =====================================================

app.post("/api/saved-learners", requireActiveTutor, async (req, res) => {
  try {
    const type = cleanText(req.body.type, 20);
    const id = validId(req.body.id);

    if (!id || !["real", "sample"].includes(type)) {
      return res.status(400).json({
        error: "Invalid learner profile."
      });
    }

    const check = type === "real"
      ? await pool.query(
          "SELECT id FROM learner_requests WHERE id=$1 AND active=TRUE",
          [id]
        )
      : await pool.query(
          "SELECT id FROM demo_learner_requests WHERE id=$1 AND active=TRUE",
          [id]
        );

    if (!check.rows.length) {
      return res.status(404).json({
        error: "Learner profile not found."
      });
    }

    const result = type === "real"
      ? await pool.query(
          `INSERT INTO saved_learners
           (teacher_id, request_type, real_request_id)
           VALUES ($1,'real',$2)
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [req.session.user.id, id]
        )
      : await pool.query(
          `INSERT INTO saved_learners
           (teacher_id, request_type, sample_request_id)
           VALUES ($1,'sample',$2)
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [req.session.user.id, id]
        );

    res.status(201).json({
      message: "Learner saved.",
      saved: result.rows[0] || null
    });

  } catch (error) {
    console.error("Save learner error:", error.message);

    res.status(500).json({
      error: "Unable to save learner."
    });
  }
});

// =====================================================
// VIEW SAVED LEARNERS
// =====================================================

app.get("/api/saved-learners", requireActiveTutor, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         sl.id AS saved_id,
         sl.request_type,
         CASE
           WHEN sl.request_type = 'real' THEN u.full_name
           ELSE d.full_name
         END AS full_name,
         CASE
           WHEN sl.request_type = 'real' THEN lr.subject
           ELSE d.subject
         END AS subject,
         CASE
           WHEN sl.request_type = 'real' THEN COALESCE(lr.country,u.country)
           ELSE d.country
         END AS country,
         CASE
           WHEN sl.request_type = 'real' THEN lr.budget
           ELSE d.budget
         END AS budget,
         CASE
           WHEN sl.request_type = 'real' THEN lr.currency
           ELSE d.currency
         END AS currency,
         d.photo_url
       FROM saved_learners sl
       LEFT JOIN learner_requests lr
         ON sl.real_request_id = lr.id
       LEFT JOIN users u
         ON lr.learner_id = u.id
       LEFT JOIN demo_learner_requests d
         ON sl.sample_request_id = d.id
       WHERE sl.teacher_id = $1
       ORDER BY sl.created_at DESC`,
      [req.session.user.id]
    );

    res.json({ savedLearners: result.rows });

  } catch (error) {
    console.error("Saved learners error:", error.message);

    res.status(500).json({
      error: "Unable to load saved learners."
    });
  }
});

// =====================================================
// REMOVE A SAVED LEARNER
// =====================================================

app.delete(
  "/api/saved-learners/:id",
  requireActiveTutor,
  async (req, res) => {
    const id = validId(req.params.id);

    if (!id) {
      return res.status(400).json({
        error: "Invalid saved learner."
      });
    }

    try {
      const result = await pool.query(
        `DELETE FROM saved_learners
         WHERE id = $1 AND teacher_id = $2
         RETURNING id`,
        [id, req.session.user.id]
      );

      if (!result.rows.length) {
        return res.status(404).json({
          error: "Saved learner not found."
        });
      }

      res.json({
        message: "Learner removed from saved list."
      });

    } catch (error) {
      console.error("Remove saved learner error:", error.message);

      res.status(500).json({
        error: "Unable to remove saved learner."
      });
    }
  }
);

// =====================================================
// NOTIFICATIONS
// =====================================================

app.get("/api/notifications", requireLogin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, title, message, notification_type,
              related_id, is_read, created_at
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 100`,
      [req.session.user.id]
    );

    res.json({ notifications: result.rows });

  } catch (error) {
    console.error("Notifications error:", error.message);

    res.status(500).json({
      error: "Unable to load notifications."
    });
  }
});

app.patch("/api/notifications/:id/read", requireLogin, async (req, res) => {
  const id = validId(req.params.id);

  if (!id) {
    return res.status(400).json({
      error: "Invalid notification."
    });
  }

  try {
    const result = await pool.query(
      `UPDATE notifications
       SET is_read = TRUE
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [id, req.session.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        error: "Notification not found."
      });
    }

    res.json({
      message: "Notification marked as read."
    });

  } catch (error) {
    console.error("Notification update error:", error.message);

    res.status(500).json({
      error: "Unable to update notification."
    });
  }
});

// =====================================================
// AUTOMATIC MATCHING
// =====================================================

app.get("/api/matches", requireActiveTutor, async (req, res) => {
  try {
    const tutorResult = await pool.query(
      `SELECT hourly_rate
       FROM tutor_profiles
       WHERE user_id = $1`,
      [req.session.user.id]
    );

    const tutorRate = tutorResult.rows.length
      ? Number(tutorResult.rows[0].hourly_rate)
      : null;

    const realMatches = await pool.query(
      `SELECT
         lr.id,
         u.full_name,
         lr.subject,
         COALESCE(lr.country,u.country) AS country,
         lr.budget,
         lr.currency,
         lr.availability,
         lr.preferred_schedule,
         'real' AS profile_type
       FROM learner_requests lr
       JOIN users u ON u.id = lr.learner_id
       WHERE lr.active = TRUE
         AND ($1::numeric IS NULL
              OR lr.budget IS NULL
              OR lr.budget >= $1)
       ORDER BY lr.created_at DESC
       LIMIT 50`,
      [tutorRate]
    );

    const practiceMatches = await pool.query(
      `SELECT
         id,
         full_name,
         subject,
         country,
         budget,
         currency,
         availability,
         preferred_schedule,
         photo_url,
         'sample' AS profile_type,
         TRUE AS is_sample
       FROM demo_learner_requests
       WHERE active = TRUE
         AND ($1::numeric IS NULL OR budget >= $1)
       ORDER BY created_at DESC
       LIMIT 50`,
      [tutorRate]
    );

    res.json({
      realMatches: realMatches.rows,
      practiceMatches: practiceMatches.rows,
      matchingRule: "Learner budget is compared with the teacher's hourly rate."
    });

  } catch (error) {
    console.error("Matching error:", error.message);

    res.status(500).json({
      error: "Unable to find matches."
    });
  }
});

// =====================================================
// TEACHER WALLET
// =====================================================

app.get("/api/tutor/wallet", requireTutor, async (req, res) => {
  try {
    const tutorId = req.session.user.id;

    const wallet = await getWallet(tutorId);
    const reward = await getReward(tutorId);

    const transactions = await pool.query(
      `SELECT id, transaction_type, amount, currency,
              status, reference, description, created_at
       FROM wallet_transactions
       WHERE tutor_id = $1
       ORDER BY created_at DESC
       LIMIT 100`,
      [tutorId]
    );

    res.json({
      currency: "USD",
      wallet,
      reward,
      transactions: transactions.rows
    });

  } catch (error) {
    console.error("Wallet error:", error.message);

    res.status(500).json({
      error: "Unable to load your wallet."
    });
  }
});

// =====================================================
// TEACHER DASHBOARD DATA
// =====================================================

app.get("/api/tutor/dashboard", requireTutor, async (req, res) => {
  try {
    const tutorId = req.session.user.id;

    const membership = await getMembership(tutorId);
    const wallet = await getWallet(tutorId);
    const reward = await getReward(tutorId);

    const history = await pool.query(
      `SELECT id, transaction_type, amount, currency,
              status, reference, description, created_at
       FROM wallet_transactions
       WHERE tutor_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [tutorId]
    );

    res.json({
      user: req.session.user,
      membershipActive: Boolean(membership),
      membership,
      reward,
      wallet,
      transactions: history.rows
    });

  } catch (error) {
    console.error("Dashboard error:", error.message);

    res.status(500).json({
      error: "Unable to load your dashboard."
    });
  }
});

// =====================================================
// M-PESA DARAJA CONFIGURATION
// EXISTING PAYMENT INTEGRATION RETAINED
// =====================================================

const DARAJA_ENV = (
  process.env.DARAJA_ENV || "sandbox"
).toLowerCase();

const DARAJA_BASE_URL =
  DARAJA_ENV === "production"
    ? "https://api.safaricom.co.ke"
    : "https://sandbox.safaricom.co.ke";

const requiredPaymentSettings = [
  "DARAJA_CONSUMER_KEY",
  "DARAJA_CONSUMER_SECRET",
  "DARAJA_SHORTCODE",
  "DARAJA_PASSKEY",
  "CALLBACK_URL"
];

function configCheck() {
  const missing = requiredPaymentSettings.filter(
    key => !process.env[key]
  );

  if (missing.length) {
    throw new Error(
      "Missing M-Pesa environment variables: " +
      missing.join(", ")
    );
  }

  if (!["sandbox", "production"].includes(DARAJA_ENV)) {
    throw new Error(
      "DARAJA_ENV must be sandbox or production."
    );
  }

  if (!process.env.CALLBACK_URL.startsWith("https://")) {
    throw new Error(
      "CALLBACK_URL must be a public HTTPS address."
    );
  }
}

function normalizePhone(value) {
  let phone = String(value || "")
    .replace(/[\s\-()+]/g, "");

  if (phone.startsWith("0")) {
    phone = "254" + phone.slice(1);
  }

  if (!/^254[17]\d{8}$/.test(phone)) {
    throw new Error(
      "Enter a valid Kenyan M-Pesa number, e.g. 0712345678."
    );
  }

  return phone;
}

function darajaTimestamp() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date());

  const values = {};

  for (const part of parts) {
    values[part.type] = part.value;
  }

  return (
    values.year +
    values.month +
    values.day +
    values.hour +
    values.minute +
    values.second
  );
}

async function darajaRequest(endpoint, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);

  try {
    const response = await fetch(
      DARAJA_BASE_URL + endpoint,
      {
        ...options,
        signal: controller.signal
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      console.error(
        "Daraja API error:",
        response.status,
        data.errorMessage || data.ResponseDescription || ""
      );

      throw new Error(
        data.errorMessage ||
        data.ResponseDescription ||
        "Safaricom Daraja request failed."
      );
    }

    return data;

  } finally {
    clearTimeout(timeout);
  }
}

async function getToken() {
  configCheck();

  const auth = Buffer.from(
    process.env.DARAJA_CONSUMER_KEY +
    ":" +
    process.env.DARAJA_CONSUMER_SECRET
  ).toString("base64");

  const data = await darajaRequest(
    "/oauth/v1/generate?grant_type=client_credentials",
    {
      headers: {
        Authorization: "Basic " + auth
      }
    }
  );

  if (!data.access_token) {
    throw new Error(
      "Safaricom did not return an access token."
    );
  }

  return data.access_token;
}

function stkPassword(timestamp) {
  return Buffer.from(
    process.env.DARAJA_SHORTCODE +
    process.env.DARAJA_PASSKEY +
    timestamp
  ).toString("base64");
}

async function authorizedDarajaPost(endpoint, payload) {
  const token = await getToken();

  return darajaRequest(endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });
}

// =====================================================
// PACKAGE CHECKOUT - M-PESA STK PUSH
// =====================================================

app.post(
  "/api/membership/checkout",
  requireTutor,
  async (req, res) => {
    let paymentId = null;

    try {
      configCheck();

      const packageName = cleanText(
        req.body.packageName,
        20
      );

      const packageInfo = PACKAGES[packageName];

      if (!packageInfo) {
        return res.status(400).json({
          error: "Choose Basic, Plus or Premium."
        });
      }

      const phone = normalizePhone(req.body.phone);
      const tutorId = req.session.user.id;

      const activeMembership = await getMembership(tutorId);

      if (activeMembership) {
        return res.status(409).json({
          error: "You already have an active membership.",
          membership: activeMembership
        });
      }

      const pendingCheck = await pool.query(
        `SELECT id
         FROM membership_payments
         WHERE tutor_id = $1
           AND status = 'pending'
           AND created_at > NOW() - INTERVAL '15 minutes'
         LIMIT 1`,
        [tutorId]
      );

      if (pendingCheck.rows.length) {
        return res.status(409).json({
          error: "You already have a pending M-Pesa payment. Please wait for its result before trying again."
        });
      }

      const pending = await pool.query(
        `INSERT INTO membership_payments
         (tutor_id, package_name, amount_kes, phone, status)
         VALUES ($1,$2,$3,$4,'pending')
         RETURNING id`,
        [
          tutorId,
          packageName,
          packageInfo.amount,
          phone
        ]
      );

      paymentId = pending.rows[0].id;

      const timestamp = darajaTimestamp();
      const shortcode = process.env.DARAJA_SHORTCODE;

      const payload = {
        BusinessShortCode: shortcode,
        Password: stkPassword(timestamp),
        Timestamp: timestamp,
        TransactionType:
          process.env.DARAJA_TRANSACTION_TYPE ||
          "CustomerPayBillOnline",
        Amount: packageInfo.amount,
        PartyA: phone,
        PartyB:
          process.env.DARAJA_PARTY_B ||
          shortcode,
        PhoneNumber: phone,
        CallBackURL: process.env.CALLBACK_URL,
        AccountReference: "TeachEarn",
        TransactionDesc: packageName + " membership"
      };

      const data = await authorizedDarajaPost(
        "/mpesa/stkpush/v1/processrequest",
        payload
      );

      if (
        String(data.ResponseCode) !== "0" ||
        !data.CheckoutRequestID
      ) {
        await pool.query(
          `UPDATE membership_payments
           SET status = 'failed'
           WHERE id = $1`,
          [paymentId]
        );

        return res.status(400).json({
          error:
            data.ResponseDescription ||
            "Safaricom did not accept the payment request."
        });
      }

      await pool.query(
        `UPDATE membership_payments
         SET merchant_request_id = $1,
             checkout_request_id = $2
         WHERE id = $3`,
        [
          data.MerchantRequestID || null,
          data.CheckoutRequestID,
          paymentId
        ]
      );

      return res.json({
        message: "M-Pesa payment request sent. Check your phone and enter your PIN.",
        packageName,
        amount: packageInfo.amount,
        currency: "KES",
        checkoutRequestId: data.CheckoutRequestID,
        paymentStatus: "pending"
      });

    } catch (error) {
      if (paymentId) {
        await pool.query(
          `UPDATE membership_payments
           SET status = 'failed'
           WHERE id = $1 AND status = 'pending'`,
          [paymentId]
        ).catch(() => {});
      }

      console.error("M-Pesa checkout error:", error.message);

      return res.status(500).json({
        error: error.message ||
          "Unable to start M-Pesa payment."
      });
    }
  }
);

// =====================================================
// SAFARICOM STK QUERY
// =====================================================

async function queryStkStatus(checkoutRequestId) {
  const timestamp = darajaTimestamp();
  const shortcode = process.env.DARAJA_SHORTCODE;

  const payload = {
    BusinessShortCode: shortcode,
    Password: stkPassword(timestamp),
    Timestamp: timestamp,
    CheckoutRequestID: checkoutRequestId
  };

  return authorizedDarajaPost(
    "/mpesa/stkpushquery/v1/query",
    payload
  );
}

// =====================================================
// ACTIVATE A VERIFIED MEMBERSHIP
// =====================================================

async function activateVerifiedPayment(
  checkoutRequestId,
  receiptNumber,
  verifiedAmount
) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const paymentResult = await client.query(
      `SELECT *
       FROM membership_payments
       WHERE checkout_request_id = $1
       FOR UPDATE`,
      [checkoutRequestId]
    );

    if (!paymentResult.rows.length) {
      await client.query("ROLLBACK");
      return false;
    }

    const payment = paymentResult.rows[0];

    if (
  
// =====================================================

// PROCESS M-PESA CALLBACK

const mpesaCallbacksInProgress = new Set();
let mpesaRetryWorkerRunning = false;

function getMpesaRetryDelay(attempts) {
  return Math.min(
    30 * Math.pow(2, Math.max(0, attempts - 1)),
    900
  );
}

async function scheduleMpesaCallbackRetry(
  checkoutRequestId,
  errorMessage,
  attempts
) {
  const delaySeconds = getMpesaRetryDelay(attempts || 1);

  await pool.query(
    `UPDATE membership_payments
     SET callback_last_error = $2,
         callback_next_retry_at =
           NOW() + ($3 * INTERVAL '1 second')
     WHERE checkout_request_id = $1
       AND status = 'pending'
       AND callback_processed_at IS NULL`,
    [
      checkoutRequestId,
      String(errorMessage || "Payment verification pending"),
      delaySeconds
    ]
  );
}

async function processMpesaCallback(body) {
  const callback =
    body &&
    body.Body &&
    body.Body.stkCallback;

  if (!callback) {
    throw new Error("Invalid M-Pesa callback format.");
  }

  const checkoutRequestId = callback.CheckoutRequestID;

  if (!checkoutRequestId) {
    throw new Error("M-Pesa callback has no checkout reference.");
  }

  if (mpesaCallbacksInProgress.has(checkoutRequestId)) {
    return false;
  }

  mpesaCallbacksInProgress.add(checkoutRequestId);

  let attempts = 1;

  try {
    const paymentResult = await pool.query(
      `SELECT *
       FROM membership_payments
       WHERE checkout_request_id = $1`,
      [checkoutRequestId]
    );

    if (!paymentResult.rows.length) {
      throw new Error("Payment record not found.");
    }

    const payment = paymentResult.rows[0];

    if (
      payment.status === "success" &&
      payment.membership_id
    ) {
      return true;
    }

    if (payment.status !== "pending") {
      return false;
    }

    const attemptResult = await pool.query(
      `UPDATE membership_payments
       SET callback_attempts = callback_attempts + 1
       WHERE checkout_request_id = $1
       RETURNING callback_attempts`,
      [checkoutRequestId]
    );

    attempts = Number(
      attemptResult.rows[0].callback_attempts
    );

    // Safaricom explicitly reported an unsuccessful payment.
    if (String(callback.ResultCode) !== "0") {
      await pool.query(
        `UPDATE membership_payments
         SET status = 'failed',
             callback_last_error = $2,
             callback_processed_at = NOW(),
             callback_next_retry_at = NULL
         WHERE checkout_request_id = $1
           AND status = 'pending'`,
        [
          checkoutRequestId,
          String(
            callback.ResultDesc ||
            "M-Pesa payment was unsuccessful."
          )
        ]
      );

      return false;
    }

    let callbackAmount = null;
    let receiptNumber = null;
    let callbackPhone = null;

    const items =
      callback.CallbackMetadata &&
      callback.CallbackMetadata.Item;

    if (Array.isArray(items)) {
      for (const item of items) {
        if (item.Name === "Amount") {
          callbackAmount = Number(item.Value);
        }

        if (item.Name === "MpesaReceiptNumber") {
          receiptNumber = String(item.Value);
        }

        if (item.Name === "PhoneNumber") {
          callbackPhone = String(item.Value);
        }
      }
    }

    if (
      callbackAmount === null ||
      !Number.isFinite(callbackAmount) ||
      callbackAmount !== Number(payment.amount_kes)
    ) {
      throw new Error(
        "Callback amount does not match the package amount."
      );
    }

    if (
      callbackPhone &&
      callbackPhone !== String(payment.phone)
    ) {
      throw new Error(
        "Callback phone number does not match the payment record."
      );
    }

    if (!receiptNumber) {
      throw new Error(
        "Callback is missing the M-Pesa receipt number."
      );
    }

    // Independently verify the payment with Safaricom.
    const verification = await queryStkStatus(
      checkoutRequestId
    );

    if (
      String(verification.ResponseCode) !== "0" ||
      String(verification.ResultCode) !== "0"
    ) {
      await scheduleMpesaCallbackRetry(
        checkoutRequestId,
        verification.ResultDesc ||
          "Payment is not yet confirmed by Safaricom.",
        attempts
      );

      return false;
    }

    // Activate only after successful independent verification.
    await activateVerifiedPayment(
      checkoutRequestId,
      receiptNumber,
      callbackAmount
    );

    await pool.query(
      `UPDATE membership_payments
       SET callback_processed_at = NOW(),
           callback_last_error = NULL,
           callback_next_retry_at = NULL
       WHERE checkout_request_id = $1`,
      [checkoutRequestId]
    );

    console.log(
      "M-Pesa payment successfully verified:",
      checkoutRequestId
    );

    return true;

  } catch (error) {
    console.error(
      "M-Pesa callback processing error:",
      error.message
    );

    try {
      await scheduleMpesaCallbackRetry(
        checkoutRequestId,
        error.message,
        attempts
      );
    } catch (retryError) {
      console.error(
        "Could not schedule M-Pesa retry:",
        retryError.message
      );
    }

    throw error;

  } finally {
    mpesaCallbacksInProgress.delete(checkoutRequestId);
  }
}


// SAFARICOM CALLBACK ENDPOINT

app.post("/api/mpesa/callback", async (req, res) => {
  const body = req.body;

  const callback =
    body &&
    body.Body &&
    body.Body.stkCallback;

  const checkoutRequestId =
    callback && callback.CheckoutRequestID;

  if (!checkoutRequestId) {
    return res.status(400).json({
      ResultCode: 1,
      ResultDesc: "Invalid callback reference."
    });
  }

  try {
    // Save the callback before acknowledging Safaricom.
    const saved = await pool.query(
      `UPDATE membership_payments
       SET callback_payload = $2::jsonb,
           callback_next_retry_at = NULL
       WHERE checkout_request_id = $1
       RETURNING status`,
      [
        checkoutRequestId,
        JSON.stringify(body)
      ]
    );

    if (!saved.rows.length) {
      console.error(
        "M-Pesa callback payment record not found:",
        checkoutRequestId
      );

      return res.status(500).json({
        ResultCode: 1,
        ResultDesc: "Payment record not found."
      });
    }

    // The callback is now safely stored in our database.
    res.status(200).json({
      ResultCode: 0,
      ResultDesc: "Accepted"
    });

    // Process after acknowledging the stored callback.
    processMpesaCallback(body).catch(error => {
      console.error(
        "M-Pesa background processing error:",
        error.message
      );
    });

  } catch (error) {
    console.error(
      "Could not save M-Pesa callback:",
      error.message
    );

    return res.status(500).json({
      ResultCode: 1,
      ResultDesc: "Callback could not be saved."
    });
  }
});


// AUTOMATIC RETRY WORKER

async function retryPendingMpesaCallbacks() {
  if (mpesaRetryWorkerRunning) {
    return;
  }

  mpesaRetryWorkerRunning = true;

  try {
    const result = await pool.query(
      `SELECT checkout_request_id, callback_payload
       FROM membership_payments
       WHERE status = 'pending'
         AND callback_payload IS NOT NULL
         AND callback_processed_at IS NULL
         AND (
           callback_next_retry_at IS NULL
           OR callback_next_retry_at <= NOW()
         )
       ORDER BY created_at ASC
       LIMIT 20`
    );

    for (const row of result.rows) {
      try {
        await processMpesaCallback(
          row.callback_payload
        );
      } catch (error) {
        console.error(
          "M-Pesa retry error:",
          error.message
        );
      }
    }

  } catch (error) {
    console.error(
      "M-Pesa retry worker error:",
      error.message
    );

  } finally {
    mpesaRetryWorkerRunning = false;
  }
}

// =====================================================
// PAYMENT STATUS
// =====================================================

app.get(
  "/api/membership/payment-status/:checkoutRequestId",
  requireTutor,
  async (req, res) => {
    try {
      const checkoutRequestId = cleanText(
        req.params.checkoutRequestId,
        150
      );

      const result = await pool.query(
        `SELECT package_name, amount_kes, status,
                mpesa_receipt_number, verified_at
         FROM membership_payments
         WHERE checkout_request_id = $1
           AND tutor_id = $2`,
        [
          checkoutRequestId,
          req.session.user.id
        ]
      );

      if (!result.rows.length) {
        return res.status(404).json({
          error: "Payment record not found."
        });
      }

      const payment = result.rows[0];
      const membership = await getMembership(
        req.session.user.id
      );

      res.json({
        payment,
        membershipActive: Boolean(membership),
        membership
      });

    } catch (error) {
      console.error("Payment status error:", error.message);

      res.status(500).json({
        error: "Unable to check payment status."
      });
    }
  }
);

// =====================================================
// DISABLE OLD GENERIC STK ENDPOINT
// =====================================================

app.post("/api/stkpush", requireLogin, (req, res) => {
  res.status(400).json({
    error: "Use the membership checkout and select Basic, Plus or Premium."
  });
});

// =====================================================
// WITHDRAWAL HISTORY
// =====================================================

app.get(
  "/api/tutor/withdrawals",
  requireTutor,
  async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, amount, currency, method, status,
                reference, admin_note, created_at, updated_at
         FROM withdrawal_requests
         WHERE tutor_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [req.session.user.id]
      );

      res.json({ withdrawals: result.rows });

    } catch (error) {
      console.error("Withdrawal history error:", error.message);

      res.status(500).json({
        error: "Unable to load withdrawal history."
      });
    }
  }
);

// =====================================================
// CREATE WITHDRAWAL REQUEST
// =====================================================

app.post(
  "/api/tutor/withdrawals",
  requireActiveTutor,
  async (req, res) => {
    const amount = Number(req.body.amount);
    const method = cleanText(req.body.method, 40);
    const details = req.body.accountDetails;

    const allowedMethods = [
      "M-Pesa",
      "Bank transfer",
      "PayPal",
      "International mobile money",
      "Other"
    ];

    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      amount > 1000000
    ) {
      return res.status(400).json({
        error: "Enter a valid withdrawal amount."
      });
    }

    if (!allowedMethods.includes(method)) {
      return res.status(400).json({
        error: "Choose a supported withdrawal method."
      });
    }

    if (
      !details ||
      typeof details !== "object" ||
      Array.isArray(details)
    ) {
      return res.status(400).json({
        error: "Enter your payout account details."
      });
    }

    const safeDetails = {};

    for (const [key, value] of Object.entries(details)) {
      if (typeof value === "string") {
        safeDetails[cleanText(key, 40)] =
          cleanText(value, 250);
      }
    }

    if (!Object.keys(safeDetails).length) {
      return res.status(400).json({
        error: "Enter valid payout account details."
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      await client.query(
        `SELECT id FROM users
         WHERE id = $1
         FOR UPDATE`,
        [req.session.user.id]
      );

      const balanceResult = await client.query(
        `SELECT COALESCE(SUM(amount), 0) AS balance
         FROM wallet_transactions
         WHERE tutor_id = $1
           AND status = 'available'`,
        [req.session.user.id]
      );

      const balance = Number(balanceResult.rows[0].balance);

      if (amount > balance) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error: "Your withdrawal exceeds your available USD balance.",
          availableBalance: balance
        });
      }

      const reference = makeReference("WITHDRAWAL");

      await client.query(
        `INSERT INTO withdrawal_requests
         (tutor_id, amount, currency, method,
          account_details, status, reference)
         VALUES ($1,$2,'USD',$3,$4,'pending',$5)`,
        [
          req.session.user.id,
          amount,
          method,
          JSON.stringify(safeDetails),
          reference
        ]
      );

      await client.query(
        `INSERT INTO wallet_transactions
         (tutor_id, transaction_type, amount, currency,
          status, reference, description)
         VALUES ($1,'withdrawal_reservation',$2,'USD',
                 'available',$3,$4)`,
        [
          req.session.user.id,
          -amount,
          reference,
          "Funds reserved for a pending withdrawal request."
        ]
      );

      await client.query("COMMIT");

      res.status(201).json({
        message: "Your withdrawal request has been submitted for review. No money has been sent yet.",
        reference,
        status: "pending"
      });

    } catch (error) {
      await client.query("ROLLBACK");

      console.error("Withdrawal request error:", error.message);

      res.status(500).json({
        error: "Unable to submit your withdrawal request."
      });

    } finally {
      client.release();
    }
  }
);

// =====================================================
// UNKNOWN API ROUTES
// =====================================================

app.use("/api", (req, res) => {
  res.status(404).json({
    error: "API endpoint not found."
  });
});

// =====================================================
// START SERVER
// =====================================================

initDb()
  .then(() => {
    retryPendingMpesaCallbacks();

    setInterval(retryPendingMpesaCallbacks, 30000);

    app.listen(port, () => {
      console.log(
        "Teach & Earn running on port " + port
      );

      console.log(
        "M-Pesa environment: " + DARAJA_ENV
      );
    });
  })
  .catch(error => {
    console.error("Database initialization failed:", error);
    process.exit(1);
  });
