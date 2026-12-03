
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

// Render runs behind a proxy. This must be set before session middleware.
app.set("trust proxy", 1);

app.use(express.json({ limit: "20kb" }));

// SESSION CONFIGURATION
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

// REGISTER A TUTOR OR LEARNER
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

  const name = String(fullName || "").trim();
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const userRole = String(role || "").trim().toLowerCase();
  const userCountry = String(country || "").trim();
  const userPhone = String(phone || "").trim();

  if (!name || name.length > 150) {
    return res.status(400).json({
      error: "Enter your full name (maximum 150 characters)."
    });
  }

  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) ||
    normalizedEmail.length > 255
  ) {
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
      error: "Your password must be at least 8 characters and no more than 72 bytes."
    });
  }

  if (!["tutor", "learner"].includes(userRole)) {
    return res.status(400).json({
      error: "Choose either tutor or learner."
    });
  }

  if (userCountry.length > 100 || userPhone.length > 30) {
    return res.status(400).json({
      error: "Country or phone number is too long."
    });
  }

  const languageList = Array.isArray(languages)
    ? languages.map(item => String(item).trim()).filter(Boolean).slice(0, 20)
    : [];

  let rate = null;

  if (userRole === "tutor" && hourlyRate !== undefined && hourlyRate !== "") {
    rate = Number(hourlyRate);

    if (!Number.isFinite(rate) || rate <= 0 || rate > 1000000) {
      return res.status(400).json({
        error: "Enter a valid positive hourly rate."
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
          String(profileDescription || "").trim().slice(0, 2000)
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

// USER LOGIN
app.post("/api/login", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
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

    req.session.regenerate((err) => {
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

      req.session.save((saveError) => {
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

    return res.status(500).json({
      error: "Login failed. Please try again."
    });
  }
});

// CHECK CURRENT LOGIN
app.get("/api/me", (req, res) => {
  if (!req.session.user) {
    return res.json({
      loggedIn: false
    });
  }

  res.json({
    loggedIn: true,
    user: req.session.user
  });
});

// USER LOGOUT
app.post("/api/logout", (req, res) => {
  req.session.destroy((err) => {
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

// M-PESA PAYMENT CONFIGURATION
const required = [
  "DARAJA_CONSUMER_KEY",
  "DARAJA_CONSUMER_SECRET",
  "DARAJA_SHORTCODE",
  "DARAJA_PASSKEY",
  "CALLBACK_URL"
];

function configCheck() {
  const missing = required.filter(k => !process.env[k]);

  if (missing.length) {
    throw new Error(
      "Server payment setup is incomplete. Missing: " +
      missing.join(", ")
    );
  }
}

function normalizePhone(value) {
  let p = String(value || "").replace(/\s+/g, "");

  if (p.startsWith("+")) p = p.slice(1);
  if (p.startsWith("0")) p = "254" + p.slice(1);

  if (!/^254[17]\d{8}$/.test(p)) {
    throw new Error(
      "Enter a valid Kenyan M-Pesa number, e.g. 0712345678."
    );
  }

  return p;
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

// M-PESA STK PUSH
app.post("/api/stkpush", async (req, res) => {
  try {
    configCheck();

    const phone = normalizePhone(req.body.phone);
    const amount = Math.floor(Number(req.body.amount));

    if (
      !Number.isFinite(amount) ||
      amount < 1 ||
      amount > 150000
    ) {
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

    const transactionType =
      process.env.DARAJA_TRANSACTION_TYPE ||
      "CustomerPayBillOnline";

    const payload = {
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: transactionType,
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
      message:
        "M-Pesa prompt sent. Check your phone and enter your M-Pesa PIN.",
      checkoutRequestId: data.CheckoutRequestID
    });

  } catch (err) {
    console.error("M-Pesa error:", err.message);

    res.status(500).json({
      error: err.message || "Payment request failed."
    });
  }
});

// M-PESA CALLBACK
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

// START SERVER AFTER DATABASE INITIALIZATION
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
