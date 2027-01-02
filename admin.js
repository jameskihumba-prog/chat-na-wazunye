const express = require("express");
const { pool } = require("./db");
const bcrypt = require("bcryptjs");
const { SPECIAL_OWNER_EMAIL } = require("./account-approval");
const router = express.Router();

function requireAdmin(req, res, next) {
  const allowed = String(process.env.ADMIN_EMAILS || "")
    .split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length) return res.status(503).json({ error: "Admin access is not configured. Set ADMIN_EMAILS in Render." });
  if (req.session && req.session.adminImpersonation) {
    if (req.path === "/stop-impersonation" && req.session.adminActor && allowed.includes(String(req.session.adminActor.email || "").toLowerCase())) return next();
    return res.status(403).json({ error: "Administrator controls are disabled while viewing another account. Return to admin first." });
  }
  if (!req.session || !req.session.user) return res.status(401).json({ error: "Please log in first.", redirectTo: "/login.html" });
  const email = String(req.session.user.email || "").trim().toLowerCase();
  if (!allowed.includes(email)) return res.status(403).json({ error: "You are not authorized to access the admin area." });
  next();
}
router.use(requireAdmin);

let accountPaymentFreezeSchemaReady;
async function ensureAccountPaymentFreezeSchema(){
  if(!accountPaymentFreezeSchemaReady){
    accountPaymentFreezeSchemaReady=pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS package_payments_frozen BOOLEAN NOT NULL DEFAULT FALSE")
      .catch(error=>{accountPaymentFreezeSchemaReady=null;throw error;});
  }
  await accountPaymentFreezeSchemaReady;
}
router.patch("/users/:id/package-payments",async(req,res)=>{
  const frozen=req.body?.frozen;
  if(typeof frozen!=="boolean")return res.status(400).json({error:"Choose freeze or unfreeze."});
  try{
    await ensureAccountPaymentFreezeSchema();
    const result=await pool.query("UPDATE users SET package_payments_frozen=$1 WHERE id=$2 AND role='tutor' RETURNING id,full_name,email,package_payments_frozen",[frozen,req.params.id]);
    if(!result.rowCount)return res.status(404).json({error:"Teacher account not found."});
    await pool.query("INSERT INTO admin_audit_logs(admin_email,action,target_user_id,target_snapshot) VALUES($1,$2,$3,$4::jsonb)",
      [String(req.session.user.email||""),frozen?"freeze_teacher_package_payments":"unfreeze_teacher_package_payments",result.rows[0].id,JSON.stringify({email:result.rows[0].email,frozen})]);
    res.set("Cache-Control","no-store");
    return res.json({user:result.rows[0],message:frozen?"Package payments frozen for this teacher.":"Package payments unfrozen for this teacher."});
  }catch(error){console.error("Teacher package payment control:",error.message);return res.status(500).json({error:"Unable to update this teacher's package payment setting."});}
});


function requireOwner(req, res, next) {
  const email = String(req.session?.user?.email || "").trim().toLowerCase();
  if (email !== SPECIAL_OWNER_EMAIL) {
    return res.status(403).json({ error: "Only the platform owner can change automatic account approval." });
  }
  next();
}

function cleanAdText(value, max = 500) {
  return String(value || "").trim().slice(0, max);
}
function cleanAdPayload(body = {}) {
  const title = cleanAdText(body.title, 90);
  const message = cleanAdText(body.message, 240);
  const linkUrl = cleanAdText(body.link_url, 500);
  const mediaUrl = cleanAdText(body.media_url, 3600000);
  const placements = Array.isArray(body.placements)
    ? [...new Set(body.placements.filter(v => ["homepage", "dashboard"].includes(v)))]
    : [];
  const speed = ["slow", "normal", "fast"].includes(body.speed) ? body.speed : "normal";
  const background = /^#[0-9a-f]{6}$/i.test(body.background || "") ? body.background : "#142b68";
  const accent = /^#[0-9a-f]{6}$/i.test(body.accent || "") ? body.accent : "#ffd447";
  const textColor = /^#[0-9a-f]{6}$/i.test(body.text_color || "") ? body.text_color : "#ffffff";
  const startsAt = body.starts_at ? new Date(body.starts_at) : null;
  if (startsAt && Number.isNaN(startsAt.getTime())) throw new Error("Choose a valid advertisement start date and time.");
  const safeUrl = value => !value || /^https:\/\//i.test(value) || /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value);
  if (!title || !message) throw new Error("Enter an advertisement headline and message.");
  if (!placements.length) throw new Error("Choose at least one page placement.");
  if (!safeUrl(linkUrl)) throw new Error("Links must use HTTPS.");
  if (mediaUrl.startsWith("data:") && mediaUrl.length > 3500000) throw new Error("Poster must be 2.5 MB or smaller.");
  if (!safeUrl(mediaUrl)) throw new Error("Images must use HTTPS or an uploaded poster.");
  return { title, message, linkUrl: linkUrl || null, mediaUrl: mediaUrl || null,
    icon: cleanAdText(body.icon || "✨", 12), placements, speed, background, accent, textColor,
    isActive: body.is_active === true, startsAt: startsAt ? startsAt.toISOString() : null, runDurationHours: [24,72,168].includes(Number(body.run_duration_hours)) ? Number(body.run_duration_hours) : 24 };
}
router.get("/ads", async (req, res) => {
  try {
    await pool.query("UPDATE website_ads SET is_active=FALSE,last_displayed_at=NULL,last_displayed_placement=NULL,updated_at=NOW() WHERE is_active=TRUE AND ends_at IS NOT NULL AND ends_at<=NOW()");
    const result = await pool.query("SELECT * FROM website_ads ORDER BY updated_at DESC, id DESC");
    res.json({ ads: result.rows });
  } catch (error) {
    console.error("Admin advertisements:", error.message);
    res.status(500).json({ error: "Unable to load advertisements." });
  }
});
router.post("/ads", async (req, res) => {
  let client;
  try {
    const ad = cleanAdPayload(req.body);
    client = await pool.connect();
    await client.query("BEGIN");

    // Serialize saves for the same normalized headline/message pair. This
    // prevents two simultaneous taps/requests from creating duplicate rows.
    const duplicateKey = JSON.stringify([ad.title.trim().toLowerCase(), ad.message.trim().toLowerCase()]);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [duplicateKey]);

    const existing = await client.query(
      `SELECT * FROM website_ads
       WHERE LOWER(BTRIM(title)) = LOWER($1)
         AND LOWER(BTRIM(message)) = LOWER($2)
       ORDER BY id ASC LIMIT 1`,
      [ad.title, ad.message]
    );

    if (existing.rows.length) {
      await client.query("COMMIT");
      return res.status(200).json({ ad: existing.rows[0], duplicate: true });
    }

    const result = await client.query(
      `INSERT INTO website_ads (title,message,link_url,media_url,icon,placements,speed,background,accent,text_color,is_active,starts_at,ends_at,run_duration_hours)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,FALSE,$11,NULL,$12) RETURNING *`,
      [ad.title,ad.message,ad.linkUrl,ad.mediaUrl,ad.icon,ad.placements,ad.speed,ad.background,ad.accent,ad.textColor,ad.startsAt,ad.runDurationHours]
    );
    await client.query("COMMIT");
    return res.status(201).json({ ad: result.rows[0], duplicate: false });
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) {
        console.error("Advertisement save rollback:", rollbackError.message);
      }
    }
    console.error("Create advertisement:", error.message);
    return res.status(400).json({ error: error.message || "Unable to create advertisement." });
  } finally {
    if (client) client.release();
  }
});
router.patch("/ads/:id/status", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || typeof req.body.is_active !== "boolean") return res.status(400).json({ error: "Invalid advertisement status." });
  try {
    const result = await pool.query(
      "UPDATE website_ads SET is_active=$2,last_displayed_at=NULL,last_displayed_placement=NULL,starts_at=CASE WHEN $2 THEN COALESCE(starts_at,NOW()) ELSE starts_at END,ends_at=CASE WHEN $2 THEN GREATEST(COALESCE(starts_at,NOW()),NOW())+(COALESCE(run_duration_hours,24)*INTERVAL '1 hour') ELSE ends_at END,updated_at=NOW() WHERE id=$1 RETURNING id,is_active,last_displayed_at,starts_at,ends_at,run_duration_hours",
      [id, req.body.is_active]
    );
    if (!result.rows.length) return res.status(404).json({ error: "Advertisement not found." });
    return res.json({ ad: result.rows[0] });
  } catch (error) {
    console.error("Advertisement status:", error.message);
    return res.status(500).json({ error: "Unable to change advertisement status." });
  }
});
router.put("/ads/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Invalid advertisement." });
  try {
    const ad = cleanAdPayload(req.body);
    const result = await pool.query(
      `UPDATE website_ads SET title=$2,message=$3,link_url=$4,media_url=$5,icon=$6,placements=$7,speed=$8,background=$9,accent=$10,text_color=$11,is_active=FALSE,last_displayed_at=NULL,last_displayed_placement=NULL,starts_at=$12,ends_at=NULL,run_duration_hours=$13,updated_at=NOW()
       WHERE id=$1 AND is_active=FALSE RETURNING *`,
      [id,ad.title,ad.message,ad.linkUrl,ad.mediaUrl,ad.icon,ad.placements,ad.speed,ad.background,ad.accent,ad.textColor,ad.startsAt,ad.runDurationHours]);
    if (!result.rows.length) {
      const existing = await pool.query("SELECT is_active FROM website_ads WHERE id=$1", [id]);
      if (!existing.rows.length) return res.status(404).json({ error: "Advertisement not found." });
      return res.status(409).json({ error: "Turn this advertisement OFF before editing its settings." });
    }
    res.json({ ad: result.rows[0] });
  } catch (error) {
    res.status(400).json({ error: error.message || "Unable to update advertisement." });
  }
});
router.delete("/ads/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Invalid advertisement." });
  try {
    const result = await pool.query("DELETE FROM website_ads WHERE id=$1 AND is_active=FALSE RETURNING id", [id]);
    if (!result.rows.length) {
      const existing = await pool.query("SELECT is_active FROM website_ads WHERE id=$1", [id]);
      if (!existing.rows.length) return res.status(404).json({ error: "Advertisement not found." });
      return res.status(409).json({ error: "Turn this advertisement OFF before deleting it." });
    }
    res.json({ message: "Advertisement deleted." });
  } catch (error) {
    console.error("Delete advertisement:", error.message);
    res.status(500).json({ error: "Unable to delete advertisement." });
  }
});



// AI campaign drafting is available only to authenticated administrators.
const aiDraftWindows = new Map();
router.post("/ads/draft", async (req, res) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return res.status(503).json({ error: "AI drafting is not configured yet. Add OPENAI_API_KEY to the Render service environment variables." });

  const adminId = String(req.session.user.id);
  const now = Date.now();
  const recent = (aiDraftWindows.get(adminId) || []).filter(time => now - time < 10 * 60 * 1000);
  if (recent.length >= 6) return res.status(429).json({ error: "Please wait a few minutes before drafting another campaign." });
  recent.push(now);
  aiDraftWindows.set(adminId, recent);

  const goal = cleanAdText(req.body && req.body.goal, 240);
  const audience = cleanAdText(req.body && req.body.audience, 240);
  const offer = cleanAdText(req.body && req.body.offer, 500);
  const tone = ["exciting", "professional", "friendly", "urgent", "inspiring"].includes(req.body && req.body.tone)
    ? req.body.tone : "exciting";
  if (!goal) return res.status(400).json({ error: "Describe what this campaign should achieve." });

  try {
    const upstream = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Authorization": "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        instructions: "You write compelling, truthful advertisements for Teach & Earn, a language-learning marketplace connecting language teachers and learners, with a focus on African and Asian languages. Return only valid JSON with keys headline, message, icon, call_to_action. headline must be at most 90 characters; message at most 220 characters and suitable for a scrolling website ticker; icon must be one emoji; call_to_action must be at most 24 characters. Be vivid and persuasive but never invent prices, guarantees, earnings, deadlines, or offers. Do not use people-photo instructions. Use plain text only.",
        input: "Create one campaign advert. Campaign goal: " + goal + "\nTarget audience: " + (audience || "People interested in language learning") + "\nOffer or details: " + (offer || "No specific offer supplied; promote the platform honestly.") + "\nTone: " + tone + "\nWrite in concise, natural language."
      })
    });
    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      console.error("AI ad drafting provider error:", upstream.status, payload.error && payload.error.type);
      return res.status(502).json({ error: "The AI service could not create this draft. Please try again shortly." });
    }
    const outputText = (payload.output || []).flatMap(item => item.content || [])
      .filter(item => item.type === "output_text").map(item => item.text).join("\n").trim();
    let draft;
    try { draft = JSON.parse(outputText); } catch (_) { throw new Error("The AI returned an unreadable draft."); }
    const headline = cleanAdText(draft.headline, 90);
    const message = cleanAdText(draft.message, 220);
    const icon = cleanAdText(draft.icon, 12) || "✨";
    const callToAction = cleanAdText(draft.call_to_action, 24) || "LEARN MORE";
    if (!headline || !message) throw new Error("The AI returned an incomplete draft.");
    res.set("Cache-Control", "no-store");
    return res.json({ draft: { headline, message, icon, call_to_action: callToAction } });
  } catch (error) {
    console.error("AI ad drafting error:", error.message);
    return res.status(502).json({ error: "Unable to create a campaign draft right now. Please try again." });
  }
});

router.get("/overview", async (req, res) => {
  try {
    // Fetch all dashboard totals in one round trip. Cloudflare Workers use a
    // deliberately small per-isolate pool, so parallel count queries can queue
    // behind the pool and hit the connection timeout.
    const result = await pool.query(
      "SELECT " +
      "(SELECT COUNT(*)::int FROM users) AS users, " +
      "(SELECT COUNT(*)::int FROM users WHERE role='tutor') AS tutors, " +
      "(SELECT COUNT(*)::int FROM users WHERE role='learner') AS learners, " +
      "(SELECT COUNT(*)::int FROM users WHERE created_at >= NOW()-INTERVAL '30 days') AS \"newUsers30d\", " +
      "(SELECT COUNT(*)::int FROM tutor_memberships WHERE status='active' AND expires_at>NOW()) AS \"activeTutorMemberships\", " +
      "(SELECT COUNT(*)::int FROM tutor_lesson_requests) AS \"directLessonRequests\", " +
      "(SELECT COUNT(*)::int FROM tutor_lesson_requests WHERE status='pending') AS \"pendingLessonRequests\", " +
      "(SELECT COUNT(*)::int FROM learner_requests WHERE active=TRUE) AS \"learnerMarketplaceRequests\", " +
      "(SELECT COUNT(*)::int FROM lessons) AS lessons, " +
      "(SELECT COUNT(*)::int FROM payments) AS \"generalPayments\", " +
      "(SELECT COUNT(*)::int FROM membership_payments WHERE status='success') AS \"successfulMembershipPayments\", " +
      "(SELECT COUNT(*)::int FROM membership_payments WHERE status='pending') AS \"pendingMembershipPayments\", " +
      "(SELECT COUNT(*)::int FROM withdrawal_requests WHERE status='pending') AS \"withdrawalsPending\""
    );
    res.set("Cache-Control", "no-store");
    res.json({ overview: result.rows[0] });
  } catch (error) {
    console.error("Admin overview:", error.message);
    res.status(500).json({ error: "Unable to load platform overview." });
  }
});

router.get("/apk-downloads", async (req, res) => {
  try {
    await pool.query("CREATE TABLE IF NOT EXISTS apk_download_events (id BIGSERIAL PRIMARY KEY, version TEXT NOT NULL, downloaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query("ALTER TABLE apk_download_events ADD COLUMN IF NOT EXISTS visitor_id TEXT");
    await pool.query("CREATE TABLE IF NOT EXISTS apk_link_open_events (id BIGSERIAL PRIMARY KEY, visitor_id TEXT NOT NULL, version TEXT NOT NULL, opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    const [totals, recent, opens, recentOpens] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE (downloaded_at AT TIME ZONE 'Africa/Nairobi')::date=(NOW() AT TIME ZONE 'Africa/Nairobi')::date)::int AS today, COUNT(*) FILTER (WHERE downloaded_at>=NOW()-INTERVAL '7 days')::int AS last7 FROM apk_download_events"),
      pool.query("SELECT version, downloaded_at FROM apk_download_events ORDER BY downloaded_at DESC LIMIT 25"),
      pool.query("SELECT COUNT(*)::int AS total, COUNT(DISTINCT visitor_id)::int AS unique_browsers, COUNT(*) FILTER (WHERE (opened_at AT TIME ZONE 'Africa/Nairobi')::date=(NOW() AT TIME ZONE 'Africa/Nairobi')::date)::int AS today, COUNT(*) FILTER (WHERE opened_at>=NOW()-INTERVAL '7 days')::int AS last7 FROM apk_link_open_events"),
      pool.query("SELECT version, opened_at FROM apk_link_open_events ORDER BY opened_at DESC LIMIT 25")
    ]);
    res.set("Cache-Control", "no-store");
    return res.json({ ...totals.rows[0], recent: recent.rows, opens: { ...opens.rows[0], recent: recentOpens.rows } });
  } catch (error) {
    console.error("APK download analytics:", error.message);
    return res.status(500).json({ error: "Unable to load APK download statistics." });
  }
});

router.get("/app-installs", async (req, res) => {
  try {
    await pool.query("CREATE TABLE IF NOT EXISTS app_installations (install_id TEXT PRIMARY KEY, installed_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    const [totals, recent] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE (installed_at AT TIME ZONE 'Africa/Nairobi')::date=(NOW() AT TIME ZONE 'Africa/Nairobi')::date)::int AS today, COUNT(*) FILTER (WHERE installed_at>=NOW()-INTERVAL '7 days')::int AS last7 FROM app_installations"),
      pool.query("SELECT installed_at FROM app_installations ORDER BY installed_at DESC LIMIT 20")
    ]);
    res.set("Cache-Control", "no-store");
    return res.json({ ...totals.rows[0], recent: recent.rows });
  } catch (error) {
    console.error("App installation analytics:", error.message);
    return res.status(500).json({ error: "Unable to load app installation statistics." });
  }
});

router.get("/analytics/details", async (req, res) => {
  try {
    const type = String(req.query.type || "");
    if (!["visits", "unique"].includes(type)) return res.status(400).json({ error: "Choose visits or unique." });
    const unique = type === "unique";
    const metric = unique ? "COUNT(DISTINCT visitor_id)" : "COUNT(*)";
    const [totals, daily, hourly, recent] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS total, " +
        "COUNT(*) FILTER (WHERE (viewed_at AT TIME ZONE 'Africa/Nairobi')::date=(NOW() AT TIME ZONE 'Africa/Nairobi')::date)::int AS today, " +
        "COUNT(*) FILTER (WHERE viewed_at>=NOW()-INTERVAL '7 days')::int AS last7, " +
        "COUNT(*) FILTER (WHERE viewed_at>=NOW()-INTERVAL '30 days')::int AS last30, " +"COUNT(DISTINCT visitor_id) FILTER (WHERE (viewed_at AT TIME ZONE 'Africa/Nairobi')::date=(NOW() AT TIME ZONE 'Africa/Nairobi')::date)::int AS unique_today, " +"COUNT(DISTINCT visitor_id) FILTER (WHERE viewed_at>=NOW()-INTERVAL '7 days')::int AS unique_7d, " +"COUNT(DISTINCT visitor_id) FILTER (WHERE viewed_at>=NOW()-INTERVAL '30 days')::int AS unique_30d " +
        "FROM website_page_views WHERE viewed_at>=NOW()-INTERVAL '365 days'"),
      pool.query("SELECT TO_CHAR(d.day,'Mon DD') AS day, " + metric + "::int AS count " +
        "FROM generate_series((NOW() AT TIME ZONE 'Africa/Nairobi')::date-INTERVAL '29 days',(NOW() AT TIME ZONE 'Africa/Nairobi')::date,INTERVAL '1 day') d(day) " +
        "LEFT JOIN website_page_views v ON (v.viewed_at AT TIME ZONE 'Africa/Nairobi')::date=d.day::date GROUP BY d.day ORDER BY d.day"),
      pool.query("SELECT TO_CHAR(h.hour,'Mon DD HH24:00') AS day, " + metric + "::int AS count " +
        "FROM generate_series(date_trunc('hour',NOW() AT TIME ZONE 'Africa/Nairobi')-INTERVAL '47 hours',date_trunc('hour',NOW() AT TIME ZONE 'Africa/Nairobi'),INTERVAL '1 hour') h(hour) " +
        "LEFT JOIN website_page_views v ON date_trunc('hour',v.viewed_at AT TIME ZONE 'Africa/Nairobi')=h.hour GROUP BY h.hour ORDER BY h.hour"),
      pool.query("SELECT path, viewed_at FROM website_page_views WHERE viewed_at>=NOW()-INTERVAL '30 days' ORDER BY viewed_at DESC LIMIT 150")
    ]);
    const t = totals.rows[0];
    const [activeNowResult,hourlyUsersResult] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS n FROM website_visitors WHERE last_seen >= NOW()-INTERVAL '5 minutes'"),
      pool.query("SELECT TO_CHAR(hour_start,'Mon DD HH24:00') AS day, COUNT(DISTINCT user_id) FILTER (WHERE role='learner')::int AS learners, COUNT(DISTINCT user_id) FILTER (WHERE role='tutor')::int AS teachers, COUNT(DISTINCT user_id)::int AS total FROM website_hourly_user_activity WHERE hour_start >= date_trunc('hour',NOW() AT TIME ZONE 'Africa/Nairobi')-INTERVAL '47 hours' GROUP BY hour_start ORDER BY hour_start")
    ]);
    const activeNow = activeNowResult.rows[0].n;
    res.set("Cache-Control", "no-store");
    res.json({ totals: unique ? { unique_total: (await pool.query("SELECT COUNT(*)::int AS n FROM website_visitors")).rows[0].n, unique_today: t.unique_today, unique_7d: t.unique_7d, unique_30d: t.unique_30d } : t,
      activeNow, daily: daily.rows, hourly: hourly.rows, hourlyUsers: hourlyUsersResult.rows, recent: recent.rows });
  } catch (error) {
    console.error("Admin analytics details:", error.message);
    res.status(500).json({ error: "Unable to load analytics details." });
  }
});

router.get("/analytics", async (req, res) => {
  try {
    await pool.query(
      "CREATE TABLE IF NOT EXISTS website_page_views (id BIGSERIAL PRIMARY KEY, path TEXT NOT NULL, visitor_id TEXT, viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()); " +
      "ALTER TABLE website_page_views ADD COLUMN IF NOT EXISTS visitor_id TEXT; " +
      "CREATE INDEX IF NOT EXISTS website_page_views_viewed_at_idx ON website_page_views(viewed_at DESC); " +
      "CREATE INDEX IF NOT EXISTS website_page_views_visitor_id_idx ON website_page_views(visitor_id); " +
      "CREATE TABLE IF NOT EXISTS website_visitors (visitor_id TEXT PRIMARY KEY, first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(), visit_count INTEGER NOT NULL DEFAULT 1); " +
      "CREATE TABLE IF NOT EXISTS payment_method_clicks (id BIGSERIAL PRIMARY KEY, method TEXT NOT NULL, clicked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()); " +
      "CREATE INDEX IF NOT EXISTS payment_method_clicks_clicked_at_idx ON payment_method_clicks(clicked_at DESC); " +
      "CREATE INDEX IF NOT EXISTS website_visitors_last_seen_idx ON website_visitors(last_seen DESC)"
    );
    const [registrations, requests, revenue, countries, languages, visitTotals, visitsByDay, popularPages, visitorTotals, visitorsByDay] = await Promise.all([
      pool.query("SELECT TO_CHAR(d.day,'Mon DD') AS day, COUNT(u.id)::int AS count FROM generate_series((NOW() AT TIME ZONE 'Africa/Nairobi')::date-INTERVAL '29 days',(NOW() AT TIME ZONE 'Africa/Nairobi')::date,INTERVAL '1 day') d(day) LEFT JOIN users u ON (u.created_at AT TIME ZONE 'Africa/Nairobi')::date=d.day::date GROUP BY d.day ORDER BY d.day"),
      pool.query("SELECT TO_CHAR(d.day,'Mon DD') AS day, COUNT(r.id)::int AS count FROM generate_series((NOW() AT TIME ZONE 'Africa/Nairobi')::date-INTERVAL '29 days',(NOW() AT TIME ZONE 'Africa/Nairobi')::date,INTERVAL '1 day') d(day) LEFT JOIN tutor_lesson_requests r ON (r.created_at AT TIME ZONE 'Africa/Nairobi')::date=d.day::date GROUP BY d.day ORDER BY d.day"),
      pool.query("SELECT COALESCE(SUM(amount_kes) FILTER (WHERE currency='KES' AND status='success'),0)::numeric AS total_kes, COALESCE(SUM(amount_usd) FILTER (WHERE currency='USD' AND status='success'),0)::numeric AS total_usd, COUNT(*)::int AS attempts, COUNT(*) FILTER (WHERE status='success')::int AS successful, COUNT(*) FILTER (WHERE status='pending')::int AS pending, COUNT(*) FILTER (WHERE status IN ('failed','cancelled','canceled','error','declined'))::int AS failed, COUNT(*) FILTER (WHERE status NOT IN ('success','pending','failed','cancelled','canceled','error','declined'))::int AS other, COALESCE(SUM(callback_attempts),0)::int AS callback_retries, COUNT(*) FILTER (WHERE created_at>=NOW()-INTERVAL '24 hours')::int AS attempts_24h, COUNT(*) FILTER (WHERE created_at>=NOW()-INTERVAL '7 days')::int AS attempts_7d, COUNT(*) FILTER (WHERE created_at>=NOW()-INTERVAL '30 days')::int AS attempts_30d FROM membership_payments"),
      pool.query("SELECT COALESCE(country,'Not provided') AS label, COUNT(*)::int AS count FROM users GROUP BY country ORDER BY count DESC LIMIT 8"),
      pool.query("SELECT language AS label, COUNT(*)::int AS count FROM tutor_lesson_requests GROUP BY language ORDER BY count DESC LIMIT 8"),
      pool.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE (viewed_at AT TIME ZONE 'Africa/Nairobi')::date=(NOW() AT TIME ZONE 'Africa/Nairobi')::date)::int AS today, COUNT(*) FILTER (WHERE viewed_at>=NOW()-INTERVAL '7 days')::int AS last7, COUNT(*) FILTER (WHERE viewed_at>=NOW()-INTERVAL '30 days')::int AS last30 FROM website_page_views"),
      pool.query("SELECT TO_CHAR(d.day,'Mon DD') AS day, COUNT(v.id)::int AS count FROM generate_series((NOW() AT TIME ZONE 'Africa/Nairobi')::date-INTERVAL '29 days',(NOW() AT TIME ZONE 'Africa/Nairobi')::date,INTERVAL '1 day') d(day) LEFT JOIN website_page_views v ON (v.viewed_at AT TIME ZONE 'Africa/Nairobi')::date=d.day::date GROUP BY d.day ORDER BY d.day"),
      pool.query("SELECT path AS label, COUNT(*)::int AS count FROM website_page_views WHERE viewed_at>=NOW()-INTERVAL '30 days' GROUP BY path ORDER BY count DESC LIMIT 10"),
      pool.query("SELECT (SELECT COUNT(*)::int FROM website_visitors) AS total, " +
        "(SELECT COUNT(DISTINCT visitor_id)::int FROM website_page_views WHERE (viewed_at AT TIME ZONE 'Africa/Nairobi')::date=(NOW() AT TIME ZONE 'Africa/Nairobi')::date) AS today, " +
        "(SELECT COUNT(DISTINCT visitor_id)::int FROM website_page_views WHERE viewed_at>=NOW()-INTERVAL '7 days') AS last7, " +
        "(SELECT COUNT(DISTINCT visitor_id)::int FROM website_page_views WHERE viewed_at>=NOW()-INTERVAL '30 days') AS last30, " +
        "(SELECT COUNT(*)::int FROM website_visitors WHERE last_seen>=NOW()-INTERVAL '30 days' AND visit_count>1) AS returning30, " +
        "(SELECT COUNT(*)::int FROM website_visitors WHERE first_seen>=NOW()-INTERVAL '30 days') AS new30"),
      pool.query("SELECT TO_CHAR(d.day,'Mon DD') AS day, COUNT(DISTINCT v.visitor_id)::int AS count FROM generate_series((NOW() AT TIME ZONE 'Africa/Nairobi')::date-INTERVAL '29 days',(NOW() AT TIME ZONE 'Africa/Nairobi')::date,INTERVAL '1 day') d(day) LEFT JOIN website_page_views v ON (v.viewed_at AT TIME ZONE 'Africa/Nairobi')::date=d.day::date GROUP BY d.day ORDER BY d.day")
    ]);
    res.set("Cache-Control", "no-store");
    const [paymentMethodClicks, paymentAttemptsByDay, paymentProviders] = await Promise.all([
      pool.query("SELECT method AS label, COUNT(*)::int AS count FROM payment_method_clicks WHERE clicked_at >= NOW()-INTERVAL '30 days' GROUP BY method ORDER BY count DESC, method ASC"),
      pool.query("SELECT TO_CHAR(d.day,'Mon DD') AS day, COUNT(mp.id)::int AS count FROM generate_series((NOW() AT TIME ZONE 'Africa/Nairobi')::date-INTERVAL '29 days',(NOW() AT TIME ZONE 'Africa/Nairobi')::date,INTERVAL '1 day') d(day) LEFT JOIN membership_payments mp ON (mp.created_at AT TIME ZONE 'Africa/Nairobi')::date=d.day::date GROUP BY d.day ORDER BY d.day"),
      pool.query("SELECT COALESCE(payment_provider,'unknown') AS label, COUNT(*)::int AS count, COUNT(*) FILTER (WHERE status='success')::int AS successful, COUNT(*) FILTER (WHERE status='pending')::int AS pending, COUNT(*) FILTER (WHERE status IN ('failed','cancelled','canceled','error','declined'))::int AS failed FROM membership_payments GROUP BY payment_provider ORDER BY count DESC")
    ]);
    res.json({ registrations: registrations.rows, requests: requests.rows, revenue: revenue.rows[0], countries: countries.rows, languages: languages.rows, visits: visitTotals.rows[0], visitsByDay: visitsByDay.rows, popularPages: popularPages.rows, visitors: visitorTotals.rows[0], visitorsByDay: visitorsByDay.rows, paymentMethodClicks: paymentMethodClicks.rows, paymentAttemptsByDay: paymentAttemptsByDay.rows, paymentProviders: paymentProviders.rows });
  } catch (error) {
    console.error("Admin analytics:", error.message);
    res.status(500).json({ error: "Unable to load analytics." });
  }
});


router.post("/learners", async (req, res) => {
  const body = req.body || {};
  const name = String(body.fullName || "").trim().slice(0,150);
  const email = String(body.email || "").trim().toLowerCase();
  const phone = String(body.phone || "").trim().slice(0,30);
  const country = String(body.country || "").trim().slice(0,100);
  const languages = Array.isArray(body.languages) ? [...new Set(body.languages.map(v=>String(v).trim()).filter(Boolean))].slice(0,20) : [];
  const bio = String(body.bio || "").trim().slice(0,2000);
  const intendedBudgetUsd = Number(body.intendedBudgetUsd);
  const password = body.password;
  const profilePhoto = typeof body.profilePhoto === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(body.profilePhoto) && body.profilePhoto.length <= 1100000 ? body.profilePhoto : null;
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !phone || !country || !languages.length || !bio || !Number.isFinite(intendedBudgetUsd) || intendedBudgetUsd <= 0 || intendedBudgetUsd > 100000) {
    return res.status(400).json({ error: "Complete the learner's name, valid email, phone, country of origin, learning languages and learning goals." });
  }
  if (typeof password !== "string" || password.length < 12 || password.length > 128 ||
      !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    return res.status(400).json({ error: "Set a password of at least 12 characters with uppercase, lowercase and a number." });
  }
  if (body.profilePhoto && !profilePhoto) return res.status(400).json({ error: "Profile picture must be a JPG, PNG or WebP image smaller than 800 KB." });
  const client = await pool.connect();
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const { createRegisteredAccount } = require("./register-account");
    const user = await createRegisteredAccount(client, {
      name, email, phone, country, passwordHash, role: "learner",
      languages, bio, intendedBudgetUsd, profilePhoto
    });
    console.warn("[ADMIN LEARNER CREATED]", JSON.stringify({ admin: req.session.user.email, learnerId: user.id, learnerEmail: user.email, at: new Date().toISOString() }));
    return res.status(201).json({ message: "Learner account created successfully.", learner: { id: user.id, full_name: user.full_name, email: user.email } });
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ error: "An account with this email already exists." });
    console.error("Admin create learner:", error.message);
    return res.status(500).json({ error: "Unable to create learner account. Please check the details and try again." });
  } finally {
    client.release();
  }
});

router.get("/users", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim().slice(0, 120);
    const role = ["tutor", "learner"].includes(req.query.role) ? req.query.role : null;
    const result = await pool.query(
      `SELECT u.id,u.full_name,u.email,u.phone,u.country,u.role,u.teacher_code,u.created_at,
              CASE WHEN u.role='tutor' THEN COALESCE(w.available_balance,0) ELSE NULL END AS available_balance
       FROM users u
       LEFT JOIN (
         SELECT tutor_id, COALESCE(SUM(amount) FILTER (WHERE status='available'),0) AS available_balance
         FROM wallet_transactions GROUP BY tutor_id
       ) w ON w.tutor_id=u.id
       WHERE ($1::text IS NULL OR u.role=$1)
         AND ($2::text IS NULL OR u.full_name ILIKE '%'||$2||'%' OR u.email ILIKE '%'||$2||'%' OR u.phone ILIKE '%'||$2||'%' OR u.teacher_code ILIKE $2)
       ORDER BY u.created_at DESC`,
      [role, q || null]
    );
    res.json({ users: result.rows });
  } catch (error) {
    console.error("Admin users:", error.message);
    res.status(500).json({ error: "Unable to load users." });
  }
});

router.post("/users/:id/impersonate", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Invalid account." });
  if (req.session.adminImpersonation) return res.status(409).json({ error: "You are already viewing another account." });
  try {
    const found = await pool.query("SELECT id,full_name,email,country,role,approval_status FROM users WHERE id=$1 AND role IN ('learner','tutor')", [id]);
    if (!found.rows.length) return res.status(404).json({ error: "Teacher or learner account not found." });
    const adminActor = { ...req.session.user };
    const target = found.rows[0];
    const startedAt = new Date().toISOString();
    req.session.adminActor = adminActor;
    req.session.adminImpersonation = { targetUserId: target.id, targetRole: target.role, startedAt };
    req.session.user = { id: target.id, full_name: target.full_name, email: target.email, country: target.country, role: target.role, approval_status: target.approval_status || "approved", admin_viewing: true };
    await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
    console.warn("[ADMIN ACCOUNT VIEW]", JSON.stringify({ admin: adminActor.email, targetId: target.id, targetRole: target.role, targetEmail: target.email, at: startedAt }));
    return res.json({ message: (target.role === "tutor" ? "Teacher" : "Learner") + " account opened in support-view mode.", redirectTo: "/dashboard.html" });
  } catch (error) {
    console.error("Admin account view:", error.message);
    return res.status(500).json({ error: "Unable to open this account." });
  }
});

router.post("/stop-impersonation", async (req, res) => {
  if (!req.session.adminImpersonation || !req.session.adminActor) return res.status(400).json({ error: "No account is currently open." });
  const actor = req.session.adminActor;
  const target = req.session.adminImpersonation;
  const allowed = String(process.env.ADMIN_EMAILS || "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
  if (!allowed.includes(String(actor.email || "").toLowerCase())) return res.status(403).json({ error: "Administrator session could not be verified." });
  req.session.user = actor;
  delete req.session.adminActor;
  delete req.session.adminImpersonation;
  await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
  console.warn("[ADMIN ACCOUNT VIEW ENDED]", JSON.stringify({ admin: actor.email, targetId: target.targetUserId, targetRole: target.targetRole || "learner", at: new Date().toISOString() }));
  return res.json({ message: "Returned to administrator account.", redirectTo: "/admin.html" });
});

router.post("/users/:id/reset-password", async (req, res) => {
  const id = Number(req.params.id);
  const password = req.body && req.body.newPassword;
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Invalid learner account." });
  if (typeof password !== "string" || password.length < 12 || password.length > 128 ||
      !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    return res.status(400).json({ error: "Use at least 12 characters, including uppercase, lowercase and a number." });
  }
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const result = await pool.query("UPDATE users SET password_hash=$1 WHERE id=$2 AND role IN ('learner','tutor') RETURNING id,email,role", [passwordHash, id]);
    if (!result.rows.length) return res.status(404).json({ error: "Account not found." });
    console.warn("[ADMIN PASSWORD RESET]", JSON.stringify({ admin: req.session.user.email, targetId: id, targetRole: result.rows[0].role, targetEmail: result.rows[0].email, at: new Date().toISOString() }));
    return res.json({ message: "New password saved. Share it securely with the account holder and ask them to change it after signing in." });
  } catch (error) {
    console.error("Admin learner password reset:", error.message);
    return res.status(500).json({ error: "Unable to reset learner password." });
  }
});

router.get("/users/:id/learner-profile", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Invalid learner account." });
  try {
    const result = await pool.query(`SELECT u.id,u.full_name,u.email,u.phone,u.country,u.profile_photo,
      COALESCE(lp.languages_wanted,ARRAY[]::text[]) AS languages_wanted,COALESCE(lp.bio,'') AS bio,lp.intended_budget_usd
      FROM users u LEFT JOIN learner_profiles lp ON lp.user_id=u.id
      WHERE u.id=$1 AND u.role='learner'`, [id]);
    if (!result.rows.length) return res.status(404).json({ error: "Learner account not found." });
    res.set("Cache-Control", "no-store");
    return res.json({ profile: result.rows[0] });
  } catch (error) {
    console.error("Admin learner profile:", error.message);
    return res.status(500).json({ error: "Unable to load learner profile." });
  }
});

router.put("/users/:id/learner-profile", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Invalid learner account." });
  const clean = (value, max) => String(value || "").trim().slice(0, max);
  const fullName = clean(req.body && req.body.fullName, 150);
  const phone = clean(req.body && req.body.phone, 30);
  const country = clean(req.body && req.body.country, 100);
  const bio = clean(req.body && req.body.bio, 2000);
  const intendedBudgetUsd = Number(req.body && req.body.intendedBudgetUsd);
  const languages = Array.isArray(req.body && req.body.languages)
    ? [...new Set(req.body.languages.map(value => clean(value, 50)).filter(Boolean))].slice(0, 20) : [];
  const photo = req.body && req.body.profilePhoto;
  if (!fullName || !phone || !country || !bio || !languages.length || !Number.isFinite(intendedBudgetUsd) || intendedBudgetUsd <= 0 || intendedBudgetUsd > 100000) {
    return res.status(400).json({ error: "Complete all required learner profile fields." });
  }
  if (photo !== undefined && photo !== null && photo !== "" &&
      (typeof photo !== "string" || photo.length > 1100000 ||
       !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(photo))) {
    return res.status(400).json({ error: "Choose a JPG, PNG or WebP image smaller than 800 KB." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const updated = await client.query(`UPDATE users SET full_name=$1,phone=$2,country=$3,
      profile_photo=CASE WHEN $4::boolean THEN $5 ELSE profile_photo END
      WHERE id=$6 AND role='learner' RETURNING id,full_name`,
      [fullName, phone, country, photo !== undefined, photo || null, id]);
    if (!updated.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Learner account not found." });
    }
    await client.query(`INSERT INTO learner_profiles(user_id,languages_wanted,bio,intended_budget_usd)
      VALUES($1,$2,$3,$4) ON CONFLICT(user_id) DO UPDATE
      SET languages_wanted=EXCLUDED.languages_wanted,bio=EXCLUDED.bio,intended_budget_usd=EXCLUDED.intended_budget_usd`, [id, languages, bio, intendedBudgetUsd]);
    await client.query("COMMIT");
    return res.json({ message: "Learner profile updated successfully." });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    console.error("Admin learner profile update:", error.message);
    return res.status(500).json({ error: "Unable to save learner profile." });
  } finally {
    client.release();
  }
});

router.get("/users/:id/teacher-profile", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Invalid teacher account." });
  try {
    const result = await pool.query(`SELECT u.id,u.full_name,u.email,u.phone,u.country,u.profile_photo,u.teacher_code,
      COALESCE(tp.languages,ARRAY[]::text[]) AS languages,tp.hourly_rate,
      COALESCE(tp.profile_description,'') AS profile_description,
      COALESCE(tp.teaching_experience,'') AS teaching_experience,
      COALESCE(tp.availability,'') AS availability,
      COALESCE(tp.availability_options,ARRAY[]::text[]) AS availability_options
      FROM users u LEFT JOIN tutor_profiles tp ON tp.user_id=u.id
      WHERE u.id=$1 AND u.role='tutor'`, [id]);
    if (!result.rows.length) return res.status(404).json({ error: "Teacher account not found." });
    res.set("Cache-Control", "no-store");
    return res.json({ profile: result.rows[0] });
  } catch (error) {
    console.error("Admin teacher profile:", error.message);
    return res.status(500).json({ error: "Unable to load teacher profile." });
  }
});

router.put("/users/:id/teacher-profile", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Invalid teacher account." });
  const clean = (value, max) => String(value || "").trim().slice(0, max);
  const fullName = clean(req.body && req.body.fullName, 150);
  const phone = clean(req.body && req.body.phone, 30);
  const country = clean(req.body && req.body.country, 100);
  const description = clean(req.body && req.body.description, 3000);
  const experience = clean(req.body && req.body.experience, 2000);
  const availability = clean(req.body && req.body.availability, 1000);
  const languages = Array.isArray(req.body && req.body.languages)
    ? [...new Set(req.body.languages.map(value => clean(value, 50)).filter(Boolean))].slice(0, 20) : [];
  const availabilityOptions = Array.isArray(req.body && req.body.availabilityOptions)
    ? [...new Set(req.body.availabilityOptions.map(value => clean(value, 80)).filter(Boolean))].slice(0, 20) : [];
  const rawRate = req.body && req.body.hourlyRate;
  const hourlyRate = rawRate === "" || rawRate === null || rawRate === undefined ? null : Number(rawRate);
  const photo = req.body && req.body.profilePhoto;
  if (!fullName || !phone || !country || !languages.length) {
    return res.status(400).json({ error: "Enter the teacher's name, phone, country of origin and at least one language taught." });
  }
  if (hourlyRate !== null && (!Number.isFinite(hourlyRate) || hourlyRate < 0 || hourlyRate > 100000)) {
    return res.status(400).json({ error: "Enter a valid hourly rate of 0 or more." });
  }
  if (photo !== undefined && photo !== null && photo !== "" &&
      (typeof photo !== "string" || photo.length > 1100000 ||
       !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(photo))) {
    return res.status(400).json({ error: "Choose a JPG, PNG or WebP image smaller than 800 KB." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const updated = await client.query(`UPDATE users SET full_name=$1,phone=$2,country=$3,
      profile_photo=CASE WHEN $4::boolean THEN $5 ELSE profile_photo END
      WHERE id=$6 AND role='tutor' RETURNING id,full_name`,
      [fullName, phone, country, photo !== undefined, photo || null, id]);
    if (!updated.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Teacher account not found." });
    }
    await client.query(`INSERT INTO tutor_profiles
      (user_id,languages,hourly_rate,profile_description,teaching_experience,availability,availability_options)
      VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(user_id) DO UPDATE SET languages=EXCLUDED.languages,hourly_rate=EXCLUDED.hourly_rate,
      profile_description=EXCLUDED.profile_description,teaching_experience=EXCLUDED.teaching_experience,
      availability=EXCLUDED.availability,availability_options=EXCLUDED.availability_options`,
      [id,languages,hourlyRate,description,experience,availability,availabilityOptions]);
    await client.query("COMMIT");
    console.warn("[ADMIN TEACHER PROFILE UPDATE]", JSON.stringify({ admin:req.session.user.email, teacherId:id, at:new Date().toISOString() }));
    return res.json({ message: "Teacher profile updated successfully." });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    console.error("Admin teacher profile update:", error.message);
    return res.status(500).json({ error: "Unable to save teacher profile." });
  } finally {
    client.release();
  }
});

router.put("/users/:id/teacher-code", async (req, res) => {
  const id = Number(req.params.id);
  const teacherCode = String(req.body && req.body.teacherCode || "").trim().toUpperCase();
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Invalid teacher account." });
  if (!/^[A-Z0-9_-]{3,40}$/.test(teacherCode)) {
    return res.status(400).json({ error: "Enter a code of 3–40 characters using letters, numbers, hyphens or underscores." });
  }
  try {
    const result = await pool.query(
      "UPDATE users SET teacher_code=$2 WHERE id=$1 AND role='tutor' RETURNING id,full_name,teacher_code",
      [id, teacherCode]
    );
    if (!result.rows.length) return res.status(404).json({ error: "Teacher account not found." });
    res.json({ teacher: result.rows[0], message: "Teacher code saved successfully." });
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ error: "That teacher code is already assigned to another teacher. Choose a different code." });
    console.error("Save teacher code:", error.message);
    res.status(500).json({ error: "Unable to save teacher code." });
  }
});

router.post("/users/:id/credit", async (req, res) => {
  // The owner portal normally sends the numeric users.id. Also accept an
  // exact email address as a safe fallback for older/stale account rows.
  const accountKey = String(req.params.id || "").trim();
  const id = /^\d+$/.test(accountKey) ? Number(accountKey) : null;
  const emailKey = id === null && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(accountKey)
    ? accountKey.toLowerCase()
    : null;
  if ((id !== null && (!Number.isSafeInteger(id) || id < 1)) || (id === null && !emailKey)) {
    return res.status(400).json({ error: "Invalid teacher account. Refresh the user list and try again." });
  }

  const rawAmount = String(req.body && req.body.amount !== undefined ? req.body.amount : "").trim();
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(rawAmount)) {
    return res.status(400).json({ error: "Enter a valid USD amount with up to two decimal places." });
  }
  const amount = Number(rawAmount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
    return res.status(400).json({ error: "The credit must be between $0.01 and $1,000,000.00." });
  }

  const description = String(req.body && req.body.description || "").trim().slice(0, 250);
  if (!description) {
    return res.status(400).json({ error: "Enter a reason for this account credit." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT id,full_name,email,role FROM users WHERE ($1::integer IS NOT NULL AND id=$1) OR ($2::text IS NOT NULL AND lower(email)=$2) FOR UPDATE",
      [id, emailKey]
    );
    if (!found.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "User account not found." });
    }
    const target = found.rows[0];
    if (target.role !== "tutor") {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Only teacher accounts can receive wallet credits." });
    }

    const reference = "ADMIN-CREDIT-" + require("crypto").randomUUID();
    const inserted = await client.query(
      `INSERT INTO wallet_transactions
       (tutor_id, transaction_type, amount, currency, status, reference, description)
       VALUES ($1, 'admin_credit', $2, 'USD', 'available', $3, $4)
       RETURNING id, amount, currency, status, reference, description, created_at`,
      [target.id, amount, reference, description]
    );

    await client.query(
      "CREATE TABLE IF NOT EXISTS admin_audit_logs (id BIGSERIAL PRIMARY KEY, admin_email TEXT NOT NULL, action TEXT NOT NULL, target_user_id INTEGER, target_email TEXT, target_snapshot JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())"
    );
    await client.query(
      `INSERT INTO admin_audit_logs
       (admin_email, action, target_user_id, target_email, target_snapshot)
       VALUES ($1, 'credit_teacher_wallet', $2, $3, $4)`,
      [
        req.session.user.email,
        target.id,
        target.email,
        JSON.stringify({ amount, currency: "USD", reference, description, wallet_transaction_id: inserted.rows[0].id })
      ]
    );

    const balance = await client.query(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE status='available'), 0) AS available_balance,
              COALESCE(SUM(amount) FILTER (WHERE amount > 0 AND status <> 'reversed'), 0) AS total_positive_earnings
       FROM wallet_transactions
       WHERE tutor_id=$1`,
      [target.id]
    );
    await client.query("COMMIT");
    return res.status(201).json({
      message: "Teacher wallet credited successfully. No external payment was sent.",
      teacher: { id: target.id, full_name: target.full_name, email: target.email },
      transaction: inserted.rows[0],
      wallet: balance.rows[0]
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Admin teacher wallet credit:", error.message);
    return res.status(500).json({ error: "Unable to credit this teacher account. No changes were saved." });
  } finally {
    client.release();
  }
});


router.post("/users/:id/deduct", async (req, res) => {
  const id = /^\d+$/.test(String(req.params.id || "")) ? Number(req.params.id) : null;
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Invalid teacher account." });
  const rawAmount = String(req.body && req.body.amount !== undefined ? req.body.amount : "").trim();
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(rawAmount)) return res.status(400).json({ error: "Enter a valid USD amount with up to two decimal places." });
  const amount = Number(rawAmount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) return res.status(400).json({ error: "The deduction must be between $0.01 and $1,000,000.00." });
  const description = String(req.body && req.body.description || "").trim().slice(0, 250);
  if (!description) return res.status(400).json({ error: "Enter a reason for this account deduction." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query("SELECT id,full_name,email,role FROM users WHERE id=$1 FOR UPDATE", [id]);
    if (!found.rows.length) { await client.query("ROLLBACK"); return res.status(404).json({ error: "User account not found." }); }
    const target = found.rows[0];
    if (target.role !== "tutor") { await client.query("ROLLBACK"); return res.status(400).json({ error: "Only teacher accounts can have wallet adjustments." }); }
    const current = await client.query("SELECT COALESCE(SUM(amount),0) AS available_balance FROM wallet_transactions WHERE tutor_id=$1 AND status='available'", [id]);
    if (Number(current.rows[0].available_balance) < amount) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Insufficient available balance. No funds were deducted." });
    }
    const reference = "ADMIN-DEDUCTION-" + require("crypto").randomUUID();
    const inserted = await client.query(
      `INSERT INTO wallet_transactions (tutor_id,transaction_type,amount,currency,status,reference,description)
       VALUES ($1,'admin_deduction',$2,'USD','available',$3,$4)
       RETURNING id,amount,currency,status,reference,description,created_at`,
      [id, -amount, reference, description]
    );
    await client.query("CREATE TABLE IF NOT EXISTS admin_audit_logs (id BIGSERIAL PRIMARY KEY, admin_email TEXT NOT NULL, action TEXT NOT NULL, target_user_id INTEGER, target_email TEXT, target_snapshot JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await client.query(
      `INSERT INTO admin_audit_logs (admin_email,action,target_user_id,target_email,target_snapshot)
       VALUES ($1,'deduct_teacher_wallet',$2,$3,$4)`,
      [req.session.user.email,id,target.email,JSON.stringify({amount,currency:"USD",reference,description,wallet_transaction_id:inserted.rows[0].id})]
    );
    const balance = await client.query(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE status='available'),0) AS available_balance,
              COALESCE(SUM(amount) FILTER (WHERE amount > 0 AND status <> 'reversed'),0)
                + COALESCE(SUM(amount) FILTER (WHERE transaction_type='admin_deduction' AND status <> 'reversed'),0) AS total_earnings
       FROM wallet_transactions WHERE tutor_id=$1`, [id]
    );
    await client.query("COMMIT");
    return res.status(201).json({message:"Teacher wallet deduction recorded successfully. No external payment was sent.",teacher:{id:target.id,full_name:target.full_name,email:target.email},transaction:inserted.rows[0],wallet:balance.rows[0]});
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Admin teacher wallet deduction:",error.message);
    return res.status(500).json({error:"Unable to deduct from this teacher account. No changes were saved."});
  } finally { client.release(); }
});

router.delete("/users/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Invalid user account." });
  const adminEmails = String(process.env.ADMIN_EMAILS || "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query("SELECT id,full_name,email,role,created_at FROM users WHERE id=$1 FOR UPDATE", [id]);
    if (!found.rows.length) { await client.query("ROLLBACK"); return res.status(404).json({ error: "User account not found." }); }
    const target = found.rows[0];
    if (String(req.body && req.body.confirmEmail || "").trim().toLowerCase() !== String(target.email).toLowerCase()) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Confirmation email did not match. Account was not deleted." });
    }
    if (adminEmails.includes(String(target.email).toLowerCase()) || Number(target.id) === Number(req.session.user.id)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Admin accounts cannot be deleted from this portal." });
    }
    await client.query("CREATE TABLE IF NOT EXISTS admin_audit_logs (id BIGSERIAL PRIMARY KEY, admin_email TEXT NOT NULL, action TEXT NOT NULL, target_user_id INTEGER, target_email TEXT, target_snapshot JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    const [wallet, memberships, membershipPayments, withdrawals, lessonPayments] = await Promise.all([
      client.query("SELECT * FROM wallet_transactions WHERE tutor_id=$1", [id]),
      client.query("SELECT * FROM tutor_memberships WHERE tutor_id=$1", [id]),
      client.query("SELECT * FROM membership_payments WHERE tutor_id=$1", [id]),
      client.query("SELECT * FROM withdrawal_requests WHERE tutor_id=$1", [id]),
      client.query("SELECT * FROM payments WHERE payer_id=$1 OR tutor_id=$1", [id])
    ]);
    const snapshot = {
      user: target,
      wallet_transactions: wallet.rows,
      memberships: memberships.rows,
      membership_payments: membershipPayments.rows,
      withdrawal_requests: withdrawals.rows,
      lesson_payments: lessonPayments.rows
    };
    await client.query(
      "INSERT INTO admin_audit_logs(admin_email,action,target_user_id,target_email,target_snapshot) VALUES($1,'delete_user',$2,$3,$4)",
      [req.session.user.email, id, target.email, JSON.stringify(snapshot)]
    );
    await client.query("UPDATE payments SET payer_id=NULL WHERE payer_id=$1", [id]);
    await client.query("UPDATE payments SET tutor_id=NULL WHERE tutor_id=$1", [id]);
    await client.query("UPDATE payments SET lesson_id=NULL WHERE lesson_id IN (SELECT id FROM lessons WHERE tutor_id=$1 OR learner_id=$1)", [id]);
    await client.query("DELETE FROM lessons WHERE tutor_id=$1 OR learner_id=$1", [id]);
    await client.query("DELETE FROM users WHERE id=$1", [id]);
    await client.query("COMMIT");
    res.json({ message: "Account deleted. Related financial records were retained in the administrator deletion archive." });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Admin delete user:", error.message);
    res.status(500).json({ error: "Account could not be deleted. No changes were saved." });
  } finally {
    client.release();
  }
});

router.patch("/lesson-requests/:id/status", async (req, res) => {
  const requestId = /^\d+$/.test(String(req.params.id || "")) ? Number(req.params.id) : null;
  if (!Number.isSafeInteger(requestId) || requestId <= 0) return res.status(400).json({ error: "Invalid lesson request." });
  const status = String(req.body && req.body.status || "").trim().toLowerCase();

  if (!["accepted", "declined"].includes(status)) {
    return res.status(400).json({ error: "Choose accepted or declined." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const updated = await client.query(
      `UPDATE tutor_lesson_requests
       SET status=$1, updated_at=NOW()
       WHERE id=$2 AND status='pending'
       RETURNING id, learner_id, language, status`,
      [status, requestId]
    );
    if (!updated.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Pending lesson request not found." });
    }

    const request = updated.rows[0];
    const title = status === "accepted"
      ? "Your lesson request was accepted"
      : "Your lesson request was declined";
    const message = status === "accepted"
      ? "Your request to learn " + request.language + " has been accepted. Please contact the teacher through the platform to agree on lesson arrangements."
      : "Your request to learn " + request.language + " was declined. You can browse other teachers.";

    await client.query(
      `INSERT INTO notifications
       (user_id, title, message, notification_type, related_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [request.learner_id, title, message, "lesson_request_response", request.id]
    );
    await client.query("COMMIT");
    res.json({ message: "Lesson request " + status + ".", request });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Admin lesson request response:", error.message);
    res.status(500).json({ error: "Unable to update lesson request." });
  } finally {
    client.release();
  }
});

router.delete("/lesson-requests/:id", async (req, res) => {
  const requestId = /^\d+$/.test(String(req.params.id || "")) ? Number(req.params.id) : null;
  if (!Number.isSafeInteger(requestId) || requestId <= 0) return res.status(400).json({ error: "Invalid lesson request." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT id, learner_id, tutor_id FROM tutor_lesson_requests WHERE id=$1 FOR UPDATE",
      [requestId]
    );
    if (!found.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Lesson request not found. It may already have been deleted." });
    }
    await client.query(
      "DELETE FROM notifications WHERE notification_type='lesson_request_response' AND related_id=$1",
      [requestId]
    );
    await client.query("DELETE FROM tutor_lesson_requests WHERE id=$1", [requestId]);
    await client.query("COMMIT");
    res.set("Cache-Control", "no-store");
    return res.json({ message: "Lesson request deleted from both learner and teacher dashboards.", requestId });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Admin delete lesson request:", error.message);
    return res.status(500).json({ error: "Unable to delete this lesson request. No changes were saved." });
  } finally {
    client.release();
  }
});

router.get("/lesson-requests", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT r.id,r.language,r.learning_goals,r.preferred_schedule,r.availability_options,r.budget_usd,r.message,r.status,r.created_at,r.updated_at,l.full_name AS learner_name,l.email AS learner_email,t.full_name AS tutor_name,t.email AS tutor_email FROM tutor_lesson_requests r JOIN users l ON l.id=r.learner_id JOIN users t ON t.id=r.tutor_id ORDER BY r.created_at DESC LIMIT 500"
    );
    res.json({ requests: result.rows });
  } catch (error) { console.error("Admin lesson requests:", error.message); res.status(500).json({ error: "Unable to load lesson requests." }); }
});

router.get("/learner-requests", async (req, res) => {
  try {
    const result = await pool.query("SELECT r.id,r.subject,r.country,r.budget,r.currency,r.languages,r.availability,r.preferred_schedule,r.description,r.active,r.created_at,u.full_name AS learner_name,u.email AS learner_email FROM learner_requests r JOIN users u ON u.id=r.learner_id ORDER BY r.created_at DESC LIMIT 500");
    res.json({ requests: result.rows });
  } catch (error) { console.error("Admin learner requests:", error.message); res.status(500).json({ error: "Unable to load learner listings." }); }
});

router.get("/payments", async (req, res) => {
  try {
    const [lessonPayments, membershipPayments] = await Promise.all([
      pool.query("SELECT p.id,p.amount,p.currency,p.status,p.payment_reference,p.created_at,l.full_name AS learner_name,t.full_name AS tutor_name FROM payments p LEFT JOIN users l ON l.id=p.payer_id LEFT JOIN users t ON t.id=p.tutor_id ORDER BY p.created_at DESC LIMIT 300"),
      pool.query("SELECT mp.id,mp.package_name,CASE WHEN mp.currency='USD' THEN mp.amount_usd ELSE mp.amount_kes END AS amount,mp.amount_kes,mp.amount_usd,mp.currency,mp.payment_provider,mp.phone,mp.status,mp.mpesa_receipt_number,mp.manual_receipt_number,mp.manual_proof_text,mp.manual_submitted_at,mp.paypal_order_id,mp.paypal_capture_id,mp.created_at,mp.verified_at,u.full_name AS tutor_name,u.email AS tutor_email FROM membership_payments mp LEFT JOIN users u ON u.id=mp.tutor_id ORDER BY mp.created_at DESC LIMIT 300")
    ]);
    res.json({ lessonPayments: lessonPayments.rows, membershipPayments: membershipPayments.rows });
  } catch (error) { console.error("Admin payments:", error.message); res.status(500).json({ error: "Unable to load payment records." }); }
});

router.get("/memberships", async (req, res) => {
  try {
    await ensureAccountPaymentFreezeSchema();
    const result = await pool.query("SELECT m.id,m.tutor_id,m.package_name,m.amount,m.daily_limit,m.status,m.starts_at,m.expires_at,m.created_at,u.full_name AS tutor_name,u.email AS tutor_email,COALESCE(u.package_payments_frozen,FALSE) AS package_payments_frozen,COALESCE(pay.payment_provider,(SELECT mp2.payment_provider FROM membership_payments mp2 WHERE mp2.tutor_id=m.tutor_id AND LOWER(mp2.package_name)=LOWER(m.package_name) AND mp2.status='success' ORDER BY mp2.created_at DESC LIMIT 1)) AS payment_method FROM tutor_memberships m LEFT JOIN users u ON u.id=m.tutor_id LEFT JOIN LATERAL (SELECT mp.payment_provider FROM membership_payments mp WHERE mp.tutor_id=m.tutor_id AND LOWER(mp.package_name)=LOWER(m.package_name) AND mp.status='success' AND mp.created_at BETWEEN m.created_at-INTERVAL '1 day' AND m.created_at+INTERVAL '1 day' ORDER BY mp.created_at DESC LIMIT 1) pay ON TRUE ORDER BY m.created_at DESC LIMIT 500");
    res.json({ memberships: result.rows });
  } catch (error) { console.error("Admin memberships:", error.message); res.status(500).json({ error: "Unable to load memberships." }); }
});

async function ensureWithdrawalAdminSchema() {
  await pool.query("ALTER TABLE withdrawal_requests ADD COLUMN IF NOT EXISTS balance_at_attempt NUMERIC(12,2), ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS reviewed_by TEXT");
  await pool.query("ALTER TABLE withdrawal_requests DROP CONSTRAINT IF EXISTS withdrawal_requests_status_check");
  await pool.query("ALTER TABLE withdrawal_requests ADD CONSTRAINT withdrawal_requests_status_check CHECK (status IN ('pending','approved','paid','complete','rejected','cancelled','insufficient_funds'))");
}
router.get("/withdrawals", async (req, res) => {
  try {
    await ensureWithdrawalAdminSchema();
    const result = await pool.query("SELECT w.id,w.tutor_id,w.amount,w.currency,w.method,w.account_details,w.balance_at_attempt,w.status,w.reference,w.admin_note,w.created_at,w.updated_at,w.reviewed_at,w.reviewed_by,u.full_name AS tutor_name,u.email AS tutor_email FROM withdrawal_requests w LEFT JOIN users u ON u.id=w.tutor_id ORDER BY w.created_at DESC LIMIT 500");
    res.set("Cache-Control","no-store");
    res.json({ withdrawals: result.rows });
  } catch (error) { console.error("Admin withdrawals:", error.message); res.status(500).json({ error: "Unable to load withdrawals." }); }
});
router.patch("/withdrawals/:id/review", async (req,res) => {
  const id=Number(req.params.id), action=String(req.body?.action||"").toLowerCase();
  if(!Number.isSafeInteger(id)||id<1||!["approve","decline"].includes(action)) return res.status(400).json({error:"Choose approve or decline."});
  const client=await pool.connect();
  try{
    await ensureWithdrawalAdminSchema();
    await client.query("BEGIN");
    const found=await client.query("SELECT * FROM withdrawal_requests WHERE id=$1 FOR UPDATE",[id]);
    if(!found.rows.length){await client.query("ROLLBACK");return res.status(404).json({error:"Withdrawal record not found."});}
    const item=found.rows[0];
    if(item.status!=="pending" && !(item.status==="insufficient_funds"&&action==="decline")){
      await client.query("ROLLBACK");return res.status(409).json({error:"This withdrawal has already been reviewed."});
    }
    if(action==="approve" && item.status!=="pending"){
      await client.query("ROLLBACK");return res.status(409).json({error:"An insufficient-funds attempt cannot be approved. The teacher must submit a new request when funds are available."});
    }
    const note=String(req.body?.note||"").trim().slice(0,500);
    if(action==="decline" && item.status==="pending"){
      const reversalReference=String(item.reference)+"-REVERSAL";
      await client.query("INSERT INTO wallet_transactions (tutor_id,transaction_type,amount,currency,status,reference,description) VALUES ($1,'withdrawal_reversal',$2,$3,'available',$4,$5) ON CONFLICT (reference) DO NOTHING",
        [item.tutor_id,item.amount,item.currency,reversalReference,"Reserved funds released after withdrawal request was declined."]);
    }
    const status=action==="approve"?"complete":"rejected";
    await client.query("UPDATE withdrawal_requests SET status=$2,admin_note=$3,reviewed_at=NOW(),reviewed_by=$4,updated_at=NOW() WHERE id=$1",
      [id,note|| (action==="approve"?"Approved by administrator; payout confirmed.":"Declined by administrator."),String(req.session.user.email||"")]);
    if(action==="approve"){
      await client.query("UPDATE wallet_transactions SET transaction_type='withdrawal',description='Withdrawal processing — approved by administrator.' WHERE reference=$1 AND transaction_type='withdrawal_reservation'",[item.reference]);
    }
    await client.query("INSERT INTO admin_audit_logs(admin_email,action,target_user_id,target_snapshot) VALUES($1,$2,$3,$4::jsonb)",
      [String(req.session.user.email||""),"withdrawal_"+status,item.tutor_id,JSON.stringify({withdrawal_id:id,amount:item.amount,currency:item.currency,reference:item.reference})]);
    await client.query("COMMIT");
    res.set("Cache-Control","no-store");
    return res.json({message:action==="approve"?"Withdrawal marked Complete. The wallet entry now shows Processing.":"Withdrawal declined; any reserved funds have been returned.",status});
  }catch(error){try{await client.query("ROLLBACK")}catch(_){}console.error("Review withdrawal:",error.message);return res.status(500).json({error:"Unable to review this withdrawal."});}
  finally{client.release();}
});

// Owner-only backend activity feed. Only event metadata is retained; request bodies are never logged.
router.get("/activity", async (req,res)=>{
  try {
    const group=String(req.query.group||"").trim().slice(0,60);
    const search=String(req.query.search||"").trim().slice(0,120);
    const limit=Math.min(250,Math.max(20,Number(req.query.limit)||100));
    const ownerEmail="jameskihumba@gmail.com";
    const values=[ownerEmail];let where=" AND LOWER(COALESCE(actor_email,''))<>$1";
    if(group){values.push(group);where+=" AND event_group=$"+values.length;}
    if(search){values.push("%"+search+"%");where+=" AND (actor_name ILIKE $"+values.length+" OR COALESCE(actor_email,'') ILIKE $"+values.length+" OR route ILIKE $"+values.length+")";}
    const eventValues=[...values,limit];
    const [events,counts]=await Promise.all([
      pool.query("SELECT id,actor_user_id,actor_name,actor_email,actor_role,method,route,status_code,event_group,location,is_read,created_at FROM admin_activity_events WHERE TRUE"+where+" ORDER BY created_at DESC LIMIT $"+eventValues.length,eventValues),
      pool.query("SELECT COUNT(*)::int AS total FROM admin_activity_events WHERE LOWER(COALESCE(actor_email,''))<>$1",[ownerEmail])
    ]);
    res.set("Cache-Control","no-store");res.json({events:events.rows,counts:counts.rows[0]});
  }catch(error){console.error("Admin activity feed:",error.message);res.status(500).json({error:"Unable to load website activity."});}
});
router.patch("/activity/:id/read",async(req,res)=>{
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:"Invalid activity event."});
  try{const result=await pool.query("UPDATE admin_activity_events SET is_read=TRUE WHERE id=$1 RETURNING id",[id]);if(!result.rowCount)return res.status(404).json({error:"Activity event not found."});return res.json({success:true});}
  catch(error){console.error("Mark activity read:",error.message);return res.status(500).json({error:"Unable to update activity."});}
});
router.post("/activity/mark-read",async(req,res)=>{
  try{await pool.query("UPDATE admin_activity_events SET is_read=TRUE WHERE is_read=FALSE");return res.json({success:true});}
  catch(error){console.error("Mark all activity read:",error.message);return res.status(500).json({error:"Unable to update activity."});}
});

module.exports = router;
module.exports.requireAdmin = requireAdmin;
module.exports.requireOwner = requireOwner;
