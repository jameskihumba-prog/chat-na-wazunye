import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";

// Cloudflare bindings must be copied into process.env before the Express
// application is imported. Use a dynamic import because static ESM imports
// are evaluated before this module's body and would initialize db.js too early.
if (!env.HYPERDRIVE?.connectionString) {
  throw new Error("Missing HYPERDRIVE binding. Add the Neon Hyperdrive binding.");
}
process.env.DATABASE_URL = env.HYPERDRIVE.connectionString;
process.env.CLOUDFLARE_WORKER = "1";
process.env.PORT = "3000";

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
  "OPENAI_API_KEY",
  "SPECIAL_OWNER_EMAIL"
]) {
  if (env[key] !== undefined) process.env[key] = env[key];
}

// Import the Express app only after the database URL and secrets are available.
await import("./server.js");
export default httpServerHandler({ port: 3000 });
