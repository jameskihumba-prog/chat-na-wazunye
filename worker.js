import { handleAsNodeRequest } from "cloudflare:node";

// Load secrets before server.js constructs the Express session middleware.
import "./worker-env.js";
import serverModule from "./server.js";
import { initializeWorkerRequestBindings } from "./worker-env.js";

const { app } = serverModule;
let server;

export default {
  async fetch(request, env) {
    // Hyperdrive connection strings are accessed only inside this request.
    initializeWorkerRequestBindings(env);
    if (!server) {
      server = app.listen(3000);
    }
    return handleAsNodeRequest(3000, request);
  }
};
