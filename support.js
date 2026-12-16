const express = require("express");
const { pool } = require("./db");
const router = express.Router();

function requireLogin(req, res, next) {
  if (!req.session || !req.session.user) return res.status(401).json({ error: "Please log in to contact support.", redirectTo: "/login.html" });
  if (!["tutor", "learner"].includes(req.session.user.role)) return res.status(403).json({ error: "This support chat is for teachers and learners." });
  next();
}
function requireAdmin(req, res, next) {
  const allowed = String(process.env.ADMIN_EMAILS || "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
  if (!req.session || !req.session.user) return res.status(401).json({ error: "Please log in first." });
  if (!allowed.includes(String(req.session.user.email || "").trim().toLowerCase())) return res.status(403).json({ error: "You are not authorized to access customer support." });
  next();
}
function cleanMessage(value) {
  return typeof value === "string" ? value.trim().slice(0, 2000) : "";
}

router.get("/unread-count", requireLogin, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT COUNT(*)::int AS unread_count FROM support_messages WHERE user_id=$1 AND sender_role='admin' AND read_at IS NULL",
      [req.session.user.id]
    );
    res.set("Cache-Control", "no-store");
    return res.json({ unreadCount: result.rows[0].unread_count || 0 });
  } catch (error) {
    console.error("Unread support count:", error.message);
    return res.status(500).json({ error: "Unable to check unread support messages." });
  }
});

router.get("/messages", requireLogin, async (req, res) => {
  try {
    const userId = req.session.user.id;
    const result = await pool.query(
      "SELECT id, sender_role, message, created_at, read_at FROM support_messages WHERE user_id=$1 ORDER BY created_at ASC, id ASC LIMIT 300",
      [userId]
    );
    await pool.query("UPDATE support_messages SET read_at=NOW() WHERE user_id=$1 AND sender_role='admin' AND read_at IS NULL", [userId]);
    res.set("Cache-Control", "no-store");
    return res.json({ messages: result.rows });
  } catch (error) {
    console.error("Load support messages:", error.message);
    return res.status(500).json({ error: "Unable to load your support messages." });
  }
});

router.post("/messages", requireLogin, async (req, res) => {
  const message = cleanMessage(req.body && req.body.message);
  if (!message) return res.status(400).json({ error: "Write a message before sending." });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");

    // Lock the user's account row so simultaneous first messages cannot
    // create duplicate automatic welcome replies.
    await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [req.session.user.id]);
    const previous = await client.query(
      "SELECT COUNT(*)::int AS total FROM support_messages WHERE user_id=$1 AND sender_role='user'",
      [req.session.user.id]
    );

    const result = await client.query(
      "INSERT INTO support_messages (user_id, sender_role, message) VALUES ($1,'user',$2) RETURNING id, sender_role, message, created_at",
      [req.session.user.id, message]
    );

    if (previous.rows[0].total === 0) {
      await client.query(
        "INSERT INTO support_messages (user_id, sender_role, message) VALUES ($1,'admin',$2)",
        [
          req.session.user.id,
          "Thank you for contacting Teach & Earn Support. We have received your message successfully. Our support team will review your enquiry and respond as soon as possible. You can return to this chat at any time to view our reply. Thank you for being part of Teach & Earn."
        ]
      );
    }

    await client.query("COMMIT");
    return res.status(201).json({ message: result.rows[0] });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Send support message:", error.message);
    return res.status(500).json({ error: "Unable to send your message. Please try again." });
  } finally {
    if (client) client.release();
  }
});

router.get("/admin/conversations", requireAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id AS user_id, u.full_name, u.email, u.role, u.profile_photo,
              MAX(m.created_at) AS last_message_at,
              COUNT(*) FILTER (WHERE m.sender_role='user' AND m.read_at IS NULL)::int AS unread_count,
              (ARRAY_AGG(m.message ORDER BY m.created_at DESC, m.id DESC)
                FILTER (WHERE m.id IS NOT NULL))[1] AS last_message
       FROM users u
       LEFT JOIN support_messages m ON m.user_id=u.id
       WHERE u.role IN ('tutor','learner')
       GROUP BY u.id, u.full_name, u.email, u.role
       ORDER BY MAX(m.created_at) DESC NULLS LAST, u.full_name ASC LIMIT 1000`
    );
    res.set("Cache-Control", "no-store");
    return res.json({ conversations: result.rows });
  } catch (error) {
    console.error("Admin support inbox:", error.message);
    return res.status(500).json({ error: "Unable to load support conversations." });
  }
});

router.get("/admin/conversations/:userId", requireAdmin, async (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isSafeInteger(userId) || userId < 1) return res.status(400).json({ error: "Invalid conversation." });
  try {
    const user = await pool.query("SELECT id, full_name, email, role, profile_photo FROM users WHERE id=$1", [userId]);
    if (!user.rows.length) return res.status(404).json({ error: "User not found." });
    const messages = await pool.query(
      "SELECT id, sender_role, message, created_at FROM support_messages WHERE user_id=$1 ORDER BY created_at ASC, id ASC LIMIT 500",
      [userId]
    );
    await pool.query("UPDATE support_messages SET read_at=NOW() WHERE user_id=$1 AND sender_role='user' AND read_at IS NULL", [userId]);
    return res.json({ user: user.rows[0], messages: messages.rows });
  } catch (error) {
    console.error("Read support conversation:", error.message);
    return res.status(500).json({ error: "Unable to open this conversation." });
  }
});

router.post("/admin/conversations/:userId/reply", requireAdmin, async (req, res) => {
  const userId = Number(req.params.userId);
  const message = cleanMessage(req.body && req.body.message);
  if (!Number.isSafeInteger(userId) || userId < 1) return res.status(400).json({ error: "Invalid conversation." });
  if (!message) return res.status(400).json({ error: "Write a reply before sending." });
  try {
    const exists = await pool.query("SELECT id FROM users WHERE id=$1 AND role IN ('tutor','learner')", [userId]);
    if (!exists.rows.length) return res.status(404).json({ error: "Teacher or learner not found." });
    const result = await pool.query(
      "INSERT INTO support_messages (user_id, sender_role, message) VALUES ($1,'admin',$2) RETURNING id, sender_role, message, created_at",
      [userId, message]
    );
    return res.status(201).json({ message: result.rows[0] });
  } catch (error) {
    console.error("Admin support reply:", error.message);
    return res.status(500).json({ error: "Unable to send your reply." });
  }
});

module.exports = router;
