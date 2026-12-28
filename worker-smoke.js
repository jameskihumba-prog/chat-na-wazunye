import "./worker-env.js";
import "./server.js";

export default {
  async fetch() {
    return new Response("Teach & Earn server module imported successfully.", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }
};
