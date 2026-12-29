// Deploys the whole Care Fund on Stellar testnet with fictitious actors.
// Writes public addresses to deployments/testnet.json and the demo secret
// keys to .secrets.testnet.json (git-ignored, testnet only).
import {
  Keypair, Asset, Operation, fund, submit, invoke, uploadWasm, deployContract,
  addr, i128, u32, u64, sym, bytes32, bool, vecOf, save, DEPLOY_FILE, SECRETS_FILE, contractLink,
} from "../lib/net.mjs";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

// Prefer a fresh local build; fall back to the prebuilt contracts in app/wasm (same source,
// see app/wasm/SHA256SUMS) so the demo also runs on a machine without Rust.
const WASM = (n) => {
  const built = fileURLToPath(new URL(`../../target/wasm32v1-none/release/${n}.wasm`, import.meta.url));
  return existsSync(built) ? built : fileURLToPath(new URL(`../wasm/${n}.wasm`, import.meta.url));
};
const log = (...a) => console.log("•", ...a);

const names = ["issuer", "council1", "council2", "council3", "institutionA", "institutionB", "donor",
  "patient", "doctor", "pharmacy", "clinic", "facilitator", "agent", "approver1", "approver2", "approver3", "lab",
  "institutionC", "anchor", "ana", "bruno", "relayer"];
const kp = Object.fromEntries(names.map((n) => [n, Keypair.random()]));

log("funding test accounts with friendbot");
await Promise.all(names.map(async (n) => {
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp[n].publicKey()}`);
  if (!r.ok) throw new Error(`friendbot failed for ${n}: ${r.status}`);
}));

// A test dollar issued by our own issuer (testnet only, no value).
const USD = new Asset("USDC", kp.issuer.publicKey());
log("issuing test dollar and opening trustlines");
const holders = ["institutionA", "institutionB", "institutionC", "donor", "pharmacy", "clinic", "lab", "anchor", "ana", "bruno"];
for (const n of holders) {
  await submit(kp[n], Operation.changeTrust({ asset: USD }));
}
// The anchor account stands in for a Pix on-ramp's distribution account.
for (const [n, amt] of [["donor", "5000"], ["institutionA", "100"], ["anchor", "100000"], ["ana", "500"], ["bruno", "500"]]) {
  await submit(kp.issuer, Operation.payment({ destination: kp[n].publicKey(), asset: USD, amount: amt }));
}
const sac = await submit(kp.issuer, Operation.createStellarAssetContract({ asset: USD }));
const token = sac.value;
log("test dollar contract", token);

log("uploading contracts");
const divisorHash = await uploadWasm(kp.council1, WASM("divisor"));
const walletHash = await uploadWasm(kp.council1, WASM("care_wallet"));
const zeloHash = await uploadWasm(kp.council1, WASM("zelo"));
const inboxHash = await uploadWasm(kp.council1, WASM("inbox"));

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

// Zelo: minimum US$ 5, 10 Zelos per dollar, vote rounds of 60 s in the demo
// (a quarter in real life). The admin would be a multisig in production.
const usd0 = (n) => BigInt(Math.round(n * 1e7));
const zelo = await deployContract(kp.council1, zeloHash, [
  addr(kp.council1.publicKey()), addr(token), i128(usd0(5)), i128(10n), u64(60),
]);
log("zelo fund", contractLink(zelo));
for (const inst of ["institutionA", "institutionB", "institutionC"]) {
  await submit(kp.council1, invoke(zelo, "add_institution", [addr(kp[inst].publicKey())]));
}
log("3 institutions listed in the Zelo fund");
const inbox = await deployContract(kp.council1, inboxHash, [addr(zelo), addr(token)]);
log("Pix inbox", contractLink(inbox));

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
  token, divisor, careWallet: wallet, zelo, inbox,
  accounts: Object.fromEntries(names.map((n) => [n, kp[n].publicKey()])),
  deployedAt: new Date().toISOString(),
});
save(SECRETS_FILE, Object.fromEntries(names.map((n) => [n, kp[n].secret()])));
log("saved deployments/testnet.json");
