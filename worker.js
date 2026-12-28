import { env } from "cloudflare:workers";
import { handleAsNodeRequest } from "cloudflare:node";

// Pass Cloudflare bindings and secrets into the existing Express application
// before loading it, because db.js creates its PostgreSQL pool at module load.
if (!env.HYPERDRIVE?.connectionString) {
  throw new Error("Missing HYPERDRIVE binding. Add the teach-and-earn-neon Hyperdrive binding.");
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
  "OPENAI_API_KEY"
]) {
  if (env[key] !== undefined) process.env[key] = env[key];
}

// Defer loading the Express app until a request is being handled. This keeps
// module initialization free of database I/O and other operations that Workers
// do not permit in global scope.
let serverReady;
async function ensureServer() {
  if (!serverReady) {
    serverReady = import("./server.js").catch((error) => {
      serverReady = undefined;
      throw error;
    });
  }
  await serverReady;
}

export default {
  async fetch(request) {
    await ensureServer();
    return handleAsNodeRequest(3000, request);
  }
};
