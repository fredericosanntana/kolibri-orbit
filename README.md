# Kolibri Orbit: Zelo + Amparo

**Zelo** brings money in: gifts from a wallet or **by Pix** are split between care institutions in the same transaction, following a vote that the contract itself counts. **Amparo** takes it out as care: an institution funds a patient's care wallet, and a software agent pays a pharmacy or a clinic over **x402**, only inside the patient's consent and the institution's rules. Built on Stellar (Soroban, custom accounts, x402).

Submission for Stellar Hacks: Full Orbit (DoraHacks, December 2026), by Kolibri Labs. Everything here was written during the hackathon window and runs on **Stellar testnet**.

```
Pix ─▶ anchor ─▶ inbox ─▶ Zelo fund ──(split by the vote)──▶ institutions ─▶ care wallet ─▶ agent pays over x402
         (on-ramp)   (can only       (never holds money)                      (Amparo)        pharmacy / clinic
                      forward)
```

[![CI](https://github.com/fredericosanntana/kolibri-orbit/actions/workflows/ci.yml/badge.svg)](https://github.com/fredericosanntana/kolibri-orbit/actions/workflows/ci.yml)

**Live demo (Stellar testnet): https://orbit-195-200-2-56.sslip.io** opens the guided story, one Kolibri screen per step; the full panel is at https://orbit-195-200-2-56.sslip.io/panel.html (every button is a real testnet transaction; actions are rate limited per visitor).

![Kolibri Orbit panel](docs/panel.png)

## The problem

Patient associations and care foundations in Brazil raise small donations and spend them on people in continuous care: monthly medicines, follow-up consultations, therapy. Two things break trust:

1. **Donors cannot see where the money went.** It sits in an account, gets mixed, and is reported months later in a PDF. Donors also have no say in which institution needs it most.
2. **Paying for care is manual.** Someone approves each purchase by hand, so help arrives late; or the family gets cash and nobody knows what it paid for.

And most Brazilian donors pay by **Pix**, not with a crypto wallet. AI agents could do the routine part (refill the monthly medicine, book the follow-up), but nobody should give an agent a funded account with no limits.

## Who it is for

- **Care institutions** (patient associations and foundations): they get donations without running a fund, a monthly report that can be checked, and a way to pay for a patient's care without approving every purchase by hand.
- **Donors** who give small amounts by Pix: no wallet, no seed phrase, a receipt they can check, and a vote on who gets more.
- **Patients in continuous care** and their families: the monthly medicine and the follow-up get paid on time, by an agent that can only spend inside rules they agreed to and can revoke.
- **Doctors and pharmacies:** the prescription is checked by the wallet before money moves, and a partner pharmacy is paid in seconds over x402.

**Why it can reach them.** Distribution is the hard part of a donation or care product. Kolibri already serves these people today: patients with their Kolibri ID and Cofre, doctors, associations and foundations, with Pix in and out. Orbit adds two flows to an app they already use, not a new crypto app.

## What we built

### Zelo: money in (`contracts/zelo`, `contracts/inbox`)

- **No custody.** A gift moves from the payer straight to the institutions in the same transaction. The fund contract never keeps a balance.
- **Zelos.** Every gift earns Zelos (10 per dollar here). Zelos are a counter inside the contract, **not a token**: they cannot be moved, sold or redeemed. They are voting power, never money.
- **Vote counted on chain.** Supporters point their Zelos at institutions, once per round. When the round ends, **anyone** can close it, and the contract sets the new split: **half equal between active institutions, half by votes**. No council publishes numbers; the contract does the math.
- Minimum gift (US$ 5), gifts straight to one institution, suspended institutions skipped automatically, and each institution anchors the hash of its monthly report, which can never be rewritten.
- **Pix without a wallet.** A Pix lands in one place, but a "community decides" gift has to be split without anyone holding it. The donor pays a Pix to a Stellar anchor (SEP-24 style); the anchor delivers the dollars to the **inbox contract**. The inbox has no owner and no withdraw: its only function, `flush`, gives the whole balance to the Zelo fund, crediting the Zelos to the person who paid the Pix. Whoever runs the relayer can at worst credit Zelos to the wrong person, never take the money. Pix donors get a voting key kept for them, and the fee of their vote is sponsored.

### Amparo: money out (`contracts/care_wallet`)

A Soroban **custom account** (`__check_auth`) that an institution funds for one patient. Nobody holds a key that can spend it freely.

- The **patient** grants consent to one agent key, with a monthly ceiling and an expiry, and can **revoke it at any time**.
- The **institution** approves payees (a pharmacy, a clinic), each with a category and a monthly cap.
- A **verified prescriber** registers a prescription as **a hash, a value ceiling and an expiry**. No medical content goes on chain.
- On every payment the wallet checks, in the same transaction: consent active, right agent key, only a plain transfer of the care token, payee approved, the patient's monthly ceiling, the payee's cap, and for pharmacies a valid prescription that still covers the amount (consumed as it is used).
- Anything outside the rules (an urgent exam at a lab not on the list) needs **2 of 3 approvers** and is published as an **exception** event.

### Agent, shops, anchor and panel (`app/`)

- `services/pharmacy.mjs`: a pharmacy or clinic protected by `@x402/express`, settled by an x402 facilitator that **sponsors the fee**.
- `lib/agent.mjs`: the patient's agent, an x402 client whose **payer is the care wallet contract**. It asks the wallet (`would_allow`) before signing, but the contract is the real guard: the demo shows the chain refusing when the agent skips that check.
- `services/anchor.mjs`: a **simulated** Pix on-ramp in the shape of a Stellar anchor (SEP-24 subset): it shows a Pix QR (valid BR Code format), and a "paid" button stands in for the bank.
- `panel/index.html` (home page): a guided story with one simulated Kolibri app screen per step (give, vote, prescribe, allow, fund, pay, break a rule, exception, proof); every button sends the same real testnet transaction as the panel.
- `services/panel.mjs` + `panel/panel.html`: **the whole product in the browser, no terminal needed**, in the visual language of Kolibri's public Pulso page. Zelo: give by Pix (QR → paid → split, with links), vote with your Zelos, close the round. Amparo: fund the care wallet, register a prescription, let the agent buy over x402 (each item shows whether the wallet would allow it, and "Try anyway" lets you watch the chain refuse), grant or revoke consent, pay an exception with 2 approvers, anchor the monthly report. Every button is a real testnet transaction; everything shown is read from contract views and events, with no database.
- `scripts/demo-council.mjs` + `contracts/divisor`: an earlier variant where a 2-of-3 council publishes the split with a waiting period, kept for comparison.

## Live on testnet

Deployed and exercised by `npm run deploy` and `npm run demo` on 2026-12-28.

| Contract | ID |
|---|---|
| Zelo fund | [`CBAC7OA4ESPVXEYJQDR637DJJNGMU6J36DYSYGIOTRJ4DU5ZHSJYSJ2Q`](https://stellar.expert/explorer/testnet/contract/CBAC7OA4ESPVXEYJQDR637DJJNGMU6J36DYSYGIOTRJ4DU5ZHSJYSJ2Q) |
| Pix inbox | [`CBRJKJFICQT6VNKAYZADCY2Y36U2FX3GEOWY6WGDZYFJYILFQJU3SEKE`](https://stellar.expert/explorer/testnet/contract/CBRJKJFICQT6VNKAYZADCY2Y36U2FX3GEOWY6WGDZYFJYILFQJU3SEKE) |
| Amparo care wallet #1 | [`CCGED6CSQ66F7ICGTNENUSHN3ZSOACBNQZB6YB63FNCYQAI77T3N3KL5`](https://stellar.expert/explorer/testnet/contract/CCGED6CSQ66F7ICGTNENUSHN3ZSOACBNQZB6YB63FNCYQAI77T3N3KL5) |
| Test dollar (SAC) | [`CAXHDV7XCRFZSF37N7QFHYSDXWWHHVBS7BZPG3DTBLZ55PCB3GN7HU6I`](https://stellar.expert/explorer/testnet/contract/CAXHDV7XCRFZSF37N7QFHYSDXWWHHVBS7BZPG3DTBLZ55PCB3GN7HU6I) |

| | Step | Transaction |
|---|---|---|
| Zelo | Ana gives from her wallet: split to 3 institutions in one tx, +300 Zelos | [1f50c2b0…](https://stellar.expert/explorer/testnet/tx/1f50c2b01b2c453cd1c36465994f2a6854de51ab6a66d2dc8ccbe47380d02eb6) |
| Zelo · Pix | Carla pays a Pix: the anchor delivers the dollars to the inbox | [3126e3d2…](https://stellar.expert/explorer/testnet/tx/3126e3d287e61b67a30e9b7afa4daaebce82356d13eff16a04f53dd039f0bc5e) |
| Zelo · Pix | The inbox passes it all to the fund, split, Zelos to Carla | [981c4ae3…](https://stellar.expert/explorer/testnet/tx/981c4ae3928c2c7809f711de2935fb7521114f1c5bbb095770bbdde221781f0f) |
| Zelo | Bruno gives straight to one institution | [c403367c…](https://stellar.expert/explorer/testnet/tx/c403367c0c43a0dfd392933b52252b89a08257c3a32f64c39b4e8a2cd89990c0) |
| Zelo | A supporter votes with her Zelos | [3cbce8a1…](https://stellar.expert/explorer/testnet/tx/3cbce8a10906a71fd89170137c09c47c51bb6ecaa5facbf1259ace9b35e1d209) |
| Zelo | Round closed by anyone; the contract sets the new split (half equal, half by vote) | [28d2cfa4…](https://stellar.expert/explorer/testnet/tx/28d2cfa4c1573e6a59df290a9adb56aafb3aee800610385c90dda546e8e68ae3) |
| Zelo · Pix | The next Pix follows the vote | [19600d99…](https://stellar.expert/explorer/testnet/tx/19600d99217dafab29c63af54ed1382834bb70a0a0781f3108c5600073407f35) |
| Amparo | Institution funds the patient's care wallet | [9b5273f1…](https://stellar.expert/explorer/testnet/tx/9b5273f15c6c81a9ac1c8448f496e7a2bbb2ec6a7b17b4d9f0d2200d749e75e9) |
| Amparo | Doctor registers a prescription (hash + ceiling + 30 days) | [6749d8e9…](https://stellar.expert/explorer/testnet/tx/6749d8e971cbca4e70acf53d1509a2887cd287dfbe0fd75eebe617e349f2330c) |
| Amparo | **Agent buys the monthly refill over x402** | [017fd1c4…](https://stellar.expert/explorer/testnet/tx/017fd1c4ce9ccc75fe06af527c3835665c4a2b5bbde4922f6562b31a3b4b652c) |
| Amparo | **Agent pays a follow-up consultation over x402** | [5780dbb6…](https://stellar.expert/explorer/testnet/tx/5780dbb6cd6054e8e01675b9849e6fb5a73442392b94eaa09efe5e0df941d7f1) |
| Amparo | Exception to a lab off the list, 2 of 3 approvers | [934a7f03…](https://stellar.expert/explorer/testnet/tx/934a7f0353a0b1bc1ff8234a6dfe2b44292aefcf6c3d2e39e930e8833d549cae) |
| Amparo | Patient revokes the agent's consent | [d7af3b5c…](https://stellar.expert/explorer/testnet/tx/d7af3b5c103ed9e13884a935454accccb929ff30b874b1adfc8bd585796ae616) |
| Zelo | Institution anchors its monthly report hash | [010e8aef…](https://stellar.expert/explorer/testnet/tx/010e8aefd9842c41dd29f90d06ac340ad4c5029dbca6fcb7b2625553f9c75281) |

The demo also shows what gets **refused**: a gift under US$ 5, voting twice in a round, closing a round early, a refill with no prescription, a purchase above what the prescription allows, a shop the institution never approved, a second consultation above the clinic's monthly cap (refused by the chain itself), and any payment after the patient revokes consent.

## How to run

**Quick start (no Rust needed), Node.js 22+:**

```bash
git clone https://github.com/fredericosanntana/kolibri-orbit && cd kolibri-orbit/app
npm install
npm start          # first run: deploys your own copy of every contract on testnet (~3 min), then
                   # opens the panel on http://localhost:4000 (shops and Pix anchor start with it)
```

No environment variables or accounts are needed: testnet accounts are created and funded with friendbot. `npm start` uses the prebuilt contracts in `app/wasm/` when there is no local Rust build. Or just open the [live demo](https://orbit-195-200-2-56.sslip.io).

**Full build, with the contract tests** (Rust with the `wasm32v1-none` target):

```bash
rustup target add wasm32v1-none
cargo test                                  # 26 tests
cargo build --release --target wasm32v1-none
cd app && npm install
npm run deploy    # testnet accounts (friendbot), test dollar, all contracts, payees, prescriber, consent
npm run panel     # http://localhost:4000
npm run demo      # optional: the same story as a script, Zelo then Amparo (~4 min)
```

`deploy` writes public addresses to `app/deployments/testnet.json` and testnet secret keys to `app/.secrets.testnet.json` (git-ignored). `demo` saves its transaction hashes to `app/deployments/last-demo.json`.

Stellar RPC keeps contract events for about 7 days, so the activity feed of the deployment above empties after that (balances, splits and reports stay readable). Run `npm run deploy && npm run demo` for a fresh one. If `cargo` asks for `stellar-cli`, install it or set `STELLAR_CLI_VERSION=30.1.0`. Behind an HTTP proxy, run Node with `NODE_USE_ENV_PROXY=1` and `NO_PROXY=localhost,127.0.0.1`.

## Kolibri integration (simulated in this repo)

Kolibri Orbit is built to sit inside **Kolibri** ([kolibrilabs.com.br](https://kolibrilabs.com.br)), a care app already live in Brazil for patients, doctors, care associations and foundations. Kolibri's code is private, so this repo does not include it. Instead, the panel has four **simulated Kolibri app screens** (section "Inside Kolibri") that show where each contract call would sit, and `services/panel.mjs` has a small stand-in for the Kolibri side (`/api/kolibri/*`). Every button on those screens still sends a real testnet transaction.

| In Kolibri today | Its role in Orbit | In this demo |
|---|---|---|
| **Kolibri ID** (passkey accounts) | Holds each donor's Zelo voting key and the patient's consent | Simulated: in the demo the patient allows the agent with one tap standing in for her Kolibri passkey; the patient's testnet key signs on chain |
| **Cofre** (patient vault, opened by permission) | Keeps the signed prescription. Only its SHA-256 fingerprint goes to the care wallet | Simulated Cofre on the demo server. The fingerprint on chain matches the stored document, and the screen checks it with the `prescription` view |
| **Pix wallet** | Donors give from their balance, with no QR and no crypto wallet; in production this is the anchor leg (Pix → dollar to the inbox) | Simulated balance. The Pix goes through our simulated anchor, then the inbox and the fund on testnet |
| **Doctor module** | A verified doctor signs the prescription into the patient's Cofre | Fictitious doctor; her testnet key is the verified prescriber |
| **Foundation panel** | Sees what it received from Zelo, funds care wallets, and publishes the monthly report (totals only, groups under 10 never shown) | Buttons call `token.transfer` and `zelo.anchor_report` with Institution A's key |

**How the real link works.** The Kolibri backend keeps a custodial or passkey-controlled Stellar key per user behind their Kolibri ID. It calls `inbox.flush` after a Pix lands, `zelo.vote` when a donor votes, `care_wallet.add_prescription` when a doctor signs into the Cofre, and `care_wallet.grant_consent` / `revoke_consent` from the patient's screen. Kolibri's x402 checkout for partner pharmacies is the shop side. The contracts here don't change for that. Only the keys move from demo files to Kolibri.

## What is real and what is simulated

Real, on testnet: all four contracts and every rule above, the vote count, the inbox, the x402 payments (`@x402/express`, `@x402/fetch`, `@x402/stellar`, exact scheme, fee sponsored), the custom-account authorization, the events and the panel.

Simulated, on purpose:

- **The Pix.** The anchor is ours and the "paid" button replaces the bank. A real anchor would also authenticate the wallet (SEP-10) and do KYC. Pointing `ANCHOR_URL` at a real one leaves the inbox and the fund unchanged, as long as it can pay a contract address.
- **The dollar.** A test asset called `USDC` issued by our own testnet account, not Circle's USDC. The anchor converts at a fixed rate with no fee.
- **The facilitator.** Each shop runs an x402 facilitator in process.
- **The agent.** It is a plain x402 client that buys when a button or a script asks it to. No AI model is connected in this demo. The care wallet's rules hold for whoever has the agent key, an AI model included.
- **The shops, institutions and people.** Fictitious.
- **Kolibri.** The four app screens and `/api/kolibri/*` stand in for the private Kolibri app (see above).
- **The prescription.** The prescriber is a testnet key the institution marks as verified; the hash stands for a digitally signed prescription kept off chain (for example ICP-Brasil), checked before registration.
- **Admin.** One key lists institutions in the demo; in production that is a multisig.

## From hackathon to product

Kolibri Labs already runs a health app in Brazil for patients, associations, foundations and professionals, with Pix in and out through a licensed partner. What is left to switch this on for real is not code: a Pix anchor partner on Stellar that can deliver to a contract, KYB, and the legal steps for a nonprofit fund. Until then the same app can take Pix straight to an institution's own key and anchor the receipt here.

Path to a pilot: first, Zelo with Pix donations for institutions already on Kolibri (money in, vote, reports). Then Amparo for a small group of patients in continuous care, with partner pharmacies on x402. Each step uses the contracts in this repo unchanged.

## Design notes

- **Custody, twice avoided.** The fund forwards everything in the same transaction, and the inbox can only forward to the fund. The care wallet can only pay approved payees under the rules, or with 2 of 3 approvers.
- **Why a custom account and not an allowance?** An allowance only limits an amount. `__check_auth` sees every call the agent's signature would authorize, so it enforces consent, payee list, two caps, prescription coverage and expiry in one place, and refuses anything that is not a plain transfer of the care token.
- **x402 with a contract payer.** The x402 Stellar exact scheme works with a contract address as payer: the client signs the auth entry, the facilitator rebuilds the transaction and pays the fee. Two details we hit: the default fee ceiling (50,000 stroops) is too low for a smart account that verifies an ed25519 signature, so the shops raise it; and the facilitator accepts only the token's `transfer` event in simulation, so the wallet emits its extra `care_paid` event only for exceptions.
- **The inbox authorizes exactly what the fund will move.** `flush` asks the fund for a `preview` of the split and authorizes those token transfers as the current contract, nothing else.
- **Privacy.** Addresses are pseudonymous, prescriptions and reports are hashes, and published reports only show totals for groups of 10 people or more. In production, care wallets would be per program rather than per patient, for the same reason.

## Repository

```
contracts/zelo          Soroban: Zelo fund, Zelos, vote rounds, split, reports
contracts/inbox         Soroban: Pix inbox that can only forward to the fund
contracts/care_wallet   Soroban: Amparo custom account (consent, payees, caps, prescriptions, exceptions)
contracts/divisor       Soroban: earlier council-published split (variant)
app/lib                 RPC helpers, care agent (x402 client), Pix helpers and relayer
app/services            x402 shop, simulated Pix anchor, panel API
app/scripts             testnet deploy and the end-to-end demos
app/panel               panel front end (plain HTML, no build step)
```

## License

MIT, see [LICENSE](LICENSE).
