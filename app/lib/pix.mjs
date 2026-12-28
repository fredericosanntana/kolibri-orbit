// Pix helpers: the BR Code (EMV "copia e cola" payload) and the relayer
// that turns a paid Pix into a split donation through the inbox contract.
import { createHash } from "node:crypto";
import { submit, invoke, addr, bytes32, none, load, DEPLOY_FILE } from "./net.mjs";

const field = (id, value) => `${id}${String(value.length).padStart(2, "0")}${value}`;

function crc16(payload) {
  let crc = 0xffff;
  for (const ch of Buffer.from(payload, "utf8")) {
    crc ^= ch << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** A dynamic-looking Pix BR Code with amount and txid (demo key, not payable). */
export function brCode({ key, amountBrl, txid, name = "CARE FUND ANCHOR", city = "SAO PAULO" }) {
  const account = field("00", "br.gov.bcb.pix") + field("01", key);
  const payload =
    field("00", "01") +
    field("26", account) +
    field("52", "0000") +
    field("53", "986") +
    field("54", amountBrl.toFixed(2)) +
    field("58", "BR") +
    field("59", name.slice(0, 25)) +
    field("60", city.slice(0, 15)) +
    field("62", field("05", txid.slice(0, 25))) +
    "6304";
  return payload + crc16(payload);
}

export const sha256 = (s) => createHash("sha256").update(s).digest();

/**
 * Starts a Pix donation at a SEP-24 style anchor: the anchor will deliver the
 * dollars to the inbox contract once the Pix is paid.
 */
export async function startPixDeposit(anchorUrl, amountBrl) {
  const dep = load(DEPLOY_FILE);
  const r = await fetch(`${anchorUrl}/sep24/transactions/deposit/interactive`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ asset_code: "USDC", account: dep.inbox, amount: String(amountBrl) }),
  });
  if (!r.ok) throw new Error(`anchor refused the deposit: ${r.status}`);
  return r.json(); // { type, id, url }
}

export async function anchorTransaction(anchorUrl, id) {
  const r = await fetch(`${anchorUrl}/sep24/transaction?id=${encodeURIComponent(id)}`);
  return (await r.json()).transaction;
}

export async function waitCompleted(anchorUrl, id, timeoutMs = 10 * 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const t = await anchorTransaction(anchorUrl, id);
    if (t.status === "completed") return t;
    if (t.status === "error" || t.status === "expired") throw new Error(`anchor transaction ${t.status}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("Pix not paid in time");
}

/**
 * Relayer step: give the inbox balance to the Zelo fund for `supporter`.
 * Anyone can do this; the relayer only chooses who gets the Zelos.
 */
export async function flushInbox(relayer, supporter, anchorTxId, to = null) {
  const dep = load(DEPLOY_FILE);
  return submit(relayer, invoke(dep.inbox, "flush", [
    addr(supporter), to ? addr(to) : none(), bytes32(sha256(`anchor:${anchorTxId}`)),
  ]));
}
