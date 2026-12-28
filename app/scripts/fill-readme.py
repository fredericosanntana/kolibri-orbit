# Fills README.md from README.tpl.md with the last testnet run.
import json, pathlib
root = pathlib.Path(__file__).resolve().parents[2]
d = json.load(open(root / "app/deployments/testnet.json"))
s = json.load(open(root / "app/deployments/last-demo.json"))
h = {x["name"]: x["hash"] for x in s["steps"]}
ex = "https://stellar.expert/explorer/testnet"
rows = [("Zelo fund", "zelo"), ("Pix inbox", "inbox"), ("Amparo care wallet #1", "careWallet"), ("Test dollar (SAC)", "token")]
contracts = "| Contract | ID |\n|---|---|\n" + "".join(f"| {a} | [`{d[k]}`]({ex}/contract/{d[k]}) |\n" for a, k in rows)
steps = [
    ("Zelo", "Ana gives from her wallet: split to 3 institutions in one tx, +300 Zelos", "zelo gift from wallet"),
    ("Zelo · Pix", "Carla pays a Pix: the anchor delivers the dollars to the inbox", "pix: anchor delivers to inbox"),
    ("Zelo · Pix", "The inbox passes it all to the fund, split, Zelos to Carla", "pix: inbox splits into the fund"),
    ("Zelo", "Bruno gives straight to one institution", "zelo direct gift"),
    ("Zelo", "A supporter votes with her Zelos", "vote"),
    ("Zelo", "Round closed by anyone; the contract sets the new split (half equal, half by vote)", "round closed, split set by the vote"),
    ("Zelo · Pix", "The next Pix follows the vote", "pix after the vote"),
    ("Amparo", "Institution funds the patient's care wallet", "care wallet funded"),
    ("Amparo", "Doctor registers a prescription (hash + ceiling + 30 days)", "prescription"),
    ("Amparo", "**Agent buys the monthly refill over x402**", "x402 refill"),
    ("Amparo", "**Agent pays a follow-up consultation over x402**", "x402 consult"),
    ("Amparo", "Exception to a lab off the list, 2 of 3 approvers", "exception"),
    ("Amparo", "Patient revokes the agent's consent", "consent revoked"),
    ("Zelo", "Institution anchors its monthly report hash", "report anchored"),
]
txs = "| | Step | Transaction |\n|---|---|---|\n" + "".join(
    f"| {g} | {a} | [{h[k][:8]}…]({ex}/tx/{h[k]}) |\n" for g, a, k in steps if k in h)
missing = [k for _, _, k in steps if k not in h]
out = (root / "README.tpl.md").read_text().replace("{{DATE}}", s["at"][:10]).replace("{{CONTRACTS}}", contracts.rstrip()).replace("{{TXS}}", txs.rstrip())
(root / "README.md").write_text(out)
print("README filled; missing steps:", missing)
