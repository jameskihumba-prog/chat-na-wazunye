import { httpServerHandler } from "cloudflare:node";
import process from "node:process";

const EXPRESS_PORT = 3000;
const expressHandler = httpServerHandler({ port: EXPRESS_PORT });
let startupPromise;

async function startApplication(env) {
  if (!env.HYPERDRIVE || !env.HYPERDRIVE.connectionString) {
    throw new Error("The HYPERDRIVE binding is missing or has no connection string.");
  }
  if (!env.ASSETS) {
    throw new Error("The ASSETS binding is missing. Configure the public directory as Worker static assets.");
  }

  // Inject Cloudflare variables and secrets before loading the CommonJS app.
  for (const [name, value] of Object.entries(env)) {
    if (typeof value === "string") process.env[name] = value;
  }
  if (!env.SESSION_SECRET) {
    throw new Error("Configure the SESSION_SECRET Worker secret before starting Teach & Earn.");
  }

  process.env.DATABASE_URL = env.HYPERDRIVE.connectionString;
  process.env.PORT = String(EXPRESS_PORT);
  process.env.CF_WORKERS = "1";
  globalThis.__TEACH_EARN_ASSETS = env.ASSETS;

  // Import only inside fetch handling: server startup performs database I/O.
  const serverModule = await import("./server.js");
  const application = serverModule.default || serverModule;
  if (typeof application.initializeServer !== "function") {
    throw new Error("Teach & Earn did not expose its initialization function.");
  }
  await application.initializeServer();
}

export default {
  async fetch(request, env, ctx) {
    try {
      if (!startupPromise) {
        startupPromise = startApplication(env).catch((error) => {
          startupPromise = undefined;
          throw error;
        });
      }
      await startupPromise;
      return await expressHandler(request, env, ctx);
    } catch (error) {
      console.error("Teach & Earn Worker startup/request failed:", error);
      return new Response("Teach & Earn is temporarily unavailable. Please try again.", {
        status: 503,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store"
        }
      });
    }
  }
};
