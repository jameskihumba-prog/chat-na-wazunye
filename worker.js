import { httpServerHandler } from "cloudflare:node";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Express routes in server.js use __dirname when resolving protected page paths.
// Workers do not define CommonJS __dirname, so provide the equivalent bundle path.
const __filename = fileURLToPath(import.meta.url);
globalThis.__dirname = path.dirname(__filename);

let handlerPromise;

async function getHandler(env) {
  if (!handlerPromise) {
    handlerPromise = (async () => {
      // Initialize the Express app only after a request enters the Worker.
      // Cloudflare prohibits network I/O, timers, and random generation at global scope.
      if (!env.HYPERDRIVE?.connectionString) {
        throw new Error("Missing HYPERDRIVE binding. Add the teach-and-earn-neon Hyperdrive binding.");
      }

      process.env.DATABASE_URL = env.HYPERDRIVE.connectionString;
      process.env.CLOUDFLARE_WORKER = "1";
      process.env.PORT = "3000";

      // Log configuration presence only; never log secret values.
      console.log("Teach & Earn Worker config check:", {
        hasHyperdrive: Boolean(env.HYPERDRIVE?.connectionString),
        hasSessionSecretBinding: Boolean(env.SESSION_SECRET),
        sessionSecretBindingType: typeof env.SESSION_SECRET
      });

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

      console.log("Teach & Earn Worker environment check:", {
        hasProcessSessionSecret: Boolean(process.env.SESSION_SECRET),
        hasProcessDatabaseUrl: Boolean(process.env.DATABASE_URL)
      });

      if (!process.env.SESSION_SECRET) {
        throw new Error("SESSION_SECRET is not available in the Worker environment (binding presence logged above).");
      }

      const { app } = await import("./server.js");
      const server = createServer(app);
      return httpServerHandler(server);
    })().catch(error => {
      handlerPromise = undefined;
      throw error;
    });
  }
  return handlerPromise;
}

export default {
  async fetch(request, env, ctx) {
    try {
      const handler = await getHandler(env);
      return handler.fetch(request, env, ctx);
    } catch (error) {
      console.error("Teach & Earn Worker startup failed:", error && error.stack ? error.stack : error);
      const url = new URL(request.url);
      if (url.pathname.startsWith("/api/")) {
        return new Response(JSON.stringify({
          error: "The Teach & Earn service could not start. Please try again shortly.",
          code: "WORKER_STARTUP_FAILED"
        }), {
          status: 503,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
        });
      }
      return new Response("Teach & Earn is temporarily unavailable. Please try again shortly.", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
  }
};
