import { handleAsNodeRequest } from "cloudflare:node";
import express from "express";
import bcrypt from "bcryptjs";
import session from "express-session";
import dbModule from "./db.js";
const { pool } = dbModule;
import "./register-account.js";
import "./account-approval.js";
import "./admin.js";
import "./support.js";
import "./mentorship.js";
void session;
void bcrypt;

const app = express();
class TestStore extends session.Store {
  constructor({ pool }) { super(); this.pool = pool; }
}
app.use(session({
  secret: "temporary-smoke-secret",
  store: new TestStore({ pool }),
  resave: false,
  saveUninitialized: false
}));
app.get("/", (_request, response) => response.status(200).send("Teach & Earn Worker smoke test OK"));
let server;

export default {
  async fetch(request) {
    if (!server) server = app.listen(3000);
    return handleAsNodeRequest(3000, request);
  }
};
