// Small helpers around the Stellar SDK for testnet scripts.
import {
  Keypair, Networks, rpc, TransactionBuilder, Operation, Asset, BASE_FEE,
  Address, xdr, nativeToScVal, scValToNative, hash, contract, authorizeEntry, StrKey,
} from "@stellar/stellar-sdk";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";

export const RPC_URL = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
export const HORIZON_URL = process.env.STELLAR_HORIZON_URL || "https://horizon-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
export const server = new rpc.Server(RPC_URL);

// The public testnet RPC sheds load now and then ("preflight queue full",
// 429/503). Retry those calls a few times with backoff.
const transient = (e) => /retry later|queue full|429|503|ECONNRESET|ETIMEDOUT|socket hang up/i.test(String(e?.message ?? e)) || e?.code === -32004;
for (const m of ["getAccount", "simulateTransaction", "sendTransaction", "getTransaction", "getEvents", "getHealth", "getLatestLedger"]) {
  const orig = server[m].bind(server);
  server[m] = async (...args) => {
    for (let i = 0; ; i++) {
      try {
        const r = await orig(...args);
        if (m === "sendTransaction" && r?.status === "TRY_AGAIN_LATER" && i < 6) { await new Promise((ok) => setTimeout(ok, 1500 * (i + 1))); continue; }
        return r;
      } catch (e) {
        if (!transient(e) || i >= 6) throw e;
        await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
      }
    }
  };
}

const ROOT = new URL("../", import.meta.url);
export const DEPLOY_FILE = new URL("deployments/testnet.json", ROOT);
export const SECRETS_FILE = new URL(".secrets.testnet.json", ROOT);

export function load(file, fallback = {}) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
}
export function save(file, data) {
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}

export async function fund(publicKey) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${publicKey}`);
  if (!r.ok && r.status !== 400) throw new Error(`friendbot ${r.status}`);
}

export const explorer = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;
export const contractLink = (c) => `https://stellar.expert/explorer/testnet/contract/${c}`;

/** Build, simulate, sign (source + extra auth signers) and send one operation. */
export async function submit(source, op, { signers = [], authSigners = [] } = {}) {
  const account = await server.getAccount(source.publicKey());
  let tx = new TransactionBuilder(account, { fee: (Number(BASE_FEE) * 100).toString(), networkPassphrase: PASSPHRASE })
    .addOperation(op).setTimeout(120).build();
  if (isSoroban(tx)) {
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    // Sign non-source auth entries (accounts with keypairs, or custom
    // account contracts through a signing callback).
    if (authSigners.length && sim.result?.auth?.length) {
      const latest = await server.getLatestLedger();
      const signed = [];
      for (const entry of sim.result.auth) {
        const a = credAddress(entry);
        const signer = a && authSigners.find((k) => k.address === a || (k.publicKey && k.publicKey() === a));
        if (!signer) { signed.push(entry); continue; }
        const fn = signer.callback ?? signer;
        signed.push(await authorizeEntry(entry, fn, latest.sequence + 100, PASSPHRASE));
      }
      const op0 = tx.operations[0];
      const tx2 = TransactionBuilder.cloneFrom(tx).clearOperations()
        .addOperation(Operation.invokeHostFunction({ func: op0.func, auth: signed })).build();
      const sim2 = await server.simulateTransaction(tx2);
      if (rpc.Api.isSimulationError(sim2)) throw new Error(sim2.error);
      tx = rpc.assembleTransaction(tx2, sim2).build();
    } else {
      tx = rpc.assembleTransaction(tx, sim).build();
    }
  }
  tx.sign(source, ...signers);
  return send(tx);
}

function isSoroban(tx) {
  return tx.operations.some((o) => o.type === "invokeHostFunction");
}

export function credAddress(entry) {
  const c = entry.credentials;
  const ac = c.type === "sorobanCredentialsAddress" ? c.address
    : c.type === "sorobanCredentialsAddressV2" ? c.addressV2 : null;
  return ac ? Address.fromScAddress(ac.address).toString() : null;
}

export async function send(tx) {
  const res = await server.sendTransaction(tx);
  if (res.status === "ERROR") {
    const r = res.errorResult?.result;
    throw new Error(`send failed: ${r?.type ?? r?.switch?.()?.name ?? JSON.stringify(r ?? res).slice(0, 300)}`);
  }
  for (let i = 0; i < 60; i++) {
    const g = await server.getTransaction(res.hash);
    if (g.status === "SUCCESS") return { hash: res.hash, value: g.returnValue ? scValToNative(g.returnValue) : undefined };
    if (g.status === "FAILED") throw new Error(`tx failed ${res.hash}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`timeout ${res.hash}`);
}

export function invoke(contractId, method, args) {
  return Operation.invokeContractFunction({ contract: contractId, function: method, args });
}

export async function read(contractId, method, args = [], sourcePk) {
  const account = await server.getAccount(sourcePk);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(invoke(contractId, method, args)).setTimeout(30).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return sim.result?.retval ? scValToNative(sim.result.retval) : undefined;
}

export const addr = (a) => new Address(a).toScVal();
export const i128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
export const u32 = (n) => nativeToScVal(n, { type: "u32" });
export const u64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
export const sym = (s) => nativeToScVal(s, { type: "symbol" });
export const bytes32 = (buf) => xdr.ScVal.scvBytes(Buffer.from(buf));
export const bool = (b) => xdr.ScVal.scvBool(b);
export const vecOf = (items) => xdr.ScVal.scvVec(items);
export const none = () => xdr.ScVal.scvVoid();

export async function uploadWasm(source, path) {
  const wasm = readFileSync(path);
  await submit(source, Operation.uploadContractWasm({ wasm }));
  return hash(wasm);
}

export async function deployContract(source, wasmHash, constructorArgs) {
  const r = await submit(source, Operation.createCustomContract({
    address: Address.fromString(source.publicKey()),
    wasmHash,
    salt: randomBytes(32),
    constructorArgs,
  }));
  return r.value;
}

export { Keypair, Asset, Operation, Address, StrKey, xdr, nativeToScVal, scValToNative, contract };
