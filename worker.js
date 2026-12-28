import { handleAsNodeRequest } from "cloudflare:node";
import "./worker-env.js";

let app;
let server;

export default {
  async fetch(request, env) {
    // Bind the Neon connection only while handling a request. Loading the
    // Express application here avoids database/session initialization at
    // Worker global scope, which Cloudflare rejects for asynchronous I/O.
    const { initializeWorkerRequestBindings } = await import("./worker-env.js");
    initializeWorkerRequestBindings(env);

    if (!app) {
      const serverModule = await import("./server.js");
      app = serverModule.default?.app || serverModule.app;
      if (!app) throw new Error("Teach & Earn Express application failed to load.");
    }

    if (!server) server = app.listen(3000);
    return handleAsNodeRequest(3000, request);
  }
};
