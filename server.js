
const express = require("express");
const path = require("path");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const connectPgSimple = require("connect-pg-simple");
const { pool, initDb } = require("./db");

const PgSession = connectPgSimple(session);
const app = express();
const port = process.env.PORT || 3000;
const SESSION_LIFETIME = 7 * 24 * 60 * 60 * 1000;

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
// AUTHENTICATION HELPERS
// =====================================================

function requireLogin(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: "Please log in first."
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

function cleanText(value, maxLength = 500) {
  return String(value || "").trim().slice(0, maxLength);
}

function validId(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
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
    profileDescription
  } = req.body || {};

  const name = cleanText(fullName, 150);
  const normalizedEmail = cleanText(email, 255).toLowerCase();
  const userRole = cleanText(role, 20).toLowerCase();
  const userCountry = cleanText(country, 100);
  const userPhone = cleanText(phone, 30);

  if (!name) {
    return res.status(400).json({
      error: "Enter your full name."
    });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return res.status(400).json({
      error: "Enter a valid email address."
    });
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

  const languageList = Array.isArray(languages)
    ? languages.map(item => cleanText(item, 50))
        .filter(Boolean).slice(0, 20)
    : [];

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
         (user_id, languages, hourly_rate, profile_description)
         VALUES ($1, $2, $3, $4)`,
        [
          user.id,
          languageList,
          rate,
          cleanText(profileDescription, 2000)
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
      user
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
       FROM users WHERE email = $1`,
      [email]
    );

    if (result.rows.length === 0) {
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

      req.session.save(saveError => {
        if (saveError) {
          console.error("Session save error:", saveError);
          return res.status(500).json({
            error: "Unable to save your login session."
          });
        }

        return res.json({
          message: "Login successful.",
          user: req.session.user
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
// CHECK LOGIN
// =====================================================

app.get("/api/me", (req, res) => {
  if (!req.session.user) {
    return res.json({ loggedIn: false });
  }

  res.json({
    loggedIn: true,
    user: req.session.user
  });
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
// MARKETPLACE: REAL AND PRACTICE LEARNER PROFILES
// =====================================================

app.get("/api/marketplace", async (req, res) => {
  try {
    const subject = cleanText(req.query.subject, 150);
    const country = cleanText(req.query.country, 100);
    const minBudget = req.query.minBudget === ""
      ? null : Number(req.query.minBudget);
    const maxBudget = req.query.maxBudget === ""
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
// LEARNER CREATES A REAL REQUEST FOR A TEACHER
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

    const languageList = Array.isArray(languages)
      ? languages.map(item => cleanText(item, 50))
          .filter(Boolean).slice(0, 20)
      : [];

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
// TEACHER SENDS AN OFFER
// type must be "real" or "sample"
// =====================================================

app.post(
  "/api/marketplace/:type/:id/offer",
  requireTutor,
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
// SAVE A LEARNER PROFILE
// =====================================================

app.post("/api/saved-learners", requireTutor, async (req, res) => {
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

app.get("/api/saved-learners", requireTutor, async (req, res) => {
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

app.delete("/api/saved-learners/:id", requireTutor, async (req, res) => {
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

    res.json({ message: "Learner removed from saved list." });

  } catch (error) {
    console.error("Remove saved learner error:", error.message);
    res.status(500).json({
      error: "Unable to remove saved learner."
    });
  }
});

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

    res.json({ message: "Notification marked as read." });

  } catch (error) {
    console.error("Notification update error:", error.message);
    res.status(500).json({
      error: "Unable to update notification."
    });
  }
});

// =====================================================
// BASIC AUTOMATIC MATCHING
// Matches teacher budget with learner budget.
// This is rule-based matching, not AI.
// =====================================================

app.get("/api/matches", requireTutor, async (req, res) => {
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
// M-PESA PAYMENT CONFIGURATION
// =====================================================

const required = [
  "DARAJA_CONSUMER_KEY",
  "DARAJA_CONSUMER_SECRET",
  "DARAJA_SHORTCODE",
  "DARAJA_PASSKEY",
  "CALLBACK_URL"
];

function configCheck() {
  const missing = required.filter(key => !process.env[key]);

  if (missing.length) {
    throw new Error(
      "Server payment setup is incomplete. Missing: " +
      missing.join(", ")
    );
  }
}

function normalizePhone(value) {
  let phone = String(value || "").replace(/\s+/g, "");

  if (phone.startsWith("+")) {
    phone = phone.slice(1);
  }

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

async function getToken() {
  const auth = Buffer.from(
    `${process.env.DARAJA_CONSUMER_KEY}:${process.env.DARAJA_CONSUMER_SECRET}`
  ).toString("base64");

  const response = await fetch(
    "https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
    {
      headers: {
        Authorization: `Basic ${auth}`
      }
    }
  );

  const data = await response.json();

  if (!response.ok || !data.access_token) {
    throw new Error("Unable to authenticate with Safaricom Daraja.");
  }

  return data.access_token;
}

// =====================================================
// M-PESA STK PUSH
// =====================================================

app.post("/api/stkpush", async (req, res) => {
  try {
    configCheck();

    const phone = normalizePhone(req.body.phone);
    const amount = Math.floor(Number(req.body.amount));

    if (!Number.isFinite(amount) || amount < 1 || amount > 150000) {
      return res.status(400).json({
        error: "Enter an amount between KES 1 and KES 150,000."
      });
    }

    const token = await getToken();

    const timestamp = new Date()
      .toISOString()
      .replace(/[-T:.Z]/g, "")
      .slice(0, 14);

    const shortcode = process.env.DARAJA_SHORTCODE;

    const password = Buffer.from(
      shortcode + process.env.DARAJA_PASSKEY + timestamp
    ).toString("base64");

    const payload = {
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType:
        process.env.DARAJA_TRANSACTION_TYPE ||
        "CustomerPayBillOnline",
      Amount: amount,
      PartyA: phone,
      PartyB: process.env.DARAJA_PARTY_B || shortcode,
      PhoneNumber: phone,
      CallBackURL: process.env.CALLBACK_URL,
      AccountReference: (
        process.env.ACCOUNT_REFERENCE || "Teach and Earn"
      ).slice(0, 12),
      TransactionDesc: "Teach and Earn payment"
    };

    const response = await fetch(
      "https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      }
    );

    const data = await response.json();

    if (!response.ok || data.ResponseCode !== "0") {
      return res.status(400).json({
        error:
          data.errorMessage ||
          data.ResponseDescription ||
          "Safaricom did not accept the payment request."
      });
    }

    res.json({
      message: "M-Pesa prompt sent. Check your phone and enter your M-Pesa PIN.",
      checkoutRequestId: data.CheckoutRequestID
    });

  } catch (error) {
    console.error("M-Pesa error:", error.message);
    res.status(500).json({
      error: error.message || "Payment request failed."
    });
  }
});

// =====================================================
// M-PESA CALLBACK
// =====================================================

app.post("/api/mpesa/callback", (req, res) => {
  console.log(
    "M-Pesa callback received:",
    JSON.stringify(req.body)
  );

  res.json({
    ResultCode: 0,
    ResultDesc: "Accepted"
  });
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
// START SERVER AFTER DATABASE INITIALIZATION
// =====================================================

initDb()
  .then(() => {
    app.listen(port, () => {
      console.log(`Teach & Earn running on port ${port}`);
    });
  })
  .catch(error => {
    console.error("Database initialization failed:", error);
    process.exit(1);
  });

