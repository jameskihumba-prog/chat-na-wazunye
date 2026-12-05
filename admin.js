const express = require("express");
const { pool } = require("./db");

const router = express.Router();

function requireAdmin(req, res, next) {
  const configured = String(process.env.ADMIN_EMAILS || "")
    .split(",")
    .map(email => email.trim().toLowerCase())
    .filter(Boolean);

  if (!configured.length) {
    return res.status(503).json({
      error: "Admin access is not configured. Set ADMIN_EMAILS in the hosting environment."
    });
  }

  if (!req.session || !req.session.user) {
    return res.status(401).json({
      error: "Please log in first.",
      redirectTo: "/login.html"
    });
  }

  const email = String(req.session.user.email || "").trim().toLowerCase();
  if (!email || !configured.includes(email)) {
    return res.status(403).json({ error: "You are not authorized to access the admin area." });
  }

  next();
}

router.use(requireAdmin);

router.get("/overview", async (req, res) => {
  try {
    const queries = [
      ["users", "SELECT COUNT(*)::int AS count FROM users"],
      ["tutors", "SELECT COUNT(*)::int AS count FROM users WHERE role='tutor'"],
      ["learners", "SELECT COUNT(*)::int AS count FROM users WHERE role='learner'"],
      ["activeTutorMemberships", "SELECT COUNT(*)::int AS count FROM tutor_memberships WHERE status='active' AND expires_at > NOW()"],
      ["directLessonRequests", "SELECT COUNT(*)::int AS count FROM tutor_lesson_requests"],
      ["pendingLessonRequests", "SELECT COUNT(*)::int AS count FROM tutor_lesson_requests WHERE status='pending'"],
      ["learnerMarketplaceRequests", "SELECT COUNT(*)::int AS count FROM learner_requests WHERE active=TRUE"],
      ["lessons", "SELECT COUNT(*)::int AS count FROM lessons"],
      ["generalPayments", "SELECT COUNT(*)::int AS count FROM payments"],
      ["successfulMembershipPayments", "SELECT COUNT(*)::int AS count FROM membership_payments WHERE status='success'"],
      ["pendingMembershipPayments", "SELECT COUNT(*)::int AS count FROM membership_payments WHERE status='pending'"],
      ["withdrawalsPending", "SELECT COUNT(*)::int AS count FROM withdrawal_requests WHERE status='pending'"]
    ];

    const values = await Promise.all(queries.map(async ([key, sql]) => {
      const result = await pool.query(sql);
      return [key, result.rows[0].count];
    }));

    res.json({ overview: Object.fromEntries(values) });
  } catch (error) {
    console.error("Admin overview error:", error.message);
    res.status(500).json({ error: "Unable to load platform overview." });
  }
});

router.get("/users", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, full_name, email, phone, country, role, created_at
       FROM users ORDER BY created_at DESC LIMIT 500`
    );
    res.json({ users: result.rows });
  } catch (error) {
    console.error("Admin users error:", error.message);
    res.status(500).json({ error: "Unable to load users." });
  }
});

router.get("/lesson-requests", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT r.id, r.language, r.learning_goals, r.preferred_schedule,
              r.message, r.status, r.created_at, r.updated_at,
              l.full_name AS learner_name, l.email AS learner_email,
              t.full_name AS tutor_name, t.email AS tutor_email
       FROM tutor_lesson_requests r
       JOIN users l ON l.id=r.learner_id
       JOIN users t ON t.id=r.tutor_id
       ORDER BY r.created_at DESC LIMIT 500`
    );
    res.json({ requests: result.rows });
  } catch (error) {
    console.error("Admin lesson requests error:", error.message);
    res.status(500).json({ error: "Unable to load lesson requests." });
  }
});

router.get("/learner-requests", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT r.id, r.subject, r.country, r.budget, r.currency, r.languages,
              r.availability, r.preferred_schedule, r.description, r.active,
              r.created_at, u.full_name AS learner_name, u.email AS learner_email
       FROM learner_requests r
       JOIN users u ON u.id=r.learner_id
       ORDER BY r.created_at DESC LIMIT 500`
    );
    res.json({ requests: result.rows });
  } catch (error) {
    console.error("Admin learner requests error:", error.message);
    res.status(500).json({ error: "Unable to load learner marketplace requests." });
  }
});

router.get("/payments", async (req, res) => {
  try {
    const [lessonPayments, membershipPayments] = await Promise.all([
      pool.query(
        `SELECT p.id, p.amount, p.currency, p.status, p.payment_reference,
                p.created_at, l.full_name AS learner_name, t.full_name AS tutor_name
         FROM payments p
         LEFT JOIN users l ON l.id=p.payer_id
         LEFT JOIN users t ON t.id=p.tutor_id
         ORDER BY p.created_at DESC LIMIT 300`
      ),
      pool.query(
        `SELECT mp.id, mp.package_name, mp.amount_kes, mp.phone, mp.status,
                mp.mpesa_receipt_number, mp.created_at, mp.verified_at,
                u.full_name AS tutor_name, u.email AS tutor_email
         FROM membership_payments mp
         JOIN users u ON u.id=mp.tutor_id
         ORDER BY mp.created_at DESC LIMIT 300`
      )
    ]);
    res.json({ lessonPayments: lessonPayments.rows, membershipPayments: membershipPayments.rows });
  } catch (error) {
    console.error("Admin payments error:", error.message);
    res.status(500).json({ error: "Unable to load payment records." });
  }
});

router.get("/memberships", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT m.id, m.package_name, m.amount, m.daily_limit, m.status,
              m.starts_at, m.expires_at, m.created_at,
              u.full_name AS tutor_name, u.email AS tutor_email
       FROM tutor_memberships m
       JOIN users u ON u.id=m.tutor_id
       ORDER BY m.created_at DESC LIMIT 500`
    );
    res.json({ memberships: result.rows });
  } catch (error) {
    console.error("Admin memberships error:", error.message);
    res.status(500).json({ error: "Unable to load memberships." });
  }
});

router.get("/withdrawals", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT w.id, w.amount, w.currency, w.method, w.status, w.reference,
              w.admin_note, w.created_at, w.updated_at,
              u.full_name AS tutor_name, u.email AS tutor_email
       FROM withdrawal_requests w
       JOIN users u ON u.id=w.tutor_id
       ORDER BY w.created_at DESC LIMIT 300`
    );
    res.json({ withdrawals: result.rows });
  } catch (error) {
    console.error("Admin withdrawals error:", error.message);
    res.status(500).json({ error: "Unable to load withdrawal requests." });
  }
});

module.exports = router;
