import { env } from "cloudflare:workers";

export default {
  async fetch() {
    return Response.json({
      sessionSecretConfigured: Boolean(env.SESSION_SECRET),
      adminEmailsConfigured: Boolean(env.ADMIN_EMAILS),
      hyperdriveConfigured: Boolean(env.HYPERDRIVE?.connectionString),
      assetsConfigured: Boolean(env.ASSETS)
    });
  }
};
