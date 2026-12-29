// Simulated Kolibri app screens. They call the same endpoints as the panel below, so every
// button is a real testnet transaction; the Kolibri parts (wallet, Cofre, passkey) are stand-ins.
const kSay = (id, r) => say(id, r);
let K = null;

async function kRefresh() {
  try {
    K = await (await fetch("/api/kolibri")).json();
    $("kWalletBal").textContent = money(K.careWallet);
    $("kFound").textContent = money(K.foundation.balance);
    const c = S?.care?.consent;
    if (c) {
      $("kAgent").textContent = c.active ? `Allowed, up to ${money(c.monthlyCap)} a month` : "Not allowed";
      $("kConsentBtn").textContent = c.active ? "Revoke" : "Allow with passkey";
      $("kConsentBtn").className = c.active ? "kbtn dark" : "kbtn primary";
      $("kConsentBtn").dataset.active = c.active ? "1" : "";
    }
    $("kCofre").replaceChildren(...(K.cofre.length ? K.cofre.slice(0, 2).map((d) => el("div", { className: "kdoc" },
      el("span", { className: "tile", textContent: "Rx" }),
      el("div", {}, el("b", { textContent: d.title }), el("span", { textContent: `${d.issuedBy} · ` }),
        d.onChain ? (d.link ? link(d.link, "✓ on Stellar") : el("span", { textContent: "✓ on Stellar" })) : el("span", { textContent: "not registered" })))) :
      [el("p", { className: "kn", textContent: "Empty. Her doctor adds prescriptions here." })]));
  } catch {}
}

// Passkey on the patient's Kolibri ID. Real WebAuthn in this browser; the Kolibri side
// (keeping and checking the credential) is simulated by the demo server.
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function passkey() {
  if (!window.PublicKeyCredential) return null;
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const saved = localStorage.getItem("kolibri-demo-passkey");
  try {
    if (saved) {
      await navigator.credentials.get({ publicKey: { challenge, allowCredentials: [{ type: "public-key", id: unb64(saved) }], userVerification: "preferred", timeout: 60000 } });
      return saved;
    }
    const cred = await navigator.credentials.create({ publicKey: {
      challenge, rp: { name: "Kolibri (demo)" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "amparo", displayName: "Amparo (demo)" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { userVerification: "preferred", residentKey: "preferred" }, timeout: 60000,
    } });
    const id = b64(cred.rawId);
    localStorage.setItem("kolibri-demo-passkey", id);
    await post("/api/kolibri/passkey", { credentialId: id });
    return id;
  } catch { return null; }
}

$("kConsentBtn").addEventListener("click", async () => {
  const b = $("kConsentBtn"); const active = !!b.dataset.active;
  b.disabled = true;
  let pk = null;
  if (!active) {
    $("kPatMsg").textContent = "Confirm with your passkey…";
    pk = await passkey();
    if (!pk) $("kPatMsg").textContent = "No passkey on this device: continuing with a demo confirmation.";
  }
  $("kPatMsg").textContent = "Sending to the care wallet…";
  try { kSay("kPatMsg", await post("/api/amparo/consent", { active: !active, passkey: pk })); } catch (e) { kSay("kPatMsg", { ok: false, text: e.message }); }
  b.disabled = false; await refresh(); kRefresh();
});

document.querySelectorAll("#kAmt button").forEach((c) => c.addEventListener("click", () => {
  document.querySelectorAll("#kAmt button").forEach((x) => x.classList.toggle("on", x === c));
}));

$("kGive").addEventListener("click", async () => {
  const brl = Number(document.querySelector("#kAmt .on")?.dataset.v || 110);
  const b = $("kGive"); b.disabled = true;
  $("kGiveMsg").classList.remove("bad");
  $("kGiveMsg").textContent = `Paying R$ ${brl} by Pix from the Kolibri wallet…`;
  try {
    const job = await post("/api/kolibri/give", { handle: "@lucas", brl });
    if (job.error) throw new Error(job.error);
    const t = setInterval(async () => {
      const j = await (await fetch(`/api/pix/${job.id}`)).json();
      const m = $("kGiveMsg");
      m.replaceChildren(j.status === "done" ? `✔ Thank you! R$ ${brl} reached the care institutions, and you earned ${j.zelos} Zelos to vote. ` : `${j.status}… `);
      if (j.flushLink) m.append(link(j.flushLink, "See the split"));
      if (j.status === "done" || String(j.status).startsWith("failed")) { clearInterval(t); b.disabled = false; refresh(); kRefresh(); }
    }, 2000);
  } catch (e) { kSay("kGiveMsg", { ok: false, text: e.message }); b.disabled = false; }
});

document.querySelectorAll("[data-kact]").forEach((b) => b.addEventListener("click", async () => {
  const act = b.dataset.kact;
  const route = { prescription: "/api/amparo/prescription", fund: "/api/amparo/fund", report: "/api/zelo/report" }[act];
  const out = act === "prescription" ? "kDocMsg" : "kFoundMsg";
  b.disabled = true; $(out).classList.remove("bad"); $(out).textContent = "Sending the transaction…";
  try { kSay(out, await post(route, act === "fund" ? { amount: 50 } : {})); } catch (e) { kSay(out, { ok: false, text: e.message }); }
  b.disabled = false; await refresh(); kRefresh();
}));

