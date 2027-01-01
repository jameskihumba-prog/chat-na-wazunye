const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..", "node_modules");
let patched = 0;

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (entry.name === "iconv-lite") {
        const manifest = path.join(full, "package.json");
        if (fs.existsSync(manifest)) {
          const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
          if (pkg.name === "iconv-lite" && pkg.browser) {
            delete pkg.browser;
            fs.writeFileSync(manifest, JSON.stringify(pkg, null, 2) + "\n");
            patched++;
          }
        }
      }
      walk(full);
    }
  }
}

walk(root);
console.log(`Patched ${patched} iconv-lite package(s) for Cloudflare Workers bundling.`);
