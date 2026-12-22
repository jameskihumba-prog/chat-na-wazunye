import { createServer } from "node:http";
import { httpServerHandler } from "cloudflare:node";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let runtimePromise;

const ENVIRONMENT_KEYS = [
  "SESSION_SECRET",
  "ADMIN_EMAILS",
  "ADMIN_RECOVERY_FROM",
  "DARAJA_ENV",
  "DARAJA_CONSUMER_KEY",
  "DARAJA_CONSUMER_SECRET",
  "DARAJA_SHORTCODE",
  "DARAJA_PASSKEY",
  "DARAJA_PARTY_B",
  "DARAJA_TRANSACTION_TYPE",
  "CALLBACK_URL",
  "ACCOUNT_REFERENCE",
  "PAYPAL_CLIENT_ID",
  "PAYPAL_CLIENT_SECRET",
  "PAYPAL_MODE",
  "RESEND_API_KEY",
  "OPENAI_API_KEY"
];

async function startRuntime(env) {
  if (!env.HYPERDRIVE || !env.HYPERDRIVE.connectionString) {
    throw new Error("Cloudflare Hyperdrive is not configured. Connect it to the Neon database before starting Teach & Earn.");
  }
  if (!env.SESSION_SECRET) {
    throw new Error("The SESSION_SECRET Worker secret is missing.");
  }

  // Hyperdrive supplies the pooled PostgreSQL connection string at runtime.
  process.env.DATABASE_URL = env.HYPERDRIVE.connectionString;
  for (const key of ENVIRONMENT_KEYS) {
    if (env[key] !== undefined && env[key] !== null) process.env[key] = String(env[key]);
  }
  process.env.PORT = "8080";

  const { app, initializeApp, retryPendingMpesaCallbacks } = require("./server.js");
  app.locals.cloudflareAssets = env.ASSETS;
  await initializeApp();

  const server = createServer(app);
  server.listen(8080);
  return {
    handle: httpServerHandler({ port: 8080 }),
    retryPendingMpesaCallbacks
  };
}

async function getRuntime(env) {
  if (!runtimePromise) {
    runtimePromise = startRuntime(env).catch(error => {
      runtimePromise = undefined;
      throw error;
    });
  }
  return runtimePromise;
}

export default {
  async fetch(request, env, ctx) {
    const runtime = await getRuntime(env);
    return runtime.handle(request, env, ctx);
  },

  async scheduled(controller, env, ctx) {
    const runtime = await getRuntime(env);
    ctx.waitUntil(runtime.retryPendingMpesaCallbacks());
  }
};
