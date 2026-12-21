// Transparency panel: everything shown here is read straight from the chain
// (contract views and events). No database, no patient data.
//
//   node services/panel.mjs [port]     then open http://localhost:4000
import express from "express";
import { fileURLToPath } from "node:url";
import {
  server, read, load, DEPLOY_FILE, addr, scValToNative, xdr, contractLink, explorer,
} from "../lib/net.mjs";

const port = Number(process.argv[2] || 4000);
const dep = load(DEPLOY_FILE);
const A = dep.accounts;
const viewer = A.donor; // any funded account works as simulation source

const LABELS = {
  [A.institutionA]: "Institution A",
  [A.institutionB]: "Institution B",
  [A.pharmacy]: "Pharmacy (approved)",
  [A.clinic]: "Clinic (approved)",
  [A.lab]: "Lab (not on the list)",
  [A.donor]: "Donor",
  [dep.divisor]: "Divisor",
  [dep.careWallet]: "Care wallet #1",
};
const label = (a) => LABELS[a] ?? `${a.slice(0, 4)}…${a.slice(-4)}`;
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
    const res = await server.getEvents(cursor
      ? { cursor, filters: [{ type: "contract", contractIds }], limit: 200 }
      : { startLedger, filters: [{ type: "contract", contractIds }], limit: 200 });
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

async function state() {
  const [table, pending, institutions, donations, divisorBalance, walletBalance, consent, spent, evs] = await Promise.all([
    read(dep.divisor, "table", [], viewer),
    read(dep.divisor, "pending_table", [], viewer),
    read(dep.divisor, "institutions", [], viewer),
    read(dep.divisor, "donations", [], viewer),
    read(dep.token, "balance", [addr(dep.divisor)], viewer),
    read(dep.token, "balance", [addr(dep.careWallet)], viewer),
    read(dep.careWallet, "consent", [], viewer),
    read(dep.careWallet, "spent_this_month", [], viewer),
    events([dep.divisor, dep.careWallet, dep.token]),
  ]);

  const balances = await Promise.all(institutions.map((i) => read(dep.token, "balance", [addr(i)], viewer)));
  const payees = await Promise.all([A.pharmacy, A.clinic].map(async (p) => {
    const cfg = await read(dep.careWallet, "payee", [addr(p)], viewer);
    return cfg && { name: label(p), category: cfg.category, monthlyCap: usd(cfg.monthly_cap), needsPrescription: cfg.needs_prescription };
  }));
  const shareRow = (s) => ({ institution: label(s.institution), percent: s.bps / 100 });

  const feed = [];
  for (const e of evs) {
    const [name, who] = e.topics;
    if (e.contract === dep.divisor && name === "donation") {
      feed.push({ kind: "donation", text: `Donation of ${usd(e.value.amount).toFixed(2)} ${e.value.directed ? "(directed)" : `split by table v${e.value.table_version}`}`, tx: e.tx, at: e.at });
    } else if (e.contract === dep.divisor && name === "donation_part") {
      feed.push({ kind: "part", text: `→ ${label(who)} received ${usd(e.value.amount).toFixed(2)}`, tx: e.tx, at: e.at });
    } else if (e.contract === dep.divisor && name === "table_proposed") {
      feed.push({ kind: "vote", text: `Vote table v${e.value.version} published (tally hash ${e.value.vote_hash.slice(0, 12)}…), waiting period running`, tx: e.tx, at: e.at });
    } else if (e.contract === dep.divisor && name === "table_applied") {
      feed.push({ kind: "vote", text: `Vote table v${e.value.version} in force`, tx: e.tx, at: e.at });
    } else if (e.contract === dep.divisor && name === "report") {
      feed.push({ kind: "report", text: `${label(who)} anchored its report for ${e.value.period} (hash ${e.value.hash.slice(0, 12)}…)`, tx: e.tx, at: e.at });
    } else if (e.contract === dep.token && name === "transfer" && who === dep.careWallet) {
      feed.push({ kind: "care", text: `Care wallet #1 paid ${label(e.topics[2])} ${usd(e.value?.amount ?? e.value).toFixed(2)}`, tx: e.tx, at: e.at });
    } else if (e.contract === dep.careWallet && name === "care_paid") {
      feed.push({ kind: "exception", text: `Exception approved by 2 signers: ${usd(e.value.amount).toFixed(2)} to ${label(who)}`, tx: e.tx, at: e.at });
    } else if (e.contract === dep.careWallet && name === "consent") {
      feed.push({ kind: "consent", text: e.value.active ? "Patient granted consent to the care agent" : "Patient revoked the care agent's consent", tx: e.tx, at: e.at });
    } else if (e.contract === dep.careWallet && name === "prescription") {
      feed.push({ kind: "rx", text: `Prescription registered (hash only, ceiling ${usd(e.value.max_amount).toFixed(2)})`, tx: e.tx, at: e.at });
    }
  }
  feed.sort((a, b) => (a.at < b.at ? 1 : -1));
  feed.forEach((f) => { f.link = explorer(f.tx); });

  return {
    network: dep.network,
    contracts: {
      divisor: { id: dep.divisor, link: contractLink(dep.divisor) },
      careWallet: { id: dep.careWallet, link: contractLink(dep.careWallet) },
      token: { id: dep.token, link: contractLink(dep.token) },
    },
    fund: {
      donations: Number(donations),
      divisorBalance: usd(divisorBalance),
      table: table ? { version: table.version, shares: table.shares.map(shareRow), voteHash: hex(table.vote_hash) } : null,
      pending: pending ? { version: pending.version, shares: pending.shares.map(shareRow), effectiveAt: Number(pending.effective_at) } : null,
      institutions: institutions.map((i, k) => ({ name: label(i), balance: usd(balances[k]) })),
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

const app = express();
app.get("/api/state", async (_req, res) => {
  try { res.json(await state()); } catch (e) { res.status(500).json({ error: String(e?.message ?? e) }); }
});
app.use(express.static(fileURLToPath(new URL("../panel/", import.meta.url))));
app.listen(port, () => console.log(`panel on http://localhost:${port}`));

export { state };
