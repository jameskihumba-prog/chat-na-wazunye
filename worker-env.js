import { env } from "cloudflare:workers";

// Copy ordinary environment secrets before server.js initializes Express.
// Hyperdrive connectionString is deliberately accessed only inside a request.
process.env.CLOUDFLARE_WORKER = "1";
process.env.PORT = "3000";

for (const key of [
  "SESSION_SECRET",
  "ADMIN_EMAILS",
  "SPECIAL_OWNER_EMAIL",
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

export function initializeWorkerRequestBindings(runtimeEnv) {
  const connectionString = runtimeEnv.HYPERDRIVE?.connectionString;
  if (!connectionString) {
    throw new Error("Missing HYPERDRIVE binding for the Neon database.");
  }
  process.env.DATABASE_URL = connectionString;
  globalThis.__TEACH_EARN_HYPERDRIVE = runtimeEnv.HYPERDRIVE;
  globalThis.__TEACH_EARN_ASSETS = runtimeEnv.ASSETS;
}
