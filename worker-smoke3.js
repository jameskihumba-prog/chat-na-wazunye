import { handleAsNodeRequest } from "cloudflare:node";
import express from "express";
import session from "express-session";

const app = express();
class TestStore extends session.Store {
  get(_sid, callback) { callback(null, null); }
  set(_sid, _sess, callback) { callback?.(null); }
  destroy(_sid, callback) { callback?.(null); }
  touch(_sid, _sess, callback) { callback?.(null); }
}
app.use(session({
  name: "teachEarn.sid",
  store: new TestStore(),
  secret: "temporary-smoke-secret",
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));
app.get("/", (_request, response) => response.status(200).send("Session store methods OK"));
let server;
export default {
  async fetch(request) {
    if (!server) server = app.listen(3000);
    return handleAsNodeRequest(3000, request);
  }
};
