// Guided story: one Kolibri app screen at a time, each with one action that sends a real
// Stellar testnet transaction through the same endpoints as the full panel. Kolibri parts are simulated.
const $ = (s) => document.querySelector(s);
const q = new URLSearchParams(location.search);
if (q.has("rec")) document.body.classList.add("rec");
const money = (n) => Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const post = async (u, b = {}) => { const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return r.json(); };
const state = async () => (await fetch("/api/state")).json();
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const txLink = (l, t = "See it on Stellar") => l ? `<a class="tx" href="${esc(l)}" target="_blank" rel="noopener">${esc(t)} ↗</a>` : "";
const ICON = {
  sig: '<svg width="18" height="12" viewBox="0 0 18 12" fill="#E8EDE7"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>',
  wifi: '<svg width="16" height="12" viewBox="0 0 16 12" fill="none" stroke="#E8EDE7" stroke-width="2" stroke-linecap="round"><path d="M1.5 4.2a9.5 9.5 0 0 1 13 0"/><path d="M4 7a6 6 0 0 1 8 0"/><circle cx="8" cy="10" r="1.2" fill="#E8EDE7" stroke="none"/></svg>',
  bat: '<svg width="26" height="12" viewBox="0 0 26 12"><rect x=".5" y=".5" width="22" height="11" rx="3.2" fill="none" stroke="#E8EDE7" opacity=".6"/><rect x="2" y="2" width="17" height="8" rx="2" fill="#E8EDE7"/><rect x="23.5" y="4" width="1.8" height="4" rx=".9" fill="#E8EDE7" opacity=".6"/></svg>',
  home: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z"/></svg>',
  help: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/><path d="M19 19a4 4 0 0 1-4 3h-2"/></svg>',
  qr: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"><rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.5"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.5"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.5"/><path d="M14 14h3v3h-3zM17 17h3.5v3.5M14 20.5h3"/></svg>',
};
const head = (icon, app, role, lbl, big, sub) => `<div class="top"></div><div class="status"><span>9:41</span><span class="ic">${ICON.sig}${ICON.wifi}${ICON.bat}</span></div>
  <div class="hd"><img class="bird" src="brand/pulso-beija-flor.png" alt=""><div class="nav2"><span class="rb"><img src="brand/${icon}" alt=""></span><span class="eyb">${app} · ${role}</span></div>
  <p class="lbl" style="text-transform:none;letter-spacing:0;font:500 14px Inter;color:#CFE6D8">${lbl}</p><p class="big" id="big">${String(big).replace(/^R\$ /, "<small>R$</small>")}</p><p class="sub">${sub}</p></div>`;
const tabbar = `<div class="tabbar"><div class="on">${ICON.home}Home</div><span class="qr">${ICON.qr}</span><div>${ICON.help}Support</div></div>`;
const recent = (S, kinds, title = "Recent activity") => { const f = S.feed.filter((x) => kinds.includes(x.kind)).slice(0, 2);
  return f.length ? `<div class="recent"><h4>${title}<a>See all</a></h4><div class="card">${f.map((x) => `<div class="row"><span class="tile">${x.kind === "care" ? "Rx" : x.kind === "pix" || x.kind === "gift" ? "R$" : "✓"}</span><div class="t"><b>${esc(x.text).slice(0, 48)}</b><span>${new Date(x.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · testnet</span></div></div>`).join("")}</div></div>` : ""; };
const result = (id, h, p, cls = "okc") => `<div class="card res ${cls}" id="${id}"><h3><span class="dot">${cls.includes("refused") ? "✕" : "✓"}</span><span class="rh">${h}</span></h3><p class="rp">${p}</p><span class="rl"></span></div>`;
function show(id, h, p, link) { const r = $("#" + id); if (h) r.querySelector(".rh").textContent = h; if (p) r.querySelector(".rp").textContent = p; r.querySelector(".rl").innerHTML = txLink(link); r.classList.add("show");
  const L = document.getElementById("lasttx"); if (L) L.innerHTML = link ? `This step's transaction: <a href="${esc(link)}" target="_blank" rel="noopener">open on stellar.expert ↗</a>` : esc(r.querySelector(".rh").textContent);
  state().then((S) => { const c = CH[cur]; const lv = document.querySelector("#chain .live"); if (c && lv) lv.innerHTML = c.live(S).map(([a, b]) => `<div class="kv"><span>${esc(a)}</span><b>${esc(b)}</b></div>`).join(""); }).catch(() => {}); }
const wait = (on, t = "Sending to Stellar testnet…") => { const w = $("#wait"); w.textContent = t; w.classList.toggle("show", on); };
window.STORY = { clicked: 0, done: 0 };
const mark = (k) => { window.STORY[k] = performance.now(); };

const SCREENS = {
  refused: {
    t: "Break a rule", x: "The care agent tries to buy from a pharmacy the foundation never approved, and skips its own check. The care wallet itself refuses, on chain.",
    html: (S) => head("icon-192.png", "Kolibri", "Care agent", "Care wallet · @amparo", money(S.care.balance), "paid by Institution A · fictitious patient") + `
    <div class="body"><div class="card"><h3 style="margin-bottom:10px">Order</h3>
      <div class="row"><span class="tile">Rx</span><div class="t"><b>Metformin 850 mg, 60 tablets</b><span>Pharmacy not on the list</span></div><span class="v">9.00</span></div>
      <p style="margin:6px 0 14px"><span class="pill red">Payee not approved</span></p>
      <button class="btn dark" id="act">Pay anyway</button></div>
      <p class="wait" id="wait"></p>${result("r", "Refused by the wallet", "", "refused")}${recent(S, ["care", "exception"])}</div>${tabbar}`,
    run: async () => { const r = await post("/api/amparo/buy", { sku: "metformin-850mg-60", force: true });
      show("r", r.refused === "chain" ? "Refused by the wallet, on chain" : "Not paid", r.refused === "chain" ? "The care wallet's own check: this payee was never approved by the institution. No money moved." : (r.text || r.error)); },
  },
  donor: {
    t: "1 · Give", x: "Lucas gives R$ 110 from his Kolibri balance by Pix. A simulated anchor turns it into test dollars; the inbox and the Zelo fund split it on chain.",
    html: (S) => head("carteira-icon-192.png", "Kolibri", "Donor", "Balance in reais · @lucas", "R$ 1,250.00", "simulated Kolibri balance") + `
    <div class="body"><div class="card"><h3>Give to care · community decides</h3><p>Split between care institutions by the donors' vote.</p>
      <div class="chips" style="margin-top:14px"><b>R$ 55</b><b class="on">R$ 110</b><b>R$ 275</b></div>
      <button class="btn" id="act">Give R$ 110 with Pix</button><p class="note2">No QR code, no crypto wallet.</p></div>
      <p class="wait" id="wait"></p>${result("r", "", "")}${recent(S, ["gift", "pix", "part"])}</div>${tabbar}`,
    run: async () => { const job = await post("/api/kolibri/give", { handle: "@lucas", brl: 110 }); if (job.error) throw new Error(job.error);
      wait(true, "Pix paid · dollars on their way to the inbox…");
      for (let i = 0; i < 90; i++) { await new Promise((r) => setTimeout(r, 1500)); const j = await (await fetch(`/api/pix/${job.id}`)).json();
        if (j.status === "done") { const S = await state(); const inst = S.zelo.institutions.map((x) => `${x.name} ${x.percent}%`).join(" · ");
          show("r", "R$ 110 reached 3 care institutions", `Split in one transaction: ${inst}. The fund kept nothing. +${j.zelos || ""} Zelos to vote.`, j.flushTx && `https://stellar.expert/explorer/testnet/tx/${j.flushTx}`); return; }
        if (String(j.status).startsWith("failed")) throw new Error(j.status); } },
  },
  vote: {
    t: "2 · Vote", x: "Lucas points his Zelos at an institution. Zelos are a counter inside the contract, not money. Half the split is equal, half follows the votes.",
    html: (S) => head("carteira-icon-192.png", "Kolibri", "Donor", "Zelos · voting power", (S.zelo.people.find((p) => p.name === "@lucas")?.zelos ?? 0).toLocaleString("en-US"), "cannot be sold or moved · round #" + S.zelo.round.number) + `
    <div class="body"><div class="card"><h3 style="margin-bottom:10px">Split now · half equal, half by vote</h3>
      ${S.zelo.institutions.map((i, k) => `<div class="row"><span class="tile">${"ABC"[k]}</span><div class="t"><b>${esc(i.name)}</b><div class="bar"><s style="width:${i.percent}%"></s></div></div><span class="v">${i.percent}%</span></div>`).join("")}
      <button class="btn" id="act" style="margin-top:10px">Vote for Institution B</button></div>
      <p class="wait" id="wait"></p>${result("r", "", "")}${recent(S, ["round", "vote", "gift"])}</div>${tabbar}`,
    run: async () => { await post("/api/close-round").catch(() => {}); const r = await post("/api/vote", { name: "@lucas", weights: [0, 10000, 0] });
      if (r.error) show("r", "Vote not counted", r.error, null); else show("r", "Vote counted by the contract", "When the round closes, anyone can close it and the contract sets the new split.", r.link); },
  },
  doctor: {
    t: "3 · Prescribe", x: "A verified doctor signs the prescription into the patient's Cofre. Only its fingerprint, a ceiling and an expiry go on chain.",
    html: (S) => head("medico-icon-192.png", "Kolibri Médico", "Doctor", "Patient", "@amparo", "shared her Cofre with Dr. Helena Prado · fictitious") + `
    <div class="body"><div class="card"><h3 style="margin-bottom:10px">New prescription</h3>
      <div class="row"><span class="tile">Rx</span><div class="t"><b>Losartan 50 mg</b><span>1 tablet a day · continuous use</span></div></div>
      <div class="row"><span class="tile">⌛</span><div class="t"><b>Up to 60.00 · 30 days</b><span>ceiling and expiry the wallet enforces</span></div></div>
      <button class="btn" id="act" style="margin-top:10px">Sign into her Cofre</button></div>
      <p class="wait" id="wait"></p>${result("r", "", "")}${recent(S, ["rx"])}</div>${tabbar}`,
    run: async () => { const r = await post("/api/amparo/prescription"); const K = await (await fetch("/api/kolibri")).json();
      show("r", "In her Cofre. Fingerprint on chain.", `sha256 ${String(K.cofre?.[0]?.hash || "").slice(0, 16)}… · ceiling 60.00 · 30 days. No medical content on chain.`, r.link); },
  },
  patient: {
    t: "4 · Allow", x: "The patient allows her care agent with a passkey in the Kolibri app, up to a monthly cap. She can revoke it at any time.",
    html: (S) => head("icon-192.png", "Kolibri", "Patient", "Care wallet", money(S.care.balance), "@amparo · paid by Institution A") + `
    <div class="body"><div class="card"><h3 style="margin-bottom:10px">Care agent</h3><h3 id="ag">${S.care.consent.active ? "Allowed" : "Not allowed"}</h3><p>A plain software client that buys her monthly medicine. It can only spend inside the wallet's rules.</p>
      <div class="checks" style="margin-top:12px"><div><i>✓</i>Only approved pharmacies and clinics</div><div><i>✓</i>Only what the prescription covers</div><div><i>✓</i>Up to 1,000.00 a month</div></div>
      <button class="btn" id="act">Allow with passkey</button></div>
      <p class="wait" id="wait"></p>${result("r", "", "")}${recent(S, ["consent", "care"])}</div>${tabbar}`,
    before: async () => { await post("/api/amparo/consent", { active: false }).catch(() => {}); },
    run: async () => { let pk = null; try { pk = await passkey(); } catch {} const r = await post("/api/amparo/consent", { active: true, passkey: pk });
      $("#ag").textContent = "Allowed · up to 1,000.00 a month"; $("#act").textContent = "Revoke"; $("#act").className = "btn dark";
      show("r", "Allowed with her passkey", "Consent is on the care wallet for 90 days. One tap revokes it.", r.link); },
  },
  foundation: {
    t: "5 · Fund", x: "The foundation moves part of what it received from Zelo into the patient's care wallet.",
    html: (S) => head("fundacao-icon-192.png", "Kolibri Fundação", "Foundation", "Received from Zelo", money(S.care.institutionBalance), "@institution-a · the fund never held it") + `
    <div class="body"><div class="card"><h3 style="margin-bottom:10px">Amparo program</h3>
      <div class="row"><span class="tile">♥</span><div class="t"><b>Care wallet · @amparo</b><span>patient #1 · fictitious</span></div><span class="v" id="cw">${money(S.care.balance)}</span></div>
      <button class="btn" id="act" style="margin-top:10px">Fund the care wallet · 50.00</button></div>
      <p class="wait" id="wait"></p>${result("r", "", "")}${recent(S, ["care", "part"])}</div>${tabbar}`,
    run: async () => { const r = await post("/api/amparo/fund", { amount: 50 }); const S = await state(); $("#cw").textContent = money(S.care.balance); $("#big").textContent = money(S.care.institutionBalance);
      show("r", r.ok ? "50.00 in her care wallet" : "Not moved", r.ok ? "Only the care agent can spend it, and only inside the rules." : r.text, r.link); },
  },
  agent: {
    t: "6 · Pay for care", x: "The care agent buys the monthly medicine over x402. The care wallet, a Soroban custom account, checks consent, prescription, pharmacy and caps before any money moves.",
    html: (S) => head("icon-192.png", "Kolibri", "Care agent", "Care wallet · @amparo", money(S.care.balance), "the wallet is the payer") + `
    <div class="body"><div class="card"><h3 style="margin-bottom:10px">Monthly refill · x402 checkout</h3>
      <div class="row"><span class="tile">Rx</span><div class="t"><b>Losartan 50 mg, 30 tablets</b><span>Pharmacy (approved)</span></div><span class="v">12.00</span></div>
      <div class="checks"><div><i>✓</i>Consent active</div><div><i>✓</i>Prescription covers it</div><div><i>✓</i>Pharmacy approved</div><div><i>✓</i>Inside the monthly caps</div></div>
      <button class="btn" id="act">Agent buys · pay over x402</button></div>
      <p class="wait" id="wait"></p>${result("r", "", "")}${recent(S, ["care"])}</div>${tabbar}`,
    before: async () => { const S = await state(); if (!S.care.consent.active) await post("/api/amparo/consent", { active: true }); },
    run: async () => { const r = await post("/api/amparo/buy", { sku: "losartan-50mg-30" }); const S = await state(); $("#big").textContent = money(S.care.balance);
      show("r", r.ok ? "Paid over x402" : "Not paid", r.ok ? "12.00 from the care wallet to the pharmacy. The fee was sponsored." : (r.text || r.error), r.link); },
  },
  exception: {
    t: "7 · Exception", x: "An urgent exam at a lab off the list can still be paid if 2 of 3 approvers sign. It is published as an exception.",
    html: (S) => head("fundacao-icon-192.png", "Kolibri Fundação", "Foundation", "Outside the rules", "2 of 3", "approvers sign, publicly") + `
    <div class="body"><div class="card"><h3 style="margin-bottom:10px">Urgent exam · lab not on the list</h3>
      <div class="row"><span class="tile">Lab</span><div class="t"><b>Urgent exam</b><span>Lab (not approved)</span></div><span class="v">20.00</span></div>
      <div class="checks"><div><i>✓</i>Approver 1 signed</div><div><i class="x">–</i>Approver 2</div><div><i>✓</i>Approver 3 signed</div></div>
      <button class="btn" id="act">Pay the exception</button></div>
      <p class="wait" id="wait"></p>${result("r", "", "")}${recent(S, ["exception", "care"])}</div>${tabbar}`,
    run: async () => { const r = await post("/api/amparo/exception"); show("r", r.ok ? "Paid and published" : "Not paid", r.ok ? "Published as an exception event anyone can check." : (r.text || r.error), r.link); },
  },
  proof: {
    t: "Public proof", x: "Every step above is a real testnet transaction with a public link.",
    html: (S) => head("icon-192.png", "Kolibri", "Public report", "On chain", String(S.zelo.gifts + " gifts"), `${money(S.zelo.given)} given · fund holds ${money(S.zelo.fundBalance)}`) + `
    <div class="body"><div class="card"><h3 style="margin-bottom:10px">Everything that happened</h3>
      ${S.feed.slice(0, 7).map((f) => `<div class="row"><span class="tile">${esc(f.kind).slice(0, 3).toUpperCase()}</span><div class="t"><b style="font-size:13.5px">${esc(f.text)}</b></div>${f.link ? `<a class="tx" style="margin:0" href="${esc(f.link)}" target="_blank" rel="noopener">tx ↗</a>` : ""}</div>`).join("")}
    </div></div>${tabbar}`,
  },
};

// Right column: what the contract does in each step, with live numbers read from the chain.
const CH = {
  donor: { c: "inbox → zelo", f: "anchor pays inbox · inbox.flush() → zelo.donate()", k: ["The Pix anchor (simulated) pays test dollars to the inbox contract", "The inbox can only pass money to the Zelo fund", "Zelo splits it at once by the current percentages", "The fund keeps nothing, and the donor gets Zelos to vote"], live: (S) => [["Gifts so far", S.zelo.gifts], ["Given in total", money(S.zelo.given)], ["Held by the fund", money(S.zelo.fundBalance)]] },
  vote: { c: "zelo", f: "zelo.vote(weights) · zelo.close_round()", k: ["Zelos are a counter inside the contract, not a token", "Half of the split is equal, half follows the votes", "Anyone can close a round when it ends", "The new split is set by the contract, not by us"], live: (S) => [["Round", "#" + S.zelo.round.number], ...S.zelo.institutions.map((i) => [i.name, i.percent + "%"])] },
  doctor: { c: "care_wallet", f: "care_wallet.add_prescription(hash, cap, expiry)", k: ["Only a verified prescriber can add a prescription", "Only a sha256 fingerprint goes on chain, never the content", "It carries a spending ceiling and an expiry", "The prescription itself stays in the patient's Cofre"], live: (S) => [["Approved payees", S.care.payees.length], ["Spent this month", money(S.care.spentThisMonth)]] },
  patient: { c: "care_wallet", f: "care_wallet.grant_consent(agent, cap, expiry)", k: ["The patient allows one care agent", "Monthly cap and an expiry are stored on chain", "She can revoke it at any time", "Without consent the wallet refuses every payment"], live: (S) => [["Consent", S.care.consent.active ? "active" : "not active"], ["Care wallet", money(S.care.balance)]] },
  foundation: { c: "token → care_wallet", f: "token.transfer(institution → care_wallet)", k: ["The foundation spends what it received from Zelo", "Money goes into the patient's own care wallet", "From here only the care agent can spend it", "And only inside the wallet's rules"], live: (S) => [["Foundation (Institution A)", money(S.care.institutionBalance)], ["Care wallet", money(S.care.balance)]] },
  agent: { c: "care_wallet (custom account)", f: "x402 payment → care_wallet.__check_auth()", k: ["The pharmacy asks for payment over x402", "The care wallet is a Soroban custom account: it signs only if the rules pass", "Checks consent, prescription, approved payee and monthly caps", "The network fee is sponsored"], live: (S) => [["Care wallet", money(S.care.balance)], ["Spent this month", money(S.care.spentThisMonth)]] },
  refused: { c: "care_wallet (custom account)", f: "__check_auth() → refused", k: ["The agent skips its own check on purpose", "The care wallet still runs __check_auth on chain", "The payee was never approved, so it refuses", "No money moves; a bug in the agent cannot spend"], live: (S) => [["Care wallet", money(S.care.balance)]] },
  exception: { c: "care_wallet", f: "__check_auth() with 2 of 3 approver signatures", k: ["Outside the rules, 2 of 3 approvers must sign", "The payment is published as an exception event", "Anyone can audit every exception", "No health data on chain, only amounts and roles"], live: (S) => [["Care wallet", money(S.care.balance)]] },
  proof: { c: "all contracts", f: "events read straight from Stellar testnet", k: ["Every step you ran is a real testnet transaction", "This page reads contract views and events, no database", "People are fictitious; Kolibri screens are simulated", "Testnet only; no patient data on chain"], live: (S) => [["Gifts", S.zelo.gifts], ["Given", money(S.zelo.given)], ["Supporters", S.zelo.supporters]] },
};
const CNAME = { zelo: "Zelo fund", inbox: "Pix inbox", careWallet: "Care wallet", token: "Test dollar" };
function chain(S, k) {
  const c = CH[k]; if (!c) return;
  $("#chain").innerHTML = `<p class="eb">On Stellar testnet</p><h2>${esc(c.c)}</h2><p class="fn">${esc(c.f)}</p>
    <ul>${c.k.map((x) => `<li><i>✓</i><span>${esc(x)}</span></li>`).join("")}</ul>
    <div class="live">${c.live(S).map(([a, b]) => `<div class="kv"><span>${esc(a)}</span><b>${esc(b)}</b></div>`).join("")}</div>
    <div class="lasttx" id="lasttx">Run this step on the phone to get its transaction link here.</div>
    <p class="cid" style="margin:14px 0 0">${Object.entries(S.contracts || {}).map(([n, v]) => `<a href="${esc(v.link)}" target="_blank" rel="noopener">${esc(CNAME[n] || n)} ${esc(String(v.id).slice(0, 4))}…${esc(String(v.id).slice(-4))}</a>`).join(" · ")}</p>`;
}
const ORDER = ["donor", "vote", "doctor", "patient", "foundation", "agent", "refused", "exception", "proof"];

// Passkey (real WebAuthn in this browser; the Kolibri side is simulated by the demo server).
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function passkey() {
  if (!window.PublicKeyCredential) return null;
  const cred = await navigator.credentials.create({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { name: "Kolibri (demo)" },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "amparo", displayName: "Amparo (demo)" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }], authenticatorSelection: { userVerification: "preferred" }, timeout: 60000 } });
  const id = b64(cred.rawId); await post("/api/kolibri/passkey", { credentialId: id }); return id;
}

let cur = q.get("s") && SCREENS[q.get("s")] ? q.get("s") : "donor";
async function render() {
  const sc = SCREENS[cur];
  $("#sTitle").textContent = sc.t; $("#sText").textContent = sc.x;
  $("#rail").innerHTML = ORDER.map((k) => `<button data-k="${k}" class="${k === cur ? "on" : ""}">${SCREENS[k].t.replace(/^\d · /, "")}</button>`).join("");
  $("#rail").querySelectorAll("button").forEach((b) => b.onclick = () => { cur = b.dataset.k; history.replaceState(null, "", "?s=" + cur + (q.has("rec") ? "&rec=1" : "")); render(); });
  if (sc.before && !q.has("nobefore")) await sc.before();
  const S = await state();
  $("#scr").innerHTML = sc.html(S); chain(S, cur);
  const a = $("#act");
  if (a) a.onclick = async () => {
    if (a.dataset.busy) return; a.dataset.busy = 1; a.disabled = true; mark("clicked"); wait(true);
    try { await sc.run(); } catch (e) { show("r", "Something failed", String(e.message || e).slice(0, 160)); }
    wait(false); a.disabled = false; delete a.dataset.busy; mark("done");
  };
  window.STORY.ready = performance.now();
}
$("#prev").onclick = () => { cur = ORDER[Math.max(0, ORDER.indexOf(cur) - 1)]; render(); };
$("#next").onclick = () => { cur = ORDER[Math.min(ORDER.length - 1, ORDER.indexOf(cur) + 1)]; render(); };
render();
