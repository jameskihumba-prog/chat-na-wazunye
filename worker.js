import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";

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

// Importing the Express app is safe at module scope. Database I/O and the
// Node HTTP server are initialized lazily inside the first request handler.
const serverModule = await import("./server.js");
const { app, initializeApp } = serverModule.default;
let server;
const handleRequest = httpServerHandler({ port: 3000 });

export default {
  async fetch(request, env, ctx) {
    await initializeApp();
    if (!server) server = app.listen(3000);
    return handleRequest(request, env, ctx);
  }
};
