import { httpServerHandler } from "cloudflare:node";
import * as serverModule from "./server.js";
let handlerPromise;

async function getHttpHandler(env) {
  if (!handlerPromise) {
    handlerPromise = (async () => {
      // Worker bindings are read only inside a request handler.
      process.env.CLOUDFLARE_WORKERS = "1";
      process.env.DATABASE_URL = env.HYPERDRIVE.connectionString;
      process.env.SESSION_SECRET = env.SESSION_SECRET || "";
      process.env.ADMIN_EMAILS = env.ADMIN_EMAILS || "jameskihumba@gmail.com";
      for (const key of [
        "ADMIN_RECOVERY_FROM",
        "CALLBACK_URL",
        "DARAJA_CONSUMER_KEY",
        "DARAJA_CONSUMER_SECRET",
        "DARAJA_ENV",
        "DARAJA_PARTY_B",
        "DARAJA_PASSKEY",
        "DARAJA_SHORTCODE",
        "DARAJA_TRANSACTION_TYPE",
        "PAYPAL_CLIENT_ID",
        "PAYPAL_CLIENT_SECRET",
        "PAYPAL_MODE",
        "RESEND_API_KEY"
      ]) {
        if (typeof env[key] === "string") process.env[key] = env[key];
      }
      globalThis.__TE_ASSETS = env.ASSETS;

      const app = serverModule.app || serverModule.default?.app;
      const initializeServer = serverModule.initializeServer || serverModule.default?.initializeServer;
      if (!app || typeof initializeServer !== "function") throw new Error("Express backend exports were not loaded.");
      await initializeServer();
      const server = app.listen(3000);
      return httpServerHandler({ port: 3000 });
    })().catch((error) => {
      handlerPromise = undefined;
      throw error;
    });
  }
  return handlerPromise;
}

export default {
  async fetch(request, env, ctx) {
    try {
      const handler = await getHttpHandler(env);
      return handler.fetch(request, env, ctx);
    } catch (error) {
      console.error("Teach & Earn startup failed:", error.message);
      return new Response("Teach & Earn is temporarily starting. Please try again shortly.", {
        status: 503,
        headers: { "cache-control": "no-store" }
      });
    }
  }
};
