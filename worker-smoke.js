import { handleAsNodeRequest } from "cloudflare:node";
import express from "express";
import session from "express-session";
import dbModule from "./db.js";
import "./worker-env.js";

const { pool } = dbModule;
const SESSION_LIFETIME = 7 * 24 * 60 * 60 * 1000;

class PostgresSessionStore extends session.Store {
  constructor({ pool, ttl = 7 * 24 * 60 * 60 }) {
    super();
    this.pool = pool;
    this.ttl = ttl;
  }
  get(sid, callback) {
    this.pool.query("SELECT sess, expire FROM user_sessions WHERE sid = $1 LIMIT 1", [sid])
      .then(({ rows }) => {
        if (!rows.length) return callback(null, null);
        const row = rows[0];
        if (new Date(row.expire).getTime() <= Date.now()) {
          return this.destroy(sid, error => callback(error || null, null));
        }
        callback(null, row.sess);
      }).catch(callback);
  }
  set(sid, sess, callback) {
    const cookieExpiry = sess?.cookie?.expires;
    const expire = cookieExpiry ? new Date(cookieExpiry) : new Date(Date.now() + this.ttl * 1000);
    this.pool.query(
      "INSERT INTO user_sessions (sid, sess, expire) VALUES ($1, $2::json, $3) " +
      "ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expire = EXCLUDED.expire",
      [sid, JSON.stringify(sess), expire]
    ).then(() => callback?.(null)).catch(error => callback?.(error));
  }
  destroy(sid, callback) {
    this.pool.query("DELETE FROM user_sessions WHERE sid = $1", [sid])
      .then(() => callback?.(null)).catch(error => callback?.(error));
  }
  touch(sid, sess, callback) {
    const cookieExpiry = sess?.cookie?.expires;
    const expire = cookieExpiry ? new Date(cookieExpiry) : new Date(Date.now() + this.ttl * 1000);
    this.pool.query("UPDATE user_sessions SET expire = $2 WHERE sid = $1", [sid, expire])
      .then(() => callback?.(null)).catch(error => callback?.(error));
  }
}

const app = express();
app.use(express.json({ limit: "4mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(session({
  name: "teachEarn.sid",
  store: new PostgresSessionStore({ pool, ttl: 7 * 24 * 60 * 60 }),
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
app.get("/", (_request, response) => response.status(200).send("Teach & Earn session store smoke test OK"));

let server;
export default {
  async fetch(request) {
    if (!server) server = app.listen(3000);
    return handleAsNodeRequest(3000, request);
  }
};
