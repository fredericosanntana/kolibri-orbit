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
  Keypair, server, read, load, save, submit, invoke, DEPLOY_FILE, SECRETS_FILE, addr, u32, u64, i128, bytes32, vecOf,
  scValToNative, contractLink, explorer,
} from "../lib/net.mjs";
import { startPixDeposit, anchorTransaction, waitCompleted, flushInbox, sha256 } from "../lib/pix.mjs";
import { payingFetch, precheck, approversSignature, ERRORS } from "../lib/agent.mjs";
import { randomBytes } from "node:crypto";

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

// ---- Amparo: the shops the agent can buy from ----
const SHOPS = {
  pharmacy: { url: "http://localhost:4021", payTo: A.pharmacy, label: "Pharmacy (approved)" },
  clinic: { url: "http://localhost:4022", payTo: A.clinic, label: "Clinic (approved)" },
  unapproved: { url: "http://localhost:4023", payTo: A.donor, label: "Pharmacy not on the list" },
};
const CATALOG = [
  { shop: "pharmacy", sku: "losartan-50mg-30", name: "Losartan 50 mg, 30 tablets", price: 12 },
  { shop: "pharmacy", sku: "omeprazole-20mg-28", name: "Omeprazole 20 mg, 28 capsules", price: 50 },
  { shop: "clinic", sku: "consult-follow-up", name: "Follow-up consultation", price: 35 },
  { shop: "unapproved", sku: "metformin-850mg-60", name: "Metformin 850 mg, 60 tablets", price: 9 },
];
const toUnits = (n) => BigInt(Math.round(n * 1e7));
const kp = (name) => Keypair.fromSecret(sec[name]);
const pay = payingFetch(dep.careWallet, sec.agent, dep.token);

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
    ...Object.entries(pixPeople).reverse().slice(0, 6).map(([n, v]) => ({ name: n, key: v.publicKey, pix: true })),
  ];
  const people = await Promise.all(supporters.map(async (s) => ({
    name: s.name, pix: !!s.pix,
    zelos: Number(await read(dep.zelo, "zelos", [addr(s.key)], viewer)),
    votedIn: Number(await read(dep.zelo, "voted_in", [addr(s.key)], viewer)),
  })));

  const catalog = await Promise.all(CATALOG.map(async (c) => {
    const pre = await check(SHOPS[c.shop].payTo, toUnits(c.price));
    return { ...c, shopLabel: SHOPS[c.shop].label, allowed: pre.ok, reason: pre.reason ?? null };
  }));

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
      catalog,
      institutionBalance: usd(balances[0]),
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
app.use(express.json({ limit: "8kb" }));

// Public demo guard: every button spends testnet fees from shared demo accounts, so cap
// actions per visitor and per day. Keys never leave this server; the page gets only results.
app.set("trust proxy", 1);
const PER_IP_HOUR = Number(process.env.PANEL_PER_IP_HOUR ?? 40);
const PER_DAY = Number(process.env.PANEL_PER_DAY ?? 1500);
const hits = new Map(); let day = { start: Date.now(), n: 0 };
app.use((req, res, next) => {
  if (req.method !== "POST") return next();
  const now = Date.now();
  if (now - day.start > 86_400_000) day = { start: now, n: 0 };
  const ip = req.ip ?? "?";
  const h = (hits.get(ip) ?? []).filter((t) => now - t < 3_600_000);
  if (h.length >= PER_IP_HOUR || day.n >= PER_DAY)
    return res.status(429).json({ ok: false, error: "Demo limit reached for now. Please try again in a while.", text: "Demo limit reached for now. Please try again in a while." });
  h.push(now); hits.set(ip, h); day.n++;
  next();
});

app.get("/api/state", async (_req, res) => {
  try { res.json(await state()); } catch (e) { res.status(500).json({ error: String(e?.message ?? e) }); }
});

async function createPixJob(name, brl, to) {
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
  return job;
}
const instTo = (v) => (v && ["institutionA", "institutionB", "institutionC"].includes(v) ? A[v] : null);

app.post("/api/pix", async (req, res) => {
  try {
    const name = String(req.body?.name ?? "").trim().slice(0, 24);
    const brl = Number(req.body?.brl);
    if (!name || !(brl >= 30)) return res.status(400).json({ error: "Name and at least R$ 30 (the minimum gift is US$ 5)." });
    res.json(await createPixJob(name, brl, instTo(req.body?.to)));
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

// ---- Amparo actions (each one is a real testnet transaction) ----
// The wallet's own would_allow covers consent, prescription, payees and caps; the money
// itself is checked here too, so an item is only shown as allowed when it can really be paid.
async function check(payTo, amount) {
  const pre = await precheck(dep.careWallet, payTo, amount, viewer);
  if (!pre.ok) return pre;
  const bal = BigInt(await read(dep.token, "balance", [addr(dep.careWallet)], viewer));
  if (bal < BigInt(amount)) return { ok: false, code: -1, reason: "the care wallet needs money: press \"Fund the wallet\"" };
  return pre;
}
const act = (fn) => async (req, res) => {
  try { res.json(await fn(req.body ?? {})); } catch (e) { res.status(400).json({ ok: false, error: String(e?.message ?? e).slice(0, 220) }); }
};

app.post("/api/amparo/fund", act(async ({ amount = 50 }) => {
  const have = usd(await read(dep.token, "balance", [addr(A.institutionA)], viewer));
  const a = Math.floor(Math.min(Math.max(Number(amount) || 50, 5), 200, have) * 100) / 100;
  if (a < 1) return { ok: false, text: "Institution A has nothing left to move. Give by Pix and choose \"Only Institution A\", then fund the wallet again." };
  const r = await submit(kp("institutionA"), invoke(dep.token, "transfer", [addr(A.institutionA), addr(dep.careWallet), i128(toUnits(a))]));
  return { ok: true, text: `Institution A moved ${a.toFixed(2)} into the care wallet`, link: explorer(r.hash) };
}));

app.post("/api/amparo/prescription", act(async () => {
  const doc = cofreDoc();
  const in30 = Math.floor(Date.now() / 1000) + 30 * 86400;
  const r = await submit(kp("doctor"), invoke(dep.careWallet, "add_prescription", [addr(A.doctor), bytes32(Buffer.from(doc.hash, "hex")), i128(toUnits(60)), u64(in30)]));
  doc.tx = r.hash; saveCofre();
  return { ok: true, text: "Prescription registered: the document stays in the patient's Kolibri Cofre; only its fingerprint, a 60.00 ceiling and 30 days go on chain.", link: explorer(r.hash) };
}));

app.post("/api/amparo/buy", act(async ({ sku, force = false }) => {
  const item = CATALOG.find((c) => c.sku === sku);
  if (!item) throw new Error("unknown item");
  const shop = SHOPS[item.shop];
  if (!force) {
    const pre = await check(shop.payTo, toUnits(item.price));
    if (!pre.ok) return { ok: false, refused: "agent", text: `The agent will not sign: ${pre.reason}.` };
  }
  try {
    const res = await pay(`${shop.url}/buy/${item.sku}`, { method: "POST" });
    if (!res.ok) return { ok: false, refused: "shop", text: `The shop answered ${res.status}.` };
    const body = await res.json();
    const pr = res.headers.get("payment-response") || res.headers.get("x-payment-response");
    let hash;
    if (pr) { try { hash = JSON.parse(Buffer.from(pr, "base64").toString()).transaction; } catch {} }
    return { ok: true, text: `Paid over x402: ${body.item}, order ${body.order}.`, link: hash && explorer(hash) };
  } catch (e) {
    const after = await check(shop.payTo, toUnits(item.price));
    const code = after.code === -1 ? -1 : after.code || Number((String(e).match(/Error\(Contract, #(\d+)\)/) || [])[1]);
    if (code === -1) return { ok: false, refused: "chain", text: "Refused: the care wallet does not have enough money. Press \"Fund the wallet\" first." };
    return { ok: false, refused: "chain", text: `Refused by the chain (the care wallet's own check): ${ERRORS[code] ?? String(e).slice(0, 120)}.` };
  }
}));

app.post("/api/amparo/exception", act(async () => {
  const signer = {
    address: dep.careWallet,
    callback: async (_p, payload) => ({ signatureScVal: approversSignature([kp("approver1"), kp("approver3")], payload) }),
  };
  const r = await submit(kp("institutionA"), invoke(dep.token, "transfer", [addr(dep.careWallet), addr(A.lab), i128(toUnits(20))]), { authSigners: [signer] });
  return { ok: true, text: "Urgent exam at a lab off the list: paid with 2 of 3 approver signatures, published as an exception.", link: explorer(r.hash) };
}));

app.post("/api/amparo/consent", act(async ({ active, passkey }) => {
  const via = passkey && kolibri.passkeys[passkey] ? " with her passkey in the Kolibri app" : "";
  if (active) {
    const in90 = Math.floor(Date.now() / 1000) + 90 * 86400;
    const r = await submit(kp("patient"), invoke(dep.careWallet, "grant_consent", [bytes32(kp("agent").rawPublicKey()), i128(toUnits(1000)), u64(in90)]));
    return { ok: true, text: `The patient authorized the agent${via}: up to 1000.00 a month for 90 days.`, link: explorer(r.hash) };
  }
  const r = await submit(kp("patient"), invoke(dep.careWallet, "revoke_consent", []));
  return { ok: true, text: `The patient revoked the agent's consent${via}. It stops at once.`, link: explorer(r.hash) };
}));

app.post("/api/zelo/report", act(async () => {
  const period = Number(new Date().toISOString().slice(0, 7).replace("-", ""));
  const bal = await read(dep.token, "balance", [addr(A.institutionA)], viewer);
  const report = JSON.stringify({ institution: "A", period, received_usd: usd(bal).toFixed(2), rule: "groups under 10 people are never published" });
  try {
    const r = await submit(kp("institutionA"), invoke(dep.zelo, "anchor_report", [addr(A.institutionA), u32(period), bytes32(sha256(report))]));
    return { ok: true, text: `Institution A anchored its report for ${period}. It can never be rewritten.`, link: explorer(r.hash) };
  } catch {
    return { ok: false, refused: "chain", text: `The report for ${period} is already anchored, and anchors cannot be rewritten.` };
  }
}));

// ---- Kolibri, simulated ----
// Kolibri (kolibrilabs.com.br) is the care app this demo plugs into: Kolibri ID (passkey
// accounts), the Cofre (the patient's document vault, opened only by permission), a Pix
// wallet and panels for foundations. None of that private code is here. These endpoints
// stand in for it with fictitious people, so the screens show where each contract call
// would sit inside the app. Everything on chain is real; everything "Kolibri" is simulated.
const KOLIBRI_FILE = new URL("../.kolibri-sim.json", import.meta.url);
const kolibri = { cofre: [], passkeys: {}, ...load(KOLIBRI_FILE, {}) };
const saveCofre = () => save(KOLIBRI_FILE, kolibri);
function cofreDoc() {
  const issued = new Date().toISOString().slice(0, 10);
  const body = {
    kind: "prescription", patient: "@amparo", prescriber: "Dr. Helena Prado (fictitious), verified in Kolibri",
    items: ["Losartan 50 mg, 1 tablet a day, continuous use", "Follow-up consultation in 30 days"],
    issued, validDays: 30, nonce: randomBytes(4).toString("hex"),
  };
  const doc = { title: `Prescription, ${issued}`, issuedBy: "Dr. Helena Prado", body, hash: hex(sha256(JSON.stringify(body))) };
  kolibri.cofre.unshift(doc); kolibri.cofre = kolibri.cofre.slice(0, 6);
  return doc;
}

app.get("/api/kolibri", async (_req, res) => {
  try {
    const cofre = await Promise.all(kolibri.cofre.map(async (d) => {
      const rx = await read(dep.careWallet, "prescription", [bytes32(Buffer.from(d.hash, "hex"))], viewer).catch(() => null);
      return { title: `Prescription · ${new Date(d.body.issued).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`, issuedBy: d.issuedBy, hash: d.hash, onChain: !!rx, link: d.tx && explorer(d.tx) };
    }));
    const [instA, wallet] = await Promise.all([
      read(dep.token, "balance", [addr(A.institutionA)], viewer),
      read(dep.token, "balance", [addr(dep.careWallet)], viewer),
    ]);
    res.json({
      patient: { kolibriId: "@amparo", name: "Amparo (fictitious)", passkeys: Object.keys(kolibri.passkeys).length },
      cofre,
      foundation: { name: "Institution A", kolibriId: "@institution-a", balance: usd(instA) },
      careWallet: usd(wallet),
    });
  } catch (e) { res.status(500).json({ error: String(e?.message ?? e) }); }
});

// The Kolibri app registers the patient's passkey on her Kolibri ID. Simulated: we keep the
// credential id the browser created; the real app verifies the WebAuthn signature server side.
app.post("/api/kolibri/passkey", (req, res) => {
  const id = String(req.body?.credentialId ?? "").slice(0, 200);
  if (!id) return res.status(400).json({ ok: false, error: "no credential" });
  kolibri.passkeys[id] = { at: new Date().toISOString() }; saveCofre();
  res.json({ ok: true });
});

// A donor gives from the Kolibri wallet: the app pays the Pix itself, so there is no QR to scan.
app.post("/api/kolibri/give", async (req, res) => {
  try {
    const handle = String(req.body?.handle ?? "@lucas").trim().slice(0, 24);
    const brl = Number(req.body?.brl ?? 110);
    if (!(brl >= 30)) return res.status(400).json({ error: "At least R$ 30 (the minimum gift is US$ 5)." });
    const job = await createPixJob(handle, brl, instTo(req.body?.to));
    await fetch(`${ANCHOR}/pay/${encodeURIComponent(job.id)}/simulate`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    res.json(job);
  } catch (e) { res.status(500).json({ error: String(e?.message ?? e) }); }
});

// The guided story is the home page; keep the old address working.
app.get("/story.html", (req, res) => res.redirect(301, "/" + (req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "")));
app.use(express.static(fileURLToPath(new URL("../panel/", import.meta.url))));

// Start the three shops of the demo (same software; the third was never approved).
const children = [];
for (const args of [["pharmacy", "4021"], ["clinic", "4022"], ["pharmacy", "4023", A.donor]]) {
  fetch(`http://localhost:${args[1]}/catalog`).catch(() => {
    children.push(spawn(process.execPath, [fileURLToPath(new URL("./pharmacy.mjs", import.meta.url)), ...args], { stdio: ["ignore", "ignore", "inherit"], env: process.env }));
  });
}
process.on("exit", () => children.forEach((c) => c.kill()));

// Start the simulated anchor alongside, unless one is already running.
fetch(`${ANCHOR}/sep24/info`).catch(() => {
  const c = spawn(process.execPath, [fileURLToPath(new URL("./anchor.mjs", import.meta.url))], { stdio: "inherit", env: process.env });
  process.on("exit", () => c.kill());
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
});
app.listen(port, process.env.PANEL_HOST ?? "127.0.0.1", () => console.log(`panel on http://localhost:${port}`));
