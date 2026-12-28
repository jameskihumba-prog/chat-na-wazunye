"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.join(process.cwd(), "node_modules");
let patched = 0;

function visit(directory) {
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === ".bin" || entry.name === ".cache") continue;

    const child = path.join(directory, entry.name);
    if (entry.name === "iconv-lite") {
      const packagePath = path.join(child, "package.json");
      try {
        const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"));
        if (pkg.browser && typeof pkg.browser === "object") {
          delete pkg.browser["./lib/extend-node"];
          delete pkg.browser["./lib/streams"];
          if (Object.keys(pkg.browser).length === 0) delete pkg.browser;
          fs.writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + "\n");
          patched++;
        }
      } catch (error) {
        console.warn("Could not patch iconv-lite at", packagePath, error.message);
      }
    } else {
      visit(child);
    }
  }
}

if (fs.existsSync(root)) visit(root);
console.log("Cloudflare compatibility: patched", patched, "iconv-lite package(s).");
