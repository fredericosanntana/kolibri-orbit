// A simulated Pix on-ramp in the shape of a Stellar anchor (SEP-24 subset).
//
// A real anchor would authenticate the wallet (SEP-10), run KYC, show its
// own page and receive a real Pix. Here the "paid" button stands in for the
// Pix, and the anchor's distribution account sends the test dollar to the
// destination (the inbox contract) with a Soroban token transfer. Swapping in
// a real anchor means pointing ANCHOR_URL at it; the inbox stays the same.
//
//   node services/anchor.mjs [port]
import express from "express";
import { randomUUID } from "node:crypto";
import QRCode from "qrcode";
import { Keypair, submit, invoke, addr, i128, load, DEPLOY_FILE, SECRETS_FILE, explorer } from "../lib/net.mjs";
import { brCode } from "../lib/pix.mjs";

const port = Number(process.argv[2] || 4030);
const RATE = Number(process.env.BRL_PER_USD || 5.5); // fixed demo rate, no fee
const dep = load(DEPLOY_FILE);
const sec = load(SECRETS_FILE);
const anchorKp = Keypair.fromSecret(sec.anchor);
const txs = new Map();

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

app.get("/sep24/info", (_req, res) => res.json({
  deposit: { USDC: { enabled: true, min_amount: 10, fee_fixed: 0, fee_percent: 0 } },
  withdraw: { USDC: { enabled: false } },
  note: "Simulated anchor for testnet demos. Rate fixed at " + RATE + " BRL per USD.",
}));

app.post("/sep24/transactions/deposit/interactive", (req, res) => {
  const { asset_code, account, amount } = req.body ?? {};
  const brl = Number(amount);
  if (asset_code !== "USDC" || !account || !(brl >= 10)) return res.status(400).json({ error: "asset_code USDC, account and amount >= 10 BRL required" });
  const id = randomUUID();
  const txid = id.replace(/-/g, "").slice(0, 25);
  const t = {
    id, kind: "deposit", status: "pending_user_transfer_start",
    amount_in: brl.toFixed(2), amount_in_asset: "iso4217:BRL",
    amount_out: (Math.floor((brl / RATE) * 100) / 100).toFixed(2), amount_out_asset: `stellar:USDC`,
    to: account, started_at: new Date().toISOString(),
    pix: { br_code: brCode({ key: "anchor-demo@carefund.test", amountBrl: brl, txid }), txid },
    more_info_url: `http://localhost:${port}/pay/${id}`,
  };
  txs.set(id, t);
  res.json({ type: "interactive_customer_info_needed", id, url: t.more_info_url });
});

app.get("/sep24/transaction", (req, res) => {
  const t = txs.get(String(req.query.id));
  if (!t) return res.status(404).json({ error: "not found" });
  res.json({ transaction: t });
});

async function settle(t) {
  if (t.status !== "pending_user_transfer_start") return t;
  t.status = "pending_anchor";
  try {
    const amount = BigInt(Math.round(Number(t.amount_out) * 1e7));
    const r = await submit(anchorKp, invoke(dep.token, "transfer", [addr(anchorKp.publicKey()), addr(t.to), i128(amount)]));
    t.status = "completed";
    t.stellar_transaction_id = r.hash;
    t.completed_at = new Date().toISOString();
  } catch (e) {
    t.status = "error";
    t.message = String(e?.message ?? e).slice(0, 200);
  }
  return t;
}

// Stand-in for "the Pix arrived at the anchor's bank".
app.post("/pay/:id/simulate", async (req, res) => {
  const t = txs.get(req.params.id);
  if (!t) return res.status(404).json({ error: "not found" });
  await settle(t);
  if (req.is("application/json")) return res.json({ transaction: t });
  res.redirect(`/pay/${t.id}`);
});

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

app.get("/pay/:id", async (req, res) => {
  const t = txs.get(req.params.id);
  if (!t) return res.status(404).send("not found");
  const qr = await QRCode.toDataURL(t.pix.br_code, { margin: 1, width: 260 });
  const done = t.status === "completed";
  res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pix · simulated anchor</title><style>body{font:15px system-ui,sans-serif;max-width:420px;margin:40px auto;padding:0 16px;color:#14231d}
code{display:block;word-break:break-all;background:#f3f5f3;padding:8px;border-radius:8px;font-size:12px}button{font:inherit;padding:10px 16px;border-radius:10px;border:0;background:#1f7a5a;color:#fff;cursor:pointer}
.muted{color:#5d6f67;font-size:13px}</style></head><body>
<h2>Pay R$ ${esc(t.amount_in)} with Pix</h2>
<p class="muted">Simulated anchor (testnet). You receive US$ ${esc(t.amount_out)} at the fund's inbox.</p>
${done ? `<p>✔ Paid. Dollars delivered: <a href="${esc(explorer(t.stellar_transaction_id))}">transaction</a></p>`
    : `<img alt="Pix QR code" src="${qr}" width="260" height="260"><p>Pix copia e cola:</p><code>${esc(t.pix.br_code)}</code>
<form method="post" action="/pay/${esc(t.id)}/simulate"><p><button>Simulate: Pix paid</button></p></form>`}
<p class="muted">Status: ${esc(t.status)}</p></body></html>`);
});

app.listen(port, () => console.log(`anchor listening on :${port}`));
