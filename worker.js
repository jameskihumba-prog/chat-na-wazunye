import { handleAsNodeRequest } from "cloudflare:node";

// Set environment and bindings before the Express application is imported.
import "./worker-env.js";
import serverModule from "./server.js";

const { app } = serverModule;
let server;

export default {
  async fetch(request) {
    // Workers do not allow opening the Node HTTP server during global startup.
    // Start it lazily inside the first request, then route requests to it.
    if (!server) {
      server = app.listen(3000);
    }
    return handleAsNodeRequest(3000, request);
  }
};
