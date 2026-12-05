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

function requireAdmin(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({ error: "Please log in first." });
  }

  const adminIds = String(process.env.ADMIN_USER_IDS || "")
    .split(",")
    .map(value => Number(value.trim()))
    .filter(value => Number.isInteger(value) && value > 0);

  if (!adminIds.length) {
    return res.status(503).json({
      error: "Withdrawal administration is not configured on the server."
    });
  }

  if (!adminIds.includes(Number(req.session.user.id))) {
    return res.status(403).json({ error: "Administrator access is required." });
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
    const body = req.body || {};
    const email = cleanText(body.email, 255).toLowerCase();
    const password = body.password;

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
    const passwordMatches = await bcrypt.compare(password, user.password_hash);

    if (!passwordMatches) {
      return res.status(401).json({
        error: "Incorrect email or password."
      });
    }

    const sessionUser = {
      id: user.id,
      full_name: user.full_name,
      email: user.email,
      country: user.country,
      role: user.role
    };

    await new Promise((resolve, reject) => {
      req.session.regenerate(error => {
        if (error) return reject(error);
        req.session.user = sessionUser;
        req.session.save(saveError => {
          if (saveError) return reject(saveError);
          resolve();
        });
      });
    });

    res.set("Cache-Control", "no-store");
    return res.json({
      message: "Login successful.",
      user: sessionUser
    });

  } catch (error) {
    console.error("Login error:", error.message);
    return res.status(500).json({
      error: "Unable to log in right now. Please try again."
    });
  }
});

app.get("/api/me", (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.json({
    loggedIn: Boolean(req.session && req.session.user),
    user: req.session && req.session.user ? req.session.user : null
  });
});

app.post("/api/logout", (req, res) => {
  const cookieOptions = {
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "lax"
  };

  if (!req.session) {
    res.clearCookie("teachEarn.sid", cookieOptions);
    return res.json({ message: "Logged out successfully." });
  }

  req.session.destroy(error => {
    res.clearCookie("teachEarn.sid", cookieOptions);
    if (error) {
      console.error("Logout error:", error.message);
      return res.status(500).json({
        error: "Unable to log out. Please try again."
      });
    }
    return res.json({ message: "Logged out successfully." });
  });
});

app.post(
  "/api/learner/lesson-requests",
  requireLearner,
  async (req, res) => {
    const body = req.body || {};
    const tutorId = validId(body.tutorId || body.teacherId);
    const language = cleanText(body.language, 100);

    if (!tutorId || !language) {
      return res.status(400).json({
        error: "Choose a teacher and enter the language you want to learn."
      });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const tutorResult = await client.query(
        "SELECT id FROM users WHERE id = $1 AND role = 'tutor'",
        [tutorId]
      );

      if (!tutorResult.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Teacher account not found." });
      }

      if (Number(tutorId) === Number(req.session.user.id)) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: "You cannot send a lesson request to your own account."
        });
      }

      const result = await client.query(
        `INSERT INTO tutor_lesson_requests
         (learner_id, tutor_id, language, learning_goals,
          preferred_schedule, message)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, learner_id, tutor_id, language,
                   learning_goals, preferred_schedule, message,
                   status, created_at, updated_at`,
        [
          req.session.user.id,
          tutorId,
          language,
          cleanText(body.learningGoals || body.learning_goals, 2000),
          cleanText(body.preferredSchedule || body.preferred_schedule, 500),
          cleanText(body.message, 2000)
        ]
      );

      const lessonRequest = result.rows[0];

      await client.query(
        `INSERT INTO notifications
         (user_id, title, message, notification_type, related_id)
         VALUES ($1,$2,$3,$4,$5)`,
        [
          tutorId,
          "New lesson request",
          "A learner has requested lessons in " + language + ". Log in to review the request.",
          "lesson_request",
          lessonRequest.id
        ]
      );

      await client.query("COMMIT");
      return res.status(201).json({
        message: "Your lesson request has been sent to the teacher.",
        request: lessonRequest
      });

    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Direct lesson request error:", error.message);
      return res.status(500).json({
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
      `SELECT COUNT(*)::integer AS count
       FROM learner_requests lr
       JOIN users u ON u.id = lr.learner_id
       WHERE lr.active = TRUE
         AND ($1::text IS NULL OR lr.subject ILIKE '%' || $1 || '%')
         AND ($2::text IS NULL OR COALESCE(lr.country, u.country) ILIKE '%' || $2 || '%')
         AND ($3::numeric IS NULL OR lr.budget >= $3)
         AND ($4::numeric IS NULL OR lr.budget <= $4)`,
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
      // Genuine learner details are never returned by the public preview endpoint.
      realLearners: [],
      realLearnerCount: Number(realResult.rows[0].count || 0),
      practiceProfiles: sampleResult.rows,
      message: "Genuine learner requests are protected. Public previews contain fictional practice profiles."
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
  const usageClient = await pool.connect();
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
      `SELECT lr.id, u.full_name, lr.subject,
              COALESCE(lr.country,u.country) AS country,
              lr.budget, lr.currency, lr.availability,
              lr.preferred_schedule, 'real' AS profile_type
       FROM learner_requests lr
       JOIN users u ON u.id = lr.learner_id
       WHERE lr.active = TRUE
         AND ($1::numeric IS NULL OR lr.budget IS NULL OR lr.budget >= $1)
       ORDER BY lr.created_at DESC
       LIMIT 50`,
      [tutorRate]
    );

    const practiceMatches = await pool.query(
      `SELECT id, full_name, subject, country, budget, currency,
              availability, preferred_schedule, photo_url,
              'sample' AS profile_type, TRUE AS is_sample
       FROM demo_learner_requests
       WHERE active = TRUE
         AND ($1::numeric IS NULL OR budget >= $1)
       ORDER BY created_at DESC
       LIMIT 50`,
      [tutorRate]
    );

    const allMatches = [...realMatches.rows, ...practiceMatches.rows];
    const dailyLimit = Math.max(0, Number(req.membership.daily_limit) || 0);
    const tutorId = req.session.user.id;
    const todaySql = "(NOW() AT TIME ZONE 'Africa/Nairobi')::date";

    await usageClient.query("BEGIN");
    await usageClient.query(
      `INSERT INTO tutor_daily_usage (tutor_id, usage_date, matches_used)
       VALUES ($1, ${todaySql}, 0)
       ON CONFLICT (tutor_id, usage_date) DO NOTHING`,
      [tutorId]
    );

    const usageResult = await usageClient.query(
      `SELECT matches_used FROM tutor_daily_usage
       WHERE tutor_id = $1 AND usage_date = ${todaySql}
       FOR UPDATE`,
      [tutorId]
    );
    const usedToday = Number(usageResult.rows[0].matches_used || 0);
    const remainingToday = Math.max(0, dailyLimit - usedToday);

    const seenResult = await usageClient.query(
      `SELECT request_type, request_id
       FROM tutor_daily_match_views
       WHERE tutor_id = $1 AND usage_date = ${todaySql}`,
      [tutorId]
    );
    const seen = new Set(
      seenResult.rows.map(row => row.request_type + ":" + row.request_id)
    );
    const unseen = allMatches.filter(
      match => !seen.has(match.profile_type + ":" + match.id)
    );
    const newlySelected = unseen.slice(0, remainingToday);
    const newlySelectedKeys = new Set(
      newlySelected.map(match => match.profile_type + ":" + match.id)
    );
    const selectedMatches = allMatches.filter(match =>
      seen.has(match.profile_type + ":" + match.id) ||
      newlySelectedKeys.has(match.profile_type + ":" + match.id)
    );

    for (const match of newlySelected) {
      await usageClient.query(
        `INSERT INTO tutor_daily_match_views
         (tutor_id, usage_date, request_type, request_id)
         VALUES ($1, ${todaySql}, $2, $3)
         ON CONFLICT DO NOTHING`,
        [tutorId, match.profile_type, match.id]
      );
    }

    if (newlySelected.length) {
      await usageClient.query(
        `UPDATE tutor_daily_usage
         SET matches_used = matches_used + $2, updated_at = NOW()
         WHERE tutor_id = $1 AND usage_date = ${todaySql}`,
        [tutorId, newlySelected.length]
      );
    }

    await usageClient.query("COMMIT");
    const finalUsed = usedToday + newlySelected.length;
    return res.json({
      realMatches: selectedMatches.filter(match => match.profile_type === "real"),
      practiceMatches: selectedMatches.filter(match => match.profile_type === "sample"),
      dailyLimit,
      usedToday: finalUsed,
      remainingToday: Math.max(0, dailyLimit - finalUsed),
      matchingRule: "The daily limit counts each learner profile once per Nairobi calendar day. Refreshing the page does not use another match."
    });
  } catch (error) {
    await usageClient.query("ROLLBACK").catch(() => {});
    console.error("Matching error:", error.message);
    return res.status(500).json({ error: "Unable to find matches." });
  } finally {
    usageClient.release();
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
// =====================================================

const DARAJA_ENV = (process.env.DARAJA_ENV || "sandbox").toLowerCase();
const DARAJA_BASE_URL = DARAJA_ENV === "production"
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
  const missing = requiredPaymentSettings.filter(key => !process.env[key]);
  if (missing.length) {
    throw new Error("Missing M-Pesa environment variables: " + missing.join(", "));
  }
  if (!["sandbox", "production"].includes(DARAJA_ENV)) {
    throw new Error("DARAJA_ENV must be sandbox or production.");
  }
  if (!/^https:\/\//i.test(process.env.CALLBACK_URL)) {
    throw new Error("CALLBACK_URL must be a public HTTPS address.");
  }
  const transactionType = process.env.DARAJA_TRANSACTION_TYPE || "CustomerBuyGoodsOnline";
  if (!["CustomerPayBillOnline", "CustomerBuyGoodsOnline"].includes(transactionType)) {
    throw new Error("DARAJA_TRANSACTION_TYPE must be CustomerPayBillOnline or CustomerBuyGoodsOnline.");
  }
  if (transactionType === "CustomerBuyGoodsOnline" && !process.env.DARAJA_PARTY_B) {
    throw new Error("DARAJA_PARTY_B must contain your Buy Goods Till number. DARAJA_SHORTCODE must contain the Store/Head Office number.");
  }
}

function normalizePhone(value) {
  let phone = String(value || "").replace(/[\s\-()+]/g, "");
  if (phone.startsWith("+")) phone = phone.slice(1);
  if (phone.startsWith("0")) phone = "254" + phone.slice(1);
  if (!/^254[17]\d{8}$/.test(phone)) {
    throw new Error("Enter a valid Kenyan M-Pesa number, e.g. 0712345678.");
  }
  return phone;
}

function darajaTimestamp() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit",
    second: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date());
  const values = {};
  for (const part of parts) values[part.type] = part.value;
  return values.year + values.month + values.day + values.hour + values.minute + values.second;
}

async function darajaRequest(endpoint, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(DARAJA_BASE_URL + endpoint, { ...options, signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.errorMessage || data.ResponseDescription || "Safaricom Daraja request failed.");
      error.definitive = true;
      throw error;
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

async function getToken() {
  configCheck();
  const auth = Buffer.from(process.env.DARAJA_CONSUMER_KEY + ":" + process.env.DARAJA_CONSUMER_SECRET).toString("base64");
  const data = await darajaRequest("/oauth/v1/generate?grant_type=client_credentials", {
    headers: { Authorization: "Basic " + auth }
  });
  if (!data.access_token) throw new Error("Safaricom did not return an access token.");
  return data.access_token;
}

function stkPassword(timestamp) {
  return Buffer.from(process.env.DARAJA_SHORTCODE + process.env.DARAJA_PASSKEY + timestamp).toString("base64");
}

async function authorizedDarajaPost(endpoint, payload) {
  const token = await getToken();
  return darajaRequest(endpoint, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

async function queryStkStatus(checkoutRequestId) {
  const timestamp = darajaTimestamp();
  return authorizedDarajaPost("/mpesa/stkpushquery/v1/query", {
    BusinessShortCode: process.env.DARAJA_SHORTCODE,
    Password: stkPassword(timestamp),
    Timestamp: timestamp,
    CheckoutRequestID: checkoutRequestId
  });
}

// Ensure retry columns exist even if an older db.js is deployed.
async function ensureMpesaColumns() {
  await pool.query(`
    ALTER TABLE membership_payments
      ADD COLUMN IF NOT EXISTS callback_payload JSONB,
      ADD COLUMN IF NOT EXISTS callback_attempts INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS callback_last_error TEXT,
      ADD COLUMN IF NOT EXISTS callback_processed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS callback_next_retry_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS callback_processing_at TIMESTAMPTZ
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS membership_payments_callback_retry_idx
    ON membership_payments (callback_next_retry_at, created_at)
    WHERE status = 'pending' AND callback_payload IS NOT NULL
      AND callback_processed_at IS NULL
  `);
}

// =====================================================
// PACKAGE CHECKOUT - M-PESA STK PUSH
// =====================================================

app.post("/api/membership/checkout", requireTutor, async (req, res) => {
  let paymentId = null;
  try {
    configCheck();
    const packageName = cleanText(req.body && req.body.packageName, 20);
    const packageInfo = PACKAGES[packageName];
    if (!packageInfo) return res.status(400).json({ error: "Choose Basic, Plus or Premium." });
    const phone = normalizePhone(req.body && req.body.phone);
    const tutorId = req.session.user.id;

    const paymentClient = await pool.connect();
    try {
      await paymentClient.query("BEGIN");
      await paymentClient.query(
        "SELECT id FROM users WHERE id = $1 FOR UPDATE",
        [tutorId]
      );

      const activeMembershipResult = await paymentClient.query(
        `SELECT id, package_name, amount, daily_limit, starts_at, expires_at
         FROM tutor_memberships
         WHERE tutor_id = $1
           AND status = 'active'
           AND expires_at > NOW()
         ORDER BY expires_at DESC
         LIMIT 1`,
        [tutorId]
      );

      if (activeMembershipResult.rows.length) {
        await paymentClient.query("ROLLBACK");
        return res.status(409).json({
          error: "You already have an active membership.",
          membership: activeMembershipResult.rows[0]
        });
      }

      const pendingCheck = await paymentClient.query(
        `SELECT id, created_at
         FROM membership_payments
         WHERE tutor_id = $1 AND status = 'pending'
         LIMIT 1`,
        [tutorId]
      );

      if (pendingCheck.rows.length) {
        await paymentClient.query("ROLLBACK");
        return res.status(409).json({
          error: "You already have a payment awaiting confirmation. Check your M-Pesa phone or contact support before starting another payment."
        });
      }

      const pending = await paymentClient.query(
        `INSERT INTO membership_payments
         (tutor_id, package_name, amount_kes, phone, status)
         VALUES ($1,$2,$3,$4,'pending')
         RETURNING id`,
        [tutorId, packageName, packageInfo.amount, phone]
      );
      paymentId = pending.rows[0].id;

      await paymentClient.query("COMMIT");
    } catch (lockError) {
      await paymentClient.query("ROLLBACK").catch(() => {});
      throw lockError;
    } finally {
      paymentClient.release();
    }

    const timestamp = darajaTimestamp();
    const payload = {
      BusinessShortCode: process.env.DARAJA_SHORTCODE,
      Password: stkPassword(timestamp),
      Timestamp: timestamp,
      TransactionType: process.env.DARAJA_TRANSACTION_TYPE || "CustomerBuyGoodsOnline",
      Amount: packageInfo.amount,
      PartyA: phone,
      PartyB: process.env.DARAJA_PARTY_B || process.env.DARAJA_SHORTCODE,
      PhoneNumber: phone,
      CallBackURL: process.env.CALLBACK_URL,
      AccountReference: "TeachEarn",
      TransactionDesc: packageName + " plan"
    };

    const data = await authorizedDarajaPost("/mpesa/stkpush/v1/processrequest", payload);
    if (String(data.ResponseCode) !== "0" || !data.CheckoutRequestID) {
      await pool.query(`UPDATE membership_payments SET status='failed' WHERE id=$1`, [paymentId]);
      return res.status(400).json({ error: data.ResponseDescription || "Safaricom did not accept the payment request." });
    }

    await pool.query(
      `UPDATE membership_payments SET merchant_request_id=$1, checkout_request_id=$2 WHERE id=$3`,
      [data.MerchantRequestID || null, data.CheckoutRequestID, paymentId]
    );

    return res.status(202).json({
      message: "M-Pesa prompt sent. Check your phone and enter your PIN.",
      packageName, amount: packageInfo.amount, currency: "KES",
      checkoutRequestId: data.CheckoutRequestID, paymentStatus: "pending"
    });
  } catch (error) {
    // A network timeout can happen after Safaricom has accepted the request.
    // Keep the record pending; never tell the user it failed or permit a duplicate charge.
    console.error("M-Pesa checkout error:", error.message);
    if (paymentId && error.definitive) {
      await pool.query(`UPDATE membership_payments SET status='failed' WHERE id=$1 AND status='pending'`, [paymentId]).catch(() => {});
    }
    return res.status(error.definitive ? 400 : 503).json({
      error: error.definitive
        ? (error.message || "Safaricom could not start the payment.")
        : "We could not confirm whether Safaricom received the request. Check your M-Pesa phone and do not immediately try again. If a prompt arrived, approve it; otherwise wait a few minutes before retrying."
    });
  }
});

// =====================================================
// ACTIVATE A VERIFIED MEMBERSHIP (TRANSACTIONAL + IDEMPOTENT)
// =====================================================

async function activateVerifiedPayment(checkoutRequestId, receiptNumber, verifiedAmount) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const paymentResult = await client.query(
      `SELECT * FROM membership_payments WHERE checkout_request_id=$1 FOR UPDATE`,
      [checkoutRequestId]
    );
    if (!paymentResult.rows.length) throw new Error("Payment record not found for this Safaricom reference.");
    const payment = paymentResult.rows[0];
    if (payment.status === "success" && payment.membership_id) {
      await client.query("COMMIT");
      return true;
    }

    const packageInfo = PACKAGES[payment.package_name];
    if (!packageInfo || Number(payment.amount_kes) !== packageInfo.amount || Number(verifiedAmount) !== packageInfo.amount) {
      throw new Error("Verified M-Pesa amount does not match the selected package.");
    }
    if (!receiptNumber) throw new Error("Safaricom receipt number is missing.");

    const duplicate = await client.query(
      `SELECT id FROM membership_payments WHERE mpesa_receipt_number=$1 AND id<>$2 LIMIT 1`,
      [receiptNumber, payment.id]
    );
    if (duplicate.rows.length) throw new Error("This M-Pesa receipt has already been used.");

    // Serialize membership activations for the same teacher.
    await client.query(`SELECT id FROM users WHERE id=$1 FOR UPDATE`, [payment.tutor_id]);
    await client.query(`UPDATE tutor_memberships SET status='expired' WHERE tutor_id=$1 AND status='active'`, [payment.tutor_id]);

    const membershipResult = await client.query(
      `INSERT INTO tutor_memberships
       (tutor_id, package_name, amount, daily_limit, status, starts_at, expires_at)
       VALUES ($1,$2,$3,$4,'active',NOW(),NOW()+INTERVAL '30 days') RETURNING id`,
      [payment.tutor_id, payment.package_name, payment.amount_kes, packageInfo.dailyLimit]
    );
    const membershipId = membershipResult.rows[0].id;

    await client.query(
      `UPDATE membership_payments SET status='success', mpesa_receipt_number=$2,
       membership_id=$3, verified_at=NOW(), callback_last_error=NULL,
       callback_processed_at=NOW(), callback_next_retry_at=NULL,
       callback_processing_at=NULL WHERE id=$1`,
      [payment.id, receiptNumber, membershipId]
    );

    // This is a one-time registration reward; only a locked reward is unlocked.
    await client.query(
      `UPDATE wallet_transactions SET status='available',
       description='One-time $3 teacher membership reward. Unlocked after first verified package payment.'
       WHERE tutor_id=$1 AND transaction_type='membership_reward' AND status='locked'`,
      [payment.tutor_id]
    );

    await client.query(
      `INSERT INTO notifications (user_id,title,message,notification_type,related_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [payment.tutor_id, "Membership activated",
       "Your " + payment.package_name + " membership is active. Your $3 membership reward is now available.",
       "membership_activated", membershipId]
    );
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
// =====================================================
// CALLBACK PROCESSING + AUTOMATIC RETRIES
// =====================================================

async function processMpesaCallback(body) {
  const callback = body && body.Body && body.Body.stkCallback;
  if (!callback || !callback.CheckoutRequestID) throw new Error("Invalid M-Pesa callback format.");
  const checkoutRequestId = String(callback.CheckoutRequestID);

  const result = await pool.query(`SELECT * FROM membership_payments WHERE checkout_request_id=$1`, [checkoutRequestId]);
  if (!result.rows.length) throw new Error("Payment record not found for callback.");
  const payment = result.rows[0];
  if (payment.status === "success" && payment.membership_id) return true;

  if (String(callback.ResultCode) !== "0") {
    await pool.query(
      `UPDATE membership_payments SET status='failed', callback_processed_at=NOW(),
       callback_last_error=$2, callback_next_retry_at=NULL,
       callback_processing_at=NULL
       WHERE checkout_request_id=$1 AND status='pending'`,
      [checkoutRequestId, cleanText(callback.ResultDesc || "Customer did not complete the M-Pesa payment.", 500)]
    );
    return true;
  }

  const items = callback.CallbackMetadata && callback.CallbackMetadata.Item;
  const metadata = Array.isArray(items) ? items : [];
  const getValue = name => {
    const found = metadata.find(item => item && item.Name === name);
    return found ? found.Value : null;
  };
  const amount = Number(getValue("Amount"));
  const receipt = String(getValue("MpesaReceiptNumber") || "");
  const phone = getValue("PhoneNumber");

  if (!Number.isFinite(amount) || amount !== Number(payment.amount_kes)) throw new Error("Callback amount does not match the package price.");
  if (phone && String(phone) !== String(payment.phone)) throw new Error("Callback phone number does not match the payment record.");
  if (!receipt) throw new Error("Callback does not contain an M-Pesa receipt number.");

  const verification = await queryStkStatus(checkoutRequestId);
  if (String(verification.ResponseCode) !== "0" || String(verification.ResultCode) !== "0") {
    throw new Error(verification.ResultDesc || "Safaricom has not confirmed this payment yet.");
  }

  const activated = await activateVerifiedPayment(checkoutRequestId, receipt, amount);
  if (!activated) throw new Error("Verified payment could not be activated; it will be retried.");
  return true;
}

async function handleStoredCallback(checkoutRequestId, body) {
  // Atomic claim prevents the live callback and retry worker processing the
  // same successful payment at the same time.
  const claim = await pool.query(
    `UPDATE membership_payments
     SET callback_processing_at = NOW()
     WHERE checkout_request_id = $1
       AND status = 'pending'
       AND callback_processed_at IS NULL
       AND (
         callback_processing_at IS NULL
         OR callback_processing_at < NOW() - INTERVAL '2 minutes'
       )
     RETURNING id`,
    [checkoutRequestId]
  );

  if (!claim.rows.length) return false;

  try {
    await processMpesaCallback(body);
    await pool.query(
      `UPDATE membership_payments
       SET callback_processed_at = NOW(),
           callback_last_error = NULL,
           callback_next_retry_at = NULL,
           callback_processing_at = NULL
       WHERE checkout_request_id = $1 AND status = 'pending'`,
      [checkoutRequestId]
    );
    return true;
  } catch (error) {
    console.error("M-Pesa callback processing error:", error.message);
    await pool.query(
      `UPDATE membership_payments
       SET callback_attempts = callback_attempts + 1,
           callback_last_error = $2,
           callback_next_retry_at = NOW()
             + LEAST(POWER(2, LEAST(callback_attempts, 6)) * 15, 900)::double precision
               * INTERVAL '1 second',
           callback_processing_at = NULL
       WHERE checkout_request_id = $1
         AND status = 'pending'
         AND callback_processed_at IS NULL`,
      [checkoutRequestId, cleanText(error.message, 1000)]
    ).catch(dbError => console.error("Could not schedule callback retry:", dbError.message));
    return false;
  }
}

app.post("/api/mpesa/callback", async (req, res) => {
  const body = req.body;
  const callback = body && body.Body && body.Body.stkCallback;
  const checkoutRequestId = callback && callback.CheckoutRequestID;
  if (!checkoutRequestId) {
    // Safaricom expects a quick acknowledgement; malformed payload is logged.
    console.error("Received M-Pesa callback without CheckoutRequestID.");
    return res.status(200).json({ ResultCode: 0, ResultDesc: "Accepted" });
  }

  try {
    const saved = await pool.query(
      `UPDATE membership_payments SET callback_payload=$2::jsonb,
       callback_attempts=0, callback_last_error=NULL,
       callback_processed_at=NULL, callback_next_retry_at=NOW(),
       callback_processing_at=NULL
       WHERE checkout_request_id=$1 AND status='pending' RETURNING id`,
      [String(checkoutRequestId), JSON.stringify(body)]
    );
    if (!saved.rows.length) {
      const existing = await pool.query(
        `SELECT status FROM membership_payments WHERE checkout_request_id=$1`,
        [String(checkoutRequestId)]
      );
      if (!existing.rows.length) console.error("M-Pesa callback reference not found:", checkoutRequestId);
    }
    res.status(200).json({ ResultCode: 0, ResultDesc: "Accepted" });
    if (saved.rows.length) handleStoredCallback(String(checkoutRequestId), body);
  } catch (error) {
    console.error("Could not store M-Pesa callback:", error.message);
    // Do not acknowledge a callback that could not be persisted. A non-2xx
    // response lets the provider or operations team detect the delivery failure.
    return res.status(500).json({ ResultCode: 1, ResultDesc: "Callback could not be stored." });
  }
});

async function retryPendingMpesaCallbacks() {
  try {
    const due = await pool.query(
      `SELECT checkout_request_id, callback_payload FROM membership_payments
       WHERE status='pending' AND callback_payload IS NOT NULL
         AND callback_processed_at IS NULL
         AND (callback_next_retry_at IS NULL OR callback_next_retry_at<=NOW())
       ORDER BY created_at ASC LIMIT 20`
    );
    for (const row of due.rows) {
      await handleStoredCallback(row.checkout_request_id, row.callback_payload);
    }
  } catch (error) {
    console.error("M-Pesa callback retry worker error:", error.message);
  }
}

// =====================================================
// PAYMENT STATUS
// =====================================================

app.get("/api/membership/payment-status/:checkoutRequestId", requireTutor, async (req, res) => {
  try {
    const checkoutRequestId = cleanText(req.params.checkoutRequestId, 150);
    const result = await pool.query(
      `SELECT package_name, amount_kes, status, mpesa_receipt_number, verified_at
       FROM membership_payments WHERE checkout_request_id=$1 AND tutor_id=$2`,
      [checkoutRequestId, req.session.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: "Payment record not found." });
    const payment = result.rows[0];
    const membership = await getMembership(req.session.user.id);
    return res.json({ payment, membershipActive: Boolean(membership), membership });
  } catch (error) {
    console.error("Payment status error:", error.message);
    return res.status(500).json({ error: "Unable to check payment status." });
  }
});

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
// ADMIN WITHDRAWAL REVIEW
// ADMIN_USER_IDS is a comma-separated list of trusted user IDs.
// Mark a request paid only after the real transfer has been made.
// =====================================================

app.get("/api/admin/withdrawals", requireAdmin, async (req, res) => {
  try {
    const requestedStatus = cleanText(req.query.status, 20).toLowerCase();
    const allowedStatuses = ["pending", "approved", "paid", "rejected", "cancelled"];
    if (requestedStatus && !allowedStatuses.includes(requestedStatus)) {
      return res.status(400).json({ error: "Invalid withdrawal status filter." });
    }

    const result = await pool.query(
      `SELECT
         wr.id, wr.tutor_id, u.full_name AS tutor_name, u.email AS tutor_email,
         wr.amount, wr.currency, wr.method, wr.account_details, wr.status,
         wr.reference, wr.admin_note, wr.created_at, wr.updated_at
       FROM withdrawal_requests wr
       JOIN users u ON u.id = wr.tutor_id
       WHERE ($1::text IS NULL OR wr.status = $1)
       ORDER BY wr.created_at ASC
       LIMIT 200`,
      [requestedStatus || null]
    );

    return res.json({ withdrawals: result.rows });
  } catch (error) {
    console.error("Admin withdrawal list error:", error.message);
    return res.status(500).json({ error: "Unable to load withdrawal requests." });
  }
});

app.patch("/api/admin/withdrawals/:id", requireAdmin, async (req, res) => {
  const withdrawalId = validId(req.params.id);
  const nextStatus = cleanText(req.body && req.body.status, 20).toLowerCase();
  const adminNote = cleanText(req.body && req.body.adminNote, 1000);

  if (!withdrawalId) {
    return res.status(400).json({ error: "Invalid withdrawal request." });
  }
  if (!["approved", "rejected", "paid"].includes(nextStatus)) {
    return res.status(400).json({
      error: "Choose approved, rejected or paid."
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const selected = await client.query(
      `SELECT id, tutor_id, amount, currency, reference, status
       FROM withdrawal_requests
       WHERE id = $1
       FOR UPDATE`,
      [withdrawalId]
    );

    if (!selected.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Withdrawal request not found." });
    }

    const withdrawal = selected.rows[0];
    const allowed =
      (nextStatus === "approved" && withdrawal.status === "pending") ||
      (nextStatus === "rejected" && ["pending", "approved"].includes(withdrawal.status)) ||
      (nextStatus === "paid" && withdrawal.status === "approved");

    if (!allowed) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: "That withdrawal status change is not allowed."
      });
    }

    if (nextStatus === "rejected") {
      await client.query(
        `INSERT INTO wallet_transactions
         (tutor_id, transaction_type, amount, currency,
          status, reference, description)
         VALUES ($1, 'withdrawal_refund', $2, $3,
                 'available', $4, $5)
         ON CONFLICT (reference) DO NOTHING`,
        [
          withdrawal.tutor_id,
          withdrawal.amount,
          withdrawal.currency,
          withdrawal.reference + "-REFUND",
          "Refund of rejected withdrawal request " + withdrawal.reference
        ]
      );
    }

    const updated = await client.query(
      `UPDATE withdrawal_requests
       SET status = $1,
           admin_note = CASE WHEN $2 = '' THEN admin_note ELSE $2 END,
           updated_at = NOW()
       WHERE id = $3
       RETURNING id, tutor_id, amount, currency, method,
                 status, reference, admin_note, updated_at`,
      [nextStatus, adminNote, withdrawalId]
    );

    const notificationMessage = nextStatus === "rejected"
      ? "Your withdrawal request was rejected. The reserved wallet amount has been returned to your available balance."
      : nextStatus === "paid"
        ? "Your withdrawal request has been marked as paid."
        : "Your withdrawal request has been approved and is awaiting payment.";

    await client.query(
      `INSERT INTO notifications
       (user_id, title, message, notification_type, related_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [
        withdrawal.tutor_id,
        "Withdrawal request updated",
        notificationMessage,
        "withdrawal_update",
        withdrawalId
      ]
    );

    await client.query("COMMIT");
    return res.json({
      message: nextStatus === "paid"
        ? "Withdrawal marked as paid."
        : nextStatus === "rejected"
          ? "Withdrawal rejected and wallet funds refunded."
          : "Withdrawal approved.",
      withdrawal: updated.rows[0]
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Admin withdrawal update error:", error.message);
    return res.status(500).json({ error: "Unable to update withdrawal request." });
  } finally {
    client.release();
  }
});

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
  .then(async () => {
    await ensureMpesaColumns();
    // Recover callbacks that arrived while the service was restarting.
    setInterval(retryPendingMpesaCallbacks, 30000);
    retryPendingMpesaCallbacks();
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
