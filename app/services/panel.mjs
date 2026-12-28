// Panel: Zelo (money in) and Amparo (money out), read straight from the
// chain (contract views and events). It also lets you try a Pix gift through
// the simulated anchor and vote with the Zelos you earned.
//
//   node services/panel.mjs [port]     then open http://localhost:4000
// It starts the simulated anchor on :4030 if nothing answers there.
import express from "express";
import QRCode from "qrcode";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  Keypair, server, read, load, save, submit, invoke, DEPLOY_FILE, SECRETS_FILE, addr, u32, vecOf,
  scValToNative, contractLink, explorer,
} from "../lib/net.mjs";
import { startPixDeposit, anchorTransaction, waitCompleted, flushInbox } from "../lib/pix.mjs";

const port = Number(process.argv[2] || 4000);
const ANCHOR = process.env.ANCHOR_URL || "http://localhost:4030";
const dep = load(DEPLOY_FILE);
const sec = load(SECRETS_FILE);
const A = dep.accounts;
const viewer = A.donor; // any funded account works as simulation source
const relayer = Keypair.fromSecret(sec.relayer);

// Pix supporters: people who gave by Pix get a voting key that Kolibri keeps
// for them (in the app it would sit behind their Kolibri ID and passkey).
const PIX_FILE = new URL("../.secrets.pix-supporters.json", import.meta.url);
const pixPeople = load(PIX_FILE, {});
const LABELS = {
  [A.institutionA]: "Institution A",
  [A.institutionB]: "Institution B",
  [A.institutionC]: "Institution C",
  [A.pharmacy]: "Pharmacy (approved)",
  [A.clinic]: "Clinic (approved)",
  [A.lab]: "Lab (not on the list)",
  [A.ana]: "Ana (wallet)",
  [A.bruno]: "Bruno (wallet)",
  [dep.inbox]: "Pix inbox",
  [dep.zelo]: "Zelo fund",
  [dep.careWallet]: "Care wallet #1",
};
for (const [n, v] of Object.entries(pixPeople)) LABELS[v.publicKey] = `Pix: ${n}`;
const label = (a) => LABELS[a] ?? `${String(a).slice(0, 4)}…${String(a).slice(-4)}`;
const usd = (v) => Number(v) / 1e7;
const hex = (b) => Buffer.from(b).toString("hex");
const native = (v) => {
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Uint8Array || Buffer.isBuffer(v)) return hex(v);
  if (Array.isArray(v)) return v.map(native);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, native(x)]));
  return v;
};

async function events(contractIds) {
  const health = await server.getHealth();
  // Start a little before the deployment (testnet closes a ledger every ~5 s).
  const sinceDeploy = Math.ceil((Date.now() - Date.parse(dep.deployedAt)) / 5000) + 300;
  const startLedger = Math.max(health.oldestLedger + 1, health.latestLedger - sinceDeploy);
  const out = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
    const filters = [{ type: "contract", contractIds }];
    const res = await server.getEvents(cursor ? { cursor, filters, limit: 200 } : { startLedger, filters, limit: 200 });
    for (const e of res.events) {
      out.push({
        contract: e.contractId?.toString?.() ?? String(e.contractId),
        topics: e.topic.map((t) => native(scValToNative(t))),
        value: native(scValToNative(e.value)),
        tx: e.txHash,
        at: e.ledgerClosedAt,
      });
    }
    if (res.events.length < 200) break;
    cursor = res.cursor;
  }
  return out;
}

function describe(e) {
  const [name, who] = e.topics;
  const m = (n) => usd(n).toFixed(2);
  const amt = (v) => m(v?.amount ?? v);
  if (e.contract === dep.zelo) {
    if (name === "donated") return { kind: "gift", text: `${label(who)} gave ${m(e.value.amount)}${e.value.payer === dep.inbox ? " by Pix" : ""}${e.value.direct ? " to one institution" : ", split by the vote"} (+${e.value.zelos} Zelos)` };
    if (name === "part") return { kind: "part", text: `→ ${label(who)} received ${m(e.value.amount)}` };
    if (name === "voted") return { kind: "vote", text: `${label(who)} voted in round ${e.value.round} with ${e.value.power} Zelos` };
    if (name === "round_closed") return { kind: "round", text: `Round ${e.value.round} closed (${e.value.voters} voters): new split ${e.value.split.map((b) => (b / 100).toFixed(2) + "%").join(" / ")}` };
    if (name === "report") return { kind: "report", text: `${label(who)} anchored its report for ${e.value.period} (hash ${e.value.hash.slice(0, 12)}…)` };
    if (name === "institution") return { kind: "inst", text: `${label(who)} ${e.value.active ? "listed" : "suspended"}` };
  }
  if (e.contract === dep.inbox && name === "flushed") return { kind: "pix", text: `Pix inbox passed ${m(e.value.amount)} to the fund for ${label(who)}` };
  if (e.contract === dep.token && name === "transfer") {
    const to = e.topics[2];
    if (who === dep.careWallet) return { kind: "care", text: `Care wallet #1 paid ${label(to)} ${amt(e.value)}` };
    if (to === dep.inbox) return { kind: "pix", text: `Pix anchor delivered ${amt(e.value)} to the inbox` };
    if (to === dep.careWallet) return { kind: "care", text: `${label(who)} funded care wallet #1 with ${amt(e.value)}` };
  }
  if (e.contract === dep.careWallet) {
    if (name === "care_paid") return { kind: "exception", text: `Exception approved by 2 signers: ${m(e.value.amount)} to ${label(who)}` };
    if (name === "consent") return { kind: "consent", text: e.value.active ? "Patient granted consent to the care agent" : "Patient revoked the care agent's consent" };
    if (name === "prescription") return { kind: "rx", text: `Prescription registered (hash only, ceiling ${m(e.value.max_amount)})` };
  }
  return null;
}

async function state() {
  const [cfg, insts, split, round, totals, fundBalance, walletBalance, consent, spent, evs] = await Promise.all([
    read(dep.zelo, "config", [], viewer),
    read(dep.zelo, "institutions", [], viewer),
    read(dep.zelo, "split", [], viewer),
    read(dep.zelo, "round", [], viewer),
    read(dep.zelo, "totals", [], viewer),
    read(dep.token, "balance", [addr(dep.zelo)], viewer),
    read(dep.token, "balance", [addr(dep.careWallet)], viewer),
    read(dep.careWallet, "consent", [], viewer),
    read(dep.careWallet, "spent_this_month", [], viewer),
    events([dep.zelo, dep.inbox, dep.careWallet, dep.token]),
  ]);
  const balances = await Promise.all(insts.map((i) => read(dep.token, "balance", [addr(i.address)], viewer)));
  const payees = await Promise.all([A.pharmacy, A.clinic].map(async (p) => {
    const c = await read(dep.careWallet, "payee", [addr(p)], viewer);
    return c && { name: label(p), category: c.category, monthlyCap: usd(c.monthly_cap), needsPrescription: c.needs_prescription };
  }));
  const supporters = [
    { name: "Ana (wallet)", key: A.ana },
    { name: "Bruno (wallet)", key: A.bruno },
    ...Object.entries(pixPeople).map(([n, v]) => ({ name: n, key: v.publicKey, pix: true })),
  ];
  const people = await Promise.all(supporters.map(async (s) => ({
    name: s.name, pix: !!s.pix,
    zelos: Number(await read(dep.zelo, "zelos", [addr(s.key)], viewer)),
    votedIn: Number(await read(dep.zelo, "voted_in", [addr(s.key)], viewer)),
  })));

  const feed = evs.map((e) => { const d = describe(e); return d && { ...d, at: e.at, tx: e.tx, link: explorer(e.tx) }; }).filter(Boolean);
  feed.sort((a, b) => (a.at < b.at ? 1 : -1));

  return {
    network: dep.network,
    contracts: Object.fromEntries(["zelo", "inbox", "careWallet", "token"].map((k) => [k, { id: dep[k], link: contractLink(dep[k]) }])),
    zelo: {
      minDonation: usd(cfg.min_donation), zelosPerUsd: Number(cfg.zelos_per_unit),
      fundBalance: usd(fundBalance),
      gifts: Number(totals[0]), given: usd(totals[1]), supporters: Number(totals[2]),
      round: { number: Number(round.number), endsAt: Number(round.ends_at), voters: Number(round.voters), tally: round.tally.map(Number) },
      institutions: insts.map((i, k) => ({ key: ["institutionA", "institutionB", "institutionC"][k], name: label(i.address), active: i.active, percent: Number(split[k] ?? 0) / 100, balance: usd(balances[k]) })),
      people,
    },
    care: {
      balance: usd(walletBalance),
      spentThisMonth: usd(spent),
      consent: consent ? { active: true, monthlyCap: usd(consent.monthly_cap), expiresAt: Number(consent.expires_at) } : { active: false },
      payees: payees.filter(Boolean),
    },
    feed,
  };
}

// ---- Pix gifts and votes from the page ----

const pixJobs = new Map();
async function personKey(name) {
  if (!pixPeople[name]) {
    const k = Keypair.random();
    pixPeople[name] = { publicKey: k.publicKey(), secret: k.secret() };
    save(PIX_FILE, pixPeople);
    LABELS[k.publicKey()] = `Pix: ${name}`;
    // A classic account must exist for the person to sign a vote later.
    await fetch(`https://friendbot.stellar.org?addr=${k.publicKey()}`).catch(() => {});
  }
  return Keypair.fromSecret(pixPeople[name].secret);
}

const app = express();
app.use(express.json());

app.get("/api/state", async (_req, res) => {
  try { res.json(await state()); } catch (e) { res.status(500).json({ error: String(e?.message ?? e) }); }
});

app.post("/api/pix", async (req, res) => {
  try {
    const name = String(req.body?.name ?? "").trim().slice(0, 24);
    const brl = Number(req.body?.brl);
    const to = req.body?.to && ["institutionA", "institutionB", "institutionC"].includes(req.body.to) ? A[req.body.to] : null;
    if (!name || !(brl >= 30)) return res.status(400).json({ error: "Name and at least R$ 30 (the minimum gift is US$ 5)." });
    const person = await personKey(name);
    const d = await startPixDeposit(ANCHOR, brl);
    const t = await anchorTransaction(ANCHOR, d.id);
    const job = { id: d.id, name, status: "waiting for the Pix", payUrl: d.url, brCode: t.pix.br_code, brl: t.amount_in, usd: t.amount_out };
    job.qr = await QRCode.toDataURL(job.brCode, { margin: 1, width: 220 });
    pixJobs.set(d.id, job);
    (async () => {
      try {
        const done = await waitCompleted(ANCHOR, d.id);
        job.status = "dollars at the inbox, splitting";
        job.anchorTx = done.stellar_transaction_id;
        const r = await flushInbox(relayer, person.publicKey(), d.id, to);
        job.flushTx = r.hash;
        job.zelos = Number(r.value);
        job.status = "done";
      } catch (e) { job.status = `failed: ${String(e?.message ?? e).slice(0, 120)}`; }
    })();
    res.json(job);
  } catch (e) { res.status(500).json({ error: String(e?.message ?? e) }); }
});

app.get("/api/pix/:id", (req, res) => {
  const job = pixJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "not found" });
  res.json({ ...job, anchorLink: job.anchorTx && explorer(job.anchorTx), flushLink: job.flushTx && explorer(job.flushTx) });
});

// Stand-in for paying the Pix in a bank app (only the simulated anchor has this).
app.post("/api/pix/:id/simulate", async (req, res) => {
  const r = await fetch(`${ANCHOR}/pay/${encodeURIComponent(req.params.id)}/simulate`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  res.status(r.status).json(await r.json());
});

app.post("/api/vote", async (req, res) => {
  try {
    const name = String(req.body?.name ?? "");
    const weights = (req.body?.weights ?? []).map(Number);
    let signer;
    if (name === "Ana (wallet)") signer = Keypair.fromSecret(sec.ana);
    else if (name === "Bruno (wallet)") signer = Keypair.fromSecret(sec.bruno);
    else if (pixPeople[name]) signer = Keypair.fromSecret(pixPeople[name].secret);
    else return res.status(400).json({ error: "unknown supporter" });
    // Kolibri pays the fee; the supporter signs only the vote.
    const r = await submit(relayer, invoke(dep.zelo, "vote", [addr(signer.publicKey()), vecOf(weights.map((w) => u32(w)))]), { authSigners: [signer] });
    res.json({ ok: true, link: explorer(r.hash) });
  } catch (e) { res.status(400).json({ error: String(e?.message ?? e).slice(0, 200) }); }
});

app.post("/api/close-round", async (_req, res) => {
  try {
    const r = await submit(relayer, invoke(dep.zelo, "close_round", []));
    res.json({ ok: true, link: explorer(r.hash) });
  } catch (e) { res.status(400).json({ error: String(e?.message ?? e).slice(0, 200) }); }
});

app.use(express.static(fileURLToPath(new URL("../panel/", import.meta.url))));

// Start the simulated anchor alongside, unless one is already running.
fetch(`${ANCHOR}/sep24/info`).catch(() => {
  const c = spawn(process.execPath, [fileURLToPath(new URL("./anchor.mjs", import.meta.url))], { stdio: "inherit", env: process.env });
  process.on("exit", () => c.kill());
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
});
app.listen(port, () => console.log(`panel on http://localhost:${port}`));
