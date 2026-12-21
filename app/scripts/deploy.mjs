// Deploys the whole Care Fund on Stellar testnet with fictitious actors.
// Writes public addresses to deployments/testnet.json and the demo secret
// keys to .secrets.testnet.json (git-ignored, testnet only).
import {
  Keypair, Asset, Operation, fund, submit, invoke, uploadWasm, deployContract,
  addr, i128, u32, u64, sym, bytes32, bool, vecOf, save, DEPLOY_FILE, SECRETS_FILE, contractLink,
} from "../lib/net.mjs";
import { fileURLToPath } from "node:url";

const WASM = (n) => fileURLToPath(new URL(`../../target/wasm32v1-none/release/${n}.wasm`, import.meta.url));
const log = (...a) => console.log("•", ...a);

const names = ["issuer", "council1", "council2", "council3", "institutionA", "institutionB", "donor",
  "patient", "doctor", "pharmacy", "clinic", "facilitator", "agent", "approver1", "approver2", "approver3", "lab"];
const kp = Object.fromEntries(names.map((n) => [n, Keypair.random()]));

log("funding test accounts with friendbot");
await Promise.all(names.map(async (n) => {
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp[n].publicKey()}`);
  if (!r.ok) throw new Error(`friendbot failed for ${n}: ${r.status}`);
}));

// A test dollar issued by our own issuer (testnet only, no value).
const USD = new Asset("USDC", kp.issuer.publicKey());
log("issuing test dollar and opening trustlines");
const holders = ["institutionA", "institutionB", "donor", "pharmacy", "clinic", "lab"];
for (const n of holders) {
  await submit(kp[n], Operation.changeTrust({ asset: USD }));
}
for (const [n, amt] of [["donor", "5000"], ["institutionA", "100"]]) {
  await submit(kp.issuer, Operation.payment({ destination: kp[n].publicKey(), asset: USD, amount: amt }));
}
const sac = await submit(kp.issuer, Operation.createStellarAssetContract({ asset: USD }));
const token = sac.value;
log("test dollar contract", token);

log("uploading contracts");
const divisorHash = await uploadWasm(kp.council1, WASM("divisor"));
const walletHash = await uploadWasm(kp.council1, WASM("care_wallet"));

const council = ["council1", "council2", "council3"].map((n) => kp[n]);
const divisor = await deployContract(kp.council1, divisorHash, [
  vecOf(council.map((k) => addr(k.publicKey()))), u32(2), u64(60), addr(token),
]);
log("divisor", contractLink(divisor));

const quorum = [kp.council1, kp.council2];
const quorumArg = vecOf(quorum.map((k) => addr(k.publicKey())));
for (const inst of ["institutionA", "institutionB"]) {
  await submit(kp.council1, invoke(divisor, "add_institution", [quorumArg, addr(kp[inst].publicKey())]), { authSigners: [kp.council2] });
}
log("institutions approved by 2 of 3 council members");

const approvers = ["approver1", "approver2", "approver3"].map((n) => kp[n]);
const approverKeys = vecOf(approvers.map((k) => k.rawPublicKey()).sort(Buffer.compare).map(bytes32));
const wallet = await deployContract(kp.institutionA, walletHash, [
  addr(kp.institutionA.publicKey()), addr(kp.patient.publicKey()), addr(token), approverKeys, u32(2),
]);
log("care wallet", contractLink(wallet));

// Institution rules: who may be paid, how much per month, prescription needed.
const usd = (n) => BigInt(Math.round(n * 1e7));
await submit(kp.institutionA, invoke(wallet, "set_payee", [addr(kp.pharmacy.publicKey()), sym("pharmacy"), i128(usd(80)), bool(true)]));
await submit(kp.institutionA, invoke(wallet, "set_payee", [addr(kp.clinic.publicKey()), sym("consult"), i128(usd(60)), bool(false)]));
await submit(kp.institutionA, invoke(wallet, "set_prescriber", [addr(kp.doctor.publicKey()), bool(true)]));
log("payees and prescriber set");

// Patient consent to the care agent: US$ 100 a month, 90 days.
const in90 = Math.floor(Date.now() / 1000) + 90 * 86400;
await submit(kp.patient, invoke(wallet, "grant_consent", [bytes32(kp.agent.rawPublicKey()), i128(usd(100)), u64(in90)]));
log("patient consent granted to the agent");

save(DEPLOY_FILE, {
  network: "stellar:testnet",
  token, divisor, careWallet: wallet,
  accounts: Object.fromEntries(names.map((n) => [n, kp[n].publicKey()])),
  deployedAt: new Date().toISOString(),
});
save(SECRETS_FILE, Object.fromEntries(names.map((n) => [n, kp[n].secret()])));
log("saved deployments/testnet.json");
