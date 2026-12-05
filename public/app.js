const $ = (id) => document.getElementById(id);
let report = null;
let showAllHoldings = false;

const money = (v) =>
  v == null || !Number.isFinite(v)
    ? "—"
    : v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: v < 10 ? 2 : 0 });
const pct = (v) => (v == null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(v * 100 < 10 ? 1 : 0)}%`);
const compactMoney = (v) =>
  v == null || !Number.isFinite(v)
    ? "—"
    : v >= 1e6
      ? `$${(v / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })}M`
      : money(v);
const priceFmt = (v) =>
  v == null || !Number.isFinite(v)
    ? "—"
    : v >= 0.01
      ? money(v)
      : `$${v.toPrecision(3)}`;
const amountFmt = (v) =>
  v == null ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: v < 1 ? 6 : 2 });
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const FLAG_LABEL = {
  easy: "Easy exit",
  costly: "Costly exit",
  trapped: "Trapped",
  "no-market": "No market",
  dust: "Dust",
};

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status}).`);
  return body;
}

function render(next) {
  report = next;
  const t = next.totals;
  const sourceLabel = {
    sample: "Sample portfolio — not live data",
    "coingecko-pro": "Live check · CoinGecko API",
    "coingecko-demo": "Live check · CoinGecko Demo API",
    "geckoterminal-public": "Live check · GeckoTerminal public API",
  }[next.source] ?? `Live check · ${next.source}`;
  $("source-badge").textContent = sourceLabel;
  $("checked-at").textContent = new Date(next.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  $("paper-value").textContent = money(t.paperValueUsd);
  $("exit-value").textContent = money(t.realizableUsd);
  $("exit-bar").style.width = `${t.paperValueUsd > 0 ? Math.min(100, (t.realizableUsd / t.paperValueUsd) * 100) : 0}%`;
  $("penalty-line").textContent =
    t.penaltyUsd > 0
      ? `Exit penalty ≈ ${money(t.penaltyUsd)} (${pct(t.penaltyShare)} of paper value)${t.unknownValueUsd > 0 ? `, plus ${money(t.unknownValueUsd)} with no measurable exit` : ""}.`
      : "No measurable exit penalty at these position sizes.";
  $("stat-trapped").textContent = `${t.trappedCount} (${money(t.trappedValueUsd)})`;
  $("stat-dust").textContent = String(t.dustCount);
  $("stat-count").textContent = String(t.holdingCount);
  $("stat-top").textContent = t.topHoldingSymbol ? `${t.topHoldingSymbol} · ${pct(t.topHoldingShare)}` : "—";
  $("holdings-note").textContent =
    next.source === "sample"
      ? "Illustrative positions so you can see the verdicts. Check a real wallet for live CoinGecko data."
      : `Wallet ${next.wallet.slice(0, 6)}…${next.wallet.slice(-6)}${next.truncatedMints ? ` · ${next.truncatedMints} extra mints beyond the 90 checked` : ""}`;

  const leaks = next.biggestLeaks ?? [];
  $("leaks-section").hidden = leaks.length === 0;
  $("leaks").innerHTML = leaks
    .map(
      (leak) => `<article class="leak"><span class="muted">${esc(leak.symbol ?? "Unknown token")}</span>
        <strong>−${money(leak.penaltyUsd)}</strong>
        <span class="muted">${pct(leak.haircut)} haircut if sold all at once</span></article>`,
    )
    .join("");

  const visible = showAllHoldings ? next.holdings : next.holdings.slice(0, 25);
  $("holdings").innerHTML =
    visible.map(holdingHtml).join("") ||
    `<p class="muted">No token holdings found for this wallet.</p>`;
  if (next.holdings.length > visible.length) {
    $("holdings").insertAdjacentHTML(
      "beforeend",
      `<button type="button" class="ghost" id="show-all-btn">Show all ${next.holdings.length} holdings (mostly dust / no-market spam)</button>`,
    );
    $("show-all-btn").addEventListener("click", () => {
      showAllHoldings = true;
      render(report);
    });
  }
  for (const button of document.querySelectorAll("[data-info]")) {
    button.addEventListener("click", () => loadTokenInfo(button));
  }
}

function holdingHtml(h) {
  const flags = h.flags.map((f) => `<span class="flag ${f}">${FLAG_LABEL[f] ?? f}</span>`).join("");
  const pool = h.topPool
    ? `Top pool ${esc(h.topPool.name ?? "—")} · reserve ${compactMoney(h.topPool.reserveUsd)} · 24h volume ${compactMoney(h.topPool.volume24hUsd)}`
    : "No top pool reported by CoinGecko.";
  const external =
    report.source === "sample"
      ? ""
      : `<a href="https://jup.ag/swap/SOL-${esc(h.mint)}" target="_blank" rel="noreferrer">Open in Jupiter</a>` +
        (h.topPool?.address
          ? `<a href="https://www.geckoterminal.com/solana/pools/${esc(h.topPool.address)}" target="_blank" rel="noreferrer">View pool</a>`
          : "");
  return `<article class="holding">
    <div>
      <div class="token-name">${esc(h.symbol ?? "Unknown")} <span class="muted">${esc(h.name ?? "")}</span></div>
      <div class="token-sub muted">${amountFmt(h.amount)} tokens · price ${priceFmt(h.priceUsd)}</div>
      <div style="margin-top:8px">${flags}</div>
      <p class="verdict">${esc(h.verdict)}</p>
    </div>
    <div><div class="muted">Paper value</div><div class="amount">${money(h.valueUsd)}</div>
      <div class="muted">Pool reserve ${compactMoney(h.reserveUsd)}</div></div>
    <div><div class="muted">Estimated exit</div><div class="amount">${money(h.realizableUsd)}</div>
      <div class="muted">${h.penaltyUsd > 0 ? `−${money(h.penaltyUsd)} (${pct(h.haircut)})` : "no penalty"}</div></div>
    <button type="button" class="ghost small" data-info="${esc(h.mint)}">Token info</button>
    <div class="detail" hidden>
      <div>${pool}</div>
      <div class="mono">${esc(h.mint)}</div>
      <div style="margin-top:8px">${external}<span data-info-result></span></div>
    </div>
  </article>`;
}

async function loadTokenInfo(button) {
  const card = button.closest(".holding");
  const detail = card.querySelector(".detail");
  detail.hidden = !detail.hidden;
  if (detail.hidden || button.dataset.loaded) return;
  const target = detail.querySelector("[data-info-result]");
  if (report.source === "sample") {
    target.textContent = "Live token info loads for real wallets (CoinGecko GT score, holders, mint/freeze authority).";
    button.dataset.loaded = "1";
    return;
  }
  target.textContent = "Loading CoinGecko token info…";
  try {
    const info = await fetchJson(`/api/token/${button.dataset.info}/info`);
    target.textContent =
      `GT score ${info.gtScore?.toFixed(0) ?? "—"} · holders ${info.holders?.toLocaleString() ?? "—"} · ` +
      `top 10 hold ${info.top10HolderShare != null ? `${info.top10HolderShare.toFixed(1)}%` : "—"} · ` +
      `mint authority ${info.mintAuthority ?? "—"} · freeze authority ${info.freezeAuthority ?? "—"}.`;
    button.dataset.loaded = "1";
  } catch (error) {
    target.textContent = error.message;
  }
}

function setBusy(busy, label) {
  $("check-btn").disabled = busy;
  $("check-btn").textContent = busy ? label : "Check exit";
}

async function checkWallet(wallet) {
  $("error").hidden = true;
  setBusy(true, "Checking pools…");
  try {
    const next = await fetchJson("/api/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet }),
    });
    showAllHoldings = false;
    render(next);
    history.replaceState(null, "", `?wallet=${encodeURIComponent(wallet)}`);
  } catch (error) {
    $("error").textContent = error.message;
    $("error").hidden = false;
  } finally {
    setBusy(false);
  }
}

$("check-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const wallet = $("wallet").value.trim();
  if (wallet) checkWallet(wallet);
});

$("sample-btn").addEventListener("click", async () => {
  $("error").hidden = true;
  showAllHoldings = false;
  render(await fetchJson("/api/sample"));
  history.replaceState(null, "", location.pathname);
});

$("connect-btn").addEventListener("click", async () => {
  $("error").hidden = true;
  const provider = window.solana;
  if (!provider?.isPhantom) {
    $("error").textContent = "Phantom was not detected in this browser. Paste your wallet address instead — it is read-only.";
    $("error").hidden = false;
    return;
  }
  try {
    const { publicKey } = await provider.connect();
    $("wallet").value = publicKey.toString();
    checkWallet(publicKey.toString());
  } catch {
    $("error").textContent = "Wallet connection was cancelled.";
    $("error").hidden = false;
  }
});

$("copy-btn").addEventListener("click", async () => {
  if (!report) return;
  const t = report.totals;
  await navigator.clipboard.writeText(
    `ExitCheck: paper value ${money(t.paperValueUsd)}, estimated exit value ${money(t.realizableUsd)} ` +
      `(penalty ≈ ${money(t.penaltyUsd)}, ${t.trappedCount} trapped/no-market positions). Data by CoinGecko API.`,
  );
  $("copy-btn").textContent = "Copied";
  setTimeout(() => ($("copy-btn").textContent = "Copy summary"), 1600);
});

$("share-btn").addEventListener("click", async () => {
  await navigator.clipboard.writeText(location.href);
  $("share-btn").textContent = "Link copied";
  setTimeout(() => ($("share-btn").textContent = "Copy share link"), 1600);
});

$("csv-btn").addEventListener("click", () => {
  if (!report) return;
  const rows = [
    ["symbol", "name", "mint", "amount", "price_usd", "paper_value_usd", "pool_reserve_usd", "estimated_exit_usd", "penalty_usd", "haircut", "flags"],
    ...report.holdings.map((h) => [
      h.symbol ?? "", h.name ?? "", h.mint, h.amount, h.priceUsd ?? "", h.valueUsd ?? "",
      h.reserveUsd ?? "", h.realizableUsd ?? "", h.penaltyUsd ?? "", h.haircut ?? "", h.flags.join("|"),
    ]),
  ];
  const csv = rows.map((r) => r.map((c) => `"${String(c).replaceAll('"', '""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "exitcheck-report.csv";
  a.click();
  URL.revokeObjectURL(url);
});

// Instant, honest first paint: sample first, live wallet if the URL carries one.
const initialWallet = new URLSearchParams(location.search).get("wallet");
render(await fetchJson("/api/sample"));
if (initialWallet) {
  $("wallet").value = initialWallet;
  checkWallet(initialWallet);
}
