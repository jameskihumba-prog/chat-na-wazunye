import "./worker-env.js";
export default {
  async fetch() {
    return new Response("Cloudflare environment initialization OK");
  }
};
