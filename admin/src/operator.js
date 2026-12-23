"use strict";
// GasTrace operator page, for ChainIntegrate only (operator.html, not indexed): creates a supplier's register
// from the browser. ChainIntegrate's Universal Profile, owner of the factory, signs and pays the creation in
// its own wallet (LUKSO's Universal Profile extension or UP Wallet, found through EIP-6963). The register is
// created without its data key: the supplier makes the data password and the recovery code in their own
// admin page at the first sign-in, so that ChainIntegrate never sees them (external review X-02).

const { JsonRpcProvider, Contract, Interface, getAddress, isAddress, hexlify, randomBytes, id, toUtf8Bytes } = require("ethers");
const qrcode = require("qrcode-generator");
const S = require("../../shared");
const O = require("../../scripts/lib/owner");
const CONFIG = require("../admin-config.json");

const EXPLORER = CONFIG.chainId === 42 ? "https://explorer.execution.mainnet.lukso.network" : "https://explorer.execution.testnet.lukso.network";
const ADMIN_URL = "https://gastrace.chainintegrate.it/";
const NOT_FOR_ADMIN = ["it.chainintegrate.account"]; // the clients' extension never signs ChainIntegrate's administration

const T = {
  it: {
    lang: "English",
    title: "GasTrace · Operatore",
    tagline: "Crea i registri delle bombole per i fornitori (solo ChainIntegrate).",
    connect: "Collega il wallet della UP di ChainIntegrate",
    chooseWallet: "Scegli il wallet",
    noWallet: "Nessun wallet trovato: installa l'estensione Universal Profile di LUKSO o UP Wallet.",
    wrongNetwork: (c) => `Il wallet è sulla rete ${c}: passa a LUKSO (42).`,
    notOwner: (a, o) => `L'account ${a} non è il proprietario della Factory (${o}).`,
    connected: (a) => `Collegato: ${a}, proprietario della Factory.`,
    factory: "Factory",
    registers: "Registri creati",
    none: "Nessun registro.",
    colName: "Nome",
    colOwner: "Titolare",
    colCylinders: "Bombole",
    newRegister: "Nuovo registro",
    company: "Nome dell'azienda (nome della collezione)",
    symbol: "Sigla (maiuscole, 3-8 caratteri)",
    owner: "Account ChainIntegrate del fornitore (indirizzo 0x…)",
    ownerHint: "La UP che gestirà il registro dalla pagina admin con ChainIntegrate Account (estensione o app).",
    badOwner: "Indirizzo del titolare non valido.",
    ownerNotProfile: "L'indirizzo del titolare non è una Universal Profile.",
    badName: "Scrivi il nome dell'azienda.",
    badSymbol: "Sigla: 3-8 lettere maiuscole o cifre.",
    create: "Crea il registro",
    confirmWallet: "Conferma la transazione nel wallet…",
    waiting: "In attesa della conferma della rete…",
    created: "Registro creato.",
    address: "Indirizzo del registro",
    block: "Blocco",
    next: "Al fornitore: apra la pagina admin e acceda con ChainIntegrate Account (estensione sul computer o app sul telefono). Al primo accesso sceglierà la password dei dati e riceverà il codice di recupero (24 parole): li vede solo lui, ChainIntegrate no.",
    openAdmin: "Pagina admin",
    failed: (m) => `Non riuscito: ${m}`,
    rejected: "Annullato nel wallet.",
    relayerTitle: "Relayer",
    relayerUnavailable: "Il relayer non risponde.",
    relayerAddress: "Indirizzo",
    copy: "Copia",
    copied: "Copiato",
    balance: (min) => `Saldo (avviso sotto ${min})`,
    days: (n) => `${n} giorni`,
    autonomy: (avg) => `Autonomia, al consumo degli ultimi 30 giorni (${avg} al giorno)`,
    ops30: "Operazioni negli ultimi 30 giorni",
    problems30: "Problemi negli ultimi 30 giorni (operazioni non riuscite, mail non partite)",
    topUp: "Ricarica il relayer: invia LYX al suo indirizzo dalla UP di ChainIntegrate.",
    noMail: "Le mail del relayer non sono attive: né i documenti né gli avvisi partono.",
    pending: (n) => `${n} operazioni in attesa di conferma.`,
    activity: "Attività degli ultimi 30 giorni",
    chartLabel: "Operazioni per giorno",
    dayTitle: (d) => `${d.docs} documenti, ${d.owner} operazioni dei titolari, ${d.failed} non riuscite, ${d.refused} rifiutate, ${d.mailFailed} mail non partite`,
    keyDocs: "documenti degli autisti",
    keyOwner: "operazioni dei titolari",
    keyProblems: "un problema quel giorno",
    day: "Giorno",
    colDocs: "Documenti",
    colOwnerOps: "Titolari",
    colMails: "Mail",
    colFailed: "Non riuscite",
    colRefused: "Rifiutate",
    colLyx: "Spesa",
    notSent: (n) => `${n} non partite`,
    since: (d) => `Conteggi dal ${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}. Gli avvisi per mail (operazioni non riuscite, mail non partite, molti rifiuti, registro vicino al limite, autonomia sotto 30 giorni, saldo basso) arrivano a ChainIntegrate al massimo una volta al giorno per tipo.`,
    explorer: "Apri nell'explorer",
    registerActivity: (n) => `Attività di ${n}, ultimi 30 giorni`,
    noActivity: "Nessuna operazione negli ultimi 30 giorni.",
    countsOnly: "Solo i conteggi: il contenuto dei documenti è cifrato e ChainIntegrate non lo legge.",
    colStatus: "Stato",
    ready: "Pronto",
    todo: "Da completare",
    todoAlerts: "avvisi di cessione da impostare (qui)",
    todoKeys: "primo accesso del fornitore (password e 24 parole)",
    todoPhones: "nessun telefono autorizzato",
    handoverPending: "cessione in corso",
    alerts: "Avvisi di cessione",
    alertsSet: (a) => `Avvisi a ${a}`,
    alertsMissing: "Avvisi di cessione: mancanti",
    setAlerts: "Imposta avvisi",
    alertsTitle: "Avvisi di cessione",
    alertsIntro: "La mail del fornitore che riceve l'avviso se qualcuno avvia la cessione del registro (ChainIntegrate lo riceve comunque). Di solito l'indirizzo da cui è arrivata la richiesta di attivazione. Si firma con il wallet, senza costi.",
    alertsEmails: "Mail (separate da virgola, al massimo 5)",
    saveAlerts: "Salva avvisi",
    signWallet: "Firma il messaggio nel wallet…",
    alertsSaved: "Avvisi di cessione impostati.",
    badEmails: "Scrivi da 1 a 5 indirizzi mail validi.",
    lastStep: "Ultimo passo: la mail per gli avvisi di cessione.",
    cancel: "Annulla",
  },
  en: {
    lang: "Italiano",
    title: "GasTrace · Operator",
    tagline: "Create suppliers' cylinder registers (ChainIntegrate only).",
    connect: "Connect the wallet of ChainIntegrate's UP",
    chooseWallet: "Choose the wallet",
    noWallet: "No wallet found: install LUKSO's Universal Profile extension or UP Wallet.",
    wrongNetwork: (c) => `The wallet is on network ${c}: switch to LUKSO (42).`,
    notOwner: (a, o) => `The account ${a} is not the factory's owner (${o}).`,
    connected: (a) => `Connected: ${a}, the factory's owner.`,
    factory: "Factory",
    registers: "Registers created",
    none: "No registers.",
    colName: "Name",
    colOwner: "Owner",
    colCylinders: "Cylinders",
    newRegister: "New register",
    company: "Company name (the collection's name)",
    symbol: "Symbol (capitals, 3-8 characters)",
    owner: "The supplier's ChainIntegrate account (0x… address)",
    ownerHint: "The UP that will manage the register from the admin page with ChainIntegrate Account (extension or app).",
    badOwner: "Invalid owner address.",
    ownerNotProfile: "The owner's address is not a Universal Profile.",
    badName: "Type the company's name.",
    badSymbol: "Symbol: 3-8 capitals or digits.",
    create: "Create the register",
    confirmWallet: "Confirm the transaction in the wallet…",
    waiting: "Waiting for the network to confirm…",
    created: "Register created.",
    address: "Register address",
    block: "Block",
    next: "For the supplier: open the admin page and sign in with ChainIntegrate Account (the extension on a computer or the app on a phone). At the first sign-in they choose the data password and get the recovery code (24 words): only they see them, ChainIntegrate does not.",
    openAdmin: "Admin page",
    failed: (m) => `Failed: ${m}`,
    rejected: "Cancelled in the wallet.",
    relayerTitle: "Relayer",
    relayerUnavailable: "The relayer does not answer.",
    relayerAddress: "Address",
    copy: "Copy",
    copied: "Copied",
    balance: (min) => `Balance (alert below ${min})`,
    days: (n) => `${n} days`,
    autonomy: (avg) => `Autonomy, at the last 30 days' use (${avg} a day)`,
    ops30: "Operations in the last 30 days",
    problems30: "Problems in the last 30 days (operations failed, e-mails not sent)",
    topUp: "Top the relayer up: send LYX to its address from ChainIntegrate's UP.",
    noMail: "The relayer's e-mail is off: neither documents nor alerts leave.",
    pending: (n) => `${n} operations waiting for confirmation.`,
    activity: "Activity of the last 30 days",
    chartLabel: "Operations per day",
    dayTitle: (d) => `${d.docs} documents, ${d.owner} owners' operations, ${d.failed} failed, ${d.refused} refused, ${d.mailFailed} e-mails not sent`,
    keyDocs: "drivers' documents",
    keyOwner: "owners' operations",
    keyProblems: "a problem that day",
    day: "Day",
    colDocs: "Documents",
    colOwnerOps: "Owners",
    colMails: "E-mails",
    colFailed: "Failed",
    colRefused: "Refused",
    colLyx: "Spent",
    notSent: (n) => `${n} not sent`,
    since: (d) => `Counts since ${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}. The e-mail alerts (operations failed, e-mails not sent, many refusals, a register near its limit, autonomy under 30 days, low balance) reach ChainIntegrate at most once a day for each kind.`,
    explorer: "Open in the explorer",
    registerActivity: (n) => `Activity of ${n}, last 30 days`,
    noActivity: "No operations in the last 30 days.",
    countsOnly: "Counts only: the documents' contents are encrypted and ChainIntegrate does not read them.",
    colStatus: "Status",
    ready: "Ready",
    todo: "To complete",
    todoAlerts: "handover alerts to set (here)",
    todoKeys: "the supplier's first sign-in (password and 24 words)",
    todoPhones: "no phone authorized",
    handoverPending: "handover in progress",
    alerts: "Handover alerts",
    alertsSet: (a) => `Alerts to ${a}`,
    alertsMissing: "Handover alerts: missing",
    setAlerts: "Set alerts",
    alertsTitle: "Handover alerts",
    alertsIntro: "The supplier's e-mail that gets the alert if someone starts handing the register over (ChainIntegrate gets it anyway). Usually the address the activation request came from. Signed in the wallet, at no cost.",
    alertsEmails: "E-mails (comma separated, at most 5)",
    saveAlerts: "Save alerts",
    signWallet: "Sign the message in the wallet…",
    alertsSaved: "Handover alerts set.",
    badEmails: "Type 1 to 5 valid e-mail addresses.",
    lastStep: "Last step: the e-mail for the handover alerts.",
    cancel: "Cancel",
  },
};

const st = {
  lang: (() => { try { return localStorage.getItem("gastrace.lang") || "it"; } catch { return "it"; } })(),
  provider: new JsonRpcProvider(CONFIG.rpc, CONFIG.chainId, { staticNetwork: true }),
  wallets: [],
  wallet: null,
  account: null,
  registers: null,
  form: { name: "", symbol: "", owner: "" }, // kept across renders
  alertsFor: null, // the register whose alert e-mails are being set
  alertsInput: "",
  result: null,
  msg: null,
  busy: null,
};
const t = () => T[st.lang] || T.it;
const factoryRead = () => new Contract(CONFIG.factory, O.FACTORY_ABI, st.provider);

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const btn = (label, onclick, cls = "") => h("button", { type: "button", class: cls, onclick }, label);
const say = (text, cls = "err") => { st.msg = { text, cls }; st.busy = null; render(); };
const short = (a) => a.slice(0, 8) + "…" + a.slice(-6);
const errText = (e) => (e && (e.code === 4001 || e.code === "ACTION_REJECTED") ? t().rejected : t().failed((e && (e.shortMessage || e.message)) || "?"));

// ------------------------------------------------------------------------------------------------
// Wallet
// ------------------------------------------------------------------------------------------------

function discover() {
  return new Promise((resolve) => {
    const found = new Map();
    const on = (ev) => {
      const d = ev.detail;
      if (d && d.info && d.provider && !NOT_FOR_ADMIN.includes(d.info.rdns)) found.set(d.info.uuid || d.info.rdns, d);
    };
    window.addEventListener("eip6963:announceProvider", on);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    setTimeout(() => {
      window.removeEventListener("eip6963:announceProvider", on);
      const list = [...found.values()];
      if (!list.length && window.lukso) list.push({ info: { name: "Universal Profile", rdns: "window.lukso", uuid: "lukso" }, provider: window.lukso });
      resolve(list);
    }, 800);
  });
}

async function start() {
  st.msg = null;
  st.wallets = await discover();
  if (!st.wallets.length) return say(t().noWallet);
  if (st.wallets.length === 1) return connect(st.wallets[0]);
  render();
}

async function connect(w) {
  st.msg = null;
  try {
    const [account] = await w.provider.request({ method: "eth_requestAccounts" });
    const chainId = Number(await w.provider.request({ method: "eth_chainId" }));
    if (chainId !== Number(CONFIG.chainId)) return say(t().wrongNetwork(chainId));
    const owner = getAddress(await factoryRead().owner());
    if (getAddress(account) !== owner) return say(t().notOwner(getAddress(account), owner));
    st.wallet = w;
    st.account = owner;
    st.msg = { text: t().connected(owner), cls: "ok" };
    await loadRegisters();
  } catch (e) {
    say(errText(e));
  }
}

const RELAYER = CONFIG.relayer.replace(/\/+$/, "");
const getJson = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);

/** Each register and what it still needs: the handover alerts (set here), the supplier's first sign-in, a phone. */
async function loadRegisters() {
  const f = factoryRead();
  const n = Number(await f.registryCount());
  const list = n ? await f.registries(0, n) : [];
  st.registers = await Promise.all(
    list.map(async (a) => {
      const r = new Contract(a, O.REGISTRY_ABI, st.provider);
      const [name, owner, supply, phones, pending, wrap, alerts] = await Promise.all([
        r.getData(id("LSP4TokenName")),
        r.owner(),
        r.totalSupply(),
        r.operatorCount(),
        r.pendingOwner(),
        r.getData(S.KEY_WRAP_DATA_KEYS.password),
        getJson(`${RELAYER}/gcr/alerts?registry=${a}`),
      ]);
      const profile = await getJson(`${RELAYER}/gcr/profile?address=${owner}`);

      return {
        address: a,
        name: name === "0x" ? "" : new TextDecoder().decode(Uint8Array.from(name.slice(2).match(/../g).map((x) => parseInt(x, 16)))),
        owner,
        ownerName: profile && profile.name,
        cylinders: Number(supply),
        phones: Number(phones),
        dataReady: wrap !== "0x",
        pending: !/^0x0{40}$/i.test(pending),
        alerts: alerts || { configured: false, addresses: [] },
      };
    })
  );
  st.stats = await getJson(`${RELAYER}/gcr/stats?days=90`);
  render();
}

// ------------------------------------------------------------------------------------------------
// The relayer (0.3.6): its address and balance, how long the balance lasts, its activity per day; a
// register's line opens that register's activity (counts only: ChainIntegrate cannot read the documents).
// ------------------------------------------------------------------------------------------------

const sum = (days, f) => days.reduce((a, d) => a + (Number(d[f]) || 0), 0);
const lyx = (v) => `${Number(v).toLocaleString(st.lang === "en" ? "en-GB" : "it-IT", { maximumFractionDigits: 4 })} LYX`;
const dmy = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;

/** The last `n` days, with the days without activity as zeros, oldest first. */
function lastDays(days, n, pick = (d) => d) {
  const byDay = Object.fromEntries(days.map((d) => [d.day, pick(d)]));
  const out = [];
  const d0 = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() - i);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    out.push({ day: k, docs: 0, owner: 0, mailSent: 0, mailFailed: 0, failed: 0, refused: 0, lyx: "0", ...(byDay[k] || {}) });
  }
  return out;
}

/** Bars of the operations per day (documents and owner's), a problem day marked. */
function activityChart(days) {
  const tx = t();
  const max = Math.max(1, ...days.map((d) => d.docs + d.owner));
  return h("div", { class: "act-chart", role: "img", "aria-label": tx.chartLabel },
    days.map((d) => {
      const problems = d.failed + d.mailFailed + d.refused;
      return h("div", { class: "act-col", title: `${dmy(d.day)}: ${tx.dayTitle(d)}` },
        h("div", { class: "act-bars" }, h("div", { class: "act-bar docs", style: `height:${(100 * d.docs) / max}%` }), h("div", { class: "act-bar owner", style: `height:${(100 * d.owner) / max}%` })),
        h("div", { class: problems ? "act-flag warn" : "act-flag" }, problems ? "!" : ""),
        h("div", { class: "act-lbl" }, d.day.slice(8, 10)));
    }));
}

function viewRelayer() {
  const tx = t();
  const s = st.stats;
  if (!s) return h("section", { class: "panel" }, h("h2", {}, tx.relayerTitle), h("p", { class: "dim" }, tx.relayerUnavailable));
  const days = lastDays(s.days, 30);
  const low = Number(s.balance) < Number(s.minBalanceWarn);
  const short30 = s.daysLeft !== null && s.daysLeft < 30;
  const copy = btn(tx.copy, async () => {
    try {
      await navigator.clipboard.writeText(s.relayer);
      copy.textContent = tx.copied;
    } catch {
      /* select it instead */
    }
  }, "ghost small");
  return h(
    "section",
    { class: "panel relayer" },
    h("h2", {}, tx.relayerTitle),
    h("p", {}, `${tx.relayerAddress}: `, h("a", { class: "mono", href: `${EXPLORER}/address/${s.relayer}`, target: "_blank", rel: "noopener" }, s.relayer), " ", copy),
    h("div", { class: "stats-row" },
      h("div", { class: low ? "stat warn" : "stat" }, h("div", { class: "n" }, lyx(s.balance)), h("div", { class: "l" }, tx.balance(lyx(s.minBalanceWarn)))),
      h("div", { class: short30 ? "stat warn" : "stat" }, h("div", { class: "n" }, s.daysLeft === null ? "—" : tx.days(s.daysLeft)), h("div", { class: "l" }, tx.autonomy(lyx(s.avgDaily)))),
      h("div", { class: "stat" }, h("div", { class: "n" }, String(sum(days, "docs") + sum(days, "owner"))), h("div", { class: "l" }, tx.ops30)),
      h("div", { class: sum(days, "failed") + sum(days, "mailFailed") ? "stat warn" : "stat" }, h("div", { class: "n" }, String(sum(days, "failed") + sum(days, "mailFailed"))), h("div", { class: "l" }, tx.problems30))),
    low || short30 ? h("p", { class: "warn" }, tx.topUp) : null,
    !s.mail ? h("p", { class: "warn" }, tx.noMail) : null,
    s.pending ? h("p", { class: "dim small" }, tx.pending(s.pending)) : null,
    h("h3", {}, tx.activity),
    activityChart(days),
    h("p", { class: "dim small" }, h("span", { class: "act-key docs" }), ` ${tx.keyDocs}  `, h("span", { class: "act-key owner" }), ` ${tx.keyOwner}  · ! ${tx.keyProblems}`),
    !days.some((d) => d.docs + d.owner + d.refused + d.failed + d.mailFailed) ? h("p", { class: "dim small" }, tx.noActivity) :
    h("table", {}, h("thead", {}, h("tr", {}, [tx.day, tx.colDocs, tx.colOwnerOps, tx.colMails, tx.colFailed, tx.colRefused, tx.colLyx].map((x) => h("th", {}, x)))),
      h("tbody", {}, days.filter((d) => d.docs + d.owner + d.refused + d.failed + d.mailFailed).reverse().slice(0, 14).map((d) => h("tr", {},
        h("td", {}, dmy(d.day)), h("td", {}, String(d.docs)), h("td", {}, String(d.owner)),
        h("td", { class: d.mailFailed ? "warn" : "" }, d.mailFailed ? `${d.mailSent} · ${tx.notSent(d.mailFailed)}` : String(d.mailSent)),
        h("td", { class: d.failed ? "warn" : "" }, String(d.failed)), h("td", { class: d.refused ? "warn" : "" }, String(d.refused)), h("td", {}, lyx(d.lyx)))))),
    h("p", { class: "dim small" }, tx.since(s.since))
  );
}

/** A register's activity (its line clicked). */
function registerActivity(address) {
  const tx = t();
  const s = st.stats;
  if (!s) return h("p", { class: "dim" }, tx.relayerUnavailable);
  const a = address.toLowerCase();
  const days = lastDays(s.days, 30, (d) => ({ day: d.day, ...(d.regs[a] || {}) }));
  const active = days.filter((d) => d.docs + d.owner + d.refused + d.failed + d.mailFailed);
  return h("div", { class: "reg-activity" },
    activityChart(days),
    active.length
      ? h("table", {}, h("thead", {}, h("tr", {}, [tx.day, tx.colDocs, tx.colOwnerOps, tx.colMails, tx.colFailed, tx.colRefused, tx.colLyx].map((x) => h("th", {}, x)))),
          h("tbody", {}, active.reverse().map((d) => h("tr", {}, h("td", {}, dmy(d.day)), h("td", {}, String(d.docs)), h("td", {}, String(d.owner)),
            h("td", { class: d.mailFailed ? "warn" : "" }, d.mailFailed ? `${d.mailSent} · ${tx.notSent(d.mailFailed)}` : String(d.mailSent)),
            h("td", { class: d.failed ? "warn" : "" }, String(d.failed)), h("td", { class: d.refused ? "warn" : "" }, String(d.refused)), h("td", {}, lyx(d.lyx))))))
      : h("p", { class: "dim small" }, tx.noActivity),
    h("p", { class: "dim small" }, tx.countsOnly));
}

/** Sets a register's handover alert e-mails: the factory's owner signs a message in its wallet (no cost). */
async function saveAlerts(registry) {
  const tx = t();
  const emails = st.alertsInput.split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (!emails.length || emails.length > 5 || emails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) return say(tx.badEmails);
  const at = new Date().toISOString();
  const message = `GasTrace: handover alert addresses of register ${getAddress(registry)}: ${emails.join(", ")} (${at})`;
  st.busy = tx.signWallet;
  render();
  try {
    const signature = await st.wallet.provider.request({ method: "personal_sign", params: [hexlify(toUtf8Bytes(message)), st.account] });
    const res = await fetch(`${RELAYER}/gcr/alerts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ registry, emails, at, signature }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || String(res.status));
    st.alertsFor = null;
    st.alertsInput = "";
    st.busy = null;
    st.msg = { text: tx.alertsSaved, cls: "ok" };
    await loadRegisters();
  } catch (e) {
    say(errText(e));
  }
}

function alertsForm(registry) {
  const tx = t();
  return h(
    "div",
    { class: "form" },
    h("p", { class: "dim small" }, tx.alertsIntro),
    h("label", {}, tx.alertsEmails, h("input", { type: "text", value: st.alertsInput, placeholder: "ufficio@…", oninput: (e) => (st.alertsInput = e.target.value) })),
    h("div", { class: "row" }, btn(tx.cancel, () => { st.alertsFor = null; render(); }, "ghost"), btn(tx.saveAlerts, () => saveAlerts(registry), "primary"))
  );
}

function statusCell(r) {
  const tx = t();
  const todo = [];
  if (!r.alerts.configured) todo.push(tx.todoAlerts);
  if (!r.dataReady) todo.push(tx.todoKeys);
  if (!r.phones) todo.push(tx.todoPhones);
  return h(
    "td",
    {},
    r.pending ? h("div", { class: "warn small" }, "⚠ " + tx.handoverPending) : null,
    todo.length ? [h("b", { class: "warn" }, tx.todo + ":"), h("ul", { class: "small" }, todo.map((x) => h("li", {}, x)))] : h("b", { class: "ok" }, "✓ " + tx.ready),
    h("div", { class: "small dim" }, r.alerts.configured ? tx.alertsSet(r.alerts.addresses.join(", ")) : tx.alertsMissing),
    st.alertsFor === r.address ? alertsForm(r.address) : btn(tx.setAlerts, () => { st.alertsFor = r.address; st.alertsInput = ""; render(); }, "ghost small")
  );
}

// ------------------------------------------------------------------------------------------------
// A new register
// ------------------------------------------------------------------------------------------------

async function create(form) {
  const tx = t();
  st.msg = null;
  if (!form.name.trim()) return say(tx.badName);
  if (!/^[A-Z0-9]{3,8}$/.test(form.symbol)) return say(tx.badSymbol);
  if (!isAddress(form.owner)) return say(tx.badOwner);
  const owner = getAddress(form.owner);
  st.busy = "…";
  render();
  try {
    let isProfile = false;
    if ((await st.provider.getCode(owner)) !== "0x") {
      isProfile = await new Contract(owner, ["function supportsInterface(bytes4) view returns (bool)"], st.provider).supportsInterface("0x24871b3d").catch(() => false);
    }
    if (!isProfile) return say(tx.ownerNotProfile);
    const prepared = await O.prepareRegistry({ factory: factoryRead(), salt: hexlify(randomBytes(32)) }); // no data key: see the top
    st.busy = tx.confirmWallet;
    render();
    const data = new Interface(O.FACTORY_ABI).encodeFunctionData("createRegistry", [prepared.salt, owner, form.name.trim(), form.symbol]);
    const hash = await st.wallet.provider.request({ method: "eth_sendTransaction", params: [{ from: st.account, to: CONFIG.factory, data, value: "0x0" }] });
    st.busy = tx.waiting;
    render();
    let receipt = null;
    for (let i = 0; i < 120 && !receipt; i++) {
      receipt = await st.provider.getTransactionReceipt(hash).catch(() => null);
      if (!receipt) await new Promise((r) => setTimeout(r, 3000));
    }
    if (!(await factoryRead().isRegistry(prepared.address))) throw new Error("the register is not on the factory yet: check the transaction " + hash);
    st.result = { address: prepared.address, block: receipt ? receipt.blockNumber : null, hash, name: form.name.trim() };
    st.form = { name: "", symbol: "", owner: "" };
    st.busy = null;
    st.msg = { text: tx.created, cls: "ok" };
    await loadRegisters();
  } catch (e) {
    say(errText(e));
  }
}

// ------------------------------------------------------------------------------------------------
// Views
// ------------------------------------------------------------------------------------------------

function qrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const w = h("div", { class: "qr" });
  w.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 3, scalable: true });
  return w;
}

function viewConnect() {
  const tx = t();
  if (st.wallets.length > 1 && !st.wallet) {
    return h("section", { class: "panel narrow" }, h("h2", {}, tx.chooseWallet), st.wallets.map((w) => btn(w.info.name, () => connect(w), "big ghost")));
  }
  return h("section", { class: "hero" }, h("h1", {}, tx.title), h("p", {}, tx.tagline), btn(tx.connect, start, "primary big"));
}

function viewRegisters() {
  const tx = t();
  return h(
    "section",
    { class: "panel" },
    h("h2", {}, tx.registers),
    h("p", { class: "dim small" }, `${tx.factory}: `, h("a", { href: `${EXPLORER}/address/${CONFIG.factory}`, target: "_blank", rel: "noopener", class: "mono" }, CONFIG.factory)),
    st.registers && st.registers.length
      ? h("table", { class: "registers" }, h("thead", {}, h("tr", {}, h("th", {}, tx.colName), h("th", {}, tx.colOwner), h("th", {}, tx.colCylinders), h("th", {}, tx.colStatus))),
          h("tbody", {}, st.registers.map((r) => [h("tr", {},
            h("td", {}, btn(`${st.open === r.address ? "▾" : "▸"} ${r.name || short(r.address)}`, () => { st.open = st.open === r.address ? null : r.address; render(); }, "linkish"), " ", h("a", { href: `${EXPLORER}/address/${r.address}`, target: "_blank", rel: "noopener", class: "dim small", title: tx.explorer }, "↗")),
            h("td", { class: r.ownerName ? "" : "mono", title: r.owner }, r.ownerName || short(r.owner)),
            h("td", {}, String(r.cylinders)),
            statusCell(r)),
            st.open === r.address ? h("tr", { class: "detail" }, h("td", { colspan: "4" }, h("h3", {}, tx.registerActivity(r.name || short(r.address))), registerActivity(r.address))) : null])))
      : h("p", { class: "dim" }, tx.none)
  );
}

function viewForm() {
  const tx = t();
  const f = st.form;
  const field = (key, attrs = {}, transform = (v) => v) =>
    h("input", { ...attrs, value: f[key], oninput: (e) => { e.target.value = transform(e.target.value); f[key] = e.target.value; } });
  return h(
    "section",
    { class: "panel" },
    h("h2", {}, tx.newRegister),
    h("label", {}, tx.company, field("name", { type: "text" })),
    h("label", {}, tx.symbol, field("symbol", { type: "text", maxlength: "8" }, (v) => v.toUpperCase())),
    h("label", {}, tx.owner, field("owner", { type: "text", placeholder: "0x…", spellcheck: "false", autocomplete: "off" }), h("span", { class: "hint" }, tx.ownerHint)),
    btn(tx.create, () => create({ ...f, symbol: f.symbol.trim(), owner: f.owner.trim() }), "primary big")
  );
}

function viewResult() {
  const tx = t();
  const r = st.result;
  return h(
    "section",
    { class: "panel result" },
    h("h2", {}, tx.created),
    h("p", {}, h("b", {}, r.name)),
    h("p", {}, `${tx.address}: `, h("a", { class: "mono", href: `${EXPLORER}/address/${r.address}`, target: "_blank", rel: "noopener" }, r.address)),
    r.block ? h("p", { class: "dim" }, `${tx.block}: ${r.block}`) : null,
    // The last step, until the register's handover alerts are set.
    (st.registers || []).some((x) => x.address.toLowerCase() === r.address.toLowerCase() && !x.alerts.configured)
      ? [h("p", { class: "warn" }, h("b", {}, tx.lastStep)), alertsForm(r.address)]
      : null,
    h("p", {}, tx.next),
    h("div", { class: "row" }, h("a", { class: "button primary", href: ADMIN_URL, target: "_blank", rel: "noopener" }, tx.openAdmin)),
    qrSvg(ADMIN_URL)
  );
}

function render() {
  const tx = t();
  document.documentElement.lang = st.lang;
  document.title = tx.title;
  const main = !st.account ? [viewConnect()] : [st.result ? viewResult() : null, viewRelayer(), viewForm(), viewRegisters()];
  document.getElementById("app").replaceChildren(
    ...[
      h("header", { class: "top" },
        h("div", { class: "brand" }, h("div", {}, h("div", { class: "name" }, tx.title), h("div", { class: "tagline" }, tx.tagline))),
        h("div", { class: "top-actions" }, st.account ? h("span", { class: "who mono" }, short(st.account)) : null,
          btn(tx.lang, () => { st.lang = st.lang === "it" ? "en" : "it"; try { localStorage.setItem("gastrace.lang", st.lang); } catch { /* private mode */ } render(); }, "ghost"))),
      st.msg ? h("div", { class: "msg " + st.msg.cls, role: "status" }, st.msg.text) : null,
      h("main", {}, main),
      st.busy ? h("div", { class: "busy", role: "status" }, h("span", { class: "spin" }), st.busy) : null,
    ].filter(Boolean)
  );
}

window.addEventListener("DOMContentLoaded", render);
