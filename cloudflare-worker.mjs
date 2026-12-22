import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Bind Cloudflare runtime resources before loading the existing Express app.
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

const { app, initializeServer } = require("./server.js");
await initializeServer();

const server = app.listen(3000);
export default httpServerHandler(server);
