import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";
import process from "node:process";

// Load Cloudflare bindings into the environment expected by the existing Express app.
// Secrets are configured in the Cloudflare Worker settings, never committed to Git.
for (const [name, value] of Object.entries(env)) {
  if (typeof value === "string") process.env[name] = value;
}

if (!env.HYPERDRIVE || !env.HYPERDRIVE.connectionString) {
  throw new Error("The HYPERDRIVE binding is missing or has no connection string.");
}
if (!env.SESSION_SECRET) {
  throw new Error("Configure the SESSION_SECRET Worker secret before starting Teach & Earn.");
}
if (!env.ASSETS) {
  throw new Error("The ASSETS binding is missing. Configure the public directory as Worker static assets.");
}

process.env.DATABASE_URL = env.HYPERDRIVE.connectionString;
process.env.PORT = "3000";
process.env.CF_WORKERS = "1";
globalThis.__TEACH_EARN_ASSETS = env.ASSETS;

// Import only after injecting bindings because the existing database module creates
// its PostgreSQL pool during module initialization.
const applicationModule = await import("./server.js");
const application = applicationModule.default || applicationModule;
const startupPromise = application.startupPromise || applicationModule.startupPromise;
if (!startupPromise) {
  throw new Error("Teach & Earn did not expose its startup promise.");
}
await startupPromise;

// Express app.listen() creates the Node HTTP server on this virtual Worker port.
export default httpServerHandler({ port: 3000 });
