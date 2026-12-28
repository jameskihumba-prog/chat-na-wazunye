import { env } from "cloudflare:workers";

// This module must be imported before server.js so db.js receives the
// Hyperdrive connection string before it creates the PostgreSQL pool.
if (!env.HYPERDRIVE?.connectionString) {
  throw new Error("Missing HYPERDRIVE binding for the Neon database.");
}

process.env.DATABASE_URL = env.HYPERDRIVE.connectionString;
process.env.CLOUDFLARE_WORKER = "1";
process.env.PORT = "3000";
globalThis.__TEACH_EARN_ASSETS = env.ASSETS;

for (const key of [
  "SESSION_SECRET",
  "ADMIN_EMAILS",
  "ADMIN_RECOVERY_FROM",
  "CALLBACK_URL",
  "DARAJA_CONSUMER_KEY",
  "DARAJA_CONSUMER_SECRET",
  "DARAJA_ENV",
  "DARAJA_PARTY_B",
  "DARAJA_PASSKEY",
  "DARAJA_SHORTCODE",
  "PAYPAL_CLIENT_ID",
  "PAYPAL_CLIENT_SECRET",
  "PAYPAL_MODE",
  "RESEND_API_KEY",
  "OPENAI_API_KEY"
]) {
  if (env[key] !== undefined) process.env[key] = env[key];
}
