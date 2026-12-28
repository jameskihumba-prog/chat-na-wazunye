// Temporary diagnostic helper used only by the isolated Neon deployment branch.
const fs = require("node:fs");
const path = require("node:path");

const dir = path.resolve(".wrangler-debug");
if (!fs.existsSync(dir)) {
  console.error("Wrangler debug output directory was not created.");
  process.exit(1);
}

for (const name of fs.readdirSync(dir)) {
  if (!name.endsWith(".js")) continue;
  const file = path.join(dir, name);
  const lines = fs.readFileSync(file, "utf8").split("\n");
  console.log(`--- ${name}: ${lines.length} lines ---`);
  if (lines.length >= 39739) {
    const start = Math.max(0, 39739 - 25);
    const end = Math.min(lines.length, 39739 + 15);
    for (let i = start; i < end; i++) {
      console.log(`${i + 1}: ${lines[i]}`);
    }
  } else {
    console.log(lines.slice(0, 12).map((line, i) => `${i + 1}: ${line}`).join("\n"));
  }
}
