/* ===== CoinB v2 · logica robusta ===== */
const $ = (selector, root = document) => root.querySelector(selector);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (value) => (Number.isFinite(value) ? value : 0);
const store = {
  get(key, fallback) { try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
};

const legacyStorageNames = [
  ["coinly-v2-ops", "coinb-v2-ops"],
  ["coinly-v2-prices", "coinb-v2-prices"],
  ["coinly-v2-history", "coinb-v2-history"],
  ["coinly-v2-hidden", "coinb-v2-hidden"],
  ["coinly-market-cache", "coinb-market-cache"],
  ["coinly-theme", "coinb-theme"],
];
legacyStorageNames.forEach(([oldKey, newKey]) => {
  try {
    const oldValue = localStorage.getItem(oldKey);
    if (oldValue !== null && localStorage.getItem(newKey) === null) localStorage.setItem(newKey, oldValue);
  } catch {}
});

try {
  Object.keys(localStorage).forEach((key) => {
    if (key.startsWith("coinly-")) {
      const newKey = key.replace("coinly-", "coinb-");
      if (localStorage.getItem(newKey) === null) localStorage.setItem(newKey, localStorage.getItem(key));
    }
  });
} catch {}

const COINS = {
  "Bitcoin (BTC)": { id: "bitcoin", symbol: "BTC", name: "Bitcoin", color: "#f7931a" },
  "Ethereum (ETH)": { id: "ethereum", symbol: "ETH", name: "Ethereum", color: "#7c8cff" },
  "Solana (SOL)": { id: "solana", symbol: "SOL", name: "Solana", color: "#14f195" },
  "USD Coin (USDC)": { id: "usd-coin", symbol: "USDC", name: "USD Coin", color: "#2f8cff" },
};

const modal = $("#trade-modal");
const tradeForm = $("#trade-form");
const toast = $("#toast");
const pageTitle = $("#page-title");
const summaryGrid = $(".summary-grid");
const dashboardGrid = $(".dashboard-grid");
const marketView = $("#market-view");
const portfolioView = $("#portfolio-view");
const operationsView = $("#operations-view");
const noveltiesView = $("#novelties-view");
const summaryEmpty = $("#summary-empty");
const operationsList = $("#operations-list");

const validOp = (op) => op && (op.type === "Comprar" || op.type === "Vender") && COINS[op.asset] &&
  [op.amount, op.price, op.qty].every((v) => Number.isFinite(v) && v > 0);
let operations = store.get("coinb-v2-ops", []).filter(validOp); // la mas nueva primero
let prices = store.get("coinb-v2-prices", {});
let changes = {};
let history = store.get("coinb-v2-history", []).filter((p) => Number.isFinite(p?.t) && Number.isFinite(p?.v));
let balanceHidden = store.get("coinb-v2-hidden", false) === true;
let currentPage = "Resumen";
let chartDays = 30;

function formatStoredUsd(value) {
  return new Intl.NumberFormat("es-ES", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(num(value));
}
const signedUsd = (v) => `${v >= 0 ? "+" : "-"}${formatStoredUsd(Math.abs(v))}`;
const pctText = (v) => `${num(v) >= 0 ? "+" : ""}${num(v).toFixed(2)}%`;
const fmtQty = (q) => Number(q).toLocaleString("es-ES", { maximumFractionDigits: q < 1 ? 6 : 4 });

/* Las posiciones se calculan SIEMPRE desde las operaciones: una sola fuente de verdad. */
function getPositions() {
  const map = {};
  [...operations].reverse().forEach((op) => {
    const p = (map[op.asset] ||= { asset: op.asset, qty: 0, cost: 0 });
    if (op.type === "Comprar") { p.qty += op.qty; p.cost += op.amount; }
    else { const avg = p.qty ? p.cost / p.qty : 0; p.qty -= op.qty; p.cost -= avg * op.qty; }
    if (p.qty < 1e-9) { p.qty = 0; p.cost = 0; }
  });
  return Object.values(map).filter((p) => p.qty > 0);
}

function totals() {
  const positions = getPositions();
  let value = 0, cost = 0, dayGain = 0;
  positions.forEach((p) => {
    const price = prices[COINS[p.asset].id];
    p.price = price;
    p.value = price ? p.qty * price : p.cost;
    const ch = changes[COINS[p.asset].id];
    if (price && Number.isFinite(ch) && ch > -99) dayGain += p.value - p.value / (1 + ch / 100);
    value += p.value; cost += p.cost;
  });
  const gain = value - cost;
  return { positions, value, cost, gain, pct: cost ? (gain / cost) * 100 : 0, dayGain, dayPct: value - dayGain ? (dayGain / (value - dayGain)) * 100 : 0 };
}

function placeOrder(type, asset, amount) {
  const coin = COINS[asset];
  if (!coin || !Number.isFinite(amount) || amount <= 0 || amount > 1e9) return { ok: false, msg: "Importe invalido" };
  const price = prices[coin.id];
  if (!price) return { ok: false, msg: "Esperando el precio en vivo, proba en unos segundos" };
  const qty = amount / price;
  if (type === "Vender") {
    const held = getPositions().find((p) => p.asset === asset);
    if (!held) return { ok: false, msg: `No tenes ${coin.symbol} para vender` };
    if (qty > held.qty * 1.000001) return { ok: false, msg: `Solo tenes ${formatStoredUsd(held.qty * price)} en ${coin.symbol}` };
  }
  operations.unshift({ type, asset, amount, price, qty, date: new Date().toISOString() });
  store.set("coinb-v2-ops", operations);
  recordSnapshot(true);
  return { ok: true, qty, price };
}

let toastTimer;
function showToast(message, isError = false) {
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
}

function submitOrder(form, after) {
  const data = new FormData(form);
  const type = String(data.get("type")), asset = String(data.get("asset")), amount = Number(data.get("amount"));
  const result = placeOrder(type, asset, amount);
  if (!result.ok) return showToast(result.msg, true);
  showToast(`${type} registrada · ${fmtQty(result.qty)} ${COINS[asset].symbol} @ ${formatMarketPrice(result.price)}`);
  form.reset();
  after?.();
  afterChange();
  showWelcomeMessage(type, asset);
}

function showWelcomeMessage(type, asset) {
  const welcomeModal = $("#welcome-modal");
  $("#welcome-message").textContent =
    `${type} de ${COINS[asset].name} finalizada. Gracias por sumarte a este mundo; cada paso cuenta para construir tu futuro financiero.`;
  welcomeModal.hidden = false;
}

$("#close-welcome").addEventListener("click", () => {
  $("#welcome-modal").hidden = true;
});
$("#welcome-modal").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) $("#welcome-modal").hidden = true;
});

/* ---------- Render ---------- */
function setText(selector, text) { const el = $(selector); if (el) el.textContent = text; }
function paintSign(selector, value) { const el = $(selector); if (el) el.style.color = value >= 0 ? "var(--green)" : "var(--red)"; }

function renderAll() {
  const t = totals();
  const money = (v) => (balanceHidden ? "••••••" : formatStoredUsd(v));
  setText("#hero-balance", money(t.value));
  setText("#chart-value", money(t.value));
  setText("#chart-change-percent", pctText(t.pct));
  setText("#summary-change-value", balanceHidden ? "••••" : signedUsd(t.gain));
  setText("#summary-change-percent", pctText(t.pct));
  setText("#summary-gain", balanceHidden ? "••••" : signedUsd(t.dayGain));
  setText("#summary-gain-percent", `${pctText(t.dayPct)} hoy`);
  paintSign("#summary-gain", t.dayGain); paintSign("#chart-change-percent", t.pct);
  setText("#summary-assets-count", String(t.positions.length));
  setText("#summary-assets-detail", t.positions.length === 1 ? "1 activo en cartera" : `${t.positions.length} activos en cartera`);
  setText(".portfolio-hero strong", money(t.value));
  setText(".portfolio-hero .change", pctText(t.pct));
  const stats = document.querySelectorAll(".portfolio-stat strong");
  if (stats.length >= 2) { stats[0].textContent = money(t.cost); stats[1].textContent = balanceHidden ? "••••" : signedUsd(t.gain); }
  renderPositions(t, money);
  renderAllocation(t);
  renderOperations();
  drawPortfolioChart();
  updatePortfolioAssistant(t);
  updateOperationsAssistant();
}

function updatePortfolioAssistant(t) {
  const title = $("#portfolio-assistant-title");
  const message = $("#portfolio-assistant-message");
  if (!title || !message) return;
  if (!t.positions.length) {
    title.textContent = "Tu portafolio puede empezar seguro";
    message.textContent = "Registra una operacion de prueba, diversifica poco a poco y nunca uses claves privadas dentro de la app.";
    return;
  }
  if (t.pct < -5) {
    title.textContent = "Revision de riesgo recomendada";
    message.textContent = `Tu costo estimado presenta una variacion global de ${t.pct.toFixed(2)}%. Revisa concentracion por activo, evita promediar a ciegas y conserva una reserva para imprevistos.`;
  } else if (t.pct > 5) {
    title.textContent = "Ganancias visibles: protege el recorrido";
    message.textContent = `Tu variacion estimada supera ${t.pct.toFixed(2)}%. Considera registrar objetivos y no conviertas una ganancia temporal en una necesidad de compra.`;
  } else {
    title.textContent = "Portafolio estable para observar";
    message.textContent = `Tu variacion estimada es ${t.pct.toFixed(2)}%. Mantene registros claros, revisa comisiones y diversifica solo segun tu tolerancia al riesgo.`;
  }
}

function updateOperationsAssistant() {
  const title = $("#operations-assistant-title");
  const message = $("#operations-assistant-message");
  if (!title || !message) return;
  if (!operations.length) {
    title.textContent = "Estas son tus operaciones";
    message.textContent = "Todavia no hay movimientos registrados. Al agregar compras o ventas, CoinB analizara cantidad, precio y resultado estimado.";
    return;
  }
  const buys = operations.filter((op) => op.type === "Comprar");
  const sells = operations.filter((op) => op.type === "Vender");
  const buyAssets = [...new Set(buys.map((op) => op.asset))];
  const sellAssets = [...new Set(sells.map((op) => op.asset))];
  const best = buys.map((op) => {
    const coinId = COINS[op.asset]?.id;
    const current = prices[coinId];
    const pnl = current ? ((current - op.price) / op.price) * 100 : null;
    return { name: COINS[op.asset]?.name, pnl };
  }).filter((item) => item.pnl !== null).sort((a, b) => b.pnl - a.pnl)[0];

  title.textContent = `${buys.length} compra${buys.length === 1 ? "" : "s"} · ${sells.length} venta${sells.length === 1 ? "" : "s"}`;
  if (best) {
    message.textContent = `El activo comprado con mejor variacion estimada actual es ${best.name}: ${best.pnl >= 0 ? "+" : ""}${best.pnl.toFixed(2)}% respecto a su precio de registro. ${sellAssets.length ? `Tambien registraste ventas de ${sellAssets.map((asset) => COINS[asset].name).join(", ")}.` : "No hay ventas registradas todavia."}`;
  } else {
    message.textContent = `Registraste movimientos en ${buyAssets.map((asset) => COINS[asset].name).join(", ") || "tus activos"}. Espera precios en vivo para calcular el rendimiento estimado.`;
  }
}

function renderPositions(t, money) {
  const list = $(".portfolio-asset-list");
  if (!list) return;
  list.innerHTML = `<div class="portfolio-row portfolio-head"><span>Activo</span><span>Cantidad</span><span>Precio</span><span>Valor</span></div>` +
    t.positions.map((p) => {
      const c = COINS[p.asset];
      return `<div class="portfolio-row"><div class="market-coin"><div class="coin" style="color:${c.color}">${c.symbol[0]}</div><div><strong>${c.name}</strong><span>${c.symbol}</span></div></div>
        <span>${fmtQty(p.qty)}</span><strong>${p.price ? formatMarketPrice(p.price) : "—"}</strong><strong>${money(p.value)}</strong></div>`;
    }).join("");
}

function renderAllocation(t) {
  const donut = $(".donut"), list = $(".allocation-list");
  if (!donut || !list || !t.value) return;
  let acc = 0;
  const stops = t.positions.map((p) => {
    const share = (p.value / t.value) * 100, from = acc; acc += share;
    return `${COINS[p.asset].color} ${from.toFixed(2)}% ${acc.toFixed(2)}%`;
  });
  donut.style.background = `conic-gradient(${stops.join(",")})`;
  const strong = $(".donut strong");
  if (strong) strong.textContent = balanceHidden ? "••••" : formatCompactUsd(t.value);
  list.innerHTML = t.positions.map((p) => `<div><span><i class="dot" style="background:${COINS[p.asset].color}"></i>${COINS[p.asset].name}</span><strong>${((p.value / t.value) * 100).toFixed(1)}%</strong></div>`).join("");
}

function renderOperations() {
  if (!operations.length) { operationsList.innerHTML = '<div class="operations-empty">No hay operaciones registradas</div>'; return; }
  operationsList.innerHTML = operations.slice(0, 100).map((op) => {
    const buy = op.type === "Comprar", c = COINS[op.asset];
    const when = new Date(op.date).toLocaleString("es-ES", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    return `<div class="operation-row"><div class="operation-kind ${buy ? "buy" : "sell"}">${buy ? "↗" : "↘"}</div>
      <div><strong>${op.type} de ${c.name}</strong><span>${when} · ${fmtQty(op.qty)} ${c.symbol} @ ${formatMarketPrice(op.price)}</span></div>
      <strong class="change ${buy ? "up" : "down"}">${buy ? "+" : "-"}${formatStoredUsd(op.amount)}</strong></div>`;
  }).join("");
}

/* ---------- Grafico del portafolio (historial real) ---------- */
function recordSnapshot(force = false) {
  const t = totals();
  if (!t.positions.length) return;
  const now = Date.now(), last = history[history.length - 1];
  if (last && now - last.t < 30000 && !force) return;
  if (last && now - last.t < 30000) last.v = t.value; else history.push({ t: now, v: t.value });
  history = history.slice(-600);
  store.set("coinb-v2-history", history);
}

function drawPortfolioChart() {
  const svg = $(".line-chart svg"); if (!svg) return;
  const since = Date.now() - chartDays * 86400000;
  let pts = history.filter((p) => p.t >= since);
  if (pts.length < 2) { const v = pts[0]?.v ?? totals().value; pts = [{ t: Date.now() - 60000, v }, { t: Date.now(), v }]; }
  const min = Math.min(...pts.map((p) => p.v)), max = Math.max(...pts.map((p) => p.v)), span = max - min || 1;
  const t0 = pts[0].t, tSpan = pts[pts.length - 1].t - t0 || 1;
  const xy = pts.map((p) => `${(((p.t - t0) / tSpan) * 700).toFixed(1)} ${(165 - ((p.v - min) / span) * 130).toFixed(1)}`);
  const line = "M" + xy.join(" L");
  $(".line", svg).setAttribute("d", line);
  $(".area", svg).setAttribute("d", `${line} L700 190 L0 190 Z`);
  const labels = document.querySelectorAll(".chart-dates span");
  labels.forEach((el, i) => {
    const d = new Date(t0 + (tSpan * i) / Math.max(1, labels.length - 1));
    el.textContent = chartDays <= 1 ? d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("es-ES", { day: "2-digit", month: "short" });
  });
}

function setPrices(data) {
  Object.entries(data).forEach(([id, v]) => {
    if (Number.isFinite(v?.usd) && v.usd > 0) prices[id] = v.usd;
    if (Number.isFinite(v?.usd_24h_change)) changes[id] = v.usd_24h_change;
  });
  store.set("coinb-v2-prices", prices);
  recordSnapshot();
  renderAll();
  updateSummaryAssistant();
}

function updateSummaryAssistant() {
  const entries = Object.entries(changes).filter(([, change]) => Number.isFinite(change));
  if (!entries.length) return;
  const strongest = entries.reduce((top, item) => Math.abs(item[1]) > Math.abs(top[1]) ? item : top);
  const [id, change] = strongest;
  const coin = Object.values(COINS).find((item) => item.id === id);
  const name = coin?.name || id;
  const title = $("#summary-assistant-title");
  const message = $("#summary-assistant-message");
  if (!title || !message) return;
  if (Math.abs(change) >= 5) {
    title.textContent = change > 0 ? `${name} subio con fuerza` : `${name} bajo con fuerza`;
    message.textContent = `${name} varia ${change >= 0 ? "+" : ""}${change.toFixed(2)}% en 24 h. Es un movimiento brusco: compara volumen, noticias y riesgo antes de decidir.`;
  } else {
    title.textContent = `Seguimiento activo de ${name}`;
    message.textContent = `${name} se mueve ${change >= 0 ? "+" : ""}${change.toFixed(2)}% en 24 h. CoinB revisa tendencias y noticias sin prometer resultados.`;
  }
}

/* ---------- Vistas ---------- */
function hideAllViews() {
  [summaryGrid, dashboardGrid, marketView, portfolioView, operationsView, noveltiesView, summaryEmpty].forEach((el) => (el.hidden = true));
}
function showDashboardView() {
  hideAllViews();
  const has = getPositions().length > 0;
  summaryGrid.hidden = !has;
  dashboardGrid.hidden = false;
  summaryEmpty.hidden = has;
  $(".chart-panel").hidden = !has;
  $(".allocation-panel").hidden = !has;
  $(".assets-panel").hidden = true;
  pageTitle.textContent = "Resumen cripto";
  renderAll();
}
function syncPortfolio() {
  const has = getPositions().length > 0;
  $("#portfolio-empty").hidden = has;
  portfolioView.querySelector(".portfolio-summary").hidden = !has;
  portfolioView.querySelector(".portfolio-assets").hidden = !has;
}
function showPortfolioView() {
  hideAllViews(); portfolioView.hidden = false; pageTitle.textContent = "Portafolio";
  syncPortfolio(); renderAll();
  portfolioView.scrollIntoView({ behavior: "smooth", block: "start" });
}
function showMarketView() {
  hideAllViews(); marketView.hidden = false; pageTitle.textContent = "Mercado";
  marketView.scrollIntoView({ behavior: "smooth", block: "start" });
  loadMarket(marketCoins.length ? "refresh" : "first");
}
function showOperationsView() {
  hideAllViews(); operationsView.hidden = false; pageTitle.textContent = "Operaciones";
  renderAll();
  operationsView.scrollIntoView({ behavior: "smooth", block: "start" });
}
function showNoveltiesView() {
  hideAllViews();
  noveltiesView.hidden = false;
  pageTitle.textContent = "Novedades";
  noveltiesView.scrollIntoView({ behavior: "smooth", block: "start" });
}
function afterChange() {
  if (currentPage === "Resumen") showDashboardView();
  else { if (currentPage === "Portafolio") syncPortfolio(); renderAll(); }
}
function go(page) {
  if (page === "Ajustes") { themeToggle.click(); return; }
  currentPage = page;
  document.querySelectorAll(".nav-item[data-page]").forEach((nav) => {
    const on = nav.dataset.page === page;
    nav.classList.toggle("active", on);
    on ? nav.setAttribute("aria-current", "page") : nav.removeAttribute("aria-current");
  });
  ({ Resumen: showDashboardView, Portafolio: showPortfolioView, Mercado: showMarketView, Operaciones: showOperationsView, Novedades: showNoveltiesView })[page]?.();
}
document.querySelectorAll(".nav-item[data-page]").forEach((item) => item.addEventListener("click", () => go(item.dataset.page)));
["#summary-connect", "#portfolio-register", "#portfolio-operate"].forEach((s) => $(s).addEventListener("click", () => go("Operaciones")));
$("#show-market").addEventListener("click", () => go("Mercado"));
$("#open-market-search").addEventListener("click", () => { go("Mercado"); setTimeout(() => marketSearch.focus(), 350); });
$("#close-novelties").addEventListener("click", () => go("Resumen"));
document.querySelectorAll("[data-novelty]").forEach((button) => {
  button.addEventListener("click", () => {
    const response = $("#novelty-response");
    if (!response) return;
    const responses = {
      liked: "Gracias por la experiencia. CoinB recomienda guardar esa preferencia y seguir explorando los dos visuales.",
      visual: "Nueva experiencia sugerida: un radar 3D para comparar tendencias. Intenta primero el Sistema Solar o la Colmena Neuronal.",
      tools: "CoinB puede sumar alertas personalizadas, filtros de riesgo y seguimiento de tus objetivos. Enviale tu idea al autor.",
    };
    response.textContent = responses[button.dataset.novelty] || "CoinB recibio tu sugerencia.";
  });
});
$("#open-neural-visual").addEventListener("click", () => {
  sessionStorage.setItem("coinb-return-view", "Novedades");
  window.location.href = "Visual%20neural.html";
});
$("#open-system-visual").addEventListener("click", () => {
  sessionStorage.setItem("coinb-return-view", "Novedades");
  window.location.href = "Visual%20Sistema.html";
});

/* ---------- Formularios y controles ---------- */
$("#open-trade").addEventListener("click", () => { modal.hidden = false; tradeForm.elements.amount.focus(); });
function closeModal() { modal.hidden = true; tradeForm.reset(); }
$("#close-trade").addEventListener("click", closeModal);
modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !modal.hidden) closeModal(); });
tradeForm.addEventListener("submit", (e) => { e.preventDefault(); submitOrder(tradeForm, closeModal); });
$("#operations-form").addEventListener("submit", (e) => { e.preventDefault(); submitOrder(e.target); });
$("#operations-create").addEventListener("click", () => { $("#operations-form").elements.amount.focus(); });

$("#toggle-balance").addEventListener("click", () => { balanceHidden = !balanceHidden; store.set("coinb-v2-hidden", balanceHidden); renderAll(); });
document.querySelectorAll(".range-tabs button").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".range-tabs button").forEach((b) => b.classList.remove("active"));
    button.classList.add("active");
    chartDays = { "1D": 1, "1S": 7, "1M": 30, "1A": 365 }[button.textContent.trim()] || 30;
    drawPortfolioChart();
  });
});

const marketList = document.querySelector("#market-list");
const marketSearch = document.querySelector("#market-search");
const loadMoreButton = document.querySelector("#load-more");
let marketCoins = [];
let marketPage = 1;
let marketLoading = false;
let selectedCoinId = null;
let selectedChartDays = 1;
let chartLoading = false;

function formatCompactUsd(value) {
  if (!Number.isFinite(value)) return "$0";
  return new Intl.NumberFormat("es-ES", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

function formatMarketPrice(price) {
  return new Intl.NumberFormat("es-ES", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: price < 1 ? 4 : 2,
    maximumFractionDigits: price < 1 ? 4 : 2,
  }).format(price);
}

function formatMarketCap(value) {
  if (!Number.isFinite(value)) return "$0";
  return new Intl.NumberFormat("es-ES", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

async function loadMarket(mode = "more") {
  if (marketLoading) return;
  if (mode === "more" && !marketCoins.length) mode = "first";
  const page = mode === "more" ? marketPage : 1;
  marketLoading = true;
  loadMoreButton.disabled = true;
  loadMoreButton.textContent = "Cargando...";
  if (!marketCoins.length) marketList.innerHTML = '<div class="market-loading">Cargando mercado...</div>';
  try {
    const response = await fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=${page}&sparkline=false&price_change_percentage=1h,24h,7d,30d,1y`);
    if (response.status === 429) throw new Error("Limite de la API: reintenta en un minuto");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const coins = await response.json();
    if (!Array.isArray(coins)) throw new Error("Respuesta invalida");
    if (page === 1) store.set("coinb-market-cache", coins);
    const byId = new Map(marketCoins.map((coin) => [coin.id, coin]));
    coins.forEach((coin) => byId.set(coin.id, coin));
    marketCoins = [...byId.values()];
    if (mode === "more") marketPage += 1; else if (mode === "first") marketPage = 2;
    renderMarket();
  } catch (error) {
    if (!marketCoins.length) {
      const cached = store.get("coinb-market-cache", []);
      if (cached.length) { marketCoins = cached; marketPage = 2; renderMarket(); }
      else marketList.innerHTML = `<div class="market-loading">No se pudo cargar el mercado. ${esc(error.message)}</div>`;
    }
  } finally {
    marketLoading = false;
    loadMoreButton.disabled = false;
    loadMoreButton.textContent = "Cargar mas criptomonedas";
  }
}

function renderMarket() {
  const query = marketSearch.value.trim().toLowerCase();
  const coins = marketCoins.filter((coin) =>
    !query ||
    coin.name.toLowerCase().includes(query) ||
    coin.symbol.toLowerCase().includes(query)
  );

  if (!coins.length) {
    marketList.innerHTML = '<div class="market-loading">No hay monedas que coincidan.</div>';
    return;
  }

  const keepScroll = marketList.scrollTop;
  marketList.innerHTML = coins.map((coin) => {
    const change = coin.price_change_percentage_24h;
    const changeClass = typeof change === "number" && change < 0 ? "down" : "up";
    const changeText = typeof change === "number"
      ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`
      : "0.00%";
    return `
      <article class="market-coin-row ${selectedCoinId === coin.id ? "active" : ""}" data-coin-id="${esc(coin.id)}">
        <span class="market-rank">${coin.market_cap_rank || "-"}</span>
        <div class="market-coin">
          <img src="${esc(coin.image)}" alt="" loading="lazy" />
          <div><strong>${esc(coin.name)}</strong><span>${esc(coin.symbol)}</span></div>
        </div>
        <strong class="market-price">${formatMarketPrice(coin.current_price)}</strong>
        <span class="market-change ${changeClass}">${changeText}</span>
      </article>
    `;
  }).join("");
  marketList.scrollTop = keepScroll;

  marketList.querySelectorAll(".market-coin-row").forEach((row) => {
    row.addEventListener("click", () => selectMarketCoin(row.dataset.coinId));
  });
  updateMarketAssistant();
  if (!selectedCoinId && coins.length) {
    selectMarketCoin(coins[0].id);
  }
}

function updateMarketAssistant() {
  const title = $("#market-assistant-title");
  const message = $("#market-assistant-message");
  const tags = $("#market-assistant-tags");
  if (!title || !message || !marketCoins.length) return;
  const reliable = marketCoins
    .filter((coin) => coin.market_cap_rank && coin.market_cap_rank <= 100 && !["usdt","usdc","dai","fdusd"].includes(coin.symbol?.toLowerCase()) && Number.isFinite(coin.current_price) && coin.current_price > 0)
    .sort((a, b) => a.current_price - b.current_price);
  const cheapest = reliable[0];
  const momentum = marketCoins
    .filter((coin) => coin.market_cap_rank && coin.market_cap_rank <= 100 && Number.isFinite(coin.price_change_percentage_24h))
    .sort((a, b) => b.price_change_percentage_24h - a.price_change_percentage_24h)[0];
  if (cheapest && momentum) {
    title.textContent = `${cheapest.name} es la mas barata en este radar`;
    message.textContent = `Entre activos con ranking visible, ${cheapest.name} cotiza cerca de ${formatMarketPrice(cheapest.current_price)}. ${momentum.name} lidera el movimiento diario con ${momentum.price_change_percentage_24h >= 0 ? "+" : ""}${momentum.price_change_percentage_24h.toFixed(2)}%. No es una recomendacion: verifica volumen y liquidez.`;
  } else {
    title.textContent = "Radar esperando mas datos";
    message.textContent = "Cargue mas activos para comparar precio, capitalizacion y variacion sin confundir volatilidad con una oportunidad segura.";
  }
  if (tags) tags.innerHTML = `<span>${cheapest ? cheapest.symbol.toUpperCase() : "Precio"} visible</span><span>Top 100 por ranking</span><span>Analisis, no promesa</span>`;
}


marketSearch.addEventListener("input", renderMarket);
loadMoreButton.addEventListener("click", () => loadMarket("more"));
window.setInterval(() => {
  if (!document.querySelector("#market-view").hidden) loadMarket("refresh");
}, 60_000);

async function selectMarketCoin(coinId, openChart = false) {
  const coin = marketCoins.find((item) => item.id === coinId);
  if (!coin) return;

  selectedCoinId = coinId;
  const chartPanel = document.querySelector(".market-chart-panel");
  chartPanel.hidden = false;
  document.querySelectorAll(".market-coin-row").forEach((row) => {
    row.classList.toggle("active", row.dataset.coinId === coinId);
  });

  document.querySelector("#chart-coin-name").textContent = coin.name;
  document.querySelector("#chart-coin-symbol").textContent = coin.symbol.toUpperCase();
  document.querySelector("#chart-coin-image").src = coin.image;
  document.querySelector("#chart-current-price").textContent = formatMarketPrice(coin.current_price);

  const change = coin.price_change_percentage_24h;
  const chartChange = document.querySelector("#chart-change");
  chartChange.textContent = typeof change === "number"
    ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`
    : "0.00%";
  chartChange.style.color = typeof change === "number" && change < 0 ? "var(--red)" : "var(--green)";

  document.querySelector("#metric-high").textContent = formatMarketPrice(coin.high_24h);
  document.querySelector("#metric-low").textContent = formatMarketPrice(coin.low_24h);
  document.querySelector("#metric-volume").textContent = formatCompactUsd(coin.total_volume);
  document.querySelector("#metric-market-cap").textContent = formatCompactUsd(coin.market_cap);

  await loadCandles(coinId);
}

let candleRequest = 0;
async function loadCandles(coinId) {
  const request = ++candleRequest, days = selectedChartDays, cacheKey = `coinb-ohlc-${coinId}-${days}`;
  const box = document.querySelector("#chart-loading");
  box.textContent = "Cargando velas...";
  box.classList.remove("hidden");
  try {
    if (days < 0.1) {
      const response = await fetch(`https://api.coingecko.com/api/v3/coins/${coinId}/market_chart?vs_currency=usd&days=1&interval=hourly`);
      if (!response.ok) throw new Error(response.status === 429 ? "Limite de la API" : `HTTP ${response.status}`);
      const data = await response.json();
      const prices = Array.isArray(data?.prices) ? data.prices : [];
      if (!prices.length) throw new Error("Sin datos de 1 hora");
      const candles = prices.map((point, index) => {
        const previous = index ? prices[index - 1][1] : point[1];
        const open = previous;
        const close = point[1];
        const high = Math.max(open, close);
        const low = Math.min(open, close);
        return [point[0], open, high, low, close];
      });
      store.set(cacheKey, candles);
      if (request !== candleRequest) return;
      drawCandlesticks(candles);
      box.classList.add("hidden");
      return;
    }

    const response = await fetch(`https://api.coingecko.com/api/v3/coins/${coinId}/ohlc?vs_currency=usd&days=${days}`);
    if (!response.ok) throw new Error(response.status === 429 ? "Limite de la API" : `HTTP ${response.status}`);
    const candles = await response.json();
    if (!Array.isArray(candles) || !candles.length) throw new Error("Sin datos OHLC");
    store.set(cacheKey, candles);
    if (request !== candleRequest) return;
    drawCandlesticks(candles);
    box.classList.add("hidden");
  } catch (error) {
    if (request !== candleRequest) return;
    const cached = store.get(cacheKey, []);
    if (cached.length) { drawCandlesticks(cached); box.textContent = "Datos guardados"; setTimeout(() => box.classList.add("hidden"), 900); }
    else box.textContent = `No se pudieron cargar las velas (${error.message})`;
  }
}

function drawCandlesticks(candles) {
  const canvas = document.querySelector("#candlestick-chart");
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(rect.width * dpr));
  canvas.height = Math.max(1, Math.floor(rect.height * dpr));
  const context = canvas.getContext("2d");
  context.setTransform(dpr, 0, 0, dpr, 0, 0);

  const width = rect.width;
  const height = rect.height;
  const padding = { top: 18, right: 62, bottom: 32, left: 12 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;

  context.clearRect(0, 0, width, height);
  context.font = "9px DM Sans, sans-serif";
  context.textBaseline = "middle";

  const highs = candles.map((candle) => candle[2]);
  const lows = candles.map((candle) => candle[3]);
  const maxPrice = Math.max(...highs);
  const minPrice = Math.min(...lows);
  const range = maxPrice - minPrice || 1;
  const step = chartWidth / candles.length;
  const candleWidth = Math.max(2, Math.min(12, step * 0.62));

  for (let index = 0; index <= 4; index += 1) {
    const y = padding.top + (chartHeight / 4) * index;
    const price = maxPrice - (range / 4) * index;
    context.strokeStyle = "rgba(128,145,136,.14)";
    context.beginPath();
    context.moveTo(padding.left, y);
    context.lineTo(width - padding.right + 8, y);
    context.stroke();
    context.fillStyle = "#718079";
    context.textAlign = "left";
    context.fillText(formatMarketPrice(price), width - padding.right + 14, y);
  }

  candles.forEach((candle, index) => {
    const [, open, high, low, close] = candle;
    const x = padding.left + step * index + step / 2;
    const yHigh = padding.top + ((maxPrice - high) / range) * chartHeight;
    const yLow = padding.top + ((maxPrice - low) / range) * chartHeight;
    const yOpen = padding.top + ((maxPrice - open) / range) * chartHeight;
    const yClose = padding.top + ((maxPrice - close) / range) * chartHeight;
    const bullish = close >= open;

    context.strokeStyle = bullish ? "#adff2f" : "#ff4d6d";
    context.fillStyle = bullish ? "#adff2f" : "#ff4d6d";
    context.beginPath();
    context.moveTo(x, yHigh);
    context.lineTo(x, yLow);
    context.stroke();

    const bodyTop = Math.min(yOpen, yClose);
    const bodyHeight = Math.max(1, Math.abs(yClose - yOpen));
    context.fillRect(x - candleWidth / 2, bodyTop, candleWidth, bodyHeight);
  });

  context.fillStyle = "#68766f";
  context.textAlign = "center";
  const labelCount = Math.min(5, candles.length);
  for (let index = 0; index < labelCount; index += 1) {
    const candleIndex = Math.round((candles.length - 1) * index / Math.max(1, labelCount - 1));
    const timestamp = candles[candleIndex][0];
    const date = new Date(timestamp);
    const label = selectedChartDays <= 1
      ? date.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })
      : date.toLocaleDateString("es-ES", { day: "2-digit", month: "short" });
    const x = padding.left + step * candleIndex + step / 2;
    context.fillText(label, x, height - 12);
  }
}

document.querySelectorAll(".chart-ranges button").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".chart-ranges button").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    selectedChartDays = Number(button.dataset.days);
    if (selectedCoinId) loadCandles(selectedCoinId);
  });
});

window.addEventListener("resize", () => {
  if (!selectedCoinId) return;
  const cached = store.get(`coinb-ohlc-${selectedCoinId}-${selectedChartDays}`, []);
  if (cached.length) drawCandlesticks(cached);
});

const liveStatus = document.querySelector("#live-status");
const themeToggle = document.querySelector("#theme-toggle");
const savedTheme = store.get("coinb-theme", null);
const initialTheme = savedTheme || (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
document.body.classList.add(`theme-${initialTheme}`);
document.body.classList.add("market-bull");

themeToggle.addEventListener("click", () => {
  const nextTheme = document.body.classList.contains("theme-light") ? "dark" : "light";
  document.body.classList.remove("theme-light", "theme-dark");
  document.body.classList.add(`theme-${nextTheme}`);
  store.set("coinb-theme", nextTheme);
  document.querySelector('meta[name="theme-color"]').setAttribute("content", nextTheme === "light" ? "#edf1ee" : "#05070a");
});

function applyMarketMood(data) {
  const changes = Object.values(data)
    .map((values) => values.usd_24h_change)
    .filter((change) => typeof change === "number");
  if (!changes.length) return;

  const average = changes.reduce((sum, change) => sum + change, 0) / changes.length;
  document.body.classList.remove("market-bull", "market-bear");
  document.body.classList.add(average >= 0 ? "market-bull" : "market-bear");

  const mood = average >= 0 ? "Alcista" : "Bajista";
  liveStatus.dataset.mood = mood;
  liveStatus.innerHTML = `<i></i> En vivo · ${mood}`;
  liveStatus.title = `Mercado ${mood.toLowerCase()} · Ultima actualizacion: ${new Date().toLocaleTimeString("es-ES")}`;
}

function formatUsd(price) {
  return new Intl.NumberFormat("es-ES", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: price < 10 ? 2 : 2,
    maximumFractionDigits: price < 10 ? 2 : 2,
  }).format(price);
}

async function updateLivePrices() {
  const ids = "bitcoin,ethereum,solana,usd-coin";
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`;

  try {
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const data = await response.json();
    liveStatus.className = "live-status online";
    liveStatus.innerHTML = "<i></i> En vivo";
    applyMarketMood(data);
    detectMarketAlerts(data);
    setPrices(data);

    Object.entries(data).forEach(([coin, values]) => {
      const price = values.usd;
      const change = values.usd_24h_change;
      if (typeof price !== "number") return;

      document.querySelectorAll(`[data-market-price="${coin}"]`).forEach((element) => {
        element.textContent = formatUsd(price);
      });

      document.querySelectorAll(`[data-market-change="${coin}"]`).forEach((element) => {
        element.textContent = `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`;
        element.classList.toggle("up", change >= 0);
        element.classList.toggle("down", change < 0);
      });
    });

    liveStatus.title = `Ultima actualizacion: ${new Date().toLocaleTimeString("es-ES")}`;
  } catch (error) {
    liveStatus.className = "live-status offline";
    liveStatus.innerHTML = "<i></i> Datos locales";
    liveStatus.title = `Sin conexion con CoinGecko: ${error.message}`;
  }
}

updateLivePrices();
window.setInterval(updateLivePrices, 60_000);

const notificationButton = document.querySelector(".notification");
const notificationsDrawer = document.querySelector("#notifications-drawer");
const notificationBackdrop = document.querySelector("#notification-backdrop");
const closeNotifications = document.querySelector("#close-notifications");
const notificationsList = document.querySelector("#notifications-list");
const notificationDot = notificationButton.querySelector("span");
const marketAlertCache = new Set();

function openNotifications() {
  notificationsDrawer.hidden = false;
  notificationBackdrop.hidden = false;
  notificationDot.style.display = "none";
  notificationButton.setAttribute("aria-expanded", "true");
}

function closeNotificationPanel() {
  notificationsDrawer.hidden = true;
  notificationBackdrop.hidden = true;
  notificationButton.setAttribute("aria-expanded", "false");
}

notificationButton.addEventListener("click", openNotifications);
closeNotifications.addEventListener("click", closeNotificationPanel);
notificationBackdrop.addEventListener("click", closeNotificationPanel);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !notificationsDrawer.hidden) closeNotificationPanel();
});

notificationButton.setAttribute("aria-controls", "notifications-drawer");
notificationButton.setAttribute("aria-expanded", "false");

function addNotification({ category, symbol, title, description, time = "Ahora" }) {
  const item = document.createElement("article");
  item.className = "notification-item unread";
  item.dataset.category = category;

  const symbolElement = document.createElement("span");
  symbolElement.className = `notification-symbol ${symbol}`;
  symbolElement.textContent = category === "news" ? "N" : symbol === "bear" ? "↓" : "↑";

  const content = document.createElement("div");
  const heading = document.createElement("strong");
  const paragraph = document.createElement("p");
  const timestamp = document.createElement("time");

  heading.textContent = title;
  paragraph.textContent = description;
  timestamp.textContent = time;
  content.append(heading, paragraph, timestamp);
  item.append(symbolElement, content);
  notificationsList.prepend(item);
  notificationDot.style.display = "";
  notificationButton.setAttribute("aria-label", "Notificaciones nuevas");
}

function detectMarketAlerts(data) {
  Object.entries(data).forEach(([coin, values]) => {
    const change = values.usd_24h_change;
    if (typeof change !== "number") return;

    if (coin === "usd-coin") return;
    const direction = change >= 5 ? "bull" : change <= -5 ? "bear" : null;
    if (!direction) return;

    const key = `${coin}-${direction}-${Math.trunc(change)}`;
    if (marketAlertCache.has(key)) return;
    marketAlertCache.add(key);

    const name = coin === "bitcoin" ? "Bitcoin" : coin === "ethereum" ? "Ethereum" : "Solana";
    addNotification({
      category: "market",
      symbol: direction,
      title: direction === "bull"
        ? `Alza fuerte de ${name}`
        : `Baja violenta de ${name}`,
      description: `${name} se movio ${change >= 0 ? "+" : ""}${change.toFixed(2)}% en las ultimas 24 horas.`,
    });
  });
}

async function updateCryptoNews() {
  try {
    const feedUrl = "https://www.coindesk.com/arc/outboundfeeds/rss/";
    const response = await fetch(
      `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(feedUrl)}&count=4`
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.status !== "ok") throw new Error(payload.message || "Feed no disponible");
    const articles = payload.items?.slice(0, 4) || [];
    const summaryList = document.querySelector("#crypto-news-list");
    const summaryStatus = document.querySelector("#crypto-news-status");
    if (summaryList) summaryList.replaceChildren();
    if (summaryStatus) {
      summaryStatus.textContent = "Actualizado";
      summaryStatus.classList.add("updated");
    }
    if (articles.length) {
      const title = $("#summary-assistant-title");
      const message = $("#summary-assistant-message");
      if (title) title.textContent = "Importante en las noticias";
      if (message) message.textContent = `${articles[0].title || "Hay una nueva actualizacion relevante"} CoinB mantiene la informacion separada de consejos financieros.`;
    }
    if (!articles.length) {
      if (summaryStatus) summaryStatus.textContent = "Sin noticias";
      if (summaryList) summaryList.innerHTML = '<div class="crypto-news-loading">No hay noticias disponibles en este momento.</div>';
    }

    articles.forEach((article) => {
      const newsId = article.guid || article.link || article.title;
      if (!document.querySelector(`[data-news-id="${CSS.escape(newsId)}"]`)) {
        const item = document.createElement("article");
        item.className = "notification-item";
        item.dataset.category = "news";
        item.dataset.newsId = String(newsId);
        item.innerHTML = `
          <span class="notification-symbol news">N</span>
          <div>
            <strong></strong>
            <p></p>
            <time></time>
          </div>
        `;
        item.querySelector("strong").textContent = article.title || "Noticia cripto";
        item.querySelector("p").textContent = article.description
          ? `${article.description.replace(/<[^>]*>/g, "").slice(0, 120)}${article.description.replace(/<[^>]*>/g, "").length > 120 ? "..." : ""}`
          : "Consulta la fuente original para conocer los detalles.";
        item.querySelector("time").textContent = article.author
          ? `${article.author} · ${new Date(article.pubDate).toLocaleDateString("es-ES")}`
          : "Noticia reciente";
        item.addEventListener("click", () => {
          if (article.link) window.open(article.link, "_blank", "noopener,noreferrer");
        });
        notificationsList.append(item);
      }

      if (summaryList) {
        const summaryItem = document.createElement("a");
        summaryItem.className = "crypto-news-item";
        summaryItem.href = article.link || "https://www.coindesk.com/";
        summaryItem.target = "_blank";
        summaryItem.rel = "noopener noreferrer";
        summaryItem.innerHTML = `
          <span>N</span>
          <div>
            <strong></strong>
            <p></p>
            <time></time>
          </div>
        `;
        summaryItem.querySelector("strong").textContent = article.title || "Noticia cripto";
        summaryItem.querySelector("p").textContent = article.description
          ? article.description.replace(/<[^>]*>/g, "").slice(0, 145)
          : "Consulta la fuente original para conocer los detalles.";
        const pubDate = new Date(article.pubDate);
        summaryItem.querySelector("time").textContent = Number.isNaN(pubDate.getTime())
          ? "Noticia reciente"
          : pubDate.toLocaleDateString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
        summaryList.append(summaryItem);
      }
    });
  } catch (error) {
    liveStatus.title = `${liveStatus.title || ""} · Noticias no disponibles`;
    const summaryList = document.querySelector("#crypto-news-list");
    const summaryStatus = document.querySelector("#crypto-news-status");
    if (summaryStatus) summaryStatus.textContent = "Sin conexión";
    if (summaryList) summaryList.innerHTML = '<div class="crypto-news-loading">No se pudieron cargar las noticias en este momento.</div>';
  }
}

document.querySelectorAll(".notification-tabs button").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".notification-tabs button").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");

    const filter = button.dataset.filter;
    document.querySelectorAll(".notification-item").forEach((item) => {
      item.hidden = filter !== "all" && item.dataset.category !== filter;
    });
  });
});

document.querySelector("#mark-read").addEventListener("click", () => {
  document.querySelectorAll(".notification-item.unread").forEach((item) => item.classList.remove("unread"));
  notificationDot.style.display = "none";
});

updateCryptoNews();
window.setInterval(updateCryptoNews, 15 * 60_000);

const installButton = document.querySelector("#install-app");
let deferredInstallPrompt = null;
const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
const isAppleMobile = /iPad|iPhone|iPod/.test(window.navigator.userAgent) ||
  (window.navigator.platform === "MacIntel" && window.navigator.maxTouchPoints > 1);

if (isStandalone) {
  installButton.hidden = true;
} else {
  installButton.hidden = false;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    installButton.hidden = false;
  });
}

installButton.addEventListener("click", async () => {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installButton.hidden = true;
    return;
  }

  if (isAppleMobile) {
    showToast("En Safari: pulsa Compartir y luego «Agregar a inicio»");
  } else {
    showToast("Abre el menu del navegador y elige «Instalar aplicación»");
  }
});

window.addEventListener("appinstalled", () => {
  installButton.hidden = true;
  showToast("CoinB instalada correctamente");
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

const returnView = sessionStorage.getItem("coinb-return-view");
if (returnView) sessionStorage.removeItem("coinb-return-view");
go(returnView === "Novedades" ? "Novedades" : "Resumen");


/* ===== Fondo panal de abeja: ondas de agua y luz segun tema y mercado ===== */
(function hiveBackground() {
  const canvas = document.createElement("canvas");
  canvas.id = "hive-bg";
  canvas.setAttribute("aria-hidden", "true");
  document.body.prepend(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const mobile = window.matchMedia("(max-width: 760px)").matches;
  const reduce = mobile || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce) {
    canvas.remove();
    return;
  }
  const VX = [0, 1, 2, 3, 4, 5].map((i) => Math.cos(Math.PI / 6 + (i * Math.PI) / 3));
  const VY = [0, 1, 2, 3, 4, 5].map((i) => Math.sin(Math.PI / 6 + (i * Math.PI) / 3));
  let W, H, R, hexes = [], ripples = [], color = "#adff2f", bear = false, light = false, last = 0;
  let lastFrame = 0;

  function build() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    R = W < 760 ? 28 : 38;
    const w = Math.sqrt(3) * R, h = 1.5 * R;
    hexes = [];
    for (let row = -1; row * h < H + R; row++)
      for (let col = -1; col * w < W + w; col++) hexes.push({ x: col * w + (row & 1 ? w / 2 : 0), y: row * h, e: 0 });
  }
  function sync() {
    const cs = getComputedStyle(document.body);
    color = cs.getPropertyValue("--purple").trim() || "#adff2f";
    bear = document.body.classList.contains("market-bear");
    light = document.body.classList.contains("theme-light");
  }
  const addHex = (x, y, r) => {
    ctx.moveTo(x + VX[0] * r, y + VY[0] * r);
    for (let i = 1; i < 6; i++) ctx.lineTo(x + VX[i] * r, y + VY[i] * r);
    ctx.closePath();
  };
  function poke(x, y, radius, power) {
    for (const h of hexes) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d < radius) h.e = Math.max(h.e, power * (1 - d / radius));
    }
  }
  function ripple(x, y) {
    if (reduce) return;
    ripples.push({ x, y, t: performance.now() / 1000 });
    if (ripples.length > 8) ripples.shift();
    poke(x, y, R * 2.4, 1.4);
  }
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden) return;
    if (window.matchMedia("(max-width: 760px)").matches) {
      canvas.style.display = "none";
      return;
    }
    canvas.style.display = "";
    if (now - lastFrame < 33) return;
    lastFrame = now;
    const t = now / 1000, dt = Math.min(0.05, t - last || 0.016);
    last = t;
    ctx.clearRect(0, 0, W, H);
    ripples = ripples.filter((r) => t - r.t < 2.6);
    const speed = bear ? 520 : 380, amb = reduce ? 0 : bear ? 0.16 : 0.1, flow = bear ? 1.7 : 1;
    const decay = Math.pow(0.05, dt), lit = [];
    ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1;
    ctx.globalAlpha = light ? 0.13 : 0.075;
    ctx.beginPath();
    for (const h of hexes) {
      h.e = h.e < 0.01 ? 0 : h.e * decay;
      let wave = 0;
      for (const r of ripples) {
        const age = t - r.t, ring = Math.hypot(h.x - r.x, h.y - r.y) - age * speed;
        if (Math.abs(ring) < 70) wave += Math.cos((ring / 70) * (Math.PI / 2)) * (1 - age / 2.6);
      }
      const ambient = amb * (0.5 + 0.5 * Math.sin(h.x * 0.012 + h.y * 0.009 - t * flow * 0.9 + Math.sin(h.y * 0.006 + t * 0.4) * 2));
      const level = Math.min(1.6, h.e + Math.max(0, wave) + ambient);
      if (level < 0.12) addHex(h.x, h.y, R - 1.5); else lit.push([h, level, wave]);
    }
    ctx.stroke();
    ctx.shadowColor = color;
    for (const [h, level, wave] of lit) {
      ctx.shadowBlur = level > 0.6 ? 14 * Math.min(level, 1) : 0;
      ctx.beginPath();
      addHex(h.x, h.y, R - 1.5 + Math.max(-2, wave * 4));
      ctx.globalAlpha = Math.min(0.9, 0.08 + level * 0.7);
      ctx.stroke();
      ctx.globalAlpha = Math.min(0.32, level * (light ? 0.14 : 0.2));
      ctx.fill();
    }
    ctx.shadowBlur = 0; ctx.globalAlpha = 1;
  }

  const radius = () => (W < 760 ? 90 : 150);
  window.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" && !reduce) poke(e.clientX, e.clientY, radius(), 1.1); }, { passive: true });
  window.addEventListener("touchmove", (e) => { const p = e.touches[0]; if (p && !reduce) poke(p.clientX, p.clientY, radius(), 1.1); }, { passive: true });
  window.addEventListener("pointerdown", (e) => ripple(e.clientX, e.clientY), { passive: true });
  let resizeTimer;
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(build, 150); });
  build(); sync(); setInterval(sync, 700);
  requestAnimationFrame(frame);
})();
