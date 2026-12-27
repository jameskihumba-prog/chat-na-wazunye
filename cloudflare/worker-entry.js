import { httpServerHandler } from "cloudflare:node";

const EXPRESS_PORT = 3000;
const expressHandler = httpServerHandler({ port: EXPRESS_PORT });

const APP_ENV_KEYS = [
  "ADMIN_EMAILS",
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
  "SESSION_SECRET",
  "SPECIAL_OWNER_EMAIL"
];

let startupPromise;

async function startApplication(env) {
  if (!env.HYPERDRIVE || !env.HYPERDRIVE.connectionString) {
    throw new Error("The HYPERDRIVE binding is missing its Neon connection string.");
  }

  for (const key of APP_ENV_KEYS) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) {
      process.env[key] = value;
    }
  }

  process.env.DATABASE_URL = env.HYPERDRIVE.connectionString;
  process.env.PORT = String(EXPRESS_PORT);
  process.env.CLOUDFLARE_WORKER = "true";
  globalThis.__TEACH_AND_EARN_ASSETS = env.ASSETS;

  // Import only after setting environment variables because server.js creates
  // the PostgreSQL pool and initializes the application during module startup.
  const serverModule = await import("../server.js");
  const commonJsExports = serverModule.default || serverModule;
  if (!commonJsExports.startupPromise) {
    throw new Error("Teach & Earn did not expose its startup promise.");
  }
  await commonJsExports.startupPromise;
}

export default {
  async fetch(request, env, ctx) {
    try {
      if (!startupPromise) {
        startupPromise = startApplication(env);
      }
      await startupPromise;
      return await expressHandler(request, env, ctx);
    } catch (error) {
      console.error("Teach & Earn Worker startup/request failed:", error);
      startupPromise = undefined;
      return new Response("Teach & Earn is temporarily unavailable. Please try again.", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
      });
    }
  }
};
