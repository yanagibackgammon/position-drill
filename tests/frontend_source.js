const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "src/assets.json"), "utf8"));
function frontendSource() {
  return manifest.javascript.map(file => fs.readFileSync(path.join(root, file), "utf8")).join("");
}
module.exports = { frontendSource };
if (require.main === module) process.stdout.write(frontendSource());
