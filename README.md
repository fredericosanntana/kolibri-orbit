# Care Fund

**A donation divider that never holds money, and a care wallet where an AI agent can pay for a patient's care only inside the patient's consent and the institution's rules. Built on Stellar (Soroban + x402).**

Submission for Stellar Hacks: Full Orbit (DoraHacks, December 2026). Everything in this repository was written during the hackathon window. It runs on **Stellar testnet** only.

## The problem

Patient associations and care foundations in Brazil raise small donations and spend them on people who need continuous care: medicines taken every month, follow-up consultations, therapy. Two things break trust today:

1. **Donors cannot see where the money went.** Money sits in an institution's account, gets mixed, and is reported months later in a PDF.
2. **Paying for care is manual.** Someone at the institution approves each purchase by hand, so help arrives late, or the institution hands cash to the family and loses control of what it pays for.

AI agents could do the routine part (refill the monthly medicine, book the follow-up), but nobody should hand an agent a funded account with no limits.

## What we built

Two Soroban contracts, a care agent that pays over **x402**, shops that sell to it, and a transparency panel that reads everything from the chain.

### 1. Divider (`contracts/divisor`)

- A donation goes **from the donor straight to the institutions in the same transaction**. The contract never keeps a balance.
- The split follows a **table decided by a community vote** (for example "half equal, half by vote"). The vote is counted off chain; the council publishes the resulting table **plus the hash of the full tally**.
- A table needs a **quorum of council members** (2 of 3 here) and only takes effect after a **waiting period** (60 s in the demo, days in real life), so anyone can check it before money follows it.
- A donor may also **direct** a donation to one institution. Suspended institutions are skipped automatically.
- Each institution **anchors the hash of its monthly aggregated report** on chain. Once anchored, a period cannot be rewritten.

### 2. Care wallet (`contracts/care_wallet`)

A Soroban **custom account** (`__check_auth`) funded by an institution for one patient. It holds the money; nobody holds a key that can spend it freely.

- The **patient** grants consent to one agent key with a monthly ceiling and an expiry date, and can **revoke it at any time**.
- The **institution** approves payees (a pharmacy, a clinic) with a category and a monthly cap per payee.
- A **verified prescriber** registers a prescription as **a hash, a value ceiling and an expiry**. No medical content goes on chain.
- When the agent signs a payment, the wallet itself checks, in the same transaction: consent active and not expired, the right agent key, the operation is a plain transfer of the care token, the payee is approved, the patient's monthly ceiling, the payee's monthly cap, and, for pharmacies, that a valid prescription still covers the amount (it is consumed as it is used).
- Anything outside the rules (an urgent exam at a lab not on the list) needs **2 of 3 approver signatures** and is published as an **exception event**, so it is auditable.

### 3. Care agent + x402 shops (`app/`)

- `app/services/pharmacy.mjs` is a shop (pharmacy or clinic) protected by `@x402/express`. It lists prices in the test dollar and settles each sale through an x402 facilitator that **sponsors the network fee**: neither the patient nor the agent needs XLM.
- `app/lib/agent.mjs` is the patient's agent: an x402 client whose **payer is the care wallet contract**. It signs the Soroban auth entry with the agent key, and the wallet decides. The agent also asks the wallet (`would_allow`) before signing, so it does not waste a round trip on a payment the chain would refuse, but the contract is the real guard: the demo shows the chain refusing when the agent skips that check.
- `app/services/panel.mjs` + `app/panel/` is a transparency panel. No database: it reads contract views and events from Stellar RPC and links every line to Stellar Expert.

## Live on testnet

Deployed and exercised by `npm run deploy` and `npm run demo` on 2026-12-21.

| Contract | ID |
|---|---|
| Divider | [`CALXH5TO76F4N67PFBPKMHEUAO2RKHUHXXOCAKI7A3IX7U63DL6FSMN6`](https://stellar.expert/explorer/testnet/contract/CALXH5TO76F4N67PFBPKMHEUAO2RKHUHXXOCAKI7A3IX7U63DL6FSMN6) |
| Care wallet #1 | [`CCYNMEGTH4C77KCE36L26KEITFKC5ZLQ2MPE2ZLDQTUM4AILWI33DRDH`](https://stellar.expert/explorer/testnet/contract/CCYNMEGTH4C77KCE36L26KEITFKC5ZLQ2MPE2ZLDQTUM4AILWI33DRDH) |
| Test dollar (SAC) | [`CAFERU5QHT2KJ4D3FP5Y52EUEVVMOW6NWKUFOW5FG75DC5PLJT6C4OBD`](https://stellar.expert/explorer/testnet/contract/CAFERU5QHT2KJ4D3FP5Y52EUEVVMOW6NWKUFOW5FG75DC5PLJT6C4OBD) |

| Step | Transaction |
|---|---|
| Donation, no vote yet: equal split in one tx | [2413249d…](https://stellar.expert/explorer/testnet/tx/2413249d9b8ec1ad9c2cecc1c8b4c8b8b6289edd026e604b5bcb49cb21f5bf8e) |
| Council (2 of 3) publishes the 55/45 table with the tally hash | [64207514…](https://stellar.expert/explorer/testnet/tx/6420751464bbeb990cdec42b16b04d64b0ee0db5d5b07f5319bed8eb7b61adf8) |
| Table applied after the waiting period | [d4422149…](https://stellar.expert/explorer/testnet/tx/d44221495ddf1aa748f9226ddd58880116176c2ca296afd4d729652ab2093688) |
| Donation split by the vote (divider balance stays 0) | [28dd6fbf…](https://stellar.expert/explorer/testnet/tx/28dd6fbfe2eb1fd05a628f1ed13cbd388d0d6fc681513f6f9cd54814bf66c1a2) |
| Institution funds the care wallet | [b30bbcae…](https://stellar.expert/explorer/testnet/tx/b30bbcaeb0fc94b325590a3fe850857c4804003f8ed8ced005928c7812cb09b7) |
| Doctor registers a prescription (hash + ceiling + 30 days) | [abc57fbc…](https://stellar.expert/explorer/testnet/tx/abc57fbc1f60ce563de8b7283d7232c5f047ea02bff17ca986a9b7b49a0fba86) |
| **Agent buys the monthly refill over x402** | [0ad9770c…](https://stellar.expert/explorer/testnet/tx/0ad9770cead5eedd39523dd04f02c4150d8578472fe8127ee795138267dd1fd5) |
| **Agent pays a follow-up consultation over x402** | [7aaaa7ad…](https://stellar.expert/explorer/testnet/tx/7aaaa7ad8e7f98aff2da68f0ee6c7f8eab595f9a6a2685776f8de962535db0fc) |
| Exception to a lab off the list, 2 of 3 approvers | [0d8630cd…](https://stellar.expert/explorer/testnet/tx/0d8630cdf877d21f453a414eb320456e91201f1a29f1475f8c034203d7453a0b) |
| Patient revokes the agent's consent | [53cc3988…](https://stellar.expert/explorer/testnet/tx/53cc39884d78ac48a2558db1ca7500a67a6b16c42283d54a944204b679eda236) |
| Institution anchors its monthly report hash | [9c59deb9…](https://stellar.expert/explorer/testnet/tx/9c59deb927fa1735b57de1b24f428abef501bfe60199d9fb8e3e15c8e1e3e9d9) |

The demo also shows what gets **refused**: applying a table before the waiting period, a refill with no prescription, a purchase above what the prescription allows, a shop the institution never approved, a second consultation above the clinic's monthly cap (refused by the chain itself), and any payment after the patient revokes consent.

## How to run

Requirements: Rust with the `wasm32v1-none` target, Node.js 22+.

```bash
# 1. Contracts: tests and build
rustup target add wasm32v1-none
cargo test                                  # 16 tests
cargo build --release --target wasm32v1-none

# 2. App
cd app
npm install
npm run deploy    # creates and funds testnet accounts (friendbot), issues the test dollar,
                  # deploys both contracts, sets payees, prescriber and consent
npm run demo      # starts 3 shops on :4021-4023 and plays the whole cycle (~2 min)
npm run panel     # transparency panel on http://localhost:4000
```

`deploy` writes the public addresses to `app/deployments/testnet.json` and the testnet secret keys to `app/.secrets.testnet.json` (git-ignored). `demo` saves its transaction hashes to `app/deployments/last-demo.json`.

If `cargo` complains that `stellar-cli` is missing (the soroban-sdk build script checks for it), install it or set `STELLAR_CLI_VERSION=30.1.0`. Behind an HTTP proxy, run Node with `NODE_USE_ENV_PROXY=1` and `NO_PROXY=localhost,127.0.0.1`.

## What is real and what is simulated

Real, on testnet: both contracts and every rule described above, the x402 payments (`@x402/express`, `@x402/fetch`, `@x402/stellar`, exact scheme, fee sponsored), the custom-account authorization, the events and the panel.

Simulated, on purpose:

- **The dollar.** A test asset called `USDC` issued by our own testnet account, not Circle's USDC.
- **The facilitator.** Each shop runs an x402 facilitator in process with a testnet key, instead of a hosted facilitator.
- **The shops, institutions and people.** Fictitious. In production the payees would be verified pharmacies and clinics.
- **The prescription.** The prescriber is a testnet key the institution marks as verified; the hash stands for a digitally signed prescription kept off chain. Checking the real signature (for example ICP-Brasil) happens off chain before registration.
- **The vote.** The tally is counted off chain; only the resulting table and the tally hash go on chain.
- **Delivery and the order itself** are a JSON response.

## Design notes

- **Why a custom account and not an allowance?** An allowance only limits an amount. The wallet's `__check_auth` sees every call the agent's signature would authorize, so it can enforce consent, payee list, two kinds of caps, prescription coverage and expiry in one place, and refuse anything that is not a plain transfer of the care token.
- **x402 with a contract payer.** The x402 Stellar exact scheme already works with a contract address as payer: the client signs the auth entry, the facilitator rebuilds the transaction and pays the fee. Two details we hit: the facilitator's default fee ceiling (50,000 stroops) is too low for a smart account that verifies an ed25519 signature and reads its rules, so the shops raise it; and the facilitator accepts only the token's own `transfer` event in the simulation, so the wallet emits its extra `care_paid` event only for exceptions. Routine care payments stay fully visible as token transfers from the wallet.
- **No patient data on chain.** Addresses are pseudonymous, prescriptions are hashes, reports are aggregated hashes, and the panel shows categories and amounts, never a diagnosis.
- **Nobody holds the pool.** The divider forwards everything in the same transaction, and the care wallet can only pay approved payees under the rules (or with 2 of 3 approvers).

## Repository

```
contracts/divisor       Soroban: vote-weighted divider, quorum + waiting period, report anchoring
contracts/care_wallet   Soroban: custom account with consent, payees, caps, prescriptions, exceptions
app/lib                 RPC helpers, care agent (x402 client paying from the contract)
app/services            x402 shop (pharmacy / clinic) and the transparency panel API
app/scripts             testnet deploy and end-to-end demo
app/panel               panel front end (plain HTML, no build step)
```

## License

MIT, see [LICENSE](LICENSE).
