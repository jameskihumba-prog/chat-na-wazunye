import process from "node:process";
import { createServer } from "node:http";
import { httpServerHandler } from "cloudflare:node";
import database from "./db.js";

const { runWithDatabase, pool } = database;
const NODE_PORT = 8787;

let applicationPromise;

function applyWorkerEnvironment(env) {
  for (const [key, value] of Object.entries(env || {})) {
    if (typeof value === "string") process.env[key] = value;
  }

  if (env && env.HYPERDRIVE && env.HYPERDRIVE.connectionString) {
    process.env.DATABASE_URL = env.HYPERDRIVE.connectionString;
  }
  process.env.NODE_ENV = "production";
}

async function loadApplication() {
  if (!applicationPromise) {
    applicationPromise = import("./server.js").then(module => {
      const application = module.default || module;
      const app = application.app;
      if (!app) throw new Error("Teach & Earn Express application did not load.");

      const nodeServer = createServer(app);
      nodeServer.listen(NODE_PORT);

      return {
        handler: httpServerHandler({ port: NODE_PORT }),
        retryPendingMpesaCallbacks: application.retryPendingMpesaCallbacks
      };
    }).catch(error => {
      applicationPromise = undefined;
      throw error;
    });
  }
  return applicationPromise;
}

function assetResponse(request, expressResponse, env) {
  const assetPath = expressResponse.headers.get("x-teach-earn-asset-path");
  if (!assetPath) return Promise.resolve(expressResponse);

  if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") {
    return Promise.resolve(new Response("Static asset service is not configured.", { status: 503 }));
  }

  const assetUrl = new URL(request.url);
  assetUrl.pathname = assetPath;
  const assetRequest = new Request(assetUrl.toString(), {
    method: request.method,
    headers: request.headers
  });

  return env.ASSETS.fetch(assetRequest).then(asset => {
    const headers = new Headers(asset.headers);
    expressResponse.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (
        lower === "x-teach-earn-asset-path" ||
        lower === "content-length" ||
        lower === "content-type" ||
        lower === "content-encoding" ||
        lower === "etag" ||
        lower === "last-modified" ||
        lower === "accept-ranges"
      ) return;
      headers.set(key, value);
    });

    if (typeof expressResponse.headers.getSetCookie === "function") {
      for (const cookie of expressResponse.headers.getSetCookie()) {
        headers.append("set-cookie", cookie);
      }
    }

    headers.set("x-teach-and-earn-edge", "cloudflare");
    return new Response(asset.body, {
      status: asset.status,
      statusText: asset.statusText,
      headers
    });
  });
}

export default {
  async fetch(request, env) {
    try {
      applyWorkerEnvironment(env);

      if (new URL(request.url).pathname === "/_edge-health") {
        return await runWithDatabase(env.HYPERDRIVE.connectionString, async () => {
          const result = await pool.query("SELECT 1 AS database_ok");
          return Response.json({
            app: "Teach & Earn",
            edge: "Cloudflare Workers",
            backend: "Cloudflare native runtime",
            database: result.rows[0] && result.rows[0].database_ok === 1 ? "connected" : "unexpected_result"
          }, {
            headers: { "cache-control": "no-store", "x-teach-and-earn-edge": "cloudflare" }
          });
        });
      }

      const application = await loadApplication();
      const expressResponse = await runWithDatabase(
        env.HYPERDRIVE.connectionString,
        () => application.handler(request)
      );

      return await assetResponse(request, expressResponse, env);
    } catch (error) {
      console.error("Teach & Earn Worker request failed:", error && error.stack || error);
      return Response.json({
        error: "Teach & Earn is temporarily unavailable. Please try again."
      }, {
        status: 503,
        headers: { "cache-control": "no-store", "x-teach-and-earn-edge": "cloudflare" }
      });
    }
  },

  async scheduled(_event, env) {
    try {
      applyWorkerEnvironment(env);
      const application = await loadApplication();
      if (typeof application.retryPendingMpesaCallbacks !== "function") return;
      await runWithDatabase(
        env.HYPERDRIVE.connectionString,
        () => application.retryPendingMpesaCallbacks()
      );
    } catch (error) {
      console.error("Teach & Earn scheduled payment recovery failed:", error && error.stack || error);
    }
  }
};
