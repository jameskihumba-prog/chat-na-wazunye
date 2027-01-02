const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const connectPgSimple = require("connect-pg-simple");
const { pool, initDb } = require("./db");
const { createRegisteredAccount } = require("./register-account");
const { SPECIAL_OWNER_EMAIL } = require("./account-approval");
const adminRoutes = require("./admin");
const supportRoutes = require("./support");
const mentorshipRoutes = require("./mentorship");

const PgSession = connectPgSimple(session);
const app = express();
const port = process.env.PORT || 3000;

// Resolve application files in both Node.js hosting and Cloudflare Workers.
const APP_ROOT = globalThis.__dirname || process.cwd();

const SESSION_LIFETIME = 7 * 24 * 60 * 60 * 1000;

const PACKAGES = {
  Basic: { amount: 100, dailyLimit: 3 },
  Plus: { amount: 300, dailyLimit: 7 },
  Premium: { amount: 600, dailyLimit: 15 }
};

const REWARD_USD = 3;

// Fixed USD package prices for PayPal checkout, converted from the existing KES prices
// using the KRA reference rate published for 6 December 2026.
const PAYPAL_PACKAGE_PRICES_USD = Object.freeze({
  Basic: "0.77",
  Plus: "2.31",
  Premium: "4.61"
});

const AVAILABILITY_OPTIONS = [
  "Available on Thursdays",
  "Available on weekends",
  "Free on the evenings",
  "Am a morning person",
  "Free when you are",
  "I like to have a schedule",
  "Available next week"
];

// =====================================================
// BASIC CONFIGURATION
// =====================================================

if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET is missing from environment variables.");
}

app.set("trust proxy", 1);
app.use(express.json({ limit: "4mb" }));

// Low-risk browser security headers. No Content Security Policy is imposed here:
// the current site uses inline scripts and third-party payment integrations.
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

// Render/Node initializes the schema at runtime. On Cloudflare Workers,
// the production Neon schema is already provisioned; rerunning the full schema
// migration and demo-profile seed on every cold isolate creates a burst of
// concurrent database connections and can stall normal API requests.
app.use(async (req, res, next) => {
  if (process.env.CLOUDFLARE_WORKER === "1") return next();
  try {
    await initializeApp();
    next();
  } catch (error) {
    next(error);
  }
});

// Temporary payment pause: block new M-Pesa checkout/proof submissions.
// Keep the Daraja callback live so any already-started payment can still reconcile.
app.use((req, res, next) => {
  const requestPath = String(req.path || "").toLowerCase();
  const isMpesaCheckout = req.method === "POST" && (
    requestPath === "/api/membership/checkout" ||
    requestPath === "/api/membership/mpesa/submit-proof" ||
    (requestPath.startsWith("/api/mpesa/") && requestPath !== "/api/mpesa/callback")
  );
  if (!isMpesaCheckout) return next();
  res.set("Cache-Control", "no-store");
  return res.status(503).json({
    error: "M-Pesa payments are temporarily suspended. Please use PayPal or another available payment method."
  });
});

// Keep the original Teach & Earn hostname serving the public website.
// Do not redirect it to the admin hostname; doing so would create a redirect loop.
app.use(session({
  name: "teachEarn.sid",
  store: new PgSession({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true,
    ttl: 7 * 24 * 60 * 60,
    // Cloudflare Workers cannot keep a background pruning timer alive between requests.
    // Render keeps the existing 15-minute automatic cleanup.
    pruneSessionInterval: process.env.CLOUDFLARE_WORKER ? false : 15 * 60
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

// Record backend API activity for the administrator's activity centre.
// Request bodies, passwords, tokens, message contents and payment credentials are never stored.
app.use((req, res, next) => {
  const pathName = String(req.path || "");
  if (!pathName.startsWith("/api/") || pathName.startsWith("/api/admin/activity")) return next();
  const method = String(req.method || "GET").toUpperCase();
  const actor = req.session && req.session.user ? req.session.user : null;
  // Exclude the owner account from admin activity notifications.
  if (actor && String(actor.email || "").trim().toLowerCase() === "jameskihumba@gmail.com") return next();
  res.on("finish", () => {
    if (res.statusCode < 200) return;
    // Cloudflare's Node.js compatibility layer exposes trusted edge metadata
    // on IncomingMessage. Prefer it over request headers, which visitors can spoof.
    // On Render/other Node hosts req.cloudflare is absent, so keep the existing fallbacks.
    const edgeLocation = req.cloudflare && req.cloudflare.cf ? req.cloudflare.cf : {};
    const countryCode = String(edgeLocation.country || req.headers["x-te-edge-country"] || req.headers["cf-ipcountry"] || req.headers["x-country-code"] || "").trim().toUpperCase();
    let country = countryCode;
    if (/^[A-Z]{2}$/.test(countryCode)) {
      try {
        country = new Intl.DisplayNames(["en"], { type: "region" }).of(countryCode) || countryCode;
      } catch (_) {}
    }
    const city = String(edgeLocation.city || req.headers["x-te-edge-city"] || req.headers["cf-ipcity"] || req.headers["x-vercel-ip-city"] || req.headers["x-appengine-city"] || "").trim().slice(0,100);
    const location = [city, country].filter(Boolean).join(", ") || "Location unavailable";
    pool.query("INSERT INTO admin_activity_events(actor_user_id,actor_name,actor_email,actor_role,method,route,status_code,event_group,location) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [actor && actor.id || null, actor && actor.full_name || (actor ? "Signed-in user" : "Guest visitor"), actor && actor.email || null, actor && actor.role || "guest", method, pathName.slice(0,240), res.statusCode,
       /register|login|logout|password/i.test(pathName) ? "Accounts" : /lesson|class|booking|schedule|request/i.test(pathName) ? "Lessons & scheduling" : /payment|package|withdraw|wallet|earning/i.test(pathName) ? "Payments & earnings" : /support/i.test(pathName) ? "Support" : "Website activity", location]
    ).catch(error => console.error("Admin activity tracking:", error.message));
  });
  next();
});
// Bind each authenticated session to a random, HttpOnly browser cookie.
// A copied URL never carries this cookie; a different browser must authenticate.
const DEVICE_COOKIE = "teachEarn.device";
const DEVICE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
  maxAge: 365 * 24 * 60 * 60 * 1000
};

function hashDeviceToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

app.use((req, res, next) => {
  if (!req.session || !req.session.user) return next();
    let suppliedToken = "";
  const cookieMatch = String(req.headers.cookie || "").match(/(?:^|;\s*)teachEarn\.device=([^;]+)/);
  try { suppliedToken = cookieMatch ? decodeURIComponent(cookieMatch[1]) : ""; } catch (_) {}
  if (!suppliedToken || !req.session.deviceHash ||
      !crypto.timingSafeEqual(Buffer.from(hashDeviceToken(suppliedToken)), Buffer.from(req.session.deviceHash))) {
    // Remove the authentication data but keep the request's session object
    // available to downstream middleware and routes for this request.
    req.session.user = null;
    delete req.session.deviceHash;
    return req.session.save((error) => {
      if (error) console.error("Untrusted browser session cleanup:", error.message);
      res.clearCookie("teachEarn.sid", { httpOnly: true, secure: true, sameSite: "lax", path: "/" });
      res.clearCookie(DEVICE_COOKIE, { httpOnly: true, secure: true, sameSite: "lax", path: "/" });
      next();
    });
  }
  next();
});


// Learner accounts are limited to their own dashboard and learning experience.
 // Keep classroom access because learners reach their active lessons from the dashboard.
app.use((req, res, next) => {
  const role = String(req.session && req.session.user && req.session.user.role || "").toLowerCase();
  if (role !== "learner") return next();

  const requestedPath = String(req.path || "/").toLowerCase();
  const learnerPages = new Set([
    "/dashboard.html",
    "/learner-profile.html",
    "/tutors.html",
    "/learning-library.html",
    "/classroom.html"
  ]);

  if (requestedPath === "/" || requestedPath === "/index.html") {
    return res.redirect(302, "/dashboard.html");
  }

  // Block teacher, admin, marketing and unrelated HTML pages for learners.
  if (requestedPath.endsWith(".html") && !learnerPages.has(requestedPath)) {
    return res.redirect(302, "/dashboard.html");
  }

  // Legacy teacher-registration aliases must not expose registration to a signed-in learner.
  if (requestedPath === "/teacher-registration" || requestedPath === "/teacher-registration.html") {
    return res.redirect(302, "/dashboard.html");
  }

  next();
});

// Track signed-in teacher/learner activity once per user per EAT hour.
app.use((req,res,next)=>{const user=req.session&&req.session.user,role=String(user&&user.role||"").toLowerCase();if(!user||!user.id||!["tutor","learner"].includes(role))return next();pool.query("INSERT INTO website_hourly_user_activity(hour_start,user_id,role,last_activity) VALUES(date_trunc('hour',NOW() AT TIME ZONE 'Africa/Nairobi'),$1,$2,NOW()) ON CONFLICT(hour_start,user_id) DO UPDATE SET role=EXCLUDED.role,last_activity=NOW() WHERE website_hourly_user_activity.last_activity < NOW()-INTERVAL '1 minute'",[user.id,role]).catch(err=>console.error("Hourly user activity tracking:",err.message));next();});
app.get("/api/ads", async (req, res) => {
  const placement = ["homepage", "dashboard"].includes(req.query.placement) ? req.query.placement : null;
  if (!placement) return res.status(400).json({ error: "Invalid advertisement placement." });
  try {
    await pool.query("UPDATE website_ads SET is_active=FALSE,last_displayed_at=NULL,last_displayed_placement=NULL,updated_at=NOW() WHERE is_active=TRUE AND ends_at IS NOT NULL AND ends_at<=NOW()");
    const result = await pool.query(
      `SELECT id,title,message,link_url,media_url,icon,placements,speed,background,accent,text_color
       FROM website_ads
       WHERE is_active=TRUE
         AND placements @> ARRAY[$1]::TEXT[]
         AND (starts_at IS NULL OR starts_at <= NOW())
         AND (ends_at IS NULL OR ends_at > NOW())
       ORDER BY updated_at DESC, id DESC LIMIT 8`,
      [placement]
    );
    res.set("Cache-Control", "no-store");
    return res.json({ ads: result.rows });
  } catch (error) {
    console.error("Public advertisements:", error.message);
    return res.status(500).json({ error: "Unable to load advertisements." });
  }
});

app.post("/api/ads/:id/displayed", async (req, res) => {
  const id = Number(req.params.id);
  const placement = req.body && req.body.placement;
  if (!Number.isSafeInteger(id) || id < 1 || !["homepage", "dashboard"].includes(placement)) {
    return res.status(400).json({ error: "Invalid advertisement display confirmation." });
  }
  try {
    const result = await pool.query(
      `UPDATE website_ads
       SET last_displayed_at=NOW(), last_displayed_placement=$2
       WHERE id=$1 AND is_active=TRUE
         AND placements @> ARRAY[$2]::TEXT[]
         AND (starts_at IS NULL OR starts_at <= NOW())
         AND (ends_at IS NULL OR ends_at > NOW())
       RETURNING id,last_displayed_at,last_displayed_placement`,
      [id, placement]
    );
    if (!result.rows.length) return res.status(409).json({ error: "Advertisement is not currently eligible for this placement." });
    res.set("Cache-Control", "no-store");
    return res.json({ confirmed: true, display: result.rows[0] });
  } catch (error) {
    console.error("Advertisement display confirmation:", error.message);
    return res.status(500).json({ error: "Unable to confirm advertisement display." });
  }
});

app.post("/api/payment-method-interest", async (req, res) => {
  const method = String(req.body && req.body.method || "").trim().toLowerCase();
  const allowedMethods = new Set(["wise","payoneer","skrill","bank_transfer","international_mobile_money","bitcoin","usdt_trc20","usdt_erc20","usdc","stripe","other_request"]);
  if (!allowedMethods.has(method)) return res.status(400).json({ error: "Invalid payment method." });
  try {
    await pool.query("INSERT INTO payment_method_clicks(method) VALUES($1)", [method]);
    res.set("Cache-Control", "no-store");
    return res.status(201).json({ recorded: true });
  } catch (error) {
    console.error("Payment method interest tracking:", error.message);
    return res.status(500).json({ error: "Unable to record this selection." });
  }
});

app.get("/admin-support.html", (req, res, next) => {
  if (!req.session || !req.session.user) return res.redirect("/admin-login.html");
  return adminRoutes.requireAdmin(req, res, () => {
    res.sendFile(path.join(APP_ROOT, "public", "admin-support.html"));
  });
});

app.get("/admin-preview.html", (req, res) => {
  if (!req.session || !req.session.user) {
    return res.redirect("/admin-login.html");
  }

  const email = String(req.session.user.email || "").trim().toLowerCase();
  if (email !== String(SPECIAL_OWNER_EMAIL).trim().toLowerCase()) {
    return res.status(403).send("You are not authorised to access the private dashboard preview.");
  }

  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  return res.sendFile(path.join(APP_ROOT, "public", "admin-preview.html"));
});

app.get("/admin-learner-profile.html", (req, res) => {
  if (!req.session || !req.session.user) return res.redirect("/admin-login.html");
  return adminRoutes.requireAdmin(req, res, () => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    return res.sendFile(path.join(APP_ROOT, "public", "admin-learner-profile.html"));
  });
});

app.get("/admin-login.html", (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  return res.sendFile(path.join(APP_ROOT, "public", "admin-login.html"));
});

app.get("/admin-mentorship.html", (req, res, next) => {
  if (!req.session || !req.session.user) return res.redirect("/admin-login.html");
  return adminRoutes.requireAdmin(req, res, () => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.sendFile(path.join(APP_ROOT, "public", "admin-mentorship.html"));
  });
});

app.get("/admin.html", (req, res, next) => {
  if (!req.session || !req.session.user) {
    return res.redirect("/admin-login.html");
  }

  return adminRoutes.requireAdmin(req, res, () => {
    // The owner dashboard changes frequently; never let mobile browsers reuse stale HTML.
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    res.sendFile(path.join(APP_ROOT, "public", "admin.html"));
  });
});


// Privacy-conscious first-party analytics. Uses a random, HttpOnly visitor ID;
// it does not store IP addresses, names, email addresses, or payment information.
const analyticsSchemaReady = pool.query(
  "ALTER TABLE tutor_lesson_requests ADD COLUMN IF NOT EXISTS class_timer_started_at TIMESTAMPTZ; " +
  "CREATE TABLE IF NOT EXISTS website_page_views (id BIGSERIAL PRIMARY KEY, path TEXT NOT NULL, visitor_id TEXT, viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()); " +
  "ALTER TABLE website_page_views ADD COLUMN IF NOT EXISTS visitor_id TEXT; " +
  "CREATE INDEX IF NOT EXISTS website_page_views_viewed_at_idx ON website_page_views(viewed_at DESC); " +
  "CREATE INDEX IF NOT EXISTS website_page_views_visitor_id_idx ON website_page_views(visitor_id); " +
  "CREATE TABLE IF NOT EXISTS website_visitors (visitor_id TEXT PRIMARY KEY, first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(), visit_count INTEGER NOT NULL DEFAULT 1); " +
  "CREATE TABLE IF NOT EXISTS website_hourly_user_activity (hour_start TIMESTAMP NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK (role IN ('tutor','learner')), last_activity TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY(hour_start,user_id)); " +
  "CREATE INDEX IF NOT EXISTS website_hourly_user_activity_hour_idx ON website_hourly_user_activity(hour_start);" +
  "CREATE TABLE IF NOT EXISTS payment_method_clicks (id BIGSERIAL PRIMARY KEY, method TEXT NOT NULL, clicked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()); " +
  "CREATE INDEX IF NOT EXISTS payment_method_clicks_clicked_at_idx ON payment_method_clicks(clicked_at DESC); " +
  "CREATE INDEX IF NOT EXISTS website_visitors_last_seen_idx ON website_visitors(last_seen DESC)"
).then(() => true).catch(err => {
  console.error("Website analytics schema setup:", err.message);
  return false;
});

app.use(async (req, res, next) => {
  const pathName = String(req.path || "");
  if (req.method !== "GET" || pathName.startsWith("/api/") || pathName.startsWith("/admin") ||
      (pathName.includes(".") && !/\.html$/i.test(pathName)) ||
      ["/favicon.ico", "/robots.txt"].includes(pathName)) return next();
  try {
    if (!await analyticsSchemaReady) return next();
    const cookieHeader = String(req.headers.cookie || "");
    const match = cookieHeader.match(/(?:^|;\s*)te_vid=([^;]+)/);
    let visitorId = "";
    try { visitorId = match ? decodeURIComponent(match[1]) : ""; } catch (_) {}
    const validVisitorId = /^[a-f0-9-]{36}$/i.test(visitorId);
    if (!validVisitorId) visitorId = crypto.randomUUID();
    if (!validVisitorId) {
      res.cookie("te_vid", visitorId, {
        httpOnly: true, secure: req.secure, sameSite: "lax",
        maxAge: 365 * 24 * 60 * 60 * 1000, path: "/"
      });
    }
    res.on("finish", () => {
      if (res.statusCode < 200 || res.statusCode >= 400) return;
      pool.query(
        "INSERT INTO website_visitors(visitor_id, first_seen, last_seen, visit_count) VALUES($1,NOW(),NOW(),1) " +
        "ON CONFLICT(visitor_id) DO UPDATE SET last_seen=NOW(), visit_count=CASE " +
        "WHEN website_visitors.last_seen < NOW()-INTERVAL '30 minutes' THEN website_visitors.visit_count+1 " +
        "ELSE website_visitors.visit_count END",
        [visitorId]
      ).then(() => pool.query(
        "INSERT INTO website_page_views(path, visitor_id, viewed_at) VALUES($1,$2,NOW())",
        [pathName, visitorId]
      )).catch(err => console.error("Website analytics tracking:", err.message));
    });
    next();
  } catch (err) {
    console.error("Website analytics unavailable:", err.message);
    next();
  }
});

// Teacher Learning Hub: available only to teachers with an active package.
app.get("/teacher-learning-hub.html", async (req, res) => {
  if (!req.session || !req.session.user) {
    return res.redirect("/login.html?next=%2Fteacher-learning-hub.html");
  }
  if (req.session.user.role !== "tutor") {
    return res.status(403).send("Only teacher accounts can access the Teacher Learning Hub.");
  }

  try {
    await ensureAccountFreezeSchema();
    const freezeStatus = await pool.query("SELECT COALESCE(package_payments_frozen,FALSE) AS frozen FROM users WHERE id=$1 AND role='tutor'", [req.session.user.id]);
    if (freezeStatus.rows[0]?.frozen) {
      return res.status(403).send("PENDING... Your account is awaiting administrator approval. Paid services are temporarily unavailable.");
    }
    const membership = await getMembership(req.session.user.id);
    if (!membership) {
      return res.redirect("/packages.html?required=teacher-learning-hub");
    }

    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    return res.sendFile(path.join(APP_ROOT, "public", "teacher-learning-hub.html"));
  } catch (error) {
    console.error("Teacher Learning Hub access check:", error.message);
    return res.status(500).send("Unable to verify your package. Please try again.");
  }
});

app.get("/teacher-learning-templates.html", async (req, res) => {
  if (!req.session || !req.session.user) {
    return res.redirect("/login.html?next=%2Fteacher-learning-templates.html");
  }
  if (req.session.user.role !== "tutor") {
    return res.status(403).send("Only teacher accounts can access Learning Templates.");
  }
  try {
    await ensureAccountFreezeSchema();
    const freezeStatus = await pool.query("SELECT COALESCE(package_payments_frozen,FALSE) AS frozen FROM users WHERE id=$1 AND role='tutor'", [req.session.user.id]);
    if (freezeStatus.rows[0]?.frozen) return res.status(403).send("PENDING... Your account is awaiting administrator approval. Paid services are temporarily unavailable.");
    const membership = await getMembership(req.session.user.id);
    if (!membership) return res.redirect("/packages.html?required=teacher-learning-hub");
    if (String(membership.package_name || "").trim().toLowerCase() !== "premium") {
      return res.redirect("/packages.html?required=premium-learning-templates");
    }
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    return res.sendFile(path.join(APP_ROOT, "public", "teacher-learning-templates.html"));
  } catch (error) {
    console.error("Learning Templates page access check:", error.message);
    return res.status(500).send("Unable to verify your package. Please try again.");
  }
});

// Shared Learning Library: available to signed-in learners and teachers.
app.get("/learning-library.html", (req, res) => {
  if (!req.session || !req.session.user) {
    return res.redirect("/login.html?next=%2Flearning-library.html");
  }
  if (!["learner", "tutor"].includes(String(req.session.user.role || "").toLowerCase())) {
    return res.status(403).send("This page is available to learner and teacher accounts.");
  }
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  return res.sendFile(path.join(APP_ROOT, "public", "learning-library.html"));
});

// Packages page: visitors must sign in before viewing membership options.
app.get("/packages.html", (req, res) => {
  if (!req.session || !req.session.user) {
    return res.redirect("/login.html?next=%2Fpackages.html");
  }

  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  return res.sendFile(path.join(APP_ROOT, "public", "packages.html"));
});

// The chat-na-wazunye Render hostname is retained for the official admin portal,
// while its public homepage temporarily points visitors to the original Teach & Earn address.
// Use 302 so browsers do not permanently cache this routing decision.
const ORIGINAL_SITE_URL = "https://teach-and-earn.onrender.com";
function servePublicHomepage(req, res) {
  if (req.hostname === "chat-na-wazunye.onrender.com") {
    return res.redirect(302, ORIGINAL_SITE_URL + req.originalUrl);
  }
  return res.sendFile(path.join(APP_ROOT, "public", "index.html"));
}
app.get("/", servePublicHomepage);
app.get("/index.html", servePublicHomepage);

app.get("/teacher-registration", (req, res) => res.redirect(302, "/register.html"));
app.get("/teacher-registration.html", (req, res) => res.redirect(302, "/register.html"));

// Cloudflare serves public files through the Worker ASSETS binding. Avoid Node filesystem paths in Workers.
if (!process.env.CLOUDFLARE_WORKER) {
  app.use(express.static(path.join(APP_ROOT, "public")));
}

// =====================================================
// GENERAL HELPERS
// =====================================================

function cleanText(value, maxLength = 500) {
  return String(value || "").trim().slice(0, maxLength);
}

function cleanAvailabilityOptions(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => cleanText(item, 80)))].filter(item =>
    AVAILABILITY_OPTIONS.includes(item)
  );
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

// Account approval has been retired. Authentication and role checks remain in place.
function requireApprovedAccount(req, res, next) {
  return next();
}

// =====================================================
// TEACHER SAVED PAYMENT METHODS
// Private to the signed-in teacher. No default method.
// =====================================================

const PAYMENT_METHODS = new Set([
  "paypal",
  "wise",
  "payoneer",
  "skrill",
  "international_bank",
  "international_mobile_money",
  "mpesa",
  "bitcoin",
  "usdt_trc20",
  "usdt_erc20",
  "usdc"
]);

const PAYMENT_DETAIL_FIELDS = new Set([
  "accountName",
  "accountEmail",
  "accountNumber",
  "bankName",
  "bankCountry",
  "swiftBic",
  "iban",
  "routingNumber",
  "branchName",
  "mobileNumber",
  "walletAddress",
  "network",
  "additionalInfo"
]);

function cleanPaymentDetails(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const details = {};
  for (const [key, rawValue] of Object.entries(value)) {
    if (!PAYMENT_DETAIL_FIELDS.has(key)) continue;
    if (typeof rawValue !== "string") continue;
    const cleaned = rawValue.trim().slice(0, key === "additionalInfo" ? 250 : 180);
    if (cleaned) details[key] = cleaned;
  }

  return Object.keys(details).length ? details : null;
}

app.get("/api/tutor/payment-methods", requireTutor, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, method, details, created_at, updated_at
       FROM tutor_payment_methods
       WHERE tutor_id = $1
       ORDER BY created_at DESC, id DESC`,
      [req.session.user.id]
    );
    res.set("Cache-Control", "no-store");
    return res.json({ paymentMethods: result.rows });
  } catch (error) {
    console.error("Load teacher payment methods error:", error.message);
    return res.status(500).json({ error: "Unable to load your saved payment methods." });
  }
});

app.post("/api/tutor/payment-methods", requireTutor, async (req, res) => {
  const method = cleanText(req.body && req.body.method, 40).toLowerCase();
  const details = cleanPaymentDetails(req.body && req.body.details);

  if (!PAYMENT_METHODS.has(method)) {
    return res.status(400).json({ error: "Choose a supported payment method." });
  }
  if (!details) {
    return res.status(400).json({ error: "Enter the payment details you want to save." });
  }

  try {
    const result = await pool.query(
      `INSERT INTO tutor_payment_methods (tutor_id, method, details)
       VALUES ($1, $2, $3)
       RETURNING id, method, details, created_at, updated_at`,
      [req.session.user.id, method, JSON.stringify(details)]
    );
    res.set("Cache-Control", "no-store");
    return res.status(201).json({
      message: "Payment method saved. No default payment method has been selected.",
      paymentMethod: result.rows[0]
    });
  } catch (error) {
    console.error("Save teacher payment method error:", error.message);
    return res.status(500).json({ error: "Unable to save this payment method. Please try again." });
  }
});

app.delete("/api/tutor/payment-methods/:id", requireTutor, async (req, res) => {
  const methodId = validId(req.params.id);
  if (!methodId) {
    return res.status(400).json({ error: "Choose a valid saved payment method." });
  }

  try {
    const result = await pool.query(
      `DELETE FROM tutor_payment_methods
       WHERE id = $1 AND tutor_id = $2
       RETURNING id`,
      [methodId, req.session.user.id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: "Saved payment method not found." });
    }
    return res.json({ message: "Saved payment method deleted." });
  } catch (error) {
    console.error("Delete teacher payment method error:", error.message);
    return res.status(500).json({ error: "Unable to delete this payment method. Please try again." });
  }
});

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

  return requireApprovedAccount(req, res, async () => {
  try {
    await ensureAccountFreezeSchema();
    const freezeStatus = await pool.query("SELECT COALESCE(package_payments_frozen,FALSE) AS frozen FROM users WHERE id=$1 AND role='tutor'", [req.session.user.id]);
    if (freezeStatus.rows[0]?.frozen) {
      res.set("Cache-Control", "no-store");
      return res.status(403).json({ error: "PENDING... Your account is awaiting administrator approval. Paid services are temporarily unavailable.", accountFrozen: true });
    }
    const result = await pool.query(
      `SELECT id, package_name, expires_at, daily_limit
       FROM tutor_memberships
       WHERE tutor_id = $1
         AND LOWER(BTRIM(status)) = 'active'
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
  });
}

async function requirePremiumTutor(req, res, next) {
  return requireActiveTutor(req, res, () => {
    if (String(req.membership.package_name || "").trim().toLowerCase() !== "premium") {
      return res.status(403).json({
        error: "Ready-made Learning Templates are available with the Premium package.",
        redirectTo: "/packages.html?required=premium-learning-templates"
      });
    }
    return next();
  });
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
       ), 0) AS reserved_balance,

       COALESCE(SUM(
         CASE
           WHEN status <> 'reversed' AND amount > 0
           THEN amount
           ELSE 0
         END
       ), 0) AS total_earnings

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
       AND LOWER(BTRIM(status)) = 'active'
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

async function unlockTeacherWelcomeReward(client, tutorId, requestId) {
  const result = await client.query(
    `UPDATE wallet_transactions
     SET status='available',
         description='One-time $3 teacher welcome reward. Unlocked after first completed class.'
     WHERE tutor_id=$1 AND transaction_type='membership_reward' AND status='locked'
     RETURNING id`,
    [tutorId]
  );
  if (!result.rowCount) return false;
  await client.query(
    `INSERT INTO notifications(user_id,title,message,notification_type,related_id)
     SELECT $1,$2,$3,$4,$5
     WHERE NOT EXISTS (
       SELECT 1 FROM notifications
       WHERE user_id=$1 AND notification_type=$4 AND related_id=$5
     )`,
    [tutorId, "$3 welcome reward unlocked",
     "Your first class is complete. Your $3 welcome reward is now available in your wallet.",
     "membership_reward_unlocked", requestId]
  );
  return true;
}

// =====================================================
// REGISTRATION
// =====================================================

// Per-teacher account freeze: prevents frozen teachers from using paid services or starting new package payments.
let accountFreezeSchemaReady;
async function ensureAccountFreezeSchema(){
  if(!accountFreezeSchemaReady){
    accountFreezeSchemaReady=pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS package_payments_frozen BOOLEAN NOT NULL DEFAULT FALSE")
      .catch(error=>{accountFreezeSchemaReady=null;throw error;});
  }
  await accountFreezeSchemaReady;
}
app.use(async(req,res,next)=>{
  const pathName=String(req.path||"").toLowerCase();
  const isNewPackageCheckout=req.method==="POST" && [
    "/api/membership/checkout",
    "/api/membership/binance/checkout",
    "/api/membership/paypal/create-order"
  ].includes(pathName);
  if(!isNewPackageCheckout || !req.session?.user?.id)return next();
  try{
    await ensureAccountFreezeSchema();
    const result=await pool.query("SELECT COALESCE(package_payments_frozen,FALSE) AS frozen FROM users WHERE id=$1 AND role='tutor'",[req.session.user.id]);
    if(result.rows[0]?.frozen){res.set("Cache-Control","no-store");return res.status(403).json({error:"Package payments are frozen for your teacher account. Please contact support."});}
    return next();
  }catch(error){console.error("Teacher package freeze check:",error.message);return res.status(503).json({error:"Unable to check package payment access. Please try again shortly."});}
});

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
    availability,
    profilePhoto,
    bio,
    intendedBudgetUsd
  } = req.body || {};

  const name = cleanText(fullName, 150);
  const normalizedEmail = cleanText(email, 255).toLowerCase();
  const userRole = cleanText(role, 20).toLowerCase();
  const userCountry = cleanText(country, 100);
  if (!userCountry) {
    return res.status(400).json({ error: "Choose your country of origin." });
  }
  const userPhone = cleanText(phone, 30);
  const learnerBio = cleanText(bio, 2000);
  if (userRole === "learner") {
    if (!userPhone) return res.status(400).json({ error: "Enter your phone number." });
    if (!learnerBio) return res.status(400).json({ error: "Tell tutors a little about your learning goals." });
    if (!Number.isFinite(Number(intendedBudgetUsd)) || Number(intendedBudgetUsd) <= 0 || Number(intendedBudgetUsd) > 100000) return res.status(400).json({ error: "Enter your intended hourly learning budget in USD." });
    if (typeof profilePhoto !== "string" || profilePhoto.length > 1100000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(profilePhoto)) return res.status(400).json({ error: "Upload a JPG, PNG or WebP profile picture smaller than 800 KB." });
  }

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
  if (userRole === "learner" && languageList.length === 0) return res.status(400).json({ error: "Choose at least one language you want to learn." });
  if (userRole === "tutor" && languageList.length === 0) {
    return res.status(400).json({
      error: "Choose the language you want to teach."
    });
  }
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

    const user = await createRegisteredAccount(client, {
      name,
      email: normalizedEmail,
      phone: userPhone || null,
      country: userCountry,
      passwordHash,
      role: userRole,
      languages: languageList,
      hourlyRate: rate,
      profileDescription: cleanText(profileDescription, 2000),
      teachingExperience: cleanText(teachingExperience, 2000),
      availability: cleanText(availability, 500),
      profilePhoto: userRole === "learner" ? profilePhoto : null,
      bio: userRole === "learner" ? learnerBio : "",
      intendedBudgetUsd: userRole === "learner" ? Number(intendedBudgetUsd) : null,
      rewardUsd: REWARD_USD
    });

    return res.status(201).json({
      message: "Your Teach & Earn account has been created. You can now log in and access your account.",
      user: { ...user, approval_status: "approved" },
      reward: userRole === "tutor"
        ? {
            amount: 3,
            currency: "USD",
            status: "locked",
            message: "Your $3 welcome reward is waiting in your wallet. Complete your first class to unlock withdrawal."
          }
        : null
    });

  } catch (error) {
    // createRegisteredAccount rolls back its own transaction before rethrowing.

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

    if (!email || typeof password !== "string" || !password) {
      return res.status(400).json({
        error: "Enter your email and password."
      });
    }

    const result = await pool.query(
      `SELECT id, full_name, email, country, role, password_hash, approval_status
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

    const safeUser = {
      id: user.id,
      full_name: user.full_name,
      email: user.email,
      country: user.country,
      role: user.role,
      approval_status: SPECIAL_OWNER_EMAIL && String(user.email || "").trim().toLowerCase() === SPECIAL_OWNER_EMAIL ? "approved" : (user.approval_status || "pending")
    };

    req.session.regenerate((sessionError) => {
      if (sessionError) {
        console.error("Session regeneration error:", sessionError.message);
        return res.status(500).json({
          error: "Unable to start your session. Please try again."
        });
      }

      const deviceToken = crypto.randomBytes(32).toString("hex");
      req.session.user = safeUser;
      req.session.deviceHash = hashDeviceToken(deviceToken);
      res.cookie(DEVICE_COOKIE, deviceToken, DEVICE_COOKIE_OPTIONS);
      req.session.save((saveError) => {
        if (saveError) {
          console.error("Session save error:", saveError.message);
          return res.status(500).json({
            error: "Unable to save your session. Please try again."
          });
        }

        return res.json({
          message: "Login successful.",
          user: safeUser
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

// =====================================================
// EMAIL OTP ADMIN PASSWORD RECOVERY
// Requires RESEND_API_KEY and ADMIN_RECOVERY_FROM in Render.
// =====================================================
async function ensureAdminOtpTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS admin_email_recovery (
      email TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}
app.post("/api/admin/recovery/request-code", async (req, res) => {
  const email = cleanText(req.body && req.body.email, 255).toLowerCase();
  const adminEmails = String(process.env.ADMIN_EMAILS || "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
  const apiKey = process.env.RESEND_API_KEY || "";
  const from = process.env.ADMIN_RECOVERY_FROM || "";
  if (!apiKey || !from) return res.status(503).json({ error: "Email recovery is not configured yet. Please contact the site owner." });
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Enter a valid administrator email address." });
  try {
    await ensureAdminOtpTable();
    const admin = adminEmails.includes(email) ? await pool.query("SELECT id FROM users WHERE LOWER(email)=$1 LIMIT 1", [email]) : { rows: [] };
    // Keep the response identical for unknown/non-admin addresses.
    if (!admin.rows.length) return res.json({ message: "If this address belongs to the administrator, a verification code has been sent." });
    const previous = await pool.query("SELECT last_sent_at FROM admin_email_recovery WHERE email=$1", [email]);
    if (previous.rows.length && Date.now() - new Date(previous.rows[0].last_sent_at).getTime() < 60_000) {
      return res.status(429).json({ error: "Please wait one minute before requesting another code." });
    }
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    const codeHash = crypto.createHash("sha256").update(email + ":" + code).digest("hex");
    await pool.query(
      `INSERT INTO admin_email_recovery(email,code_hash,expires_at,attempts,last_sent_at,used_at,created_at)
       VALUES($1,$2,NOW()+INTERVAL '10 minutes',0,NOW(),NULL,NOW())
       ON CONFLICT(email) DO UPDATE SET code_hash=EXCLUDED.code_hash,expires_at=EXCLUDED.expires_at,attempts=0,last_sent_at=NOW(),used_at=NULL,created_at=NOW()`,
      [email, codeHash]
    );
    const sent = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [email],
        subject: "Your Teach & Earn administrator verification code",
        text: "Your administrator password reset code is " + code + ". It expires in 10 minutes. If you did not request this, ignore this email."
      })
    });
    if (!sent.ok) {
      const details = await sent.json().catch(() => ({}));
      console.error("Admin recovery email provider error:", sent.status, details.message || details.name || "unknown");
      await pool.query("DELETE FROM admin_email_recovery WHERE email=$1", [email]);
      return res.status(502).json({ error: "The verification email could not be sent. Please check the email setup and try again." });
    }
    return res.json({ message: "A six-digit verification code has been sent to your administrator email. It expires in 10 minutes." });
  } catch (error) {
    console.error("Admin recovery code request:", error.message);
    return res.status(500).json({ error: "Unable to send a verification code right now." });
  }
});
app.post("/api/admin/recovery/reset-password", async (req, res) => {
  const email = cleanText(req.body && req.body.email, 255).toLowerCase();
  const code = typeof (req.body && req.body.code) === "string" ? req.body.code.trim() : "";
  const newPassword = typeof (req.body && req.body.newPassword) === "string" ? req.body.newPassword : "";
  const adminEmails = String(process.env.ADMIN_EMAILS || "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
  if (!email || !adminEmails.includes(email) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: "The email or verification code is incorrect or expired." });
  if (newPassword.length < 12 || Buffer.byteLength(newPassword, "utf8") > 72) return res.status(400).json({ error: "Choose a password with at least 12 characters." });
  let client;
  try {
    await ensureAdminOtpTable();
    client = await pool.connect();
    await client.query("BEGIN");
    const recovery = await client.query("SELECT * FROM admin_email_recovery WHERE email=$1 FOR UPDATE", [email]);
    const row = recovery.rows[0];
    const suppliedHash = crypto.createHash("sha256").update(email + ":" + code).digest("hex");
    const valid = row && !row.used_at && new Date(row.expires_at) > new Date() && row.attempts < 5 &&
      crypto.timingSafeEqual(Buffer.from(suppliedHash, "hex"), Buffer.from(row.code_hash, "hex"));
    if (!valid) {
      if (row && !row.used_at && new Date(row.expires_at) > new Date()) await client.query("UPDATE admin_email_recovery SET attempts=attempts+1 WHERE email=$1", [email]);
      await client.query("COMMIT");
      return res.status(400).json({ error: "The email or verification code is incorrect or expired." });
    }
    const user = await client.query("SELECT id FROM users WHERE LOWER(email)=$1 FOR UPDATE", [email]);
    if (!user.rows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "The email or verification code is incorrect or expired." });
    }
    const passwordHash = await bcrypt.hash(newPassword, 12);
    await client.query("UPDATE users SET password_hash=$1 WHERE id=$2", [passwordHash, user.rows[0].id]);
    await client.query("UPDATE admin_email_recovery SET used_at=NOW(),code_hash='',attempts=5 WHERE email=$1", [email]);
    await client.query("DELETE FROM user_sessions WHERE sess->'user'->>'email'=$1", [email]);
    await client.query("COMMIT");
    return res.json({ message: "Your administrator password has been reset. You can now log in with your new password." });
  } catch (error) {
    if (client) { try { await client.query("ROLLBACK"); } catch (_) {} }
    console.error("Admin email password reset:", error.message);
    return res.status(500).json({ error: "Password recovery could not be completed. No changes were saved." });
  } finally {
    if (client) client.release();
  }
});

// Serve the Android APK, recording valid link opens separately from completed transfers.
app.get("/download/android", async (req, res) => {
  const apkPath = process.env.ANDROID_APK_PATH || path.join(APP_ROOT, "public", "downloads", "teach-and-earn.apk");
  const version = String(process.env.ANDROID_APK_VERSION || "1.0.0").trim().slice(0, 40) || "1.0.0";
  if (!fs.existsSync(apkPath)) {
    return res.status(404).type("text/plain").send("The Android app download is not available yet.");
  }
  let visitorId = String(req.headers.cookie || "").split(";").map(v => v.trim()).find(v => v.startsWith("teachEarnApkVisitor="));
  visitorId = visitorId ? decodeURIComponent(visitorId.slice("teachEarnApkVisitor=".length)) : "";
  if (!/^[a-f0-9-]{36}$/i.test(visitorId)) {
    visitorId = crypto.randomUUID();
    res.cookie("teachEarnApkVisitor", visitorId, { httpOnly: true, secure: true, sameSite: "lax", maxAge: 365 * 24 * 60 * 60 * 1000, path: "/download" });
  }
  try {
    await pool.query("CREATE TABLE IF NOT EXISTS apk_download_events (id BIGSERIAL PRIMARY KEY, version TEXT NOT NULL, downloaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query("ALTER TABLE apk_download_events ADD COLUMN IF NOT EXISTS visitor_id TEXT");
    await pool.query("CREATE TABLE IF NOT EXISTS apk_link_open_events (id BIGSERIAL PRIMARY KEY, visitor_id TEXT NOT NULL, version TEXT NOT NULL, opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query("INSERT INTO apk_link_open_events(visitor_id, version) VALUES($1, $2)", [visitorId, version]);
  } catch (trackingError) {
    console.error("Android APK link-open tracking:", trackingError.message);
  }
  res.set("Cache-Control", "no-store");
  res.download(apkPath, "Teach-and-Earn-" + version + ".apk", async (error) => {
    if (error) {
      console.error("Android APK download transfer:", error.message);
      return;
    }
    try {
      await pool.query("INSERT INTO apk_download_events(version, visitor_id) VALUES($1, $2)", [version, visitorId]);
    } catch (trackingError) {
      console.error("Android APK download tracking:", trackingError.message);
    }
  });
});

app.post("/api/app-installation", async (req, res) => {
  const installId = String(req.body && req.body.installId || "").trim();
  if (!/^[a-f0-9-]{36}$/i.test(installId)) return res.status(400).json({ error: "Invalid installation identifier." });
  try {
    await pool.query("CREATE TABLE IF NOT EXISTS app_installations (install_id TEXT PRIMARY KEY, installed_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query("INSERT INTO app_installations (install_id) VALUES ($1) ON CONFLICT (install_id) DO NOTHING", [installId]);
    return res.status(204).end();
  } catch (error) {
    console.error("App installation tracking:", error.message);
    return res.status(500).json({ error: "Unable to record installation." });
  }
});

app.use("/api/admin", adminRoutes);
app.use("/api/mentorship", mentorshipRoutes);

// =====================================================
// CURRENT SESSION AND LOGOUT
// =====================================================

app.get("/api/me", async (req, res) => {
  if (!req.session.user) {
    return res.status(401).json({ error: "Not logged in." });
  }
  try {
    let accountFrozen = false;
    if (String(req.session.user.role || "").toLowerCase() === "tutor") {
      await ensureAccountFreezeSchema();
      const status = await pool.query("SELECT COALESCE(package_payments_frozen,FALSE) AS frozen FROM users WHERE id=$1 AND role='tutor'", [req.session.user.id]);
      accountFrozen = Boolean(status.rows[0]?.frozen);
    }
    res.set("Cache-Control", "no-store");
    return res.json({ loggedIn: true, user: { ...req.session.user, admin_viewing: Boolean(req.session.adminImpersonation), account_frozen: accountFrozen, approval_status: accountFrozen ? "pending" : "approved", is_platform_owner: String(process.env.ADMIN_EMAILS || "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean).includes(String(req.session.user.email || "").trim().toLowerCase()) } });
  } catch (error) {
    console.error("Current session lookup:", error.message);
    return res.status(500).json({ error: "Unable to load your account." });
  }
});

app.post("/api/logout", (req, res) => {
  if (!req.session) {
    return res.json({ message: "Logged out." });
  }

  req.session.destroy((error) => {
    if (error) {
      console.error("Logout error:", error.message);
      return res.status(500).json({
        error: "Unable to log out. Please try again."
      });
    }

    res.clearCookie("teachEarn.sid", {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/"
    });
    res.clearCookie(DEVICE_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/"
    });

    return res.json({ message: "Logged out successfully." });
  });
});

// =====================================================
// COMMON PROFILE NAME AND LANGUAGE EDITING
// Learners manage languages they want to learn; teachers manage languages they teach.
// =====================================================

app.get("/api/profile/basic", requireLogin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.full_name, u.role, u.profile_photo,
         CASE WHEN u.role = 'tutor'
           THEN COALESCE(tp.languages, ARRAY[]::text[])
           ELSE COALESCE(lp.languages_wanted, ARRAY[]::text[])
         END AS languages,
         CASE WHEN u.role = 'tutor'
           THEN COALESCE(tp.availability_options, ARRAY[]::text[])
           ELSE COALESCE(lp.availability_options, ARRAY[]::text[])
         END AS availability_options
       FROM users u
       LEFT JOIN tutor_profiles tp ON tp.user_id = u.id
       LEFT JOIN learner_profiles lp ON lp.user_id = u.id
       WHERE u.id = $1`,
      [req.session.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: "Your profile could not be found." });
    res.json({ profile: result.rows[0] });
  } catch (error) {
    console.error("Basic profile load error:", error.message);
    res.status(500).json({ error: "Unable to load your profile." });
  }
});

app.put("/api/profile/basic", requireLogin, async (req, res) => {
  const fullName = cleanText(req.body && req.body.fullName, 150);
  const languages = cleanLanguages(req.body && req.body.languages);
  const availabilityOptions = cleanAvailabilityOptions(req.body && req.body.availabilityOptions);
  const profilePhoto = req.body && req.body.profilePhoto;
  if (!fullName) return res.status(400).json({ error: "Enter your full name." });
  if (profilePhoto !== undefined && profilePhoto !== null && profilePhoto !== "") {
    if (typeof profilePhoto !== "string" || profilePhoto.length > 1100000 ||
        !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(profilePhoto)) {
      return res.status(400).json({ error: "Choose a valid JPG, PNG or WebP image smaller than 800 KB after resizing." });
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const userResult = await client.query(
      `UPDATE users SET full_name = $1,
         profile_photo = CASE WHEN $3::boolean THEN $4 ELSE profile_photo END
       WHERE id = $2 RETURNING id, full_name, role, profile_photo`,
      [fullName, req.session.user.id, profilePhoto !== undefined, profilePhoto || null]
    );
    if (!userResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Your account could not be found." });
    }
    const user = userResult.rows[0];
    if (user.role === "tutor") {
      await client.query(
        `INSERT INTO tutor_profiles (user_id, languages, availability_options)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id)
         DO UPDATE SET languages = EXCLUDED.languages,
                       availability_options = EXCLUDED.availability_options`,
        [user.id, languages, availabilityOptions]
      );
    } else {
      await client.query(
        `INSERT INTO learner_profiles (user_id, languages_wanted, availability_options)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id)
         DO UPDATE SET languages_wanted = EXCLUDED.languages_wanted,
                       availability_options = EXCLUDED.availability_options`,
        [user.id, languages, availabilityOptions]
      );
    }
    await client.query("COMMIT");
    req.session.user.full_name = user.full_name;
    await new Promise((resolve, reject) => {
      req.session.save(error => error ? reject(error) : resolve());
    });
    res.json({
      message: "Your name and language preferences have been updated.",
      profile: { full_name: user.full_name, role: user.role, profile_photo: user.profile_photo, languages, availability_options: availabilityOptions }
    });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) {
      console.error("Basic profile rollback error:", rollbackError.message);
    }
    console.error("Basic profile update error:", error.message);
    res.status(500).json({ error: "Unable to update your profile. Please try again." });
  } finally {
    client.release();
  }
});

// =====================================================
// LEARNER VIEWS AND EDITS THEIR OWN PROFILE
// Free feature. A learner can only access their own profile.
// =====================================================

app.get("/api/learner/complete-profile", requireLearner, async (req, res) => {
  try {
    const result = await pool.query(`SELECT u.full_name, u.email, u.phone, u.country, u.profile_photo,
      COALESCE(lp.languages_wanted, ARRAY[]::text[]) AS languages_wanted, COALESCE(lp.bio, '') AS bio
      FROM users u LEFT JOIN learner_profiles lp ON lp.user_id=u.id
      WHERE u.id=$1 AND u.role='learner'`, [req.session.user.id]);
    if (!result.rows.length) return res.status(404).json({error:"Learner profile not found."});
    res.set("Cache-Control","no-store");
    return res.json({profile:result.rows[0]});
  } catch(error) {
    console.error("Learner complete profile load:",error.message);
    return res.status(500).json({error:"Unable to load your learner profile."});
  }
});

app.put("/api/learner/complete-profile", requireLearner, (req, res) => {
  return res.status(403).json({error:"Learner profiles can only be edited by Teach & Earn administration. Contact support to request a change."});
});

app.get("/api/learner/profile", requireLearner, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.full_name, u.country,
              lp.languages_wanted, lp.bio
       FROM users u
       LEFT JOIN learner_profiles lp ON lp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'learner'`,
      [req.session.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Learner profile not found." });
    }

    res.json({ profile: result.rows[0] });
  } catch (error) {
    console.error("Learner profile load error:", error.message);
    res.status(500).json({ error: "Unable to load your learner profile." });
  }
});

app.put("/api/learner/profile", requireLearner, async (req, res) => {
  const bio = cleanText(req.body && req.body.bio, 2000);
  const languagesWanted = cleanLanguages(req.body && req.body.languagesWanted);

  try {
    const result = await pool.query(
      `INSERT INTO learner_profiles (user_id, languages_wanted, bio)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id)
       DO UPDATE SET
         languages_wanted = EXCLUDED.languages_wanted,
         bio = EXCLUDED.bio
       RETURNING user_id, languages_wanted, bio`,
      [req.session.user.id, languagesWanted, bio]
    );

    res.json({
      message: "Your learner profile has been updated.",
      profile: result.rows[0]
    });
  } catch (error) {
    console.error("Learner profile update error:", error.message);
    res.status(500).json({ error: "Unable to update your learner profile." });
  }
});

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
           r.tutor_id,
           r.language,
           r.learning_goals,
           r.preferred_schedule,
           r.availability_options,
           r.budget_usd,
           r.message,
           r.status,
           r.payment_method,
           r.payment_terms,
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
// LEARNER SENDS A DIRECT REQUEST TO A TEACHER
// Free feature. The selected teacher receives the request.
// =====================================================

app.post("/api/learner/lesson-requests", requireLearner, requireApprovedAccount, async (req, res) => {
  const tutorId = validId(req.body && req.body.tutorId);
  const requestedLanguage = cleanText(req.body && req.body.language, 100);
  const learningGoals = cleanText(req.body && req.body.learningGoals, 2000);
  const preferredSchedule = cleanText(req.body && req.body.preferredSchedule, 500);
  const availabilityOptions = cleanAvailabilityOptions(req.body && req.body.availabilityOptions);
  const budgetInput = req.body && req.body.budgetUsd;
  let budgetUsd = null;
  if (budgetInput !== undefined && budgetInput !== null && String(budgetInput).trim() !== "") {
    const budgetText = String(budgetInput).trim();
    if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(budgetText)) {
      return res.status(400).json({ error: "Enter a valid budget in USD, using up to two decimal places." });
    }
    budgetUsd = Number(budgetText);
    if (!Number.isFinite(budgetUsd) || budgetUsd <= 0 || budgetUsd > 9999999999.99) {
      return res.status(400).json({ error: "Your USD budget must be greater than zero and within the allowed amount." });
    }
  }
  const message = cleanText(req.body && req.body.message, 1500);
  if (!tutorId) return res.status(400).json({ error: "Choose a valid teacher." });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [req.session.user.id]);
    const teacherResult = await client.query(
      `SELECT u.id, u.full_name, tp.languages,
              (
                SELECT teacher_language
                FROM unnest(COALESCE(tp.languages, ARRAY[]::text[]))
                     WITH ORDINALITY AS offered(teacher_language, position)
                WHERE EXISTS (
                  SELECT 1
                  FROM learner_profiles lp,
                       unnest(COALESCE(lp.languages_wanted, ARRAY[]::text[])) AS wanted(learner_language)
                  WHERE lp.user_id = $2
                    AND lower(trim(wanted.learner_language)) = lower(trim(offered.teacher_language))
                )
                ORDER BY position
                LIMIT 1
              ) AS matched_language
       FROM users u
       JOIN tutor_profiles tp ON tp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'tutor'`,
      [tutorId, req.session.user.id]
    );
    if (!teacherResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "That teacher could not be found." });
    }
    const language = teacherResult.rows[0].matched_language;
    if (!language) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "This teacher does not offer any language listed in your learner profile. Update your learning languages to continue." });
    }
    if (requestedLanguage && requestedLanguage.toLowerCase() !== language.toLowerCase()) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "The requested language must match a language you want to learn and this teacher offers." });
    }
    const duplicate = await client.query(
      `SELECT id FROM tutor_lesson_requests
       WHERE learner_id = $1 AND tutor_id = $2
         AND status <> 'cancelled'
       LIMIT 1`,
      [req.session.user.id, tutorId]
    );
    if (duplicate.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "You have already sent a request to this teacher. You can only request each teacher once." });
    }
    const created = await client.query(
      `INSERT INTO tutor_lesson_requests
       (learner_id, tutor_id, language, learning_goals, preferred_schedule, availability_options, budget_usd, message)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, language, budget_usd, status, created_at`,
      [req.session.user.id, tutorId, language, learningGoals, preferredSchedule, availabilityOptions, budgetUsd, message]
    );
    await client.query(
      `INSERT INTO notifications (user_id, title, message, notification_type, related_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [tutorId, "New lesson request", "A learner has requested lessons in " + language + ". Open your dashboard to review the request.", "lesson_request", created.rows[0].id]
    );
    const requestLink = "/dashboard.html?openRequest=" + encodeURIComponent(created.rows[0].id) + "#teacherRequestsPanel";
    const supportNotice =
      "🚨 NEW LEARNER REQUEST\n\nA learner is waiting for your response about " + language + " lessons. Please review this request now and choose whether to accept or decline so you do not miss this teaching opportunity.\n\n" +
      "👉 Open learner request: " + requestLink + "\n\n" +
      "You can accept or decline directly from the request details. Thank you for staying active on Teach & Earn! ✨";
    await client.query(
      "INSERT INTO support_messages (user_id, sender_role, message) VALUES ($1,'admin',$2)",
      [tutorId, supportNotice]
    );
    await client.query("COMMIT");
    return res.status(201).json({
      message: "Your lesson request has been sent to " + teacherResult.rows[0].full_name + ".",
      request: created.rows[0]
    });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) {
      console.error("Lesson request rollback error:", rollbackError.message);
    }
    console.error("Create direct lesson request error:", error.message);
    return res.status(500).json({ error: "Unable to send your lesson request. Please try again." });
  } finally {
    client.release();
  }
});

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
         u.profile_photo,
         tp.languages,
         tp.hourly_rate,
         tp.profile_description,
         tp.teaching_experience,
         tp.availability,
         tp.availability_options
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
           r.availability_options,
           r.budget_usd,
           r.message,
           r.status,
           r.payment_method,
           r.payment_terms,
           r.class_started_at,
           r.created_at,
           r.updated_at,
           u.full_name AS learner_name,
           u.country AS learner_country,
           u.profile_photo AS learner_profile_photo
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

// Accepted direct learner requests are private to the assigned teacher.
app.get("/api/tutor/accepted-lesson-requests", requireTutor, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         r.id,
         r.language,
         r.learning_goals,
         r.preferred_schedule,
         r.availability_options,
         r.budget_usd,
         r.message,
         r.status,
         r.payment_method,
         r.payment_terms,
         r.class_started_at,
         r.created_at,
         r.updated_at,
         CASE WHEN r.class_started_at IS NULL AND p.lesson_request_id IS NOT NULL
           AND (p.outline_required OR p.schedule_required)
           AND (NOT p.outline_required OR p.teacher_outline_available = FALSE OR
             (p.teacher_outline_available = TRUE AND LENGTH(TRIM(COALESCE(p.course_outline, ''))) > 0))
           AND (NOT p.schedule_required OR p.teacher_schedule_available IS NOT NULL)
           THEN NULL ELSE u.full_name END AS learner_name,
         CASE WHEN r.class_started_at IS NULL AND p.lesson_request_id IS NOT NULL
           AND (p.outline_required OR p.schedule_required)
           AND (NOT p.outline_required OR p.teacher_outline_available = FALSE OR
             (p.teacher_outline_available = TRUE AND LENGTH(TRIM(COALESCE(p.course_outline, ''))) > 0))
           AND (NOT p.schedule_required OR p.teacher_schedule_available IS NOT NULL)
           THEN NULL ELSE u.country END AS learner_country,
         u.profile_photo AS learner_profile_photo
       FROM tutor_lesson_requests r
       JOIN users u ON u.id = r.learner_id
       LEFT JOIN lesson_preparation p ON p.lesson_request_id = r.id
       WHERE r.tutor_id = $1 AND r.status = 'accepted'
       ORDER BY r.updated_at DESC, r.created_at DESC`,
      [req.session.user.id]
    );
    res.set("Cache-Control", "no-store");
    return res.json({ requests: result.rows });
  } catch (error) {
    console.error("Accepted teacher lesson requests:", error.message);
    return res.status(500).json({ error: "Unable to load accepted learner requests." });
  }
});

// Teacher may cancel an accepted learner request from the dashboard before a class begins.
app.patch("/api/tutor/lesson-requests/:id/cancel", requireTutor, requireApprovedAccount, async (req, res) => {
  const requestId = validId(req.params.id);
  if (!requestId) return res.status(400).json({ error: "Invalid lesson request." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const update = await client.query(
      `UPDATE tutor_lesson_requests r
       SET status = 'cancelled', updated_at = NOW()
       WHERE r.id = $1 AND r.tutor_id = $2
         AND r.status = 'accepted'
         AND r.class_started_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM lesson_class_sessions s
           WHERE s.lesson_request_id = r.id AND s.status = 'started'
         )
       RETURNING r.id, r.learner_id, r.language`,
      [requestId, req.session.user.id]
    );
    if (!update.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This accepted request cannot be cancelled because it is no longer active or a class has already started." });
    }
    const request = update.rows[0];
    await client.query(
      `INSERT INTO notifications (user_id, title, message, notification_type, related_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [request.learner_id, "Teacher cancelled the accepted request",
       "Your accepted request to learn " + request.language + " has been cancelled by the teacher. You can choose another teacher.",
       "lesson_request_response", request.id]
    );
    await client.query("COMMIT");
    return res.json({ message: "Accepted learner request cancelled." });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Cancel accepted learner request:", error.message);
    return res.status(500).json({ error: "Unable to cancel this learner request. Please try again." });
  } finally {
    client.release();
  }
});

// Teacher sends a follow-up question to a learner after accepting their request.
app.post("/api/tutor/accepted-lesson-requests/:id/follow-up", requireTutor, requireApprovedAccount, async (req, res) => {
  const requestId = validId(req.params.id);
  const message = cleanText(req.body && req.body.message, 1500);

  if (!requestId) {
    return res.status(400).json({ error: "Invalid lesson request." });
  }
  if (!message || message.length < 5) {
    return res.status(400).json({ error: "Write a follow-up message of at least 5 characters." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const requestResult = await client.query(
      `SELECT r.id, r.learner_id, r.language, r.class_started_at,
              u.full_name AS teacher_name,
              p.outline_required, p.schedule_required,
              p.teacher_outline_available, p.teacher_schedule_available, p.course_outline
       FROM tutor_lesson_requests r
       JOIN users u ON u.id = r.tutor_id
       LEFT JOIN lesson_preparation p ON p.lesson_request_id = r.id
       WHERE r.id = $1 AND r.tutor_id = $2 AND r.status = 'accepted'
       FOR UPDATE OF r`,
      [requestId, req.session.user.id]
    );
    if (!requestResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Accepted learner request not found." });
    }

    const request = requestResult.rows[0];
    const preparationComplete =
      (request.outline_required === true || request.schedule_required === true) &&
      (!request.outline_required || request.teacher_outline_available === false ||
        (request.teacher_outline_available === true && String(request.course_outline || "").trim().length > 0)) &&
      (!request.schedule_required || request.teacher_schedule_available === true || request.teacher_schedule_available === false);
    if (!request.class_started_at && preparationComplete) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Teacher messaging is paused until the scheduled class starts." });
    }
    const title = "Your teacher has a follow-up question";
    const notificationMessage =
      request.teacher_name + " has a follow-up question about your " +
      request.language + " learning request: " + message;

    await client.query(
      `INSERT INTO notifications
       (user_id, title, message, notification_type, related_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [request.learner_id, title, notificationMessage, "lesson_request_follow_up", request.id]
    );
    await client.query("COMMIT");
    return res.status(201).json({ message: "Your follow-up request has been sent to the learner." });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) {
      console.error("Follow-up rollback error:", rollbackError.message);
    }
    console.error("Teacher learner follow-up error:", error.message);
    return res.status(500).json({ error: "Unable to send the follow-up request. Please try again." });
  } finally {
    client.release();
  }
});

// Teacher sends proposed teaching arrangements before accepting a learner request.
app.post("/api/tutor/lesson-requests/:id/offer", requireTutor, requireApprovedAccount, async (req, res) => {
  const requestId = validId(req.params.id);
  const paymentMethod = cleanText(req.body && req.body.paymentMethod, 30);
  const paymentTerms = cleanText(req.body && req.body.paymentTerms, 80);
  const allowedMethods = ["PayPal", "M-Pesa", "Other"];
  const allowedTerms = [
    "Upon completion of full course",
    "After each lesson",
    "Weekly"
  ];

  if (!requestId) return res.status(400).json({ error: "Invalid lesson request." });
  if (!allowedMethods.includes(paymentMethod) || !allowedTerms.includes(paymentTerms)) {
    return res.status(400).json({ error: "Please choose a valid payment method and arrangement." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const requestResult = await client.query(
      `SELECT r.id, r.learner_id, r.language, u.full_name AS teacher_name
       FROM tutor_lesson_requests r
       JOIN users u ON u.id = r.tutor_id
       WHERE r.id = $1 AND r.tutor_id = $2 AND r.status = 'accepted'
       FOR UPDATE OF r`,
      [requestId, req.session.user.id]
    );
    if (!requestResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Accepted learner request not found." });
    }

    const request = requestResult.rows[0];
    const acceptedResult = await client.query(
      `UPDATE tutor_lesson_requests
       SET status = 'offered', payment_method = $3, payment_terms = $4, updated_at = NOW()
       WHERE id = $1 AND tutor_id = $2 AND status = 'accepted'
       RETURNING id`,
      [requestId, req.session.user.id, paymentMethod, paymentTerms]
    );
    if (!acceptedResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This learner request has already been updated." });
    }

    const message =
      request.teacher_name + " has shared their proposed teaching arrangements for your " +
      request.language + " learning request.\n\n" +
      "My Teaching Arrangements\n" +
      "Preferred Payment Method: " + paymentMethod + "\n" +
      "Preferred Payment Arrangement: " + paymentTerms + "\n\n" +
      "Please review these arrangements and let your teacher know whether you agree.";

    await client.query(
      `INSERT INTO notifications
       (user_id, title, message, notification_type, related_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [request.learner_id, "Your teacher has shared teaching arrangements", message, "lesson_request_offer", request.id]
    );
    await client.query("COMMIT");
    return res.status(201).json({ message: "Your teaching conditions have been sent. The learner can now accept or decline." });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) {
      console.error("Teaching arrangement rollback error:", rollbackError.message);
    }
    console.error("Teacher teaching arrangement offer error:", error.message);
    return res.status(500).json({ error: "Unable to send your teaching arrangements. Please try again." });
  } finally {
    client.release();
  }
});


app.patch("/api/learner/lesson-requests/:id/response", requireLearner, requireApprovedAccount, async (req, res) => {
  const requestId = validId(req.params.id);
  const status = cleanText(req.body && req.body.status, 20).toLowerCase();
  if (!requestId) return res.status(400).json({ error: "Invalid lesson request." });
  if (!["accepted", "declined"].includes(status)) return res.status(400).json({ error: "Choose accept or decline." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE tutor_lesson_requests SET status = $1, updated_at = NOW()
       WHERE id = $2 AND learner_id = $3 AND status = 'offered'
       RETURNING id, tutor_id, language, payment_method, payment_terms, status`,
      [status, requestId, req.session.user.id]
    );
    if (!result.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This offer is no longer awaiting your response." });
    }
    const r = result.rows[0];
    const title = status === "accepted" ? "The learner accepted your teaching conditions" : "The learner declined your teaching conditions";
    const message = status === "accepted"
      ? "The learner accepted your proposed payment method (" + r.payment_method + ") and arrangement (" + r.payment_terms + "). You can now follow up to arrange the first lesson."
      : "The learner declined your proposed teaching conditions for " + r.language + ". You may contact the learner to discuss alternatives.";
    await client.query(
      `INSERT INTO notifications (user_id, title, message, notification_type, related_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [r.tutor_id, title, message, "lesson_request_response", r.id]
    );
    await client.query("COMMIT");
    return res.json({ message: status === "accepted" ? "You accepted the teacher's conditions." : "You declined the teacher's conditions.", request: r });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) {}
    console.error("Learner teaching conditions response error:", error.message);
    return res.status(500).json({ error: "Unable to save your response. Please try again." });
  } finally { client.release(); }
});


app.post("/api/tutor/lesson-requests/:id/start-class", requireTutor, requireApprovedAccount, requireActiveTutor, async (req, res) => {
  const requestId = validId(req.params.id);
  if (!requestId) return res.status(400).json({ error: "Invalid lesson request." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Starting an accepted lesson no longer depends on a scheduled date/time.
    // The teacher may start immediately; the first classroom message also
    // starts the class automatically when class_started_at is still null.
    const started = await client.query(
      `UPDATE tutor_lesson_requests SET class_started_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND tutor_id = $2 AND status = 'accepted' AND class_started_at IS NULL
       RETURNING id, learner_id, language, class_started_at`,
      [requestId, req.session.user.id]
    );
    if (!started.rows.length) {
      const existing = await client.query(
        `SELECT id, class_started_at FROM tutor_lesson_requests
         WHERE id = $1 AND tutor_id = $2 AND status = 'accepted'`,
        [requestId, req.session.user.id]
      );
      if (!existing.rows.length) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "The learner must accept your teaching conditions before you can start this class." });
      }
      await client.query("COMMIT");
      return res.json({ message: "This class has already been started.", alreadyStarted: true, classStartedAt: existing.rows[0].class_started_at });
    }
    const request = started.rows[0];
    await client.query(
      `INSERT INTO notifications (user_id, title, message, notification_type, related_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [request.learner_id, "Your teacher has started the class",
       "Your " + request.language + " class has been marked as started by your teacher. You can now continue with your teacher through Teach & Earn.",
       "lesson_class_started", request.id]
    );
    await client.query("COMMIT");
    return res.json({ message: "Class started. The learner has been notified.", classStartedAt: request.class_started_at });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) {}
    console.error("Start lesson class error:", error.message);
    return res.status(500).json({ error: "Unable to start this class. Please try again." });
  } finally { client.release(); }

});

// =====================================================
// PRE-CLASS PREPARATION AND LESSON SCHEDULING
// =====================================================

app.post("/api/classrooms/:requestId/preparation", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  if (!requestId || String(req.session.user.role || "").toLowerCase() !== "learner") {
    return res.status(403).json({ error: "Only the assigned learner can request preparation." });
  }
  const item = String(req.body && req.body.item || "").toLowerCase();
  if (item !== "outline" && item !== "schedule") {
    return res.status(400).json({ error: "Choose either the course outline or lesson schedule." });
  }
  const isOutline = item === "outline";
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const requestResult = await client.query(
      `SELECT id, tutor_id, class_started_at FROM tutor_lesson_requests
       WHERE id = $1 AND status = 'accepted' AND learner_id = $2 FOR UPDATE`,
      [requestId, req.session.user.id]
    );
    if (!requestResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Accepted lesson request not found." });
    }
    if (isOutline && !requestResult.rows[0].class_started_at) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "The course outline becomes available to the learner when the class starts." });
    }
    const existing = await client.query(
      "SELECT outline_required, schedule_required FROM lesson_preparation WHERE lesson_request_id=$1 FOR UPDATE",
      [requestId]
    );
    if (existing.rows.length && (isOutline ? existing.rows[0].outline_required : existing.rows[0].schedule_required)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This preparation item has already been requested." });
    }
    const result = await client.query(
      `INSERT INTO lesson_preparation
       (lesson_request_id, outline_required, schedule_required, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (lesson_request_id) DO UPDATE SET
         outline_required = lesson_preparation.outline_required OR EXCLUDED.outline_required,
         schedule_required = lesson_preparation.schedule_required OR EXCLUDED.schedule_required,
         updated_at = NOW()
       RETURNING *`,
      [requestId, isOutline, !isOutline]
    );
    const label = isOutline ? "course outline" : "lesson schedule";
    const question = isOutline
      ? "Do you have a course outline showing what we will learn?"
      : "Do you have a lesson schedule?";
    await client.query(
      `INSERT INTO lesson_chat_messages (lesson_request_id, sender_id, message)
       VALUES ($1, $2, $3)`,
      [requestId, req.session.user.id, question]
    );

    const requestedItems = [];
    if (result.rows[0].schedule_required) requestedItems.push("lesson schedule");
    if (result.rows[0].outline_required) requestedItems.push("course outline");
    const notificationTitle = requestedItems.length === 2
      ? "Learner sent two lesson preparation requests"
      : "Learner sent a lesson preparation request";
    const notificationMessage =
      "The learner has sent these requests in your private classroom: " +
      requestedItems.map(item => item === "course outline"
        ? "“Do you have a course outline showing what we will learn?”"
        : "“Do you have a lesson schedule?”").join(" and ") +
      " Open the classroom to respond to each question.";
    await client.query(
      `INSERT INTO notifications (user_id,title,message,notification_type,related_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [requestResult.rows[0].tutor_id, notificationTitle, notificationMessage,
       "lesson_preparation", requestId]
    );
    await client.query("COMMIT");
    return res.status(201).json({
      preparation: result.rows[0],
      message: "Your " + label + " question has been sent to your teacher's classroom chat."
    });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) {}
    console.error("Create lesson preparation request error:", error.message);
    return res.status(500).json({ error: "Unable to send your preparation request." });
  } finally {
    client.release();
  }
});

app.patch("/api/classrooms/:requestId/preparation", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  if (!requestId || String(req.session.user.role || "").toLowerCase() !== "tutor") {
    return res.status(403).json({ error: "Only the assigned teacher can respond." });
  }
  const wantsPremiumPreparation = req.body &&
    (req.body.outlineAvailable === true || req.body.scheduleAvailable === true);
  if (wantsPremiumPreparation) {
    try {
      const membership = await getMembership(req.session.user.id);
      const packageName = String(membership && membership.package_name || "").trim().toLowerCase();
      if (packageName !== "plus" && packageName !== "premium") {
        return res.status(403).json({
          error: "Course outlines and lesson schedules are available with the Plus and Premium packages. Upgrade your package to use them.",
          redirectTo: "/packages.html?required=plus-preparation-features"
        });
      }
    } catch (error) {
      console.error("Check preparation package access:", error.message);
      return res.status(500).json({ error: "Unable to verify your package. Please try again." });
    }
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existingResult = await client.query(
      `SELECT p.* FROM lesson_preparation p
       JOIN tutor_lesson_requests r ON r.id = p.lesson_request_id
       WHERE r.id = $1 AND r.tutor_id = $2
       FOR UPDATE OF p`,
      [requestId, req.session.user.id]
    );
    if (!existingResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "The learner has not submitted a preparation request." });
    }
    const existing = existingResult.rows[0];
    const outlineAnswer = existing.outline_required && existing.teacher_outline_available === null &&
      req.body && typeof req.body.outlineAvailable === "boolean" ? req.body.outlineAvailable : null;
    const scheduleAnswer = existing.schedule_required && existing.teacher_schedule_available === null &&
      req.body && typeof req.body.scheduleAvailable === "boolean" ? req.body.scheduleAvailable : null;
    if (outlineAnswer === null && scheduleAnswer === null) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "You have already sent an answer for each selected item." });
    }
    const result = await client.query(
      `UPDATE lesson_preparation p SET
         teacher_outline_available = CASE WHEN p.teacher_outline_available IS NULL AND $3::boolean IS NOT NULL THEN $3 ELSE p.teacher_outline_available END,
         teacher_schedule_available = CASE WHEN p.teacher_schedule_available IS NULL AND $4::boolean IS NOT NULL THEN $4 ELSE p.teacher_schedule_available END,
         course_outline = CASE WHEN p.teacher_outline_available IS NULL AND $3::boolean IS NOT NULL THEN NULL ELSE p.course_outline END,
         lesson_schedule = CASE WHEN p.teacher_schedule_available IS NULL AND $4::boolean IS NOT NULL THEN NULL ELSE p.lesson_schedule END,
         updated_at = NOW()
       WHERE p.lesson_request_id = $1
         AND EXISTS (
           SELECT 1 FROM tutor_lesson_requests r
           WHERE r.id = p.lesson_request_id AND r.tutor_id = $2
         )
       RETURNING p.*`,
      [requestId, req.session.user.id, outlineAnswer, scheduleAnswer]
    );
    const p = result.rows[0];
    const answers = [];
    if (outlineAnswer !== null) {
      answers.push("Course outline: " + (outlineAnswer ? "Yes, I have." : "No, I don't have."));
    }
    if (scheduleAnswer !== null) {
      answers.push("Lesson schedule: " + (scheduleAnswer ? "Yes, I have." : "No, I don't have."));
    }
    for (const answer of answers) {
      await client.query(
        `INSERT INTO lesson_chat_messages (lesson_request_id, sender_id, message)
         VALUES ($1, $2, $3)`,
        [requestId, req.session.user.id, answer]
      );
    }
    const responseMessage = answers.join(" ");
    await client.query(
      `INSERT INTO notifications (user_id,title,message,notification_type,related_id)
       SELECT learner_id,$2,$3,$4,id FROM tutor_lesson_requests WHERE id=$1`,
      [requestId, "Teacher answered your preparation questions", responseMessage + " Open the classroom to view the answers.", "lesson_preparation", requestId]
    );
    await client.query("COMMIT");
    const outstanding = (p.outline_required && p.teacher_outline_available !== true) ||
      (p.schedule_required && p.teacher_schedule_available !== true);
    return res.json({
      preparation: p,
      message: outstanding
        ? "Your answers were sent to the learner. Any item answered No remains outstanding."
        : "Your answers were sent to the classroom chat and the learner has been notified."
    });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) {}
    console.error("Respond to lesson preparation error:", error.message);
    return res.status(500).json({ error: "Unable to save your response." });
  } finally {
    client.release();
  }
});

app.post("/api/classrooms/:requestId/schedule", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  const role = String(req.session.user.role || "").toLowerCase();
  if (!requestId || role !== "learner") return res.status(403).json({ error: "Only the learner can set the first class time." });
  const proposed = new Date(req.body && req.body.startAt);
  if (!req.body || !req.body.startAt || Number.isNaN(proposed.getTime()) || proposed.getTime() <= Date.now()) {
    return res.status(400).json({ error: "Choose a valid future date and time." });
  }
  try {
    const result = await pool.query(
      `INSERT INTO lesson_preparation (lesson_request_id, proposed_start_at, confirmed_start_at, updated_at)
       SELECT r.id, $2, $2, NOW()
       FROM tutor_lesson_requests r
       WHERE r.id=$1 AND r.learner_id=$3 AND r.status='accepted'
         AND r.class_started_at IS NULL
       ON CONFLICT (lesson_request_id) DO UPDATE
         SET proposed_start_at=EXCLUDED.proposed_start_at,
             confirmed_start_at=EXCLUDED.confirmed_start_at,
             updated_at=NOW()
       RETURNING *`,
      [requestId, proposed.toISOString(), req.session.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: "Accepted lesson request not found." });
    await pool.query(
      `INSERT INTO notifications (user_id,title,message,notification_type,related_id)
       SELECT tutor_id,$2,$3,$4,id FROM tutor_lesson_requests WHERE id=$1`,
      [requestId, "First class time confirmed", "The learner selected " + proposed.toLocaleString() + ". The first class time is automatically confirmed. You can start the class when the scheduled time arrives.", "lesson_schedule", requestId]
    );
    return res.json({ preparation: result.rows[0], message: "Your first class time is confirmed automatically." });
  } catch (error) {
    console.error("Set first class time error:", error.message);
    return res.status(500).json({ error: "Unable to confirm this class time." });
  }
});

app.patch("/api/classrooms/:requestId/schedule", requireLogin, async (req, res) => {
  return res.status(403).json({
    error: "The learner manages first-class scheduling. Teachers cannot change or confirm the selected time."
  });
});

// =====================================================
// PRIVATE LESSON CLASSROOM
// One private chat per accepted teacher-learner request.
// =====================================================

app.patch("/api/classrooms/:requestId/course-outline", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  const userId = Number(req.session.user.id);
  if (!requestId || String(req.session.user.role || "").toLowerCase() !== "tutor") {
    return res.status(403).json({ error: "Only the assigned teacher can prepare the course outline." });
  }
  const preparationState = await pool.query(
    `SELECT r.class_started_at, p.outline_required, p.schedule_required,
            p.teacher_outline_available, p.teacher_schedule_available, p.course_outline
     FROM tutor_lesson_requests r
     LEFT JOIN lesson_preparation p ON p.lesson_request_id = r.id
     WHERE r.id=$1 AND r.tutor_id=$2 AND r.status='accepted'`,
    [requestId, userId]
  );
  if (!preparationState.rows.length) return res.status(404).json({ error: "Accepted classroom not found." });
  const state = preparationState.rows[0];
  const preparationComplete =
    (state.outline_required === true || state.schedule_required === true) &&
    (!state.outline_required || state.teacher_outline_available === false ||
      (state.teacher_outline_available === true && String(state.course_outline || "").trim().length > 0)) &&
    (!state.schedule_required || state.teacher_schedule_available === true || state.teacher_schedule_available === false);
  if (!state.class_started_at && preparationComplete) {
    return res.status(403).json({ error: "Your preparation responses are complete. Wait for the learner to schedule the first class." });
  }
  const courseOutline = cleanText(req.body && req.body.courseOutline, 8000);
  if (!courseOutline) return res.status(400).json({ error: "Enter the course outline before saving." });
  try {
    const membership = await getMembership(userId);
    const packageName = String(membership && membership.package_name || "").trim().toLowerCase();
    if (packageName !== "plus" && packageName !== "premium") {
      return res.status(403).json({
        error: "Course outlines are available with the Plus and Premium packages.",
        redirectTo: "/packages.html?required=plus-preparation-features"
      });
    }
    const result = await pool.query(
      `INSERT INTO lesson_preparation (lesson_request_id, course_outline, updated_at)
       SELECT id, $3, NOW()
       FROM tutor_lesson_requests
       WHERE id=$1 AND tutor_id=$2 AND status='accepted'
       ON CONFLICT (lesson_request_id) DO UPDATE
         SET course_outline=EXCLUDED.course_outline, updated_at=NOW()
       RETURNING course_outline`,
      [requestId, userId, courseOutline]
    );
    if (!result.rows.length) return res.status(404).json({ error: "Accepted classroom not found." });
    return res.json({ course_outline: result.rows[0].course_outline, message: "Course outline saved. The learner can access it when the class starts." });
  } catch (error) {
    console.error("Save classroom course outline error:", error.message);
    return res.status(500).json({ error: "Unable to save the course outline." });
  }
});


app.post("/api/classrooms/:requestId/confirm-well", requireLogin, async (req, res) => {
  const requestId=validId(req.params.requestId);
  const userId=Number(req.session.user.id);
  const role=String(req.session.user.role||"").toLowerCase();
  if(!requestId||role!=="learner")return res.status(403).json({error:"Only the learner can confirm the class."});
  try{
    const client=await pool.connect();
    try{
      await client.query("BEGIN");
      const result=await client.query(
        "SELECT id,tutor_id,learner_id,teacher_completed_at,learner_completed_at FROM tutor_lesson_requests WHERE id=$1 AND learner_id=$2 AND status='accepted' FOR UPDATE",
        [requestId,userId]
      );
      if(!result.rows.length){await client.query("ROLLBACK");return res.status(404).json({error:"Completed classroom not found."});}
      const room=result.rows[0];
      if(!room.teacher_completed_at&&!room.learner_completed_at){await client.query("ROLLBACK");return res.status(409).json({error:"Your teacher must end the class before you can complete it."});}
      await client.query(
        "UPDATE tutor_lesson_requests SET learner_completed_at=COALESCE(learner_completed_at,NOW()), learner_payment_confirmed_at=COALESCE(learner_payment_confirmed_at,NOW()), class_completed_at=COALESCE(class_completed_at,NOW()), updated_at=NOW() WHERE id=$1",
        [requestId]
      );
      await unlockTeacherWelcomeReward(client, room.tutor_id, requestId);
      await client.query(
        "INSERT INTO notifications(user_id,title,message,notification_type,related_id) SELECT $1,$2,$3,$4,$5 WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE user_id=$1 AND notification_type=$4 AND related_id=$5)",
        [room.tutor_id,"Class confirmed — payment next","The learner has completed and confirmed the class. Your payment will be processed immediately. Please check your earnings and payment notifications.","lesson_well_confirmed",requestId]
      );
      await client.query("COMMIT");
      return res.json({confirmed:true,message:"Class completed. Your teacher has been notified that payment will be processed immediately."});
    }catch(error){try{await client.query("ROLLBACK");}catch(_){}throw error;}
    finally{client.release();}
  }catch(error){console.error("Confirm class went well error:",error.message);return res.status(500).json({error:"Unable to confirm this class right now."});}
});

app.post("/api/classrooms/:requestId/pause", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  const userId = Number(req.session.user.id);
  const role = String(req.session.user.role || "").toLowerCase();
  const action = String(req.body && req.body.action || "").toLowerCase();
  if (!requestId || !["tutor", "learner"].includes(role) || !["pause", "resume"].includes(action)) {
    return res.status(400).json({ error: "Choose whether to pause or resume this class." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT id,tutor_id,learner_id,class_started_at,class_paused_at,class_paused_total_ms,
              teacher_completed_at,learner_completed_at,class_completed_at
       FROM tutor_lesson_requests
       WHERE id=$1 AND status='accepted' AND ($2=tutor_id OR $2=learner_id)
       FOR UPDATE`,
      [requestId, userId]
    );
    if (!found.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "This classroom is unavailable." });
    }
    const room = found.rows[0];
    if (!room.class_started_at || room.teacher_completed_at || room.learner_completed_at || room.class_completed_at) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Only an active class can be paused or resumed." });
    }
    if (action === "pause" && !room.class_paused_at) {
      await client.query(
        "UPDATE tutor_lesson_requests SET class_paused_at=NOW(), updated_at=NOW() WHERE id=$1",
        [requestId]
      );
    } else if (action === "resume" && room.class_paused_at) {
      await client.query(
        "UPDATE tutor_lesson_requests SET class_paused_total_ms=COALESCE(class_paused_total_ms,0)+GREATEST(0,(EXTRACT(EPOCH FROM (NOW()-class_paused_at))*1000)::BIGINT), class_paused_at=NULL, updated_at=NOW() WHERE id=$1",
        [requestId]
      );
    }
    const updated = await client.query(
      "SELECT class_paused_at,class_paused_total_ms FROM tutor_lesson_requests WHERE id=$1",
      [requestId]
    );
    const paused = Boolean(updated.rows[0].class_paused_at);
    const otherUserId = Number(room.tutor_id) === userId ? room.learner_id : room.tutor_id;
    await client.query(
      "INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)",
      [otherUserId, paused ? "Class paused" : "Class resumed",
       paused ? "Your class partner paused the lesson. The timer is stopped until either of you resumes." : "Your class partner resumed the lesson. The class timer is running again.",
       paused ? "lesson_class_paused" : "lesson_class_resumed", requestId]
    );
    await client.query("COMMIT");
    res.set("Cache-Control", "no-store");
    return res.json({ paused, pausedAt: updated.rows[0].class_paused_at, pausedTotalMs: Number(updated.rows[0].class_paused_total_ms || 0),
      message: paused ? "Class paused. The lesson timer has stopped." : "Class resumed. The lesson timer is running again." });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    console.error("Pause or resume classroom error:", error.message);
    return res.status(500).json({ error: "Unable to update the class pause state." });
  } finally {
    client.release();
  }
});

app.post("/api/classrooms/:requestId/confirm-completion", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  const userId = Number(req.session.user.id);
  const role = String(req.session.user.role || "").toLowerCase();
  if (!requestId || !["tutor", "learner"].includes(role)) return res.status(400).json({ error: "Invalid classroom completion request." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT id,tutor_id,learner_id,class_started_at,teacher_completed_at,learner_completed_at,learner_payment_confirmed_at,class_completed_at
       FROM tutor_lesson_requests WHERE id=$1 AND status='accepted'
       AND ($2=tutor_id OR $2=learner_id) FOR UPDATE`,
      [requestId,userId]
    );
    if (!result.rows.length) { await client.query("ROLLBACK"); return res.status(404).json({error:"Classroom not found."}); }
    const room=result.rows[0];
    if (!room.class_started_at) { await client.query("ROLLBACK"); return res.status(409).json({error:"The class has not started yet."}); }
    // Learners may end the class at any time after the teacher has started it.
    if (room.class_completed_at) {
      await unlockTeacherWelcomeReward(client, room.tutor_id, requestId);
      await client.query("COMMIT");
      return res.json({completed:true,teacherConfirmed:Boolean(room.teacher_completed_at),learnerConfirmed:Boolean(room.learner_completed_at),message:"This first lesson is completed. You can now schedule subsequent lessons."});
    }
    const column=role==="tutor"?"teacher_completed_at":"learner_completed_at";
    if (role === "learner") {
      await client.query(
        `UPDATE tutor_lesson_requests
         SET learner_completed_at=COALESCE(learner_completed_at,NOW()),
             learner_payment_confirmed_at=COALESCE(learner_payment_confirmed_at,NOW()),
             updated_at=NOW()
         WHERE id=$1`,
        [requestId]
      );
    } else {
      await client.query(
        `UPDATE tutor_lesson_requests
         SET teacher_completed_at=COALESCE(teacher_completed_at,NOW()), updated_at=NOW()
         WHERE id=$1`,
        [requestId]
      );
    }
    const updated=await client.query(
      `UPDATE tutor_lesson_requests
       SET class_completed_at=CASE WHEN $2='learner' OR (teacher_completed_at IS NOT NULL AND learner_completed_at IS NOT NULL) THEN COALESCE(class_completed_at,NOW()) ELSE class_completed_at END,
           updated_at=NOW() WHERE id=$1
       RETURNING tutor_id,learner_id,teacher_completed_at,learner_completed_at,learner_payment_confirmed_at,class_completed_at`,[requestId,role]);
    const state=updated.rows[0],both=Boolean(state.class_completed_at),other=role==="tutor"?state.learner_id:state.tutor_id;
    if (both) await unlockTeacherWelcomeReward(client, state.tutor_id, requestId);
    await client.query(
      `INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)`,
      [other,both?(role==="learner"?"First lesson completed":"Lesson completed by both participants"):"Please confirm lesson completion",
       both?(role==="learner"?"The learner has ended the class and confirmed payment. Subsequent lesson booking is now unlocked.":"Both you and your class partner have confirmed this 60-minute lesson is completed."):"Your class partner has confirmed the lesson is complete. Please open the classroom and confirm completion too.",
       both?"lesson_completed":"lesson_completion_confirmation",requestId]);
    await client.query("COMMIT");
    return res.json({completed:both,teacherConfirmed:Boolean(state.teacher_completed_at),learnerConfirmed:Boolean(state.learner_completed_at),paymentConfirmed:Boolean(state.learner_payment_confirmed_at),
      message:both?"The learner has ended the class and confirmed payment. Subsequent lesson scheduling is now unlocked.":"Your confirmation has been saved. The learner can unlock subsequent scheduling by marking the lesson complete."});
  } catch(error) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    console.error("Confirm lesson completion error:",error.message);
    return res.status(500).json({error:"Unable to confirm lesson completion."});
  } finally { client.release(); }
});


/* Teacher sets the next lesson after learner completion; saving requires Plus/Premium. */
app.post("/api/classrooms/:requestId/teacher-next-session", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  const userId = Number(req.session.user.id);
  const role = String(req.session.user.role || "").toLowerCase();
  const proposed = new Date(req.body && req.body.startAt);
  if (!requestId || role !== "tutor") return res.status(403).json({ error: "Only the assigned teacher can set the next class." });
  if (!req.body || !req.body.startAt || Number.isNaN(proposed.getTime()) || proposed.getTime() <= Date.now()) {
    return res.status(400).json({ error: "Choose a valid future day and time." });
  }
  const membership = await getMembership(userId);
  const packageName = String(membership && membership.package_name || "").trim().toLowerCase();
  if (!membership || !["basic", "plus", "premium"].includes(packageName)) {
    return res.status(403).json({
      error: "An active Basic, Plus or Premium package is required to propose a next class time.",
      redirectTo: "/packages.html?required=lesson-scheduling"
    });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const room = await client.query(
      `SELECT id, learner_id, learner_completed_at, class_completed_at
       FROM tutor_lesson_requests
       WHERE id=$1 AND tutor_id=$2 AND status='accepted'
       FOR UPDATE`,
      [requestId, userId]
    );
    if (!room.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Accepted classroom not found." });
    }
    if (!room.rows[0].learner_completed_at && !room.rows[0].class_completed_at) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "The current class must be completed before the next class can be scheduled." });
    }
    const active = await client.query(
      "SELECT id FROM lesson_class_sessions WHERE lesson_request_id=$1 AND status IN ('pending','scheduled','started') LIMIT 1",
      [requestId]
    );
    if (active.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "A next lesson is already pending, scheduled, or in progress." });
    }
    const nextNumber = await client.query(
      "SELECT COALESCE(MAX(session_number),1)+1 AS next_number FROM lesson_class_sessions WHERE lesson_request_id=$1",
      [requestId]
    );
    const created = await client.query(
      `INSERT INTO lesson_class_sessions
       (lesson_request_id,session_number,proposed_start_at,confirmed_start_at,status,teacher_proposed)
       VALUES($1,$2,$3,NULL,'pending',TRUE)
       RETURNING id,session_number,proposed_start_at,confirmed_start_at,status,teacher_proposed,created_at`,
      [requestId, Number(nextNumber.rows[0].next_number), proposed.toISOString()]
    );
    await client.query(
      `INSERT INTO notifications(user_id,title,message,notification_type,related_id)
       VALUES($1,$2,$3,$4,$5)`,
      [room.rows[0].learner_id, "Your teacher proposed a next class time",
       "Your teacher proposed lesson " + created.rows[0].session_number + " for " + proposed.toLocaleString() + ". Please accept or decline this proposed time.",
       "lesson_schedule_request", created.rows[0].id]
    );
    await client.query("COMMIT");
    return res.status(201).json({ session: created.rows[0], message: "Schedule request sent. The classroom will open after your learner accepts." });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    console.error("Teacher set next class error:", error.message);
    return res.status(500).json({ error: "Unable to save the next class. Please try again." });
  } finally {
    client.release();
  }
});

// Subsequent lesson bookings unlock only after the learner marks the first lesson complete.
app.post("/api/classrooms/:requestId/sessions", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  const role = String(req.session.user.role || "").toLowerCase();
  const proposed = new Date(req.body && req.body.startAt);
  if (!requestId || role !== "learner") return res.status(403).json({ error: "Only the learner can request a subsequent lesson." });
  if (!req.body || !req.body.startAt || Number.isNaN(proposed.getTime()) || proposed.getTime() <= Date.now()) return res.status(400).json({ error: "Choose a valid future date and time." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const room = await client.query(`SELECT id,tutor_id,learner_completed_at FROM tutor_lesson_requests WHERE id=$1 AND learner_id=$2 AND status='accepted' FOR UPDATE`,[requestId,req.session.user.id]);
    if (!room.rows.length) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Accepted classroom not found." }); }
    if (!room.rows[0].learner_completed_at) { await client.query("ROLLBACK"); return res.status(409).json({ error: "Complete the first lesson before scheduling another lesson." }); }
    const active = await client.query(`SELECT id FROM lesson_class_sessions WHERE lesson_request_id=$1 AND status IN ('pending','scheduled','started') LIMIT 1`,[requestId]);
    if (active.rows.length) { await client.query("ROLLBACK"); return res.status(409).json({ error: "You already have a pending or confirmed next lesson. Wait for the teacher's response before requesting another." }); }
    const nextNumber = await client.query(`SELECT COALESCE(MAX(session_number),1)+1 AS next_number FROM lesson_class_sessions WHERE lesson_request_id=$1`,[requestId]);
    const created = await client.query(`INSERT INTO lesson_class_sessions(lesson_request_id,session_number,proposed_start_at,status) VALUES($1,$2,$3,'pending') RETURNING id,session_number,proposed_start_at,confirmed_start_at,status,created_at`,[requestId,Number(nextNumber.rows[0].next_number),proposed.toISOString()]);
    const teacherPackage = await client.query(
      `SELECT package_name FROM tutor_memberships
       WHERE tutor_id=$1 AND status='active' AND expires_at>NOW()
       ORDER BY expires_at DESC LIMIT 1`,
      [room.rows[0].tutor_id]
    );
    const teacherCanSchedule = ["plus","premium"].includes(String(teacherPackage.rows[0] && teacherPackage.rows[0].package_name || "").trim().toLowerCase());
    const noticeTitle = teacherCanSchedule ? "New lesson booking request" : "Lesson scheduling upgrade available";
    const noticeMessage = teacherCanSchedule
      ? "A learner has requested lesson " + created.rows[0].session_number + " for " + proposed.toLocaleString() + ". Open your classroom to confirm or decline."
      : "A learner has requested a follow-up lesson. Upgrade to Plus or Premium to unlock lesson scheduling and manage bookings.";
    await client.query(`INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)`,
      [room.rows[0].tutor_id,noticeTitle,noticeMessage,teacherCanSchedule?"lesson_booking":"lesson_scheduling_upgrade",requestId]);
    await client.query("COMMIT");
    return res.status(201).json({session:created.rows[0],message:"Your lesson booking request has been sent. It will remain pending until the teacher can confirm it."});
  } catch(error) { try { await client.query("ROLLBACK"); } catch(_) {} console.error("Create subsequent lesson booking error:",error.message); return res.status(500).json({error:"Unable to request this lesson. Please try again."}); }
  finally { client.release(); }
});

app.post("/api/tutor/class-sessions/:sessionId/start", requireTutor, requireApprovedAccount, async (req,res)=>{
  const sessionId=validId(req.params.sessionId);
  if(!sessionId)return res.status(400).json({error:"Invalid lesson booking."});
  const membership=await getMembership(req.session.user.id),packageName=String(membership&&membership.package_name||"").trim().toLowerCase();
  if(!membership||!["plus","premium"].includes(packageName))return res.status(403).json({error:"Starting scheduled lessons is available only with Plus or Premium.",redirectTo:"/packages.html?required=lesson-scheduling"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const found=await client.query(`SELECT s.id,s.lesson_request_id,s.confirmed_start_at,s.status,r.learner_id FROM lesson_class_sessions s JOIN tutor_lesson_requests r ON r.id=s.lesson_request_id WHERE s.id=$1 AND r.tutor_id=$2 AND r.status='accepted' FOR UPDATE OF s,r`,[sessionId,req.session.user.id]);
    if(!found.rows.length){await client.query("ROLLBACK");return res.status(404).json({error:"Scheduled lesson not found."});}
    const booking=found.rows[0];
    if(booking.status!=="scheduled"){await client.query("ROLLBACK");return res.status(409).json({error:"Only a confirmed lesson can be started."});}
    if(!booking.confirmed_start_at||new Date(booking.confirmed_start_at).getTime()>Date.now()){await client.query("ROLLBACK");return res.status(409).json({error:"The scheduled lesson time has not arrived yet."});}
    const started=await client.query(`UPDATE lesson_class_sessions SET status='started',started_at=COALESCE(started_at,NOW()),updated_at=NOW() WHERE id=$1 RETURNING id,session_number,started_at,status`,[sessionId]);
    await client.query(`INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)`,[booking.learner_id,"Your next lesson has started","Your teacher has started lesson "+started.rows[0].session_number+". Open your classroom to continue learning.","lesson_class_started",booking.lesson_request_id]);
    await client.query("COMMIT");return res.json({session:started.rows[0],message:"Your scheduled lesson has started."});
  }catch(error){try{await client.query("ROLLBACK");}catch(_){}console.error("Start scheduled lesson error:",error.message);return res.status(500).json({error:"Unable to start this scheduled lesson."});}
  finally{client.release();}
});

app.post("/api/classrooms/:requestId/sessions/:sessionId/complete", requireLogin, async (req,res)=>{
  const requestId=validId(req.params.requestId),sessionId=validId(req.params.sessionId);
  if(!requestId||!sessionId||String(req.session.user.role||"").toLowerCase()!=="learner")return res.status(403).json({error:"Only the learner can complete a scheduled lesson."});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const found=await client.query(`SELECT s.id,s.session_number,s.status,s.started_at,r.tutor_id FROM lesson_class_sessions s JOIN tutor_lesson_requests r ON r.id=s.lesson_request_id WHERE s.id=$1 AND s.lesson_request_id=$2 AND r.learner_id=$3 AND r.status='accepted' FOR UPDATE OF s,r`,[sessionId,requestId,req.session.user.id]);
    if(!found.rows.length){await client.query("ROLLBACK");return res.status(404).json({error:"Scheduled lesson not found."});}
    const lesson=found.rows[0];
    if(lesson.status==="completed"){await client.query("COMMIT");return res.json({completed:true,message:"This lesson is already marked complete."});}
    if(lesson.status!=="started"||!lesson.started_at){await client.query("ROLLBACK");return res.status(409).json({error:"Your teacher must start this scheduled lesson first."});}
    const remaining=60*60*1000-(Date.now()-new Date(lesson.started_at).getTime());
    if(remaining>0){await client.query("ROLLBACK");return res.status(409).json({error:"Please complete the full 60-minute lesson. About "+Math.ceil(remaining/60000)+" minute(s) remain."});}
    await client.query(`UPDATE lesson_class_sessions SET status='completed',learner_completed_at=COALESCE(learner_completed_at,NOW()),updated_at=NOW() WHERE id=$1`,[sessionId]);
    await client.query(`INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)`,[lesson.tutor_id,"Learner completed the lesson","The learner has marked lesson "+lesson.session_number+" as completed. The next lesson can now be booked.","lesson_completed",requestId]);
    await client.query("COMMIT");return res.json({completed:true,message:"Lesson completed. You can now request your next lesson."});
  }catch(error){try{await client.query("ROLLBACK");}catch(_){}console.error("Complete scheduled lesson error:",error.message);return res.status(500).json({error:"Unable to complete this scheduled lesson."});}
  finally{client.release();}
});

/* Learner accepts or declines a time proposed by their teacher. */
app.patch("/api/learner/class-sessions/:sessionId", requireLogin, async (req,res)=>{
  const sessionId=validId(req.params.sessionId),action=String(req.body&&req.body.action||"").toLowerCase();
  if(!sessionId||String(req.session.user.role||"").toLowerCase()!=="learner"||!["accept","decline"].includes(action))
    return res.status(403).json({error:"Only the learner can accept or decline this proposed class time."});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const found=await client.query(
      `SELECT s.id,s.session_number,s.proposed_start_at,s.status,s.teacher_proposed,r.tutor_id
       FROM lesson_class_sessions s JOIN tutor_lesson_requests r ON r.id=s.lesson_request_id
       WHERE s.id=$1 AND r.learner_id=$2 AND r.status='accepted' FOR UPDATE OF s,r`,
      [sessionId,req.session.user.id]
    );
    if(!found.rows.length){await client.query("ROLLBACK");return res.status(404).json({error:"Proposed class not found."});}
    const lesson=found.rows[0];
    if(!lesson.teacher_proposed||lesson.status!=="pending"){
      await client.query("ROLLBACK");return res.status(409).json({error:"This proposed class time is no longer awaiting your response."});
    }
    if(action==="accept"){
      const proposed=new Date(lesson.proposed_start_at);
      if(Number.isNaN(proposed.getTime())||proposed.getTime()<=Date.now()){
        await client.query("ROLLBACK");return res.status(409).json({error:"This proposed time has passed. Ask your teacher to send another time."});
      }
      const updated=await client.query(
        `UPDATE lesson_class_sessions SET status='scheduled',confirmed_start_at=proposed_start_at,updated_at=NOW()
         WHERE id=$1 RETURNING id,session_number,proposed_start_at,confirmed_start_at,status`,
        [sessionId]
      );
      await client.query(
        `INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)`,
        [lesson.tutor_id,"Learner accepted the next class time","Your learner accepted lesson "+lesson.session_number+" for "+proposed.toLocaleString()+". The classroom will open at the scheduled time.","lesson_schedule_accepted",sessionId]
      );
      await client.query("COMMIT");
      return res.json({session:updated.rows[0],message:"You accepted the class time. The classroom will open when the scheduled time arrives."});
    }
    const updated=await client.query(
      `UPDATE lesson_class_sessions SET status='declined',updated_at=NOW() WHERE id=$1 RETURNING id,session_number,status`,
      [sessionId]
    );
    await client.query(
      `INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)`,
      [lesson.tutor_id,"Learner declined the proposed class time","Your learner declined lesson "+lesson.session_number+". Please propose another date and time.","lesson_schedule_declined",sessionId]
    );
    await client.query("COMMIT");
    return res.json({session:updated.rows[0],message:"You declined this time. Your teacher can propose another one."});
  }catch(error){
    try{await client.query("ROLLBACK");}catch(_){}
    console.error("Learner schedule response error:",error.message);
    return res.status(500).json({error:"Unable to update the proposed class time."});
  }finally{client.release();}
});

app.patch("/api/tutor/class-sessions/:sessionId", requireTutor, requireApprovedAccount, async (req,res)=>{
  const sessionId=validId(req.params.sessionId),action=String(req.body&&req.body.action||"").toLowerCase();
  if(!sessionId||!["accept","decline"].includes(action))return res.status(400).json({error:"Choose whether to accept or decline this booking."});
  const membership=await getMembership(req.session.user.id),packageName=String(membership&&membership.package_name||"").trim().toLowerCase();
  if(!membership||!["plus","premium"].includes(packageName))return res.status(403).json({error:"Lesson scheduling management is available only with Plus or Premium.",redirectTo:"/packages.html?required=lesson-scheduling"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const found=await client.query(`SELECT s.id,s.session_number,s.proposed_start_at,s.status,r.learner_id FROM lesson_class_sessions s JOIN tutor_lesson_requests r ON r.id=s.lesson_request_id WHERE s.id=$1 AND r.tutor_id=$2 AND r.status='accepted' FOR UPDATE OF s,r`,[sessionId,req.session.user.id]);
    if(!found.rows.length){await client.query("ROLLBACK");return res.status(404).json({error:"Booking not found."});}
    const booking=found.rows[0];
    if(booking.status!=="pending"){await client.query("ROLLBACK");return res.status(409).json({error:"This booking has already been processed."});}
    if(action==="accept"){
      const proposed=new Date(req.body&&req.body.startAt||booking.proposed_start_at);
      if(Number.isNaN(proposed.getTime())||proposed.getTime()<=Date.now()){await client.query("ROLLBACK");return res.status(400).json({error:"Choose a valid future lesson time."});}
      const conflict=await client.query(`SELECT 1 FROM lesson_class_sessions s JOIN tutor_lesson_requests r ON r.id=s.lesson_request_id WHERE r.tutor_id=$1 AND s.id<>$2 AND s.status='scheduled' AND s.confirmed_start_at=$3 UNION ALL SELECT 1 FROM lesson_preparation p JOIN tutor_lesson_requests r ON r.id=p.lesson_request_id WHERE r.tutor_id=$1 AND p.confirmed_start_at=$3 AND r.class_started_at IS NULL LIMIT 1`,[req.session.user.id,sessionId,proposed.toISOString()]);
      if(conflict.rows.length){await client.query("ROLLBACK");return res.status(409).json({error:"You already have a lesson booked for that exact time."});}
      const updated=await client.query(`UPDATE lesson_class_sessions SET status='scheduled',confirmed_start_at=$2,updated_at=NOW() WHERE id=$1 RETURNING id,session_number,proposed_start_at,confirmed_start_at,status`,[sessionId,proposed.toISOString()]);
      await client.query(`INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)`,[booking.learner_id,"Your next lesson is confirmed","Your teacher confirmed lesson "+booking.session_number+" for "+proposed.toLocaleString()+".","lesson_booking_confirmed",sessionId]);
      await client.query("COMMIT");return res.json({session:updated.rows[0],message:"Lesson booking confirmed."});
    }
    const updated=await client.query(`UPDATE lesson_class_sessions SET status='declined',updated_at=NOW() WHERE id=$1 RETURNING id,session_number,status`,[sessionId]);
    await client.query(`INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)`,[booking.learner_id,"Lesson booking declined","Your teacher could not accept lesson "+booking.session_number+". You can request another time.","lesson_booking_declined",sessionId]);
    await client.query("COMMIT");return res.json({session:updated.rows[0],message:"Booking declined. The learner can request another time."});
  }catch(error){try{await client.query("ROLLBACK");}catch(_){}console.error("Manage subsequent lesson booking error:",error.message);return res.status(500).json({error:"Unable to update this booking."});}
  finally{client.release();}
});

app.post("/api/classrooms/:requestId/rating", requireLogin, async (req, res) => {
  const requestId=validId(req.params.requestId), learnerId=Number(req.session.user.id);
  const role=String(req.session.user.role||"").toLowerCase(), rating=Number(req.body&&req.body.rating);
  const comment=cleanText(req.body&&req.body.comment,600);
  if(!requestId||role!=="learner")return res.status(403).json({error:"Only the learner can rate this lesson."});
  if(!Number.isInteger(rating)||rating<1||rating>5)return res.status(400).json({error:"Choose a rating from 1 to 5 stars."});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const lesson=await client.query("SELECT id,tutor_id,learner_id,learner_completed_at,class_completed_at FROM tutor_lesson_requests WHERE id=$1 AND learner_id=$2 AND status='accepted' FOR UPDATE",[requestId,learnerId]);
    if(!lesson.rows.length){await client.query("ROLLBACK");return res.status(404).json({error:"Completed lesson not found."});}
    const room=lesson.rows[0];
    if(!room.learner_completed_at&&!room.class_completed_at){await client.query("ROLLBACK");return res.status(409).json({error:"You can rate your teacher after confirming the lesson is complete."});}
    const saved=await client.query("INSERT INTO lesson_ratings (lesson_request_id,learner_id,tutor_id,rating,comment) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (lesson_request_id) DO NOTHING RETURNING id,rating,comment,created_at",[requestId,learnerId,room.tutor_id,rating,comment]);
    if(!saved.rows.length){await client.query("ROLLBACK");return res.status(409).json({error:"You have already rated this lesson."});}
    await client.query("INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)",[room.tutor_id,"New learner rating","A learner rated your completed lesson "+rating+"/5 stars.","lesson_rating",requestId]);
    await client.query("COMMIT");
    return res.status(201).json({rating:saved.rows[0],message:"Thank you! Your rating has been received."});
  }catch(error){try{await client.query("ROLLBACK");}catch(_){}console.error("Submit lesson rating error:",error.message);return res.status(500).json({error:"Unable to save your rating. Please try again."});}
  finally{client.release();}
});

app.get("/api/classrooms/:requestId", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  const userId = Number(req.session.user.id);
  if (!requestId) return res.status(400).json({ error: "Invalid lesson request." });
  if (!["tutor", "learner"].includes(String(req.session.user.role || "").toLowerCase())) {
    return res.status(403).json({ error: "Only the assigned teacher and learner can access this classroom." });
  }

  try {
    await analyticsSchemaReady;
    // Opening a classroom never starts the lesson; the teacher must start it explicitly after package verification.
    const roomResult = await pool.query(
      `SELECT r.id, r.language, r.status, r.class_started_at, r.class_timer_started_at, r.class_paused_at, r.class_paused_total_ms,
              r.teacher_completed_at, r.learner_completed_at, r.learner_payment_confirmed_at, r.class_completed_at,
              t.full_name AS teacher_name, l.full_name AS learner_name,
              t.profile_photo AS teacher_profile_photo, l.profile_photo AS learner_profile_photo,
              r.tutor_id, r.learner_id,
              p.outline_required, p.schedule_required, p.learner_reason,
              p.teacher_outline_available, p.teacher_schedule_available,
              p.course_outline, p.lesson_schedule, p.proposed_start_at, p.confirmed_start_at
       FROM tutor_lesson_requests r
       LEFT JOIN lesson_preparation p ON p.lesson_request_id = r.id
       JOIN users t ON t.id = r.tutor_id
       JOIN users l ON l.id = r.learner_id
       WHERE r.id = $1
         AND ($2 = r.tutor_id OR $2 = r.learner_id)
         AND (
           r.status = 'accepted'
           OR r.class_started_at IS NOT NULL
           OR r.teacher_completed_at IS NOT NULL
           OR r.learner_completed_at IS NOT NULL
           OR r.class_completed_at IS NOT NULL
           OR EXISTS (
             SELECT 1 FROM lesson_chat_messages history
             WHERE history.lesson_request_id = r.id
           )
         )`,
      [requestId, userId]
    );
    if (!roomResult.rows.length) {
      return res.status(404).json({ error: "This classroom is unavailable or you are not a participant." });
    }

    // These independent reads run together so opening the classroom needs fewer
    // database round trips in sequence, especially on mobile connections.
    const classroom = { ...roomResult.rows[0] };
    const viewerRole = String(req.session.user.role || "").toLowerCase();
    const [messagesResult, teacherMembership, ratingResult, allSessionsResult] = await Promise.all([
      pool.query(
        `SELECT m.id, m.sender_id, u.full_name AS sender_name,
                u.profile_photo AS sender_profile_photo,
                u.role AS sender_role, m.message, m.created_at, m.edited_at
         FROM lesson_chat_messages m
         JOIN users u ON u.id = m.sender_id
         WHERE m.lesson_request_id = $1
         ORDER BY m.created_at DESC, m.id DESC`,
        [requestId]
      ),
      getMembership(Number(classroom.tutor_id)),
      pool.query(
        "SELECT rating,comment,created_at FROM lesson_ratings WHERE lesson_request_id=$1 AND learner_id=$2",
        [requestId, Number(classroom.learner_id)]
      ),
      pool.query(
        `SELECT id,session_number,proposed_start_at,confirmed_start_at,started_at,status,teacher_proposed,created_at
         FROM lesson_class_sessions WHERE lesson_request_id=$1 ORDER BY session_number DESC`,
        [requestId]
      )
    ]);
    const teacherPackageActive = Boolean(teacherMembership);
    const packageName = String(teacherMembership && teacherMembership.package_name || "").trim().toLowerCase();
    const teacherPlusActive = packageName === "plus" || packageName === "premium";
    classroom.learner_rating = ratingResult.rows[0] || null;
    const sessionsResult = viewerRole === "learner" || teacherPlusActive
      ? allSessionsResult
      : { rows: [] };
    // Keep completed/previously started classroom history readable even if the
    // teacher's package has since expired. An inactive package only blocks a
    // classroom that has never started.
    const hasPreparationRequests = classroom.outline_required === true || classroom.schedule_required === true;
    const teacherPreparationComplete = hasPreparationRequests &&
      (!classroom.outline_required || classroom.teacher_outline_available === false ||
        (classroom.teacher_outline_available === true && String(classroom.course_outline || "").trim().length > 0)) &&
      (!classroom.schedule_required || classroom.teacher_schedule_available === true || classroom.teacher_schedule_available === false);
    const teacherDormant = viewerRole === "tutor" && !classroom.class_started_at && teacherPreparationComplete;
    if (viewerRole === "learner" && !classroom.class_started_at) classroom.course_outline = null;
    if (viewerRole === "tutor" && !teacherPlusActive) classroom.course_outline = null;
    // A classroom that has ever started or reached a completion state is
    // historical class data. Keep its conversation readable even if the
    // teacher's package later expires or the start timestamp is unavailable.
    const hasClassHistory = Boolean(
      classroom.class_started_at || classroom.teacher_completed_at ||
      classroom.learner_completed_at || classroom.class_completed_at
    );
    // The request is already restricted to its assigned teacher or learner.
    // Preserve the conversation independently of package state and class timestamps:
    // older/imported lessons may have messages even when legacy completion fields are empty.
    const visibleMessages = messagesResult.rows.reverse();
    res.set("Cache-Control", "no-store");
    return res.json({
      classroom: { ...classroom, teacher_package_active: teacherPackageActive, teacher_plus_active: teacherPlusActive, teacher_dormant: teacherDormant },
      sessions: sessionsResult.rows,
      scheduling_access: viewerRole === "learner" || teacherPlusActive,
      teacher_scheduling_enabled: teacherPlusActive,
      messages: visibleMessages
    });
  } catch (error) {
    console.error("Load private classroom error:", error.message);
    return res.status(500).json({ error: "Unable to open this classroom. Please try again." });
  }
});

app.post("/api/classrooms/:requestId/messages", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  const userId = Number(req.session.user.id);
  const role = String(req.session.user.role || "").toLowerCase();
  const message = cleanText(req.body && req.body.message, 3000);
  if (!requestId) return res.status(400).json({ error: "Invalid lesson request." });
  if (!message) return res.status(400).json({ error: "Write a message before sending." });
  if (!["tutor", "learner"].includes(role)) {
    return res.status(403).json({ error: "Only the assigned teacher and learner can send classroom messages." });
  }

  await analyticsSchemaReady;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const roomResult = await client.query(
      `SELECT r.id, r.tutor_id, r.learner_id, r.class_started_at, r.class_timer_started_at, r.class_paused_at, r.teacher_completed_at, r.learner_completed_at, r.class_completed_at, r.language,
              EXISTS (SELECT 1 FROM tutor_memberships m
                      WHERE m.tutor_id = r.tutor_id AND m.status = 'active'
                        AND m.expires_at > NOW()) AS package_active
       FROM tutor_lesson_requests r
       WHERE r.id = $1 AND r.status = 'accepted'
         AND ($2 = r.tutor_id OR $2 = r.learner_id)
       FOR UPDATE`,
      [requestId, userId]
    );
    if (!roomResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "This classroom is unavailable or you are not a participant." });
    }
    const room = roomResult.rows[0];
    if (room.teacher_completed_at || room.learner_completed_at || room.class_completed_at) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This class has ended. The classroom chat is now closed." });
    }
    if (room.class_paused_at) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This class is paused. Wait for either participant to resume the lesson before sending messages.", paused: true });
    }
    if (!room.package_active) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        error: "The classroom is locked. The teacher must have an approved active package before the class and chat can begin.",
        membershipActive: false,
        redirectTo: Number(room.tutor_id) === userId ? "/packages.html" : null
      });
    }

    let classStartedNow = false;

    const messageCounts = await client.query(
      `SELECT
         COUNT(*) FILTER (WHERE sender_id = $2) AS teacher_messages,
         COUNT(*) FILTER (WHERE sender_id = $3) AS learner_messages
       FROM lesson_chat_messages WHERE lesson_request_id = $1`,
      [requestId, room.tutor_id, room.learner_id]
    );
    const teacherMessageCount = Number(messageCounts.rows[0].teacher_messages || 0);
    const learnerMessageCount = Number(messageCounts.rows[0].learner_messages || 0);
    let isPairedFirstTranslation = false;
    if (role === "tutor" && teacherMessageCount === 1 && learnerMessageCount === 0 &&
        message.startsWith("🇰🇪 Kiswahili:")) {
      const firstTeacherMessage = await client.query(
        "SELECT message FROM lesson_chat_messages WHERE lesson_request_id=$1 AND sender_id=$2 ORDER BY id ASC LIMIT 1",
        [requestId, room.tutor_id]
      );
      isPairedFirstTranslation = !!firstTeacherMessage.rows[0] &&
        String(firstTeacherMessage.rows[0].message || "").startsWith("🇬🇧 English:");
    }
    if (role === "tutor" && teacherMessageCount >= 1 && learnerMessageCount === 0 && !isPairedFirstTranslation) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: "Your first message has been sent. Please wait for the learner to reply before sending another message.",
        waitingForLearner: true
      });
    }
    if (role === "tutor" && !room.class_started_at) {
      const started = await client.query(
        `UPDATE tutor_lesson_requests
         SET class_started_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND tutor_id = $2 AND status = 'accepted'
           AND class_started_at IS NULL
         RETURNING class_started_at`,
        [requestId, userId]
      );
      if (started.rows.length) {
        classStartedNow = true;
        await client.query(
          `INSERT INTO notifications (user_id,title,message,notification_type,related_id)
           VALUES ($1,$2,$3,$4,$5)`,
          [room.learner_id, "Your class has started",
           "Your teacher has started the " + room.language + " class by sending the first classroom message. You can now reply.",
           "lesson_class_started", requestId]
        );
      }
    }

    let classTimerStartedNow = false;
    if (role === "learner" && !room.class_timer_started_at && teacherMessageCount >= 1) {
      const timerStart = await client.query(
        `UPDATE tutor_lesson_requests
         SET class_timer_started_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND class_timer_started_at IS NULL
         RETURNING class_timer_started_at`,
        [requestId]
      );
      classTimerStartedNow = timerStart.rows.length > 0;
    }
    const result = await client.query(
      `INSERT INTO lesson_chat_messages (lesson_request_id, sender_id, message)
       SELECT r.id, $2, $3
       FROM tutor_lesson_requests r
       WHERE r.id = $1 AND r.status = 'accepted'
         AND (r.tutor_id = $2 OR r.learner_id = $2)
         AND r.class_started_at IS NOT NULL
       RETURNING id, sender_id, message, created_at`,
      [requestId, userId, message]
    );
    if (!result.rows.length) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "The teacher must send the first message to start this class." });
    }
    await client.query("COMMIT");
    res.set("Cache-Control", "no-store");
    return res.status(201).json({
      message: {
        ...result.rows[0],
        sender_name: req.session.user.full_name || "You",
        sender_role: req.session.user.role
      },
      classStartedNow,
      classTimerStartedNow
    });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) {}
    console.error("Send private classroom message error:", error.message);
    return res.status(500).json({ error: "Unable to send your message. Please try again." });
  } finally {
    client.release();
  }
});

app.patch("/api/classrooms/:requestId/messages/:messageId", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  const messageId = validId(req.params.messageId);
  const userId = Number(req.session.user.id);
  const message = cleanText(req.body && req.body.message, 3000);
  if (!requestId || !messageId) return res.status(400).json({ error: "Invalid classroom message." });
  if (!message) return res.status(400).json({ error: "Write a message before saving." });
  if (!["tutor", "learner"].includes(String(req.session.user.role || "").toLowerCase())) {
    return res.status(403).json({ error: "Only classroom participants can edit messages." });
  }
  try {
    const result = await pool.query(
      `UPDATE lesson_chat_messages m
       SET message = $4, edited_at = NOW()
       FROM tutor_lesson_requests r
       WHERE m.id = $1 AND m.lesson_request_id = r.id AND r.id = $2
         AND m.sender_id = $3 AND r.status = 'accepted'
         AND (r.tutor_id = $3 OR r.learner_id = $3)
         AND r.class_started_at IS NOT NULL
       RETURNING m.id, m.sender_id, m.message, m.created_at, m.edited_at`,
      [messageId, requestId, userId, message]
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: "Message not found, or you can only edit your own messages in an active classroom." });
    }
    res.set("Cache-Control", "no-store");
    return res.json({ message: result.rows[0] });
  } catch (error) {
    console.error("Edit private classroom message error:", error.message);
    return res.status(500).json({ error: "Unable to edit your message. Please try again." });
  }
});



// Delete only the signed-in participant's own message from an active classroom.
app.delete("/api/classrooms/:requestId/messages/:messageId", requireLogin, async (req, res) => {
  const requestId = validId(req.params.requestId);
  const messageId = validId(req.params.messageId);
  const userId = Number(req.session.user.id);
  if (!requestId || !messageId) return res.status(400).json({ error: "Invalid classroom message." });
  if (!["tutor", "learner"].includes(String(req.session.user.role || "").toLowerCase())) {
    return res.status(403).json({ error: "Only classroom participants can delete messages." });
  }
  try {
    const result = await pool.query(
      `DELETE FROM lesson_chat_messages m
       USING tutor_lesson_requests r
       WHERE m.id = $1 AND m.lesson_request_id = r.id AND r.id = $2
         AND m.sender_id = $3 AND r.status = 'accepted'
         AND (r.tutor_id = $3 OR r.learner_id = $3)
         AND r.class_started_at IS NOT NULL
       RETURNING m.id`,
      [messageId, requestId, userId]
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: "Message not found, or you can only delete your own messages in an active classroom." });
    }
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, deletedId: messageId });
  } catch (error) {
    console.error("Delete private classroom message error:", error.message);
    return res.status(500).json({ error: "Unable to delete your message. Please try again." });
  }
});

// =====================================================
// TEACHER ACCEPTS OR DECLINES A REQUEST
// Free feature. No package required.
// =====================================================

app.patch(
  "/api/tutor/lesson-requests/:id",
  requireTutor,
  requireApprovedAccount,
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
         RETURNING id, learner_id, language, status, class_started_at`,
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
          " has been accepted. Your private learning classroom is now ready. Open it from My Requests."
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
        message: status === "accepted" ? "Lesson request accepted. The classroom is now open." : "Lesson request declined.",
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

// PUBLIC TUTOR DIRECTORY
// Returns only public teaching profile fields.
// =====================================================

app.get("/api/tutors", async (req, res) => {
  try {
    // Teachers must not browse or retrieve other teachers' profiles.
    if (req.session.user?.role === "tutor") {
      res.set("Cache-Control", "no-store");
      return res.status(403).json({
        error: "The tutor directory is available to learners only."
      });
    }

    const language = cleanText(req.query.language, 100);
    const country = cleanText(req.query.country, 100);
    const search = cleanText(req.query.search, 100);

    const result = await pool.query(
      `SELECT
         u.id,
         u.full_name,
         u.country,
         u.profile_photo,
         tp.languages,
         CASE WHEN $4::boolean THEN (
           SELECT array_agg(teacher_language ORDER BY position)
           FROM unnest(COALESCE(tp.languages, ARRAY[]::text[]))
                WITH ORDINALITY AS offered(teacher_language, position)
           WHERE EXISTS (
             SELECT 1
             FROM learner_profiles lp,
                  unnest(COALESCE(lp.languages_wanted, ARRAY[]::text[])) AS wanted(learner_language)
             WHERE lp.user_id = $5
               AND lower(trim(wanted.learner_language)) = lower(trim(offered.teacher_language))
           )
         ) ELSE ARRAY[]::text[] END AS matching_languages,
         CASE WHEN $4::boolean THEN EXISTS (
           SELECT 1 FROM tutor_lesson_requests prior_request
           WHERE prior_request.learner_id = $5 AND prior_request.tutor_id = u.id
         ) ELSE false END AS has_requested,
         tp.hourly_rate,
         tp.profile_description,
         tp.teaching_experience,
         tp.availability,
         tp.availability_options,
         COALESCE(ratings.average_rating, 0)::numeric(3,2) AS average_rating,
         COALESCE(ratings.rating_count, 0)::integer AS rating_count
       FROM users u
       JOIN tutor_profiles tp ON tp.user_id = u.id
       LEFT JOIN LATERAL (
         SELECT AVG(rating)::numeric(3,2) AS average_rating, COUNT(*)::integer AS rating_count
         FROM lesson_ratings
         WHERE tutor_id = u.id
       ) ratings ON TRUE
       WHERE u.role = 'tutor'
         AND (
           $1::text IS NULL OR EXISTS (
             SELECT 1
             FROM unnest(COALESCE(tp.languages, ARRAY[]::text[])) AS spoken_language
             WHERE spoken_language ILIKE '%' || $1 || '%'
           )
         )
         AND ($2::text IS NULL OR COALESCE(u.country, '') ILIKE '%' || $2 || '%')
         AND (
           $3::text IS NULL OR
           u.full_name ILIKE '%' || $3 || '%' OR
           COALESCE(tp.profile_description, '') ILIKE '%' || $3 || '%' OR
           COALESCE(tp.teaching_experience, '') ILIKE '%' || $3 || '%'
         )
       ORDER BY
         CASE WHEN $4::boolean AND EXISTS (
           SELECT 1
           FROM unnest(COALESCE(tp.languages, ARRAY[]::text[])) AS offered(teacher_language)
           JOIN learner_profiles lp ON lp.user_id = $5
           CROSS JOIN LATERAL unnest(COALESCE(lp.languages_wanted, ARRAY[]::text[])) AS wanted(learner_language)
           WHERE lower(trim(offered.teacher_language)) = lower(trim(wanted.learner_language))
         ) THEN 0 ELSE 1 END,
         u.created_at DESC`,
      [language || null, country || null, search || null, req.session.user?.role === "learner", req.session.user?.id || null]
    );

    res.set("Cache-Control", "no-store");
    return res.json({ tutors: result.rows });
  } catch (error) {
    console.error("Public tutor directory error:", error.message);
    return res.status(500).json({
      error: "Unable to load tutors right now."
    });
  }
});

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
         u.profile_photo AS photo_url,
         lr.subject,
         COALESCE(lr.country, u.country) AS country,
         lr.budget,
         lr.currency,
         lr.languages,
         lr.availability,
         lr.preferred_schedule,
         lr.description,
         lr.created_at,
         EXISTS (SELECT 1 FROM learner_offers lo WHERE lo.learner_request_id=lr.id AND lo.teacher_id=$5 AND lo.status IN ('pending','accepted')) AS has_requested,
         'real' AS profile_type
       FROM learner_requests lr
       JOIN users u ON u.id = lr.learner_id
       WHERE lr.active = TRUE
         AND ($1::text IS NULL OR lr.subject ILIKE '%' || $1 || '%')
         AND ($2::text IS NULL OR COALESCE(lr.country, u.country) ILIKE '%' || $2 || '%')
         AND ($3::numeric IS NULL OR lr.budget >= $3)
         AND ($4::numeric IS NULL OR lr.budget <= $4)
       ORDER BY lr.created_at DESC`,
      [...values, req.session.user?.role === "tutor" ? req.session.user.id : null]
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

    // Registered learner accounts are discoverable immediately, even before
    // they publish a separate learner request. Avoid duplicates when they
    // already have an active request, which is shown with its full details.
    const registeredResult = await pool.query(
      `SELECT
         u.id,
         u.full_name,
         u.profile_photo AS photo_url,
         u.country,
         COALESCE(lp.languages_wanted[1], 'Language') AS subject,
         lp.languages_wanted AS languages,
         lp.intended_budget_usd AS budget,
         'USD'::text AS currency,
         array_to_string(COALESCE(lp.availability_options, ARRAY[]::text[]), ', ') AS availability,
         NULL::text AS preferred_schedule,
         lp.bio AS description,
         u.created_at,
         EXISTS (SELECT 1 FROM tutor_marketplace_invitations ti WHERE ti.learner_id=u.id AND ti.tutor_id=$3 AND ti.status IN ('pending','accepted')) AS has_requested,
         'registered' AS profile_type
       FROM users u
       LEFT JOIN learner_profiles lp ON lp.user_id = u.id
       WHERE lower(u.role) = 'learner'
         AND NOT EXISTS (
           SELECT 1 FROM learner_requests lr
           WHERE lr.learner_id = u.id AND lr.active = TRUE
         )
         AND ($1::text IS NULL OR EXISTS (
           SELECT 1 FROM unnest(COALESCE(lp.languages_wanted, ARRAY[]::text[])) AS wanted(language)
           WHERE wanted.language ILIKE '%' || $1 || '%'
         ))
         AND ($2::text IS NULL OR u.country ILIKE '%' || $2 || '%')
       ORDER BY u.created_at DESC`,
      [...values.slice(0, 2), req.session.user?.role === "tutor" ? req.session.user.id : null]
    );

    res.set("Cache-Control", "no-store");
    res.json({
      realLearners: realResult.rows,
      registeredLearners: registeredResult.rows,
      practiceProfiles: sampleResult.rows,
      message: "Registered learners appear automatically; published requests include their full details."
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

app.post("/api/learner-requests", requireLearner, requireApprovedAccount, async (req, res) => {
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

    if (!id || !["real", "sample", "registered"].includes(type)) {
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

      if (type === "registered") {
        const learner = await pool.query(
          `SELECT id FROM users WHERE id = $1 AND lower(role) = 'learner'`,
          [id]
        );
        if (!learner.rows.length) {
          return res.status(404).json({ error: "Registered learner not found." });
        }

        const languageMatch = await pool.query(
          `SELECT EXISTS (
             SELECT 1
             FROM tutor_profiles tp
             JOIN learner_profiles lp ON lp.user_id = $2
             CROSS JOIN LATERAL unnest(COALESCE(tp.languages, ARRAY[]::text[])) AS offered(language)
             JOIN LATERAL unnest(COALESCE(lp.languages_wanted, ARRAY[]::text[])) AS wanted(language)
               ON lower(trim(offered.language)) = lower(trim(wanted.language))
             WHERE tp.user_id = $1
           ) AS matches`,
          [req.session.user.id, id]
        );
        if (!languageMatch.rows[0]?.matches) {
          return res.status(403).json({
            error: "You can only invite learners who want to learn a language you teach."
          });
        }

        const result = await pool.query(
          `INSERT INTO tutor_marketplace_invitations
           (learner_id, tutor_id, message)
           VALUES ($1,$2,$3)
           ON CONFLICT (learner_id, tutor_id)
           DO UPDATE SET message = EXCLUDED.message,
                         status = CASE WHEN tutor_marketplace_invitations.status='declined' THEN 'pending' ELSE tutor_marketplace_invitations.status END,
                         created_at = CASE WHEN tutor_marketplace_invitations.status='declined' THEN NOW() ELSE tutor_marketplace_invitations.created_at END
           RETURNING id`,
          [id, req.session.user.id, message]
        );

        await pool.query(
          `INSERT INTO notifications
           (user_id, title, message, notification_type, related_id)
           SELECT $1, $2,
                  'Teaching invitation from ' || COALESCE(t.full_name, 'a teacher') || ': ' || $3,
                  $4, $5
           FROM users t
           WHERE t.id = $6`,
          [
            id,
            "A teacher wants to teach you",
            message,
            "marketplace_tutor_invitation",
            result.rows[0].id,
            req.session.user.id
          ]
        );

        return res.status(201).json({
          message: "Your teaching invitation has been sent to the learner.",
          invitation: result.rows[0]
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

      const languageMatch = await pool.query(
        `SELECT EXISTS (
           SELECT 1
           FROM learner_requests lr
           JOIN tutor_profiles tp ON tp.user_id = $2
           CROSS JOIN LATERAL unnest(COALESCE(lr.languages, ARRAY[]::text[])) AS wanted(language)
           JOIN LATERAL unnest(COALESCE(tp.languages, ARRAY[]::text[])) AS offered(language)
             ON lower(trim(wanted.language)) = lower(trim(offered.language))
           WHERE lr.id = $1
         ) AS matches`,
        [id, req.session.user.id]
      );
      if (!languageMatch.rows[0]?.matches) {
        return res.status(403).json({
          error: "You can only send offers to learners seeking a language you teach."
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
                       status = CASE WHEN learner_offers.status='declined' THEN 'pending' ELSE learner_offers.status END,
                       lesson_request_id = CASE WHEN learner_offers.status='declined' THEN NULL ELSE learner_offers.lesson_request_id END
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
// TUTOR-INITIATED MARKETPLACE REQUESTS
// Learners must accept before a classroom is created.
// =====================================================

app.get("/api/tutor/marketplace-requests", requireTutor, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT i.id, 'registered'::text AS source_type, i.status, i.created_at, " +
      "i.lesson_request_id, l.full_name AS learner_name, l.country AS learner_country, " +
      "l.profile_photo AS learner_profile_photo, r.language, r.class_started_at " +
      "FROM tutor_marketplace_invitations i JOIN users l ON l.id=i.learner_id " +
      "LEFT JOIN tutor_lesson_requests r ON r.id=i.lesson_request_id WHERE i.tutor_id=$1 " +
      "UNION ALL " +
      "SELECT o.id, 'real'::text AS source_type, o.status, o.created_at, o.lesson_request_id, " +
      "l.full_name AS learner_name, COALESCE(lr.country,l.country) AS learner_country, " +
      "l.profile_photo AS learner_profile_photo, COALESCE(lr.languages[1],lr.subject) AS language, " +
      "r.class_started_at FROM learner_offers o JOIN learner_requests lr ON lr.id=o.learner_request_id " +
      "JOIN users l ON l.id=lr.learner_id LEFT JOIN tutor_lesson_requests r ON r.id=o.lesson_request_id " +
      "WHERE o.teacher_id=$1 ORDER BY created_at DESC",
      [req.session.user.id]
    );
    res.set("Cache-Control", "no-store");
    return res.json({ requests: result.rows });
  } catch (error) {
    console.error("Tutor marketplace request list:", error.message);
    return res.status(500).json({ error: "Unable to load your sent teaching requests." });
  }
});

app.patch("/api/learner/marketplace-requests/:source/:id/response", requireLearner, requireApprovedAccount, async (req, res) => {
  const source = String(req.params.source || "").toLowerCase();
  const requestId = validId(req.params.id);
  const action = String(req.body && req.body.action || "").toLowerCase();
  if (!requestId || !["registered", "real"].includes(source) || !["accept", "decline"].includes(action)) {
    return res.status(400).json({ error: "Choose whether to accept or decline this teaching request." });
  }
  const table = source === "registered" ? "tutor_marketplace_invitations" : "learner_offers";
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let found;
    if (source === "registered") {
      found = await client.query(
        "SELECT i.id,i.learner_id,i.tutor_id,i.message,i.status,i.lesson_request_id, " +
        "COALESCE((SELECT w.wanted FROM unnest(COALESCE(lp.languages_wanted,ARRAY[]::text[])) AS w(wanted) " +
        "WHERE EXISTS (SELECT 1 FROM unnest(COALESCE(tp.languages,ARRAY[]::text[])) AS t(offered) " +
        "WHERE lower(trim(t.offered))=lower(trim(w.wanted))) LIMIT 1),lp.languages_wanted[1],tp.languages[1],'Language') AS language " +
        "FROM tutor_marketplace_invitations i JOIN tutor_profiles tp ON tp.user_id=i.tutor_id " +
        "LEFT JOIN learner_profiles lp ON lp.user_id=i.learner_id " +
        "WHERE i.id=$1 AND i.learner_id=$2 FOR UPDATE OF i",
        [requestId, req.session.user.id]
      );
    } else {
      found = await client.query(
        "SELECT o.id,lr.learner_id,o.teacher_id AS tutor_id,o.message,o.status,o.lesson_request_id, " +
        "COALESCE(lr.languages[1],lr.subject,tp.languages[1],'Language') AS language " +
        "FROM learner_offers o JOIN learner_requests lr ON lr.id=o.learner_request_id " +
        "JOIN tutor_profiles tp ON tp.user_id=o.teacher_id " +
        "WHERE o.id=$1 AND lr.learner_id=$2 FOR UPDATE OF o",
        [requestId, req.session.user.id]
      );
    }
    if (!found.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Teaching request not found." });
    }
    const request = found.rows[0];
    if (request.status !== "pending") {
      if (request.status === "accepted" && request.lesson_request_id) {
        await client.query("COMMIT");
        return res.json({ status: "accepted", classroomRequestId: request.lesson_request_id, message: "You have already accepted this teaching request." });
      }
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This teaching request has already been processed." });
    }
    let classroomRequestId = request.lesson_request_id;
    if (action === "accept") {
      const created = await client.query(
        "INSERT INTO tutor_lesson_requests (learner_id,tutor_id,language,learning_goals,message,status) " +
        "VALUES($1,$2,$3,$4,$5,'accepted') RETURNING id",
        [request.learner_id, request.tutor_id, request.language || "Language",
          "Tutor-initiated marketplace teaching request accepted by learner.",
          request.message || "Marketplace teaching request."]
      );
      classroomRequestId = created.rows[0].id;
      await client.query(
        "UPDATE " + table + " SET status='accepted',lesson_request_id=$2 WHERE id=$1",
        [requestId, classroomRequestId]
      );
    } else {
      await client.query("UPDATE " + table + " SET status='declined' WHERE id=$1", [requestId]);
    }
    await client.query(
      "INSERT INTO notifications(user_id,title,message,notification_type,related_id) VALUES($1,$2,$3,$4,$5)",
      [request.tutor_id,
        action === "accept" ? "Learner accepted your teaching request" : "Learner declined your teaching request",
        action === "accept"
          ? "Your teaching request was accepted. Open the learner's classroom from Tuitor Requests Sent."
          : "Your teaching request was declined. You can continue matching with other learners.",
        action === "accept" ? "marketplace_request_accepted" : "marketplace_request_declined",
        requestId]
    );
    await client.query("COMMIT");
    res.set("Cache-Control", "no-store");
    return res.json({
      status: action === "accept" ? "accepted" : "declined",
      classroomRequestId: classroomRequestId || null,
      message: action === "accept" ? "Teaching request accepted. Your classroom is ready." : "Teaching request declined."
    });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    console.error("Learner marketplace request response:", error.message);
    return res.status(500).json({ error: "Unable to update this teaching request." });
  } finally {
    client.release();
  }
});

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
         CASE
           WHEN sl.request_type = 'real' THEN u.profile_photo
           ELSE d.photo_url
         END AS photo_url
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
      `SELECT n.id, n.title,
              COALESCE(NULLIF(invitation.message, ''), NULLIF(learner_offer.message, ''), n.message) AS message,
              n.notification_type, n.related_id, n.is_read, n.created_at,
              s.session_number, s.proposed_start_at, s.status AS session_status,
              CASE WHEN n.notification_type = 'lesson_schedule_request' THEN teacher.full_name
                   WHEN n.notification_type = 'marketplace_tutor_invitation' THEN invitation_teacher.full_name
                   WHEN n.notification_type = 'learner_offer' THEN offer_teacher.full_name ELSE NULL END AS teacher_name,
              CASE WHEN n.notification_type = 'lesson_schedule_request' THEN teacher.profile_photo
                   WHEN n.notification_type = 'marketplace_tutor_invitation' THEN invitation_teacher.profile_photo
                   WHEN n.notification_type = 'learner_offer' THEN offer_teacher.profile_photo ELSE NULL END AS teacher_photo,
              CASE WHEN n.notification_type='marketplace_tutor_invitation' THEN invitation.status
                   WHEN n.notification_type='learner_offer' THEN learner_offer.status ELSE NULL END AS marketplace_request_status,
              CASE WHEN n.notification_type='marketplace_tutor_invitation' THEN invitation.lesson_request_id
                   WHEN n.notification_type='learner_offer' THEN learner_offer.lesson_request_id ELSE NULL END AS classroom_request_id
       FROM notifications n
       LEFT JOIN lesson_class_sessions s
         ON n.notification_type = 'lesson_schedule_request' AND s.id = n.related_id
       LEFT JOIN tutor_lesson_requests r ON r.id = s.lesson_request_id
       LEFT JOIN users teacher ON teacher.id = r.tutor_id
       LEFT JOIN tutor_marketplace_invitations invitation
         ON n.notification_type='marketplace_tutor_invitation' AND invitation.id=n.related_id
       LEFT JOIN users invitation_teacher ON invitation_teacher.id=invitation.tutor_id
       LEFT JOIN learner_offers learner_offer
         ON n.notification_type='learner_offer' AND learner_offer.id=n.related_id
       LEFT JOIN users offer_teacher ON offer_teacher.id=learner_offer.teacher_id
       WHERE n.user_id = $1
       ORDER BY n.created_at DESC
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
         u.profile_photo AS photo_url,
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
      `SELECT wt.id, wt.transaction_type, wt.amount, wt.currency,
              CASE
                WHEN wr.status IN ('complete','paid') THEN 'Complete'
                WHEN wr.status IN ('rejected','declined') THEN 'Pending'
                WHEN wr.status = 'pending' THEN 'Processing'
                ELSE wt.status
              END AS status,
              wt.reference, wt.description, wt.created_at
       FROM wallet_transactions wt
       LEFT JOIN withdrawal_requests wr ON wr.reference = wt.reference
       WHERE wt.tutor_id = $1
       ORDER BY wt.created_at DESC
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
      `SELECT wt.id, wt.transaction_type, wt.amount, wt.currency,
              CASE
                WHEN wr.status IN ('complete','paid') THEN 'Complete'
                WHEN wr.status IN ('rejected','declined') THEN 'Pending'
                WHEN wr.status = 'pending' THEN 'Processing'
                ELSE wt.status
              END AS status,
              wt.reference, wt.description, wt.created_at
       FROM wallet_transactions wt
       LEFT JOIN withdrawal_requests wr ON wr.reference = wt.reference
       WHERE wt.tutor_id = $1
       ORDER BY wt.created_at DESC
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

// Teacher Learning Hub membership and Premium feature access.
app.get("/api/tutor/learning-hub", requireActiveTutor, (req, res) => {
  const membership = req.membership;
  const premiumAccess =
    String(membership.package_name || "").trim().toLowerCase() === "premium";
  res.set("Cache-Control", "no-store");
  return res.json({ membership, premiumAccess });
});

// Premium-only saved lesson plans. Every plan belongs to its creating teacher.
app.get("/api/tutor/learning-templates/plans", requirePremiumTutor, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, title, language, level, template_key AS "templateKey",
              lessons, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM tutor_lesson_plans
       WHERE tutor_id = $1
       ORDER BY updated_at DESC, id DESC`,
      [req.session.user.id]
    );
    res.set("Cache-Control", "no-store");
    return res.json({ plans: result.rows });
  } catch (error) {
    console.error("Load teacher lesson plans:", error.message);
    return res.status(500).json({ error: "Unable to load saved lesson plans." });
  }
});

app.post("/api/tutor/learning-templates/plans", requirePremiumTutor, async (req, res) => {
  const body = req.body || {};
  const title = cleanText(body.title, 120);
  const language = cleanText(body.language, 80);
  const level = cleanText(body.level, 20);
  const templateKey = cleanText(body.templateKey, 30);
  const lessons = body.lessons;
  const allowedLevels = ["Beginner", "Intermediate", "Advanced"];
  const allowedTemplates = ["foundations", "conversation", "fluency"];
  if (!title || !language || !allowedLevels.includes(level) ||
      !allowedTemplates.includes(templateKey) || !Array.isArray(lessons) ||
      lessons.length !== 5) {
    return res.status(400).json({ error: "Provide a title, language, level and exactly five lessons." });
  }

  const cleanedLessons = [];
  for (const lesson of lessons) {
    if (!lesson || typeof lesson !== "object" || Array.isArray(lesson) ||
        Number(lesson.durationMinutes) !== 60) {
      return res.status(400).json({ error: "Each lesson must be a valid 60-minute lesson." });
    }
    const cleaned = {
      durationMinutes: 60,
      title: cleanText(lesson.title, 160),
      objectives: cleanText(lesson.objectives, 1200),
      activities: cleanText(lesson.activities, 1200),
      assessment: cleanText(lesson.assessment, 1200),
      homework: cleanText(lesson.homework, 1200)
    };
    if (Object.entries(cleaned).some(([key, value]) => key !== "durationMinutes" && !value)) {
      return res.status(400).json({ error: "Complete every field in all five lessons." });
    }
    cleanedLessons.push(cleaned);
  }

  try {
    let result;
    if (body.id !== undefined && body.id !== null && body.id !== "") {
      const planId = validId(body.id);
      if (!planId) return res.status(400).json({ error: "Invalid saved lesson plan." });
      result = await pool.query(
        `UPDATE tutor_lesson_plans
         SET title=$1, language=$2, level=$3, template_key=$4,
             lessons=$5::jsonb, updated_at=NOW()
         WHERE id=$6 AND tutor_id=$7
         RETURNING id, title, language, level, template_key AS "templateKey",
                   lessons, created_at AS "createdAt", updated_at AS "updatedAt"`,
        [title, language, level, templateKey, JSON.stringify(cleanedLessons), planId, req.session.user.id]
      );
      if (!result.rows.length) return res.status(404).json({ error: "Saved lesson plan not found." });
    } else {
      result = await pool.query(
        `INSERT INTO tutor_lesson_plans
           (tutor_id, title, language, level, template_key, lessons)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         RETURNING id, title, language, level, template_key AS "templateKey",
                   lessons, created_at AS "createdAt", updated_at AS "updatedAt"`,
        [req.session.user.id, title, language, level, templateKey, JSON.stringify(cleanedLessons)]
      );
    }
    res.set("Cache-Control", "no-store");
    return res.status(body.id ? 200 : 201).json({ plan: result.rows[0] });
  } catch (error) {
    console.error("Save teacher lesson plan:", error.message);
    return res.status(500).json({ error: "Unable to save this lesson plan. Please try again." });
  }
});

// Premium-only teacher-created chat templates. Templates are private to their owner.
app.get("/api/tutor/chat-templates", requirePremiumTutor, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, title, subject, level, message,
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM tutor_chat_templates
       WHERE tutor_id=$1
       ORDER BY updated_at DESC, id DESC`,
      [req.session.user.id]
    );
    res.set("Cache-Control", "no-store");
    return res.json({ templates: result.rows });
  } catch (error) {
    console.error("Load teacher chat templates:", error.message);
    return res.status(500).json({ error: "Unable to load your saved chat templates." });
  }
});

app.post("/api/tutor/chat-templates", requirePremiumTutor, async (req, res) => {
  const title = cleanText(req.body && req.body.title, 120);
  const subject = cleanText(req.body && req.body.subject, 20);
  const level = cleanText(req.body && req.body.level, 20);
  const message = cleanText(req.body && req.body.message, 3000);
  if (!title || !["English", "Kiswahili"].includes(subject) ||
      !["Beginner", "Intermediate", "Advanced"].includes(level) || !message) {
    return res.status(400).json({ error: "Provide a title, subject, level and chat message." });
  }
  try {
    const result = await pool.query(
      `INSERT INTO tutor_chat_templates (tutor_id,title,subject,level,message)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id,title,subject,level,message,created_at AS "createdAt",updated_at AS "updatedAt"`,
      [req.session.user.id, title, subject, level, message]
    );
    res.set("Cache-Control", "no-store");
    return res.status(201).json({ template: result.rows[0] });
  } catch (error) {
    console.error("Save teacher chat template:", error.message);
    return res.status(500).json({ error: "Unable to save this chat template." });
  }
});

app.delete("/api/tutor/chat-templates/:id", requirePremiumTutor, async (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid chat template." });
  try {
    const result = await pool.query(
      "DELETE FROM tutor_chat_templates WHERE id=$1 AND tutor_id=$2 RETURNING id",
      [id, req.session.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: "Saved chat template not found." });
    return res.json({ deleted: true });
  } catch (error) {
    console.error("Delete teacher chat template:", error.message);
    return res.status(500).json({ error: "Unable to delete this chat template." });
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
  if (DARAJA_ENV === "production" && !process.env.DARAJA_PARTY_B) {
    throw new Error("DARAJA_PARTY_B must contain your Buy Goods Till number.");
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

function getPayPalSettings() {
  const mode = String(process.env.PAYPAL_MODE || "sandbox").trim().toLowerCase();
  if (mode !== "sandbox" && mode !== "live") {
    throw new Error("PAYPAL_MODE must be sandbox or live.");
  }
  const clientId = String(process.env.PAYPAL_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.PAYPAL_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) {
    throw new Error("PayPal is not configured. Add PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET to the backend service environment variables.");
  }
  return {
    mode,
    clientId,
    clientSecret,
    baseUrl: mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com"
  };
}

async function getPayPalAccessToken(settings) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(settings.baseUrl + "/v1/oauth2/token", {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(settings.clientId + ":" + settings.clientSecret).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: "grant_type=client_credentials",
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      const error = new Error(data.error_description || data.message || "PayPal could not authenticate this application.");
      error.definitive = response.status >= 400 && response.status < 500;
      throw error;
    }
    return data.access_token;
  } finally {
    clearTimeout(timeout);
  }
}

async function paypalApiRequest(endpoint, method, body, requestId) {
  const settings = getPayPalSettings();
  const token = await getPayPalAccessToken(settings);
  const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
  if (body !== undefined && body !== null) headers["Content-Type"] = "application/json";
  if (requestId) headers["PayPal-Request-Id"] = requestId;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(settings.baseUrl + endpoint, {
      method: method || "GET",
      headers,
      body: body === undefined || body === null ? undefined : JSON.stringify(body),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = Array.isArray(data.details) && data.details[0] ? data.details[0].description : "";
      const error = new Error(detail || data.message || data.name || "PayPal could not complete the request.");
      error.definitive = response.status >= 400 && response.status < 500;
      throw error;
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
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
      ADD COLUMN IF NOT EXISTS manual_receipt_number VARCHAR(40),
      ADD COLUMN IF NOT EXISTS manual_proof_text TEXT,
      ADD COLUMN IF NOT EXISTS manual_proof_image TEXT,
      ADD COLUMN IF NOT EXISTS manual_submitted_at TIMESTAMPTZ
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS membership_payments_callback_retry_idx
    ON membership_payments (callback_next_retry_at, created_at)
    WHERE status = 'pending' AND callback_payload IS NOT NULL
      AND callback_processed_at IS NULL
  `);
}

async function ensurePayPalColumns() {
  await pool.query(`
    ALTER TABLE membership_payments
      ALTER COLUMN phone DROP NOT NULL,
      ADD COLUMN IF NOT EXISTS payment_provider VARCHAR(20) NOT NULL DEFAULT 'mpesa',
      ADD COLUMN IF NOT EXISTS currency VARCHAR(3) NOT NULL DEFAULT 'KES',
      ADD COLUMN IF NOT EXISTS amount_usd NUMERIC(12,2),
      ADD COLUMN IF NOT EXISTS paypal_order_id TEXT,
      ADD COLUMN IF NOT EXISTS paypal_capture_id TEXT
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS membership_payments_paypal_order_uidx
      ON membership_payments (paypal_order_id)
      WHERE paypal_order_id IS NOT NULL
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS membership_payments_paypal_capture_uidx
      ON membership_payments (paypal_capture_id)
      WHERE paypal_capture_id IS NOT NULL
  `);
}

// =====================================================
// PACKAGE CHECKOUT - M-PESA STK PUSH
// =====================================================

app.post("/api/membership/checkout", requireTutor, requireApprovedAccount, async (req,res)=>{
 const packageName=cleanText(req.body&&req.body.packageName,20), info=PACKAGES[packageName], tutorId=req.session.user.id;
 if(!info)return res.status(400).json({error:"Choose Basic, Plus or Premium."});
 try{
  const active=await getMembership(tutorId);
  if(active&&!(packageName==="Premium"&&["Basic","Plus"].includes(active.package_name)))return res.status(409).json({error:"While your package is active, you may upgrade from Basic or Plus to Premium only. Your current package will be forfeited after Premium payment is verified."});
  const submitted=await pool.query(`
   SELECT id FROM membership_payments
   WHERE tutor_id=$1 AND status='pending'
     AND payment_provider IN ('mpesa_manual','binance_pay_manual')
     AND (manual_submitted_at IS NOT NULL OR NULLIF(BTRIM(COALESCE(manual_proof_text,'')),'') IS NOT NULL)
   ORDER BY created_at DESC LIMIT 1
  `,[tutorId]);
  if(submitted.rows.length)return res.status(409).json({error:"Your payment message has already been submitted for administrator approval. Please wait until it is approved or declined before starting another payment requiring message approval."});
  const pending=await pool.query(`
   SELECT id,package_name,payment_provider,checkout_request_id FROM membership_payments
   WHERE tutor_id=$1 AND status='pending'
     AND payment_provider IN ('mpesa_manual','binance_pay_manual')
     AND manual_submitted_at IS NULL
     AND NULLIF(BTRIM(COALESCE(manual_proof_text,'')),'') IS NULL
   ORDER BY created_at DESC LIMIT 1
  `,[tutorId]);
  if(pending.rows.length){
   const p=pending.rows[0];
   if(p.payment_provider==="mpesa_manual"&&p.package_name===packageName){
    const instructions="Your Teach & Earn "+packageName+" package payment details:\\n\\nPlease find your local Teach & Earn support agent in your region and make your package payment with their assistance. Use the details below:\\nSend Money number: 0136349871\\nAmount: KES "+info.amount+"\\n\\nAfter paying, return to Packages and paste the full M-PESA confirmation message for verification. Your package will be activated only after the payment is confirmed by an administrator. Enter 0136349871 as the Send Money recipient number. Never share your M-PESA PIN.";
    await pool.query("INSERT INTO support_messages(user_id,sender_role,message) VALUES($1,'admin',$2)",[tutorId,instructions]);
    return res.json({paymentId:p.id,checkoutRequestId:p.checkout_request_id,packageName,amount:info.amount,currency:"KES",reused:true,message:"Your previous attempt has no confirmation message submitted for approval. You may retry immediately."});
   }
   await pool.query(`
    UPDATE membership_payments SET status='failed'
    WHERE tutor_id=$1 AND status='pending'
      AND payment_provider IN ('mpesa_manual','binance_pay_manual')
      AND manual_submitted_at IS NULL
      AND NULLIF(BTRIM(COALESCE(manual_proof_text,'')),'') IS NULL
   `,[tutorId]);
  }
 const u=await pool.query("SELECT phone FROM users WHERE id=$1",[tutorId]),token="MANUAL-MPESA-"+crypto.randomUUID();
  const ins=await pool.query("INSERT INTO membership_payments(tutor_id,package_name,amount_kes,phone,checkout_request_id,status,payment_provider,currency,amount_usd) VALUES($1,$2,$3,$4,$5,'pending','mpesa_manual','KES',$6) RETURNING id",[tutorId,packageName,info.amount,u.rows[0]?.phone||null,token,PAYPAL_PACKAGE_PRICES_USD[packageName]]);
  const instructions="Your Teach & Earn "+packageName+" package payment details:\n\nPlease find your local Teach & Earn support agent in your region and make your package payment with their assistance. Use the details below:\nSend Money number: 0136349871\nAmount: KES "+info.amount+"\n\nAfter paying, return to Packages and paste the full M-PESA confirmation message for verification. Your package will be activated only after the payment is confirmed by an administrator. Enter 0136349871 as the Send Money recipient number. Never share your M-PESA PIN.";
  await pool.query("INSERT INTO support_messages(user_id,sender_role,message) VALUES($1,'admin',$2)",[tutorId,instructions]);
  return res.status(201).json({paymentId:ins.rows[0].id,checkoutRequestId:token,packageName,amount:info.amount,currency:"KES",message:"Payment instructions have been sent to your Teach & Earn support messages."});
 }catch(e){console.error("Manual M-Pesa checkout:",e.message);return res.status(500).json({error:"Unable to create your manual M-Pesa payment. Please try again."});}
});
app.post("/api/membership/binance/checkout",requireTutor,requireApprovedAccount,async(req,res)=>{
 const packageName=cleanText(req.body&&req.body.packageName,20),info=PACKAGES[packageName],tutorId=req.session.user.id;
 if(!info)return res.status(400).json({error:"Choose Basic, Plus or Premium."});
 try{
  const active=await getMembership(tutorId);
  if(active&&!(packageName==="Premium"&&["Basic","Plus"].includes(active.package_name)))return res.status(409).json({error:"Only an upgrade to Premium is allowed while a package is active."});
  const submitted=await pool.query(`
   SELECT id FROM membership_payments
   WHERE tutor_id=$1 AND status='pending'
     AND payment_provider IN ('mpesa_manual','binance_pay_manual')
     AND (manual_submitted_at IS NOT NULL OR NULLIF(BTRIM(COALESCE(manual_proof_text,'')),'') IS NOT NULL)
   ORDER BY created_at DESC LIMIT 1
  `,[tutorId]);
  if(submitted.rows.length)return res.status(409).json({error:"Your payment message has already been submitted for administrator approval. Please wait until it is approved or declined before starting another payment requiring message approval."});
  const pending=await pool.query(`
   SELECT id,package_name,payment_provider FROM membership_payments
   WHERE tutor_id=$1 AND status='pending'
     AND payment_provider IN ('mpesa_manual','binance_pay_manual')
     AND manual_submitted_at IS NULL
     AND NULLIF(BTRIM(COALESCE(manual_proof_text,'')),'') IS NULL
   ORDER BY created_at DESC LIMIT 1
  `,[tutorId]);
  if(pending.rows.length){
   const q=pending.rows[0];
   if(q.payment_provider==="binance_pay_manual"&&q.package_name===packageName)return res.json({paymentId:q.id,amountUsd:PAYPAL_PACKAGE_PRICES_USD[packageName],packageName,reused:true});
   await pool.query(`
    UPDATE membership_payments SET status='failed'
    WHERE tutor_id=$1 AND status='pending'
      AND payment_provider IN ('mpesa_manual','binance_pay_manual')
      AND manual_submitted_at IS NULL
      AND NULLIF(BTRIM(COALESCE(manual_proof_text,'')),'') IS NULL
   `,[tutorId]);
  }
 const token="BINANCE-USDT-TRC20-"+crypto.randomUUID();
  const ins=await pool.query("INSERT INTO membership_payments(tutor_id,package_name,amount_kes,checkout_request_id,status,payment_provider,currency,amount_usd) VALUES($1,$2,$3,$4,'pending','binance_pay_manual','USD',$5) RETURNING id",[tutorId,packageName,info.amount,token,PAYPAL_PACKAGE_PRICES_USD[packageName]]);
  await pool.query("INSERT INTO support_messages(user_id,sender_role,message) VALUES($1,'admin',$2)",[tutorId,"Your USDT (BEP20) package payment for "+packageName+" is pending. Send exactly the package amount in USDT over BNB Smart Chain (BEP20) to the Teach & Earn Direct USDT Wallet receiving address 0x815a13112bfa97ace1fae1d1f2ef2e86d7a60289. Submit the blockchain transaction ID (TxID). Your package activates only after administrator verification."]);
  return res.status(201).json({paymentId:ins.rows[0].id,amountUsd:PAYPAL_PACKAGE_PRICES_USD[packageName],packageName,asset:"USDT",network:"BNB Smart Chain (BEP20)",depositAddress:"0x815a13112bfa97ace1fae1d1f2ef2e86d7a60289"});
 }catch(e){console.error("Binance USDT checkout:",e.message);return res.status(500).json({error:"Unable to prepare Binance Pay."});}
});
app.post("/api/membership/binance/submit-proof",requireTutor,requireApprovedAccount,async(req,res)=>{
 const id=validId(req.body&&req.body.paymentId),proof=cleanText(req.body&&req.body.proofText,2000);
 if(!id||!proof)return res.status(400).json({error:"Enter your USDT BEP20 blockchain transaction ID."});
 try{
  const r=await pool.query("UPDATE membership_payments SET manual_proof_text=$1,manual_submitted_at=NOW() WHERE id=$2 AND tutor_id=$3 AND payment_provider='binance_pay_manual' AND status='pending' AND manual_submitted_at IS NULL AND NULLIF(BTRIM(COALESCE(manual_proof_text,'')),'') IS NULL RETURNING package_name,amount_usd",[proof,id,req.session.user.id]);
  if(!r.rows.length)return res.status(409).json({error:"This payment message has already been submitted or this payment is no longer open. Please wait for administrator review."});
  await pool.query("INSERT INTO support_messages(user_id,sender_role,message) VALUES($1,'admin',$2)",[req.session.user.id,"Your USDT (BEP20) transaction details for "+r.rows[0].package_name+" (USD $"+r.rows[0].amount_usd+") are awaiting administrator verification. Your package is not active yet."]);
  return res.status(201).json({message:"USDT (BEP20) transaction ID submitted. Await administrator verification."});
 }catch(e){console.error("Binance USDT proof:",e.message);return res.status(500).json({error:"Unable to submit Binance Pay details."});}
});
app.post("/api/membership/mpesa/submit-proof",requireTutor,requireApprovedAccount,async(req,res)=>{
 const id=validId(req.body&&req.body.paymentId),proof=cleanText(req.body&&req.body.proofText,2000);
 if(!id)return res.status(400).json({error:"Invalid manual M-Pesa payment reference."});
 if(!proof)return res.status(400).json({error:"Paste your M-Pesa confirmation message."});
 try{
  const receiptMatch=proof.toUpperCase().match(/\b[A-Z0-9]{10}\b/);
  const receipt=receiptMatch?receiptMatch[0]:null;
  const r=await pool.query("UPDATE membership_payments SET manual_receipt_number=$1,manual_proof_text=$2,manual_proof_image=NULL,manual_submitted_at=NOW() WHERE id=$3 AND tutor_id=$4 AND payment_provider='mpesa_manual' AND status='pending' AND manual_submitted_at IS NULL AND NULLIF(BTRIM(COALESCE(manual_proof_text,'')),'') IS NULL RETURNING package_name,amount_kes",[receipt,proof,id,req.session.user.id]);
  if(!r.rows.length)return res.status(409).json({error:"This M-PESA confirmation has already been submitted or this payment is no longer open. Please wait for administrator review."});
  await pool.query("INSERT INTO support_messages(user_id,sender_role,message) VALUES($1,'admin',$2)",[req.session.user.id,"We received your M-PESA proof for "+r.rows[0].package_name+" (KES "+r.rows[0].amount_kes+"). It is awaiting verification against our Till notification. Your package is not active yet."]);
  return res.status(201).json({message:"Your M-PESA confirmation has been submitted for administrator verification. Your package is not active yet."});
 }catch(e){console.error("Manual M-Pesa proof:",e.message);return res.status(500).json({error:"Unable to submit your payment proof."});}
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
    if (!receiptNumber && payment.payment_provider !== "mpesa_manual") throw new Error("Safaricom receipt number is missing.");

    const duplicate = await client.query(
      `SELECT id FROM membership_payments WHERE mpesa_receipt_number=$1 AND id<>$2 LIMIT 1`,
      [receiptNumber, payment.id]
    );
    if (duplicate.rows.length) throw new Error("This M-Pesa receipt has already been used.");

    // Serialize activations and re-check upgrade eligibility after payment verification.
    await client.query(`SELECT id FROM users WHERE id=$1 FOR UPDATE`, [payment.tutor_id]);
    const activeResult = await client.query(
      `SELECT id, package_name FROM tutor_memberships
       WHERE tutor_id=$1 AND status='active' AND expires_at>NOW()
       ORDER BY expires_at DESC LIMIT 1 FOR UPDATE`,
      [payment.tutor_id]
    );
    const activeMembership = activeResult.rows[0] || null;
    if (activeMembership && !(
      payment.package_name === "Premium" &&
      ["Basic", "Plus"].includes(activeMembership.package_name)
    )) {
      throw new Error(
        "Only an upgrade from an active Basic or Plus package to Premium is allowed. The captured payment needs a refund review."
      );
    }

    // The old package is forfeited only after the new payment is verified.
    await client.query(
      `UPDATE tutor_memberships SET status='expired' WHERE tutor_id=$1 AND status='active'`,
      [payment.tutor_id]
    );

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
       callback_processed_at=NOW(), callback_next_retry_at=NULL WHERE id=$1`,
      [payment.id, receiptNumber, membershipId]
    );

    // The $3 welcome reward remains locked until the teacher completes their first class.

    await client.query(
      `INSERT INTO notifications (user_id,title,message,notification_type,related_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [payment.tutor_id, "Membership activated",
       "Your " + payment.package_name + " membership is active. Your $3 welcome reward unlocks after your first completed class.",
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
app.get("/api/admin/manual-mpesa/:id/proof",adminRoutes.requireAdmin,async(req,res)=>{const id=validId(req.params.id);if(!id)return res.status(400).json({error:"Invalid payment."});try{const r=await pool.query("SELECT manual_receipt_number,manual_proof_text,manual_proof_image FROM membership_payments WHERE id=$1 AND payment_provider IN ('mpesa_manual','binance_pay_manual')",[id]);if(!r.rows.length)return res.status(404).json({error:"Payment not found."});res.json({proof:r.rows[0]});}catch(e){res.status(500).json({error:"Unable to load payment proof."});}});
app.post("/api/admin/manual-mpesa/:id/verify",adminRoutes.requireAdmin,async(req,res)=>{
 const id=validId(req.params.id);
 if(!id)return res.status(400).json({error:"Invalid payment."});
 try{
  const r=await pool.query("SELECT checkout_request_id,manual_receipt_number,amount_kes,status,tutor_id,package_name,payment_provider FROM membership_payments WHERE id=$1 AND payment_provider IN ('mpesa_manual','binance_pay_manual')",[id]);
  const p=r.rows[0];if(!p||p.status!=="pending")return res.status(409).json({error:"Payment is no longer pending."});
  // Admin confirmation is the verification step. Use the extracted receipt where available; manual M-PESA approvals may proceed without a detected code.
  const verifiedReceipt=p.payment_provider==="binance_pay_manual"?"BINANCE-PAY-"+id:(String(p.manual_receipt_number||"").trim().toUpperCase()||null);
  await activateVerifiedPayment(p.checkout_request_id,verifiedReceipt,Number(p.amount_kes));
  await pool.query("INSERT INTO support_messages(user_id,sender_role,message) VALUES($1,'admin',$2)",[p.tutor_id,"Your "+(p.payment_provider==="binance_pay_manual"?"Binance Pay":"M-Pesa")+" payment is verified. Your "+p.package_name+" package is now active."]);
  return res.json({message:"Payment verified and package activated."});
 }catch(e){res.status(400).json({error:e.message||"Unable to verify payment."});}
});
app.post("/api/admin/manual-mpesa/:id/reject",adminRoutes.requireAdmin,async(req,res)=>{
 const id=validId(req.params.id);
 if(!id)return res.status(400).json({error:"Invalid payment."});
 const client=await pool.connect();
 try{
  await client.query("BEGIN");
  const result=await client.query(
   "SELECT tutor_id,package_name,payment_provider,status FROM membership_payments WHERE id=$1 AND payment_provider IN ('mpesa_manual','binance_pay_manual') FOR UPDATE",
   [id]
  );
  const payment=result.rows[0];
  if(!payment||payment.status!=="pending"){
   await client.query("ROLLBACK");
   return res.status(409).json({error:"Payment is no longer pending."});
  }
  await client.query(
   "UPDATE membership_payments SET status='failed' WHERE id=$1 AND status='pending'",
   [id]
  );
  const deactivated=await client.query(
   "UPDATE tutor_memberships SET status='expired' WHERE tutor_id=$1 AND status='active' AND expires_at>NOW() RETURNING id",
   [payment.tutor_id]
  );
  const provider=payment.payment_provider==="binance_pay_manual"?"Binance Pay":"M-PESA";
  const message="Your "+provider+" payment for "+payment.package_name+" was declined by the administrator. Your active package has been deactivated. Contact support if you believe this is an error.";
  await client.query(
   "INSERT INTO support_messages(user_id,sender_role,message) VALUES($1,'admin',$2)",
   [payment.tutor_id,message]
  );
  await client.query(
   "INSERT INTO notifications (user_id,title,message,notification_type,related_id) VALUES ($1,$2,$3,$4,$5)",
   [payment.tutor_id,"Package deactivated",message,"membership_deactivated",id]
  );
  await client.query("COMMIT");
  return res.json({message:"Payment declined. Teacher package deactivated; teacher notified.",deactivated:Boolean(deactivated.rows.length)});
 }catch(e){
  await client.query("ROLLBACK");
  console.error("Manual payment decline error:",e.message);
  return res.status(500).json({error:"Unable to decline payment and deactivate package."});
 }finally{client.release();}
});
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
       callback_last_error=$2, callback_next_retry_at=NULL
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
  try {
    await processMpesaCallback(body);
    await pool.query(
      `UPDATE membership_payments SET callback_processed_at=NOW(), callback_last_error=NULL,
       callback_next_retry_at=NULL WHERE checkout_request_id=$1 AND status='pending'`,
      [checkoutRequestId]
    );
  } catch (error) {
    console.error("M-Pesa callback processing error:", error.message);
    await pool.query(
      `UPDATE membership_payments SET callback_attempts=callback_attempts+1,
       callback_last_error=$2,
       callback_next_retry_at=NOW()+LEAST(POWER(2, LEAST(callback_attempts,6))*15,900)::double precision*INTERVAL '1 second'
       WHERE checkout_request_id=$1 AND status='pending' AND callback_processed_at IS NULL`,
      [checkoutRequestId, cleanText(error.message, 1000)]
    ).catch(dbError => console.error("Could not schedule callback retry:", dbError.message));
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
       callback_processed_at=NULL, callback_next_retry_at=NOW()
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
// PAYPAL PACKAGE CHECKOUT
// Orders are created and captured server-side. Memberships are activated
// only after PayPal confirms a completed capture for the expected amount.
// =====================================================

app.get("/api/membership/paypal/config", requireTutor, requireApprovedAccount, (req, res) => {
  try {
    const settings = getPayPalSettings();
    return res.json({
      clientId: settings.clientId,
      currency: "USD",
      mode: settings.mode,
      packagePrices: PAYPAL_PACKAGE_PRICES_USD
    });
  } catch (error) {
    return res.status(503).json({ error: error.message || "PayPal is not configured." });
  }
});

app.post("/api/membership/paypal/create-order", requireTutor, requireApprovedAccount, async (req, res) => {
  let paymentId = null;
  try {
    getPayPalSettings();
    const packageName = cleanText(req.body && req.body.packageName, 20);
    const packageInfo = PACKAGES[packageName];
    const usdAmount = PAYPAL_PACKAGE_PRICES_USD[packageName];
    if (!packageInfo || !usdAmount) {
      return res.status(400).json({ error: "Choose Basic, Plus or Premium." });
    }

    const tutorId = req.session.user.id;
    const activeMembership = await getMembership(tutorId);
    if (activeMembership && !(
      packageName === "Premium" &&
      ["Basic", "Plus"].includes(activeMembership.package_name)
    )) {
      return res.status(409).json({
        error: "While your package is active, you may upgrade from Basic or Plus to Premium only. Your current package will be forfeited after Premium payment is verified.",
        membership: activeMembership
      });
    }

    const pendingCheck = await pool.query(
      `SELECT id, package_name, payment_provider, paypal_order_id
       FROM membership_payments
       WHERE tutor_id=$1 AND status='pending'
         AND created_at > NOW() - INTERVAL '20 minutes'
       ORDER BY created_at DESC LIMIT 1`,
      [tutorId]
    );

    if (pendingCheck.rows.length) {
      const pending = pendingCheck.rows[0];
      if (pending.payment_provider !== "paypal" || pending.package_name !== packageName) {
        return res.status(409).json({
          error: "You already have a pending package payment. Complete or check that payment before starting another."
        });
      }
      paymentId = pending.id;
      if (pending.paypal_order_id) {
        return res.status(200).json({
          orderId: pending.paypal_order_id,
          packageName,
          amount: usdAmount,
          currency: "USD"
        });
      }
    } else {
      const inserted = await pool.query(
        `INSERT INTO membership_payments
         (tutor_id, package_name, amount_kes, phone, status, payment_provider, currency, amount_usd)
         VALUES ($1,$2,$3,NULL,'pending','paypal','USD',$4)
         RETURNING id`,
        [tutorId, packageName, packageInfo.amount, usdAmount]
      );
      paymentId = inserted.rows[0].id;
    }

    const order = await paypalApiRequest(
      "/v2/checkout/orders",
      "POST",
      {
        intent: "CAPTURE",
        purchase_units: [{
          reference_id: String(paymentId),
          custom_id: String(paymentId),
          invoice_id: "TE-MEMBERSHIP-" + paymentId,
          description: "Teach & Earn " + packageName + " package",
          amount: { currency_code: "USD", value: usdAmount }
        }]
      },
      "TE-MEMBERSHIP-" + paymentId + "-CREATE"
    );

    if (!order.id) throw new Error("PayPal did not return an order reference.");
    await pool.query(
      `UPDATE membership_payments
       SET paypal_order_id=$1
       WHERE id=$2 AND tutor_id=$3 AND status='pending'`,
      [order.id, paymentId, tutorId]
    );

    return res.status(201).json({
      orderId: order.id,
      packageName,
      amount: usdAmount,
      currency: "USD"
    });
  } catch (error) {
    console.error("PayPal create-order error:", error.message);
    if (paymentId && error.definitive) {
      await pool.query(
        "UPDATE membership_payments SET status='failed' WHERE id=$1 AND status='pending'",
        [paymentId]
      ).catch(() => {});
    }
    return res.status(error.definitive ? 400 : 503).json({
      error: error.message || "Unable to start PayPal checkout. Please try again."
    });
  }
});

async function activateVerifiedPayPalPayment(orderId, captureId, verifiedAmount, verifiedCurrency) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const paymentResult = await client.query(
      "SELECT * FROM membership_payments WHERE paypal_order_id=$1 FOR UPDATE",
      [orderId]
    );
    if (!paymentResult.rows.length) throw new Error("PayPal payment record was not found.");
    const payment = paymentResult.rows[0];

    if (payment.payment_provider !== "paypal") throw new Error("This payment was not created through PayPal.");
    if (payment.status === "success" && payment.membership_id) {
      await client.query("COMMIT");
      return payment.membership_id;
    }

    const packageInfo = PACKAGES[payment.package_name];
    const expectedAmount = Number(payment.amount_usd).toFixed(2);
    const actualAmount = Number(verifiedAmount).toFixed(2);
    if (!packageInfo || !payment.amount_usd || verifiedCurrency !== "USD" || actualAmount !== expectedAmount) {
      throw new Error("The captured PayPal amount or currency does not match this package.");
    }
    if (!captureId) throw new Error("PayPal did not return a capture reference.");

    const duplicate = await client.query(
      "SELECT id FROM membership_payments WHERE paypal_capture_id=$1 AND id<>$2 LIMIT 1",
      [captureId, payment.id]
    );
    if (duplicate.rows.length) throw new Error("This PayPal capture has already been used.");

    // Serialize activations for this teacher and enforce upgrade-only rules again
    // at the final activation point, after PayPal has verified the capture.
    await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [payment.tutor_id]);
    const activeResult = await client.query(
      `SELECT id, package_name FROM tutor_memberships
       WHERE tutor_id=$1 AND status='active' AND expires_at>NOW()
       ORDER BY expires_at DESC LIMIT 1 FOR UPDATE`,
      [payment.tutor_id]
    );
    const activeMembership = activeResult.rows[0] || null;
    if (activeMembership && !(
      payment.package_name === "Premium" &&
      ["Basic", "Plus"].includes(activeMembership.package_name)
    )) {
      throw new Error(
        "Only an upgrade from an active Basic or Plus package to Premium is allowed. The captured payment needs a refund review."
      );
    }
    await client.query(
      "UPDATE tutor_memberships SET status='expired' WHERE tutor_id=$1 AND status='active'",
      [payment.tutor_id]
    );

    const membershipResult = await client.query(
      `INSERT INTO tutor_memberships
       (tutor_id, package_name, amount, daily_limit, status, starts_at, expires_at)
       VALUES ($1,$2,$3,$4,'active',NOW(),NOW()+INTERVAL '30 days')
       RETURNING id`,
      [payment.tutor_id, payment.package_name, packageInfo.amount, packageInfo.dailyLimit]
    );
    const membershipId = membershipResult.rows[0].id;

    await client.query(
      `UPDATE membership_payments
       SET status='success', paypal_capture_id=$2, membership_id=$3, verified_at=NOW()
       WHERE id=$1`,
      [payment.id, captureId, membershipId]
    );

    // The $3 welcome reward remains locked until the teacher completes their first class.

    await client.query(
      `INSERT INTO notifications (user_id,title,message,notification_type,related_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [
        payment.tutor_id,
        "Membership activated",
        "Your " + payment.package_name + " membership is active. Your $3 welcome reward unlocks after your first completed class.",
        "membership_activated",
        membershipId
      ]
    );
    await client.query("COMMIT");
    return membershipId;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

app.post("/api/membership/paypal/cancel", requireTutor, requireApprovedAccount, async (req, res) => {
  const orderId = cleanText(req.body && req.body.orderId, 120);
  if (!orderId) return res.status(400).json({ error: "PayPal order reference is required." });
  try {
    const result = await pool.query(
      `UPDATE membership_payments
       SET status='failed'
       WHERE paypal_order_id=$1 AND tutor_id=$2
         AND payment_provider='paypal' AND status='pending'
       RETURNING id`,
      [orderId, req.session.user.id]
    );
    return res.json({ cancelled: Boolean(result.rows.length) });
  } catch (error) {
    console.error("PayPal cancellation update error:", error.message);
    return res.status(500).json({ error: "Unable to update this cancelled payment." });
  }
});

app.post("/api/membership/paypal/capture", requireTutor, requireApprovedAccount, async (req, res) => {
  try {
    const orderId = cleanText(req.body && req.body.orderId, 120);
    if (!orderId) return res.status(400).json({ error: "PayPal order reference is required." });

    const found = await pool.query(
      `SELECT id, package_name, amount_usd, currency, status, membership_id,
              paypal_capture_id
       FROM membership_payments
       WHERE paypal_order_id=$1 AND tutor_id=$2 AND payment_provider='paypal'`,
      [orderId, req.session.user.id]
    );
    if (!found.rows.length) {
      return res.status(404).json({ error: "PayPal payment record was not found for your account." });
    }
    const payment = found.rows[0];
    if (payment.status === "success" && payment.membership_id) {
      const membership = await getMembership(req.session.user.id);
      return res.json({
        payment: { package_name: payment.package_name, status: "success", currency: "USD",
          amount_usd: payment.amount_usd, paypal_capture_id: payment.paypal_capture_id },
        membershipActive: Boolean(membership),
        membership
      });
    }
    if (payment.status !== "pending") {
      return res.status(409).json({ error: "This PayPal payment is no longer pending." });
    }

    const order = await paypalApiRequest(
      "/v2/checkout/orders/" + encodeURIComponent(orderId),
      "GET"
    );
    const purchaseUnit = Array.isArray(order.purchase_units) ? order.purchase_units[0] : null;
    if (!purchaseUnit ||
        String(purchaseUnit.reference_id || "") !== String(payment.id) ||
        String(purchaseUnit.custom_id || "") !== String(payment.id)) {
      return res.status(400).json({ error: "The PayPal order does not match this package payment." });
    }

    const orderAmount = purchaseUnit.amount || {};
    if (String(orderAmount.currency_code || "") !== "USD" ||
        Number(orderAmount.value).toFixed(2) !== Number(payment.amount_usd).toFixed(2)) {
      return res.status(400).json({ error: "The PayPal order amount does not match the selected package." });
    }

    let capturedOrder = order;
    if (order.status === "APPROVED") {
      capturedOrder = await paypalApiRequest(
        "/v2/checkout/orders/" + encodeURIComponent(orderId) + "/capture",
        "POST",
        {},
        "TE-MEMBERSHIP-" + payment.id + "-CAPTURE"
      );
    } else if (order.status !== "COMPLETED") {
      return res.status(409).json({ error: "PayPal has not approved this payment yet." });
    }

    const capture = capturedOrder.purchase_units &&
      capturedOrder.purchase_units[0] &&
      capturedOrder.purchase_units[0].payments &&
      capturedOrder.purchase_units[0].payments.captures &&
      capturedOrder.purchase_units[0].payments.captures[0];

    if (capturedOrder.status !== "COMPLETED" || !capture || capture.status !== "COMPLETED") {
      return res.status(409).json({ error: "PayPal has not confirmed a completed payment. No package has been activated." });
    }

    const captureAmount = capture.amount || {};
    if (String(captureAmount.currency_code || "") !== "USD" ||
        Number(captureAmount.value).toFixed(2) !== Number(payment.amount_usd).toFixed(2)) {
      return res.status(400).json({ error: "The captured PayPal amount does not match this package." });
    }

    await activateVerifiedPayPalPayment(
      orderId,
      capture.id,
      captureAmount.value,
      captureAmount.currency_code
    );

    const membership = await getMembership(req.session.user.id);
    return res.json({
      payment: {
        package_name: payment.package_name,
        status: "success",
        currency: "USD",
        amount_usd: payment.amount_usd,
        paypal_capture_id: capture.id
      },
      membershipActive: Boolean(membership),
      membership
    });
  } catch (error) {
    console.error("PayPal capture error:", error.message);
    return res.status(error.definitive ? 400 : 503).json({
      error: error.message || "Unable to verify the PayPal payment. Please check your payment status before retrying."
    });
  }
});

// =====================================================
// PAYMENT STATUS
// =====================================================

app.get("/api/membership/payment-status/:checkoutRequestId", requireTutor, requireApprovedAccount, async (req, res) => {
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
      "Binance",
      "PayPal",
      "Bank transfer",
      "International mobile money",
      "Other",
      "M-Pesa"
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
        const reference = makeReference("WITHDRAWAL-ATTEMPT");
        await client.query(
          `INSERT INTO withdrawal_requests
           (tutor_id,amount,currency,method,account_details,status,reference,balance_at_attempt)
           VALUES ($1,$2,'USD',$3,$4,'insufficient_funds',$5,$6)`,
          [req.session.user.id,amount,method,JSON.stringify(safeDetails),reference,balance]
        );
        await client.query("COMMIT");
        return res.status(400).json({
          error: "Insufficient funds. Your attempted withdrawal has been recorded for administrator review.",
          availableBalance: balance,
          reference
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

app.use("/api/support", supportRoutes);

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

async function ensureSupportTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_messages (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      sender_role VARCHAR(10) NOT NULL CHECK (sender_role IN ('user','admin')),
      message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 2000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      read_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS support_messages_user_idx
      ON support_messages (user_id, created_at, id);
    CREATE INDEX IF NOT EXISTS support_messages_unread_idx
      ON support_messages (sender_role, read_at, created_at)
      WHERE read_at IS NULL;
    CREATE TABLE IF NOT EXISTS lesson_ratings (
      id BIGSERIAL PRIMARY KEY,
      lesson_request_id INTEGER NOT NULL UNIQUE REFERENCES tutor_lesson_requests(id) ON DELETE CASCADE,
      learner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tutor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment VARCHAR(600) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS lesson_ratings_tutor_idx ON lesson_ratings (tutor_id, created_at DESC);

  `);
}

const TEACHER_WELCOME_ANNOUNCEMENT = "Welcome to Teach & Earn! 🎉\n\nWe are excited to have you join the Teach & Earn community. This is your opportunity to grow, connect with learners, share your knowledge, and turn your teaching skills into earnings.\n\nReady to unlock more opportunities?\n\nBecome an active member by choosing a package and unlock more features, reach more learners, access additional teaching tools, and grow your earning potential.\n\nDon't just watch opportunities pass you by — take the next step today!\n\nJoin, upgrade, unlock more, and start earning with Teach & Earn.\n\nYour knowledge has value. Let the world benefit from it! 🌟";

async function sendWelcomeAnnouncementToExistingTeachers() {
  // Idempotent: each existing teacher receives this campaign only once,
  // even when Render restarts or redeploys the service.
  const result = await pool.query(
    `INSERT INTO support_messages (user_id, sender_role, message)
     SELECT u.id, 'admin', $1
     FROM users u
     WHERE u.role='tutor'
       AND NOT EXISTS (
         SELECT 1 FROM support_messages m
         WHERE m.user_id=u.id AND m.sender_role='admin' AND m.message=$1
       )
     RETURNING id`,
    [TEACHER_WELCOME_ANNOUNCEMENT]
  );
  console.log("Teacher welcome announcements sent:", result.rowCount);
}

let initializationPromise;

async function initializeApp() {
  if (!initializationPromise) {
    initializationPromise = (async () => {
      await initDb();
      await ensureMpesaColumns();
      await ensurePayPalColumns();
      await ensureSupportTables();
      await sendWelcomeAnnouncementToExistingTeachers();

      // Render/Node runs the retry loop. Workers execute initialization lazily
      // inside the request handler and do not create background timers.
      if (!process.env.CLOUDFLARE_WORKER) {
        setInterval(retryPendingMpesaCallbacks, 30000);
        retryPendingMpesaCallbacks();
      }
    })().catch(error => {
      initializationPromise = null;
      console.error("Database initialization failed:", error);
      throw error;
    });
  }
  return initializationPromise;
}

module.exports = { app, initializeApp };

if (!process.env.CLOUDFLARE_WORKER) {
  app.listen(port, () => {
    console.log("Teach & Earn running on port " + port);
    console.log("M-Pesa environment: " + DARAJA_ENV);
  });
}
