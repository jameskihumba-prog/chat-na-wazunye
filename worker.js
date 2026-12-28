import { env } from "cloudflare:workers";
import { handleAsNodeRequest } from "cloudflare:node";

// Cloudflare bindings are accessed only inside the request handler. Reading a
// Hyperdrive connection string during module evaluation is disallowed globally.
let serverReady;
async function ensureServer() {
  if (!serverReady) {
    serverReady = (async () => {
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
        "OPENAI_API_KEY"
      ]) {
        if (env[key] !== undefined) process.env[key] = env[key];
      }

      await import("./server.js");
    })().catch((error) => {
      serverReady = undefined;
      throw error;
    });
  }
  await serverReady;
}
// Defer loading the Express app until a request is being handled. This keeps
// module initialization free of database I/O and other operations that Workers
// do not permit in global scope.
export default {
  async fetch(request) {
    await ensureServer();
    return handleAsNodeRequest(3000, request);
  },
  async scheduled(_controller, _env, ctx) {
    ctx.waitUntil((async () => {
      try {
        await ensureServer();
        const probeRequest = new Request("http://localhost:3000/api/tutors");
        const response = await handleAsNodeRequest(3000, probeRequest);
        let tutorCount = null;
        try {
          const data = await response.json();
          tutorCount = Array.isArray(data?.tutors) ? data.tutors.length : null;
        } catch (_) {}
        console.log("TEACH_EARN_NEON_RUNTIME_CHECK", JSON.stringify({
          status: response.status,
          ok: response.ok,
          tutorCount
        }));
      } catch (error) {
        console.log("TEACH_EARN_NEON_RUNTIME_CHECK_ERROR", String(error));
      }
    })());
  }
};
