// End-to-end demo on Stellar testnet. Run after `npm run deploy`.
// ZELO (money in): gifts from a wallet and by Pix (through a simulated
// anchor and the inbox contract) are split between institutions in the same
// transaction; supporters vote with Zelos and the contract sets the split.
// AMPARO (money out): an institution funds a patient's care wallet and a software
// agent pays a pharmacy and a clinic over x402, inside consent and rules.
// with two approvers, and the monthly report anchored on chain.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  Keypair, Operation, submit, invoke, read, load, save, DEPLOY_FILE, SECRETS_FILE, explorer,
  addr, i128, u32, u64, bytes32, vecOf, none, nativeToScVal, xdr,
} from "../lib/net.mjs";
import { payingFetch, precheck, approversSignature, ERRORS } from "../lib/agent.mjs";
import { startPixDeposit, waitCompleted, flushInbox } from "../lib/pix.mjs";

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
  const script = args[0].endsWith(".mjs") ? `services/${args.shift().split("/").pop()}` : "services/pharmacy.mjs";
  const c = spawn(process.execPath, [script, ...args], { stdio: ["ignore", "pipe", "inherit"], env: process.env });
  children.push(c);
  return new Promise((res) => c.stdout.on("data", (d) => { if (String(d).includes("listening")) res(); }));
}
process.on("exit", () => children.forEach((c) => c.kill()));

await Promise.all([
  startShop(["pharmacy", "4021"]),
  startShop(["clinic", "4022"]),
  // Same software, but its address was never approved by the institution.
  startShop(["pharmacy", "4023", A.donor]),
  startShop(["../services/anchor.mjs", "4030"]),
]);

const ANCHOR = "http://localhost:4030";
const INST = [A.institutionA, A.institutionB, A.institutionC];
const names = { [A.institutionA]: "A", [A.institutionB]: "B", [A.institutionC]: "C" };
const balances = async () => Promise.all(INST.map((i) => balance(i)));
const delta = (b0, b1) => b1.map((v, i) => `${"ABC"[i]} +${fmt(v - b0[i])}`).join(" / ");
const splitText = (s) => s.map((b, i) => `${"ABC"[i]} ${(Number(b) / 100).toFixed(2)}%`).join(", ");
const relayer = kp.relayer;

/** A Pix donation, end to end: anchor QR → paid → dollars at the inbox → split. */
async function pixGift(who, brl, to = null) {
  const dep0 = await startPixDeposit(ANCHOR, brl);
  const t0 = await (await fetch(`${ANCHOR}/sep24/transaction?id=${dep0.id}`)).json();
  console.log(`  · anchor shows a Pix QR for R$ ${t0.transaction.amount_in} (${t0.transaction.pix.br_code.slice(0, 38)}…)`);
  await fetch(`${ANCHOR}/pay/${dep0.id}/simulate`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const t = await waitCompleted(ANCHOR, dep0.id);
  ok(`Pix paid: the anchor delivered US$ ${t.amount_out} to the inbox contract`, t.stellar_transaction_id);
  const b0 = await balances();
  const r = await flushInbox(relayer, who.publicKey(), t.id, to);
  ok(`inbox gave it all to the fund: ${delta(b0, await balances())}; inbox balance ${fmt(await balance(dep.inbox))}`, r.hash);
  return { anchorTx: t.stellar_transaction_id, flush: r.hash };
}

const carla = Keypair.random(); // a Pix donor: Kolibri keeps her voting key, she never needs a wallet
await fetch(`https://friendbot.stellar.org?addr=${carla.publicKey()}`);
// Keep her voting key where the panel looks for Pix supporters.
{
  const f = new URL("../.secrets.pix-supporters.json", import.meta.url);
  const people = load(f, {});
  people.Carla = { publicKey: carla.publicKey(), secret: carla.secret() };
  save(f, people);
}

step("1. ZELO: Ana gives 30 test USD from her wallet, 'community decides' (no vote yet: equal split)");
let b0 = await balances();
let r = await submit(kp.ana, invoke(dep.zelo, "donate", [addr(A.ana), addr(A.ana), i128(usd(30)), none()]));
ok(`split in the same transaction: ${delta(b0, await balances())}; the fund holds ${fmt(await balance(dep.zelo))}`, r.hash);
ok(`Ana earned ${await read(dep.zelo, "zelos", [addr(A.ana)], A.donor)} Zelos (10 per dollar; a counter, not a token)`);
keep("zelo gift from wallet", r.hash);

step("2. ZELO + PIX: Carla pays R$ 110 by Pix; she has no wallet at all");
let p = await pixGift(carla, 110);
keep("pix: anchor delivers to inbox", p.anchorTx);
keep("pix: inbox splits into the fund", p.flush);
ok(`Carla earned ${await read(dep.zelo, "zelos", [addr(carla.publicKey())], A.donor)} Zelos`);

step("3. Gifts below US$ 5 are refused; a gift can also go to one institution");
try { await submit(kp.bruno, invoke(dep.zelo, "donate", [addr(A.bruno), addr(A.bruno), i128(usd(4)), none()])); }
catch { no("US$ 4 refused by the contract (minimum US$ 5)"); }
b0 = await balances();
r = await submit(kp.bruno, invoke(dep.zelo, "donate", [addr(A.bruno), addr(A.bruno), i128(usd(10)), addr(A.institutionC)]));
ok(`Bruno gives 10 straight to C: ${delta(b0, await balances())}`, r.hash);
keep("zelo direct gift", r.hash);

step("4. Voting round: supporters point their Zelos; the contract counts");
let round = await read(dep.zelo, "round", [], A.donor);
if (Number(round.ends_at) * 1000 <= Date.now() + 15_000) {
  // The deploy opened round 1 already; start a fresh one so everyone can vote.
  await submit(relayer, invoke(dep.zelo, "close_round", []));
  round = await read(dep.zelo, "round", [], A.donor);
}
const w = (a, b, c) => vecOf([u32(a), u32(b), u32(c)]);
r = await submit(kp.ana, invoke(dep.zelo, "vote", [addr(A.ana), w(10000, 0, 0)]));
ok(`Ana (${await read(dep.zelo, "zelos", [addr(A.ana)], A.donor)} Zelos) votes 100% A`, r.hash);
keep("vote", r.hash);
r = await submit(relayer, invoke(dep.zelo, "vote", [addr(carla.publicKey()), w(0, 5000, 5000)]), { authSigners: [carla] });
ok("Carla votes 50% B / 50% C (fee sponsored, she signs only her vote)", r.hash);
r = await submit(kp.bruno, invoke(dep.zelo, "vote", [addr(A.bruno), w(0, 0, 10000)]));
ok("Bruno votes 100% C", r.hash);
try { await submit(kp.ana, invoke(dep.zelo, "vote", [addr(A.ana), w(0, 10000, 0)])); } catch { no("Ana cannot vote twice in the same round"); }
try { await submit(relayer, invoke(dep.zelo, "close_round", [])); } catch { no("closing before the round ends is refused"); }

step("5. The round ends; anyone closes it and the contract sets the new split");
round = await read(dep.zelo, "round", [], A.donor);
const wait = Number(round.ends_at) * 1000 - Date.now() + 6000;
if (wait > 0) { console.log(`  · waiting ${Math.round(wait / 1000)} s for round ${round.number} to end`); await sleep(wait); }
r = await submit(relayer, invoke(dep.zelo, "close_round", []));
const split = await read(dep.zelo, "split", [], A.donor);
ok(`round ${round.number} closed by a passer-by: new split ${splitText(split)} (half equal, half by vote)`, r.hash);
keep("round closed, split set by the vote", r.hash);

step("6. The next Pix follows the vote: R$ 275 from Carla");
p = await pixGift(carla, 275);
keep("pix after the vote", p.flush);

step("7. What each institution received so far");
const totals = await read(dep.zelo, "totals", [], A.donor);
for (const i of INST) ok(`institution ${names[i]}: ${fmt(await balance(i))} test USD`);
ok(`${totals[0]} gifts, US$ ${fmt(totals[1])} given, ${totals[2]} supporters; the fund itself holds ${fmt(await balance(dep.zelo))}`);

step("8. AMPARO: Institution A turns part of what it received into one patient's care wallet (100 test USD)");
r = await submit(kp.institutionA, invoke(dep.token, "transfer", [addr(A.institutionA), addr(dep.careWallet), i128(usd(100))]));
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

step("9. The agent tries to refill a medicine with no prescription on file");
await buy("http://localhost:4021", "losartan-50mg-30", A.pharmacy, 12);

step("10. The doctor registers the prescription: only a hash, a value ceiling and 30 days");
const rxDoc = `signed prescription #${randomBytes(4).toString("hex")} (kept in the patient's vault, never on chain)`;
const in30 = Math.floor(Date.now() / 1000) + 30 * 86400;
r = await submit(kp.doctor, invoke(dep.careWallet, "add_prescription", [addr(A.doctor), bytes32(sha(rxDoc)), i128(usd(60)), u64(in30)]));
ok("prescription registered", r.hash);
keep("prescription", r.hash);

step("11. The agent buys the refill over x402; the contract checks every rule");
let h = await buy("http://localhost:4021", "losartan-50mg-30", A.pharmacy, 12);
if (typeof h === "string") keep("x402 refill", h);

step("12. Something more expensive than the prescription allows");
await buy("http://localhost:4021", "omeprazole-20mg-28", A.pharmacy, 50);

step("13. A shop the institution never approved");
await buy("http://localhost:4023", "metformin-850mg-60", A.donor, 9);

step("14. A follow-up consultation at the approved clinic");
h = await buy("http://localhost:4022", "consult-follow-up", A.clinic, 35);
if (typeof h === "string") keep("x402 consult", h);

step("15. A second consultation would pass the clinic's monthly cap (agent skips its own check: the chain refuses)");
await buy("http://localhost:4022", "consult-follow-up", A.clinic, 35, { skipPrecheck: true });

step("16. Exception: an urgent exam at a lab outside the list, signed by 2 approvers");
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

step("17. The patient revokes the consent; the agent stops at once");
r = await submit(kp.patient, invoke(dep.careWallet, "revoke_consent", []));
ok("consent revoked", r.hash);
keep("consent revoked", r.hash);
await buy("http://localhost:4021", "metformin-850mg-60", A.pharmacy, 9);


step("18. Each institution anchors its monthly report: totals only, groups under 10 people never shown");
const report = JSON.stringify({
  institution: "A", period: "current", received_usd: fmt(await balance(A.institutionA)),
  care_paid: { pharmacy: "others (<10 people)", consult: "others (<10 people)" },
  rule: "groups under 10 people are never published",
});
const period = Number(new Date().toISOString().slice(0, 7).replace("-", ""));
try {
  r = await submit(kp.institutionA, invoke(dep.zelo, "anchor_report", [addr(A.institutionA), u32(period), bytes32(sha(report))]));
  ok(`report hash ${sha(report).toString("hex").slice(0, 16)}… anchored for ${period}; it can never be rewritten`, r.hash);
  keep("report anchored", r.hash);
} catch { no(`report for ${period} was already anchored (anchors are immutable)`); }

save(new URL("../deployments/last-demo.json", import.meta.url), { ...record, carla: carla.publicKey(), at: new Date().toISOString() });
console.log("\nDone. Transactions saved to deployments/last-demo.json");
process.exit(0);
