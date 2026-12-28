// Gives the live demo room to breathe: higher monthly caps for the patient's consent and the
// approved pharmacy, so visitors can keep buying. The clinic keeps its low cap and the
// prescription keeps its 60.00 ceiling, so refusals are still easy to see.
import { Keypair, submit, invoke, load, DEPLOY_FILE, SECRETS_FILE, addr, sym, i128, u64, bool, bytes32 } from "../lib/net.mjs";
const dep = load(DEPLOY_FILE), sec = load(SECRETS_FILE), A = dep.accounts;
const kp = (n) => Keypair.fromSecret(sec[n]);
const units = (n) => BigInt(Math.round(n * 1e7));
await submit(kp("institutionA"), invoke(dep.careWallet, "set_payee", [addr(A.pharmacy), sym("pharmacy"), i128(units(1000)), bool(true)]));
console.log("pharmacy cap: 1000.00 a month");
const in90 = Math.floor(Date.now() / 1000) + 90 * 86400;
await submit(kp("patient"), invoke(dep.careWallet, "grant_consent", [bytes32(kp("agent").rawPublicKey()), i128(units(1000)), u64(in90)]));
console.log("patient consent: 1000.00 a month for 90 days");
