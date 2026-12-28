import { httpServerHandler } from "cloudflare:node";

// Import order matters: worker-env.js sets DATABASE_URL before server.js
// creates the PostgreSQL pool at module load.
import "./worker-env.js";
import "./server.js";

export default httpServerHandler({ port: 3000 });
