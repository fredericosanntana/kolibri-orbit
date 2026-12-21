// A pharmacy (or clinic) that sells to care agents over x402.
// The shop needs nothing new: it lists prices, gets paid in a test dollar on
// Stellar and receives an order. A local facilitator settles the payment and
// sponsors the network fee, so neither the patient nor the agent needs XLM.
//
//   node services/pharmacy.mjs pharmacy 4021
//   node services/pharmacy.mjs clinic 4022
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { x402Facilitator } from "@x402/core/facilitator";
import { ExactStellarScheme as ServerScheme } from "@x402/stellar/exact/server";
import { ExactStellarScheme as FacilitatorScheme } from "@x402/stellar/exact/facilitator";
import { createEd25519Signer } from "@x402/stellar";
import { load, DEPLOY_FILE, SECRETS_FILE, RPC_URL, HORIZON_URL } from "../lib/net.mjs";

const role = process.argv[2] || "pharmacy";
const port = Number(process.argv[3] || (role === "pharmacy" ? 4021 : 4022));
const payToOverride = process.argv[4]; // used in the demo to run an unapproved shop

const dep = load(DEPLOY_FILE);
const sec = load(SECRETS_FILE);
const payTo = payToOverride || dep.accounts[role];

const CATALOG = {
  pharmacy: [
    { sku: "losartan-50mg-30", name: "Losartan 50 mg, 30 tablets", price: "12" },
    { sku: "metformin-850mg-60", name: "Metformin 850 mg, 60 tablets", price: "9" },
    { sku: "omeprazole-20mg-28", name: "Omeprazole 20 mg, 28 capsules", price: "50" },
  ],
  clinic: [
    { sku: "consult-follow-up", name: "Follow-up consultation", price: "35" },
    { sku: "therapy-session", name: "Psychotherapy session", price: "30" },
  ],
}[role] ?? [];

const facilitator = new x402Facilitator().register(
  "stellar:testnet",
  new FacilitatorScheme([createEd25519Signer(sec.facilitator, "stellar:testnet")], {
    rpcConfig: { url: RPC_URL, horizonUrl: HORIZON_URL },
    // A care wallet is a smart account: checking its rules (consent, caps,
    // prescription, ed25519 signature) costs more than a plain transfer.
    maxTransactionFeeStroops: 2_000_000,
  }),
);
const resourceServer = new x402ResourceServer(facilitator)
  .register("stellar:testnet", new ServerScheme());

const routes = {};
for (const item of CATALOG) {
  routes[`POST /buy/${item.sku}`] = {
    accepts: [{
      scheme: "exact",
      network: "stellar:testnet",
      payTo,
      price: { amount: String(BigInt(Math.round(Number(item.price) * 1e7))), asset: dep.token },
      maxTimeoutSeconds: 120,
    }],
    description: `${item.name} (${role})`,
  };
}

const app = express();
app.use(express.json());
app.get("/catalog", (_req, res) => res.json({ shop: role, payTo, currency: "test USD", items: CATALOG }));
app.use(paymentMiddleware(routes, resourceServer));

let n = 0;
app.post("/buy/:sku", (req, res) => {
  const item = CATALOG.find((i) => i.sku === req.params.sku);
  n += 1;
  // A real pharmacy would now check the signed prescription in the patient's
  // vault (shared by permission) and schedule the delivery.
  res.json({ order: `${role.toUpperCase()}-${String(n).padStart(4, "0")}`, item: item.name, status: "paid, preparing delivery" });
});

app.listen(port, () => console.log(`${role} listening on :${port}, payTo ${payTo}`));
