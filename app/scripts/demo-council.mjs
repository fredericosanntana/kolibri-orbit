// Earlier variant of the demo: the split table is published by a council
// quorum instead of counted on chain (contracts/divisor). Run after deploy.
// Starts the shops, then plays the whole cycle: donation split by the vote,
// a care budget, the agent buying under the rules, refusals, an exception
// with two approvers, and the monthly report anchored on chain.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  Keypair, Operation, submit, invoke, read, load, save, DEPLOY_FILE, SECRETS_FILE, explorer,
  addr, i128, u32, u64, bytes32, vecOf, none, nativeToScVal, xdr,
} from "../lib/net.mjs";
import { payingFetch, precheck, approversSignature, ERRORS } from "../lib/agent.mjs";

const dep = load(DEPLOY_FILE);
const sec = load(SECRETS_FILE);
const kp = Object.fromEntries(Object.entries(sec).map(([k, s]) => [k, Keypair.fromSecret(s)]));
const A = dep.accounts;
const usd = (n) => BigInt(Math.round(n * 1e7));
const fmt = (v) => (Number(v) / 1e7).toFixed(2);
const step = (t) => console.log(`\n=== ${t}`);
const ok = (t, h) => console.log(`  ✔ ${t}${h ? `\n    ${explorer(h)}` : ""}`);
const no = (t) => console.log(`  ✘ ${t}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const balance = (who) => read(dep.token, "balance", [addr(who)], A.donor);
const sha = (s) => createHash("sha256").update(s).digest();
const record = { steps: [] };
const keep = (name, hash) => record.steps.push({ name, hash });

const children = [];
function startShop(args) {
  const c = spawn(process.execPath, ["services/pharmacy.mjs", ...args], { stdio: ["ignore", "pipe", "inherit"], env: process.env });
  children.push(c);
  return new Promise((res) => c.stdout.on("data", (d) => { if (String(d).includes("listening")) res(); }));
}
process.on("exit", () => children.forEach((c) => c.kill()));

await Promise.all([
  startShop(["pharmacy", "4021"]),
  startShop(["clinic", "4022"]),
  // Same software, but its address was never approved by the institution.
  startShop(["pharmacy", "4023", A.donor]),
]);

step("1. A donor gives 100 test USD, 'community decides' (no vote yet: equal split)");
let r = await submit(kp.donor, invoke(dep.divisor, "donate", [addr(A.donor), i128(usd(100)), none()]));
ok(`split in the same transaction: A ${fmt(await balance(A.institutionA))} / B ${fmt(await balance(A.institutionB))}`, r.hash);
keep("donation equal split", r.hash);

step("2. The quarterly vote ends 60/40: the council publishes the table, it waits 60 s");
const tally = JSON.stringify({ quarter: "2027-Q1", voters: 57, result: { A: 0.6, B: 0.4 }, formula: "half equal, half by vote" });
const shareVal = (who, bps) => xdr.ScVal.scvMap([
  new xdr.ScMapEntry({ key: nativeToScVal("bps", { type: "symbol" }), val: u32(bps) }),
  new xdr.ScMapEntry({ key: nativeToScVal("institution", { type: "symbol" }), val: addr(who) }),
]);
const table = vecOf([shareVal(A.institutionA, 5500), shareVal(A.institutionB, 4500)]);
const quorum = vecOf([addr(A.council1), addr(A.council2)]);
r = await submit(kp.council1, invoke(dep.divisor, "propose_table", [quorum, table, bytes32(sha(tally))]), { authSigners: [kp.council2] });
ok("table proposed by 2 of 3 council members (55/45 = half equal + half by vote)", r.hash);
keep("table proposed", r.hash);
try { await submit(kp.donor, invoke(dep.divisor, "apply_table", [])); } catch { no("applying before the waiting period is refused"); }
await sleep(65_000);
r = await submit(kp.donor, invoke(dep.divisor, "apply_table", []));
ok("table applied by anyone after the waiting period", r.hash);
keep("table applied", r.hash);

step("3. Another 100 test USD now follows the vote");
const a0 = await balance(A.institutionA), b0 = await balance(A.institutionB);
r = await submit(kp.donor, invoke(dep.divisor, "donate", [addr(A.donor), i128(usd(100)), none()]));
ok(`A +${fmt((await balance(A.institutionA)) - a0)} / B +${fmt((await balance(A.institutionB)) - b0)}; divisor balance ${fmt(await balance(dep.divisor))}`, r.hash);
keep("donation by vote", r.hash);

step("4. Institution A funds one patient's care wallet with 150 test USD");
r = await submit(kp.institutionA, invoke(dep.token, "transfer", [addr(A.institutionA), addr(dep.careWallet), i128(usd(150))]));
ok(`care wallet balance ${fmt(await balance(dep.careWallet))}`, r.hash);
keep("care wallet funded", r.hash);

const pay = payingFetch(dep.careWallet, sec.agent, dep.token);
async function buy(base, sku, payTo, price, { skipPrecheck = false } = {}) {
  if (!skipPrecheck) {
    const pre = await precheck(dep.careWallet, payTo, usd(price), A.donor);
    if (!pre.ok) { no(`agent will not sign: ${pre.reason}`); return null; }
  }
  try {
    const res = await pay(`${base}/buy/${sku}`, { method: "POST" });
    if (!res.ok) { no(`shop answered ${res.status}`); return null; }
    const body = await res.json();
    const pr = res.headers.get("payment-response") || res.headers.get("x-payment-response");
    let hash;
    if (pr) { try { hash = JSON.parse(Buffer.from(pr, "base64").toString()).transaction; } catch {} }
    ok(`${body.item}: order ${body.order}`, hash);
    return hash ?? true;
  } catch (e) {
    // The wallet's __check_auth refuses; the host reports it as an auth
    // failure, so ask the wallet which rule the payment broke.
    const code = Number((String(e).match(/Error\(Contract, #(\d+)\)/) || [])[1])
      || (await precheck(dep.careWallet, payTo, usd(price), A.donor)).code;
    const auth = /Error\(Auth/.test(String(e)) ? " (Error(Auth, InvalidAction) in simulation)" : "";
    no(`refused on chain by the care wallet: ${ERRORS[code] ?? String(e).slice(0, 160)}${auth}`);
    return null;
  }
}

step("5. The agent tries to refill a medicine with no prescription on file");
await buy("http://localhost:4021", "losartan-50mg-30", A.pharmacy, 12);

step("6. The doctor registers the prescription: only a hash, a value ceiling and 30 days");
const rxDoc = `signed prescription #${randomBytes(4).toString("hex")} (kept in the patient's vault, never on chain)`;
const in30 = Math.floor(Date.now() / 1000) + 30 * 86400;
r = await submit(kp.doctor, invoke(dep.careWallet, "add_prescription", [addr(A.doctor), bytes32(sha(rxDoc)), i128(usd(60)), u64(in30)]));
ok("prescription registered", r.hash);
keep("prescription", r.hash);

step("7. The agent buys the refill over x402; the contract checks every rule");
let h = await buy("http://localhost:4021", "losartan-50mg-30", A.pharmacy, 12);
if (typeof h === "string") keep("x402 refill", h);

step("8. Something more expensive than the prescription allows");
await buy("http://localhost:4021", "omeprazole-20mg-28", A.pharmacy, 50);

step("9. A shop the institution never approved");
await buy("http://localhost:4023", "metformin-850mg-60", A.donor, 9);

step("10. A follow-up consultation at the approved clinic");
h = await buy("http://localhost:4022", "consult-follow-up", A.clinic, 35);
if (typeof h === "string") keep("x402 consult", h);

step("11. A second consultation would pass the clinic's monthly cap (agent skips its own check: the chain refuses)");
await buy("http://localhost:4022", "consult-follow-up", A.clinic, 35, { skipPrecheck: true });

step("12. Exception: an urgent exam at a lab outside the list, signed by 2 approvers");
{
  const lab = Keypair.random().publicKey();
  await fetch(`https://friendbot.stellar.org?addr=${lab}`);
  const signer = {
    address: dep.careWallet,
    callback: async (_p, payload) => ({ signatureScVal: approversSignature([kp.approver1, kp.approver3], payload) }),
  };
  // The lab needs a trustline for the classic test dollar; a contract
  // address would not. Use the institution's own address as the lab here.
  r = await submit(kp.institutionA, invoke(dep.token, "transfer", [addr(dep.careWallet), addr(A.lab), i128(usd(20))]), { authSigners: [signer] });
  ok("exception paid with 2 of 3 approver signatures", r.hash);
  keep("exception", r.hash);
}

step("13. The patient revokes the consent; the agent stops at once");
r = await submit(kp.patient, invoke(dep.careWallet, "revoke_consent", []));
ok("consent revoked", r.hash);
keep("consent revoked", r.hash);
await buy("http://localhost:4021", "metformin-850mg-60", A.pharmacy, 9);

step("14. Institution A anchors its monthly aggregated report");
const report = JSON.stringify({
  institution: "A", period: 202612, received_usd: fmt(await balance(A.institutionA)),
  care_paid: { pharmacy: "others (<10 people)", consult: "others (<10 people)" },
  rule: "groups under 10 people are never published",
});
const period = Number(new Date().toISOString().slice(0, 7).replace("-", ""));
try {
  r = await submit(kp.institutionA, invoke(dep.divisor, "anchor_report", [addr(A.institutionA), u32(period), bytes32(sha(report))]));
  ok(`report hash ${sha(report).toString("hex").slice(0, 16)}… anchored for ${period}`, r.hash);
  keep("report anchored", r.hash);
} catch { no(`report for ${period} was already anchored (anchors are immutable)`); }

save(new URL("../deployments/last-demo-council.json", import.meta.url), { ...record, at: new Date().toISOString() });
console.log("\nDone. Transactions saved to deployments/last-demo-council.json");
process.exit(0);
