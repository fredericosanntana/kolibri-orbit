// The patient's care agent: an x402 client whose payer is the care wallet
// contract. The agent key never holds money; it can only sign payments that
// the wallet's own rules accept.
import { Keypair, nativeToScVal, xdr, authorizeEntry } from "@stellar/stellar-sdk";
import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { read, addr, i128, PASSPHRASE, RPC_URL } from "./net.mjs";

export const ERRORS = {
  1: "no consent from the patient",
  2: "consent expired",
  3: "wrong agent key",
  4: "operation not allowed for the agent",
  5: "payee not approved by the institution",
  6: "payee monthly cap reached",
  7: "patient's monthly cap reached",
  8: "no valid prescription covers this purchase",
  9: "exception needs two approvers",
};

/** CareSig::Agent(Signed { public_key, signature }) as the contract expects. */
export function agentSignature(publicKey, signature) {
  const signed = nativeToScVal(
    { public_key: Buffer.from(publicKey), signature: Buffer.from(signature) },
    { type: { public_key: ["symbol", null], signature: ["symbol", null] } },
  );
  return xdr.ScVal.scvVec([nativeToScVal("Agent", { type: "symbol" }), signed]);
}

/** CareSig::Approvers(Vec<Signed>) with keys sorted, for exceptions. */
export function approversSignature(keypairs, payload) {
  const sorted = [...keypairs].sort((a, b) => Buffer.compare(a.rawPublicKey(), b.rawPublicKey()));
  const items = sorted.map((k) => nativeToScVal(
    { public_key: k.rawPublicKey(), signature: k.sign(Buffer.from(payload)) },
    { type: { public_key: ["symbol", null], signature: ["symbol", null] } },
  ));
  return xdr.ScVal.scvVec([nativeToScVal("Approvers", { type: "symbol" }), xdr.ScVal.scvVec(items)]);
}

/** A signer object for the x402 Stellar client, paying from the care wallet. */
export function careWalletSigner(walletId, agentSecret) {
  const agent = Keypair.fromSecret(agentSecret);
  const callback = async (_preimage, payload) => ({
    signatureScVal: agentSignature(agent.rawPublicKey(), agent.sign(Buffer.from(payload))),
  });
  return {
    address: walletId,
    // Not used for contract payers, required by the interface.
    signAuthEntry: async () => { throw new Error("use authorizeEntry"); },
    authorizeEntry: (entry, _signer, validUntil, passphrase) =>
      authorizeEntry(entry, callback, validUntil, passphrase ?? PASSPHRASE),
  };
}

export function payingFetch(walletId, agentSecret, token, maxPerPayment = 100_0000000n) {
  // The agent also keeps its own client-side guard: only this token, and
  // never more than `maxPerPayment` in one payment. The contract is the
  // real guard; this one just avoids asking for doomed signatures.
  const client = x402Client.fromConfig({
    schemes: [{
      network: "stellar:testnet",
      client: new ExactStellarScheme(careWalletSigner(walletId, agentSecret), { url: RPC_URL }),
    }],
    spendControls: {
      allowedAssets: [{ network: "stellar:testnet", asset: token, maxAmountPerPayment: String(maxPerPayment) }],
    },
  });
  return wrapFetchWithPayment(fetch, client);
}

/** Ask the wallet, before signing, whether a payment would pass its rules. */
export async function precheck(walletId, payTo, amount, sourcePk) {
  const code = await read(walletId, "would_allow", [addr(payTo), i128(amount)], sourcePk);
  return { ok: code === 0, code, reason: ERRORS[code] };
}
