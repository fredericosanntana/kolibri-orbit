// One command for a fresh clone: deploy your own testnet copy if there are no keys yet,
// then start the panel (which starts the shops and the simulated Pix anchor).
import { existsSync } from "node:fs";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
if (!existsSync(here("../.secrets.testnet.json"))) {
  console.log("No testnet keys yet: deploying a fresh copy of every contract (about 2 minutes)…");
  const r = spawnSync(process.execPath, [here("./deploy.mjs")], { stdio: "inherit", env: process.env });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
const port = process.argv[2] || process.env.PORT || "4000";
const c = spawn(process.execPath, [here("../services/panel.mjs"), port], { stdio: "inherit", env: process.env });
c.on("exit", (code) => process.exit(code ?? 0));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => c.kill(s));
