// Keeps the public demo alive: once a day, a clearly labelled automatic run makes a few
// real testnet transactions through the panel API (RPC events are kept only ~7 days).
// Usage: node scripts/daily-demo.mjs [http://127.0.0.1:4000]
const base = process.argv[2] || "http://127.0.0.1:4000";
const post = async (path, body = {}) => {
  const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json().catch(() => ({}));
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (step, r) => console.log(new Date().toISOString(), step, r.ok === false ? `refused: ${r.text || r.error}` : (r.text || r.status || "ok"));

const job = await post("/api/kolibri/give", { handle: "auto (daily demo)", brl: 55 });
for (let i = 0; i < 40 && job.id; i++) {
  const j = await (await fetch(`${base}/api/pix/${job.id}`)).json();
  if (j.status === "done" || String(j.status).startsWith("failed")) { log("pix gift", j); break; }
  await wait(3000);
}
log("close round", await post("/api/close-round"));
log("fund care wallet", await post("/api/amparo/fund", { amount: 20 }));
log("prescription", await post("/api/amparo/prescription"));
log("agent buys", await post("/api/amparo/buy", { sku: "losartan-50mg-30" }));
