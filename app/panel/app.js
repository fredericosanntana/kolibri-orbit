// Kolibri Orbit panel: reads /api/state and drives the demo actions.
const $ = (id) => document.getElementById(id);
const money = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const COLORS = ["#14B864", "#0C5232", "#7ACB9C"];
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  kids.forEach((k) => k != null && n.append(k));
  return n;
};
const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener", textContent: text });
let S = null;

async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && !("ok" in j)) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

function say(target, res) {
  const n = $(target);
  n.classList.toggle("bad", !res.ok);
  n.replaceChildren(res.ok ? "✔ " : "✘ ", res.text || res.error || "");
  if (res.link) n.append(" ", link(res.link, "See the transaction"));
}

function renderHead(d) {
  const z = d.zelo, c = d.care;
  $("kGiven").textContent = money(z.given);
  $("kGifts").textContent = z.gifts;
  $("kSupp").textContent = z.supporters;
  $("kHeld").textContent = money(z.fundBalance);
  const left = Math.round(z.round.endsAt - Date.now() / 1000);
  $("kRound").textContent = `#${z.round.number}`;
  $("kRoundS").textContent = left > 0 ? `${left} s left · ${z.round.voters} voted` : `time is up · ${z.round.voters} voted`;
  $("kCare").textContent = money(c.spentThisMonth);
  $("kWallet").textContent = money(c.balance);
  $("kConsent").textContent = c.consent.active ? "Active" : "Revoked";
  $("kConsentS").textContent = c.consent.active ? `up to ${money(c.consent.monthlyCap)} a month` : "the agent cannot spend";
}

function renderZelo(z) {
  $("split").replaceChildren(...z.institutions.map((i, k) => el("div", { className: "step" },
    el("div", { className: "top" },
      el("span", {}, el("span", { className: "sw", style: `background:${COLORS[k % 3]}` }), i.name, i.active ? null : el("span", { className: "tagp no", textContent: " suspended" })),
      el("span", {}, el("b", { textContent: `${i.percent.toFixed(2)}%` }), el("span", { className: "de", textContent: ` · received ${money(i.balance)}` }))),
    el("div", { className: "bar" }, el("span", { style: `width:${i.percent}%;background:${COLORS[k % 3]}` })))));
  $("rule").textContent = `Minimum gift US$ ${z.minDonation}. ${z.zelosPerUsd} Zelos per dollar. Half of each gift is split equally between active institutions, half by the last round's votes.`;

  const left = Math.round(z.round.endsAt - Date.now() / 1000);
  $("roundNo").textContent = `#${z.round.number}`;
  $("roundTitle").textContent = left > 0 ? `Open · ${left} s left` : "Time is up";
  $("closeRound").disabled = left > 0;
  $("people").replaceChildren(...z.people.map((p) => {
    const voted = p.votedIn === z.round.number;
    const right = el("div", { className: "votes" });
    if (!p.zelos) right.append(el("span", { className: "tagp wait", textContent: "no Zelos" }));
    else if (voted) right.append(el("span", { className: "tagp", textContent: "voted" }));
    else if (left <= 0) right.append(el("span", { className: "tagp wait", textContent: "round over" }));
    else z.institutions.forEach((inst, k) => {
      if (!inst.active) return;
      const b = el("button", { className: "btn small", type: "button", textContent: inst.name.replace("Institution ", "") });
      b.title = `All of ${p.name}'s Zelos to ${inst.name}`;
      b.addEventListener("click", async () => {
        right.querySelectorAll("button").forEach((x) => (x.disabled = true));
        $("voteMsg").textContent = `Sending ${p.name}'s vote…`;
        try {
          const r = await post("/api/vote", { name: p.name, weights: z.institutions.map((_, j) => (j === k ? 10000 : 0)) });
          say("voteMsg", r.ok ? { ok: true, text: `${p.name} voted for ${inst.name}.`, link: r.link } : r);
        } catch (e) { say("voteMsg", { ok: false, text: e.message }); }
        refresh();
      });
      right.append(b);
    });
    return el("div", { className: "person" },
      el("div", { className: "who" }, el("b", { textContent: p.name.replace(" (wallet)", "") }), el("span", { textContent: `${p.zelos} Zelos · ${p.pix ? "gave by Pix" : "own wallet"}` })),
      right);
  }));
}

function renderCare(c) {
  $("consentBtn").textContent = c.consent.active ? "Revoke consent" : "Grant consent (1000.00 a month)";
  $("consentBtn").dataset.active = c.consent.active ? "1" : "";
  $("payees").replaceChildren(...c.payees.map((p) => el("div", { className: "row" },
    el("span", { textContent: `${p.name} · ${p.category}${p.needsPrescription ? " · needs prescription" : ""}` }),
    el("span", { className: "mono", textContent: `${money(p.monthlyCap)} / month` }))));
  $("catalog").replaceChildren(...c.catalog.map((item) => {
    const status = item.allowed
      ? el("span", { className: "tagp", textContent: "allowed" })
      : el("span", { className: "tagp no", textContent: item.reason || "blocked" });
    const acts = el("div", { className: "acts" }, status);
    const buy = el("button", { className: `btn small ${item.allowed ? "primary" : "ghost"}`, type: "button", textContent: item.allowed ? "Agent buys" : "Try anyway" });
    buy.addEventListener("click", async () => {
      buy.disabled = true;
      $("actMsg").textContent = `The agent is paying ${item.name} over x402…`;
      try { say("actMsg", await post("/api/amparo/buy", { sku: item.sku, force: !item.allowed })); }
      catch (e) { say("actMsg", { ok: false, text: e.message }); }
      refresh();
    });
    acts.append(buy);
    return el("div", { className: "item" },
      el("div", { className: "nm" }, el("b", { textContent: item.name }), el("span", { textContent: item.shopLabel })),
      el("span", { className: "pr", textContent: money(item.price) }),
      acts);
  }));
}

function renderFeed(feed) {
  $("feed").replaceChildren(...(feed.length ? feed : [{ kind: "", text: "Nothing yet on this deployment (events are kept about 7 days)." }]).map((f) => el("div", { className: "row" },
    el("span", { className: "t", textContent: f.at ? new Date(f.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "" }),
    f.kind ? el("span", { className: "tagp", textContent: f.kind }) : null,
    el("span", { className: "x", textContent: f.text }),
    f.link ? link(f.link, "tx") : null)));
}

function renderContracts(contracts) {
  const names = { zelo: "Zelo fund", inbox: "Pix inbox", careWallet: "Amparo care wallet", token: "Test dollar" };
  $("contracts").replaceChildren(...Object.entries(contracts).map(([k, v]) => el("div", { className: "card dark" },
    el("p", { className: "k", textContent: names[k] || k }),
    el("div", { className: "addr", textContent: v.id }),
    link(v.link, "Open in Stellar Expert"))));
}

async function refresh() {
  try {
    const d = await (await fetch("/api/state")).json();
    if (d.error) throw new Error(d.error);
    S = d;
    $("err").hidden = true;
    renderHead(d);
    renderZelo(d.zelo);
    renderCare(d.care);
    renderFeed(d.feed);
    renderContracts(d.contracts);
    if (typeof kRefresh === "function") kRefresh();
  } catch (e) {
    $("err").hidden = false;
    $("err").textContent = `Could not read the chain: ${e.message}`;
  }
}

document.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
  const act = b.dataset.act;
  const routes = { fund: "/api/amparo/fund", prescription: "/api/amparo/prescription", exception: "/api/amparo/exception", consent: "/api/amparo/consent", report: "/api/zelo/report" };
  const body = act === "consent" ? { active: !b.dataset.active } : act === "fund" ? { amount: 50 } : {};
  b.disabled = true;
  $("actMsg").textContent = "Sending the transaction…";
  try { say("actMsg", await post(routes[act], body)); }
  catch (e) { say("actMsg", { ok: false, text: e.message }); }
  b.disabled = false;
  refresh();
}));

$("closeRound").addEventListener("click", async () => {
  $("closeRound").disabled = true;
  try { const r = await post("/api/close-round"); say("voteMsg", r.ok ? { ok: true, text: "Round closed. The contract set the new split.", link: r.link } : r); }
  catch (e) { say("voteMsg", { ok: false, text: e.message }); }
  refresh();
});

$("pixForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const out = $("pixOut");
  out.replaceChildren(el("p", { className: "result", textContent: "Asking the anchor for a Pix…" }));
  try {
    const job = await post("/api/pix", { name: f.get("name"), brl: Number(f.get("brl")), to: f.get("to") || null });
    if (job.error) throw new Error(job.error);
    const status = el("p", { className: "result", textContent: "Waiting for the Pix." });
    const paid = el("button", { type: "button", className: "btn primary small", textContent: "Simulate: Pix paid" });
    paid.addEventListener("click", async () => { paid.disabled = true; await post(`/api/pix/${job.id}/simulate`).catch(() => {}); });
    out.replaceChildren(el("div", { className: "pixbox" },
      el("img", { src: job.qr, alt: "Pix QR code" }),
      el("div", { style: "display:grid;gap:6px" },
        el("p", {}, el("b", { className: "mono", textContent: `R$ ${job.brl}` }), ` → US$ ${job.usd}`),
        paid, status)));
    const timer = setInterval(async () => {
      const j = await (await fetch(`/api/pix/${job.id}`)).json();
      status.replaceChildren(j.status === "done" ? `✔ Split between the institutions. ${f.get("name")} earned ${j.zelos} Zelos. ` : `Status: ${j.status}. `);
      if (j.anchorLink) status.append(link(j.anchorLink, "anchor → inbox"), " ");
      if (j.flushLink) status.append(link(j.flushLink, "inbox → institutions"));
      if (j.status === "done" || String(j.status).startsWith("failed")) { clearInterval(timer); refresh(); }
    }, 2000);
  } catch (e) {
    out.replaceChildren(el("p", { className: "result bad", textContent: e.message }));
  }
});

refresh();
setInterval(refresh, 10000);
setInterval(() => S && (renderHead(S), document.activeElement?.tagName !== "BUTTON" && renderZelo(S.zelo)), 1000);
