"use strict";
// GasTrace admin page: the register's owner signs in with the ChainIntegrate Account extension (EIP-6963),
// opens the data with the data password (kept in this page's memory only), and manages customers, refill
// plants, drivers' phones and settings. Every change is a request the extension shows and the owner confirms;
// the relayer sends it and pays its cost. Plain words only.

const { JsonRpcProvider, Contract, getAddress, isAddress } = require("ethers");
const qrcode = require("qrcode-generator");
const S = require("../../shared");
const O = require("../../scripts/lib/owner");
const D = require("./data");
const E = require("./export");
const R = require("./remember");
const I = require("./import");
const Dp = require("./deposits");
const { T } = require("./i18n");
const CONFIG = require("../admin-config.json");

const EXTENSION_RDNS = "it.chainintegrate.account";
const INSTALL_URL = "https://account.chainintegrate.it/";

const store = {
  get: (k, d) => {
    try {
      const v = localStorage.getItem(k);
      return v === null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* private mode */
    }
  },
};

const st = {
  lang: new URLSearchParams(location.search).get("lang") || store.get("gastrace.lang", (navigator.language || "it").startsWith("en") ? "en" : "it"),
  view: "connect",
  tab: "overview",
  wallet: null, // the extension's EIP-1193 provider
  account: null,
  provider: new JsonRpcProvider(CONFIG.rpc, CONFIG.chainId, { staticNetwork: true }),
  registries: [],
  reg: null, // { address, name, block }
  ctx: null, // owner tools context
  keys: null,
  dek: null,
  data: null, // { settings, cps, phones, cyls, docs, ov }
  msg: null,
  busy: null,
  search: "",
  editing: null, // counterparty being edited
  import: null, // a customers' file read, waiting to be imported (0.3.4)
  history: null, // { serial, entries }
  recovery: false,
  setup: null, // first sign-in: { prepared (data key, 24 words, wraps), checks, answers }
  pending: [], // registers being handed over to this account: [{ address, name, block, pending: { readyAt } }]
  filter: "all", // cylinders: all | expired | soon | unknown (periodic test)
  correcting: null, // the cylinder being corrected
  rekey: null, // replacing the data key: { prepared, checks, answers, confirmed }
  accountName: null, // the account's public name (LSP3 profile), when it has one
  remember: false, // "Remember on this device for an hour", ticked on the password screen
  rememberedUntil: null, // when the data key kept in this browser ends (ms), if any
};
const t = () => T[st.lang] || T.it;

// ------------------------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------------------------

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v; // through the CSSOM: the page's policy blocks style attributes
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const btn = (label, onclick, cls = "") => h("button", { type: "button", class: cls, onclick }, label);
const fmtTime = (ms) => new Date(ms).toLocaleTimeString(st.lang === "en" ? "en-GB" : "it-IT", { hour: "2-digit", minute: "2-digit" });
const fmtDate = (sec) => new Date(sec * 1000).toLocaleString(st.lang === "en" ? "en-GB" : "it-IT", { dateStyle: "short", timeStyle: "short" });
// Who a document was for: the name it was made with (review A21), else the counterparty's current one.
const docWho = (doc) => (doc.kind === "correction" ? doc.reason : doc.counterpartyName || names()[doc.counterparty] || "—");
const ownerText = (owner) => (owner === "supplier" ? t().supplier : owner === S.OTHER_OWNER ? t().otherOwner : names()[owner] || "?");
const nowSec = () => Math.floor(Date.now() / 1000);
/** "2034-03" -> "03/2034". */
const monthText = (ym) => (ym ? `${ym.slice(5, 7)}/${ym.slice(0, 4)}` : "—");
function testText(test) {
  const tx = t();
  if (!test) return "—";
  if (test.unreadable) return tx.testUnreadable;
  return monthText(test.due);
}
const names = () => Object.fromEntries((st.data ? st.data.cps : []).map((c) => [c.id, c.name]));
const emailList = (s) => String(s || "").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
// A phone's code in lower case (0.3.6), as the app shows it: the same characters to compare.
const phoneCodeText = (a) => a.slice(2).toLowerCase().match(/.{1,4}/g).join(" ");
/** "DDT 2026/118", never "DDT DDT 2026/118" when the driver typed the word too. */
const docLabel = (doc) => `${t().docKinds[doc.kind]}${doc.number ? " " + String(doc.number).replace(/^DDT\s*/i, "") : ""}`;

function locationText(state) {
  if (!state) return "—";
  if (state.lifecycle === "retired") return t().retired;
  if (state.location.type === "depot") return t().locations.depot;
  return t().locations[state.location.type](names()[state.location.id] || "?");
}

/** A message; an error (a form not filled in, a refusal) shows in a popup: nothing was saved (0.3.6). */
function say(text, cls = "ok") {
  st.msg = { text, cls, unsaved: cls === "err" };
  render();
}

function failText(e) {
  if (e && (e.code === 4001 || e.code === "ACTION_REJECTED")) return t().refused;
  // Extension 0.6.0: the owner's requests are confirmed only on an administrator computer of the account
  // (review A01 / X-01); from an "access" computer the extension answers 4100 "... (admin_only)".
  if (e && /admin_only/.test(String(e.message || ""))) return t().adminOnly;
  return t().failed((e && (e.shortMessage || e.message)) || "?");
}

// ------------------------------------------------------------------------------------------------
// The extension
// ------------------------------------------------------------------------------------------------

/** The ChainIntegrate Account extension's provider, found through EIP-6963 (null after `ms`). */
function findExtension(ms = 1200) {
  return new Promise((resolve) => {
    let found = null;
    const onAnnounce = (ev) => {
      const d = ev.detail;
      if (d && d.info && d.info.rdns === EXTENSION_RDNS && d.provider) found = d.provider;
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const started = Date.now();
    const tick = () => {
      if (found || Date.now() - started > ms) {
        window.removeEventListener("eip6963:announceProvider", onAnnounce);
        resolve(found);
      } else setTimeout(tick, 100);
    };
    tick();
  });
}

/** The owner as the owner tools expect it: an address and an EIP-712 signer, here the extension. */
function extensionOwner(wallet, account) {
  return {
    address: account,
    async signTypedData(domain, types, value, extra = {}) {
      const primaryType = Object.keys(types)[0];
      const typed = {
        types: {
          EIP712Domain: [
            { name: "name", type: "string" },
            { name: "version", type: "string" },
            { name: "chainId", type: "uint256" },
            { name: "verifyingContract", type: "address" },
          ],
          [primaryType]: types[primaryType],
        },
        primaryType,
        domain: { ...domain, chainId: Number(domain.chainId) },
        message: JSON.parse(JSON.stringify(value, (k, v) => (typeof v === "bigint" ? v.toString() : v))),
        // SetData's values, beside the signed hash: the extension recomputes the hash from them and says
        // what kind of change it is (password, recovery code, settings, customers). Other wallets ignore it.
        ...(extra.dataValues ? { dataValues: extra.dataValues } : {}),
      };
      st.busy = t().confirmInExtension;
      render();
      try {
        return await wallet.request({ method: "eth_signTypedData_v4", params: [account, JSON.stringify(typed)] });
      } finally {
        st.busy = t().recording;
        render();
      }
    },
  };
}

async function connect() {
  st.msg = null;
  const wallet = await findExtension();
  if (!wallet) {
    st.view = "noExtension";
    return render();
  }
  st.busy = t().connecting;
  render();
  try {
    const [account] = await wallet.request({ method: "eth_requestAccounts" });
    const chainId = Number(await wallet.request({ method: "eth_chainId" }));
    if (chainId !== Number(CONFIG.chainId)) throw Object.assign(new Error(t().wrongNetwork), { plain: true });
    // The page's own node too: asked, not assumed (review A15).
    if (Number(await st.provider.send("eth_chainId", [])) !== Number(CONFIG.chainId)) throw new Error(`the node is not on chain ${CONFIG.chainId}`);
    st.wallet = wallet;
    st.account = getAddress(account);
    st.accountName = null;
    accountName(st.account); // the account's name, shown instead of its address
    const all = await D.registriesOf(st.provider, CONFIG.factory, st.account, CONFIG.factoryBlock || 0);
    st.registries = all.filter((r) => !r.pending);
    st.pending = all.filter((r) => r.pending);
    st.busy = null;
    if (st.pending.length) {
      st.view = "choose"; // a register being handed over to this account: accepted from here
    } else if (!st.registries.length) {
      st.view = "noRegistry";
    } else if (st.registries.length === 1) {
      chooseRegistry(st.registries[0]);
      return;
    } else st.view = "choose";
    render();
  } catch (e) {
    st.busy = null;
    st.msg = { text: e.plain ? e.message : failText(e), cls: "err" };
    render();
  }
}

async function chooseRegistry(r) {
  st.reg = r;
  st.ctx = await O.context({
    provider: st.provider,
    registry: r.address,
    owner: extensionOwner(st.wallet, st.account),
    submit: O.relayerSubmitter(CONFIG.relayer, st.provider),
    fromBlock: r.block,
  });
  // A register created without its data key (review X-02): the owner prepares it here, once.
  if (!(await O.hasDataKey(st.ctx))) {
    st.view = "setupKeys";
    return render();
  }
  st.view = "unlock";
  // The data key kept in this browser for an hour, if the owner chose so: the page opens again without
  // the password (in the ChainIntegrate Account app Android may close the page in the background).
  if (await openRemembered()) return;
  render();
}

/** Opens the data with the key kept in this browser; false when there is none (or it no longer opens). */
async function openRemembered() {
  const kept = await R.load(st.reg.address, st.account);
  st.rememberedUntil = kept ? kept.until : null;
  if (!kept) return false;
  st.busy = t().opening;
  render();
  try {
    const keys = await O.openKeys(st.ctx, kept.dek);
    st.dek = kept.dek;
    st.keys = keys;
    await loadAll();
    st.view = "main";
    st.msg = { text: t().rememberedOpened(fmtTime(kept.until)), cls: "ok" };
    st.busy = null;
    render();
    return true;
  } catch (e) {
    // The data key was replaced meanwhile, or the network failed: the password as usual.
    if (e && e.code === "KEY_REPLACED") await R.clear(st.reg.address, st.account);
    kept.dek.fill(0);
    st.rememberedUntil = null;
    st.busy = null;
    return false;
  }
}

/** The account's public name (its profile), from the relayer; the address's short form until then. */
async function accountName(address) {
  try {
    const res = await fetch(`${CONFIG.relayer.replace(/\/+$/, "")}/gcr/profile?address=${address}`);
    const body = res.ok ? await res.json() : {};
    if (st.account === address && body.name) {
      st.accountName = body.name;
      render();
    }
  } catch {
    /* the address's short form stays */
  }
}

function signOut() {
  if (st.reg && st.account) R.clear(st.reg.address, st.account); // "Sign out" forgets the remembered key too
  if (st.dek) st.dek.fill(0);
  if (st.setup) st.setup.prepared.dek.fill(0);
  Object.assign(st, { setup: null, view: "connect", wallet: null, account: null, reg: null, ctx: null, keys: null, dek: null, data: null, msg: null, history: null, editing: null, import: null });
  render();
}

// ------------------------------------------------------------------------------------------------
// Data
// ------------------------------------------------------------------------------------------------

async function unlock(password) {
  st.busy = t().opening;
  st.msg = null;
  render();
  try {
    const { dek, keys } = await O.unlockWithPassword(st.ctx, password);
    st.dek = dek;
    st.keys = keys;
    if (st.remember) st.rememberedUntil = await R.save(st.reg.address, st.account, dek);
    await loadAll();
    st.view = "main";
    if (st.remember) st.msg = st.rememberedUntil ? { text: t().rememberedSaved(fmtTime(st.rememberedUntil)), cls: "ok" } : { text: t().rememberUnavailable, cls: "err" };
  } catch (e) {
    st.msg = { text: /wrong password/.test(String(e.message)) ? t().wrongPassword : failText(e), cls: "err" };
  }
  st.busy = null;
  render();
}

/** First sign-in: the data key, the password and the 24 words are made here, in the owner's browser. */
async function prepareSetup(p1, p2, language) {
  if (p1 !== p2) return say(t().mismatch, "err");
  const c = S.checkPassword(p1);
  if (!c.ok) return say(t().weak[c.reason], "err");
  st.busy = t().opening;
  st.msg = null;
  render();
  try {
    const prepared = await O.prepareKeys(st.reg.address, p1, language);
    st.setup = { prepared, checks: [1 + Math.floor(Math.random() * 12), 13 + Math.floor(Math.random() * 12)], answers: ["", ""], confirmed: [false, false] };
  } catch (e) {
    st.msg = { text: failText(e), cls: "err" };
  }
  st.busy = null;
  render();
}

async function finishSetup() {
  const p = st.setup;
  const words = p.prepared.recoveryCode.split(" ");
  if (p.answers.some((w, i) => w.trim().toLowerCase() !== words[p.checks[i] - 1])) return say(t().checkFail, "err");
  if (!p.confirmed.every(Boolean)) return say(t().confirmMissing, "err");
  st.msg = null;
  st.busy = t().confirmInExtension;
  render();
  try {
    const { dek, keys } = await O.initializeKeys(st.ctx, p.prepared);
    st.dek = dek;
    st.keys = keys;
    st.setup = null;
    st.busy = t().loading;
    render();
    await loadAll();
    st.view = "main";
    st.tab = "settings";
    st.msg = { text: t().keysDone, cls: "ok" };
  } catch (e) {
    st.msg = { text: failText(e), cls: "err" };
  }
  st.busy = null;
  render();
}

async function recover(code, p1, p2) {
  if (p1 !== p2) return say(t().mismatch, "err");
  const c = S.checkPassword(p1);
  if (!c.ok) return say(t().weak[c.reason], "err");
  st.busy = t().opening;
  render();
  try {
    const { dek, keys } = await O.unlockWithRecoveryCode(st.ctx, code);
    await O.changePassword(st.ctx, dek, p1);
    st.dek = dek;
    st.keys = keys;
    await loadAll();
    st.view = "main";
    st.recovery = false;
    st.msg = { text: t().passwordChanged, cls: "ok" };
  } catch (e) {
    st.msg = { text: /recovery code/.test(String(e.message)) ? t().wrongRecovery : failText(e), cls: "err" };
  }
  st.busy = null;
  render();
}

async function loadAll() {
  const reg = new Contract(st.reg.address, D.REGISTRY_ABI, st.provider);
  // A value that cannot be read is reported, never allowed to stop the page (review G-08).
  const problems = [];
  const [settingsRaw, cps, phones, cyls, docs, status] = await Promise.all([
    reg.getData(S.SETTINGS_DATA_KEY),
    O.listCounterparties(st.ctx, st.keys, problems),
    O.listOperators(st.ctx),
    D.cylinders(reg, st.keys, st.reg.block, st.provider, problems),
    D.documents(reg, st.keys, st.reg.block, st.provider),
    O.status(st.ctx),
  ]);
  // `settingsRaw` and each counterparty's `raw`: what this page showed, so that a change made meanwhile
  // from another computer is noticed when saving (several admin computers).
  let settings = null;
  if (settingsRaw !== "0x") settings = await S.decryptValue(st.keys, S.SETTINGS_DATA_KEY, "settings", settingsRaw).then(S.validateSettings).catch(() => (problems.push({ what: "settings" }), null));
  for (const d of docs) if (d.unreadable) problems.push({ what: "document", id: d.docId });
  st.data = { settings, settingsRaw, cps, phones, cyls, docs, ov: D.overview(cyls), problems, status };
}

/**
 * Runs a change: the extension asks the owner to confirm, the relayer records it, then the data is read
 * again. `fn` may return its own success message (shown instead of "Done.").
 */
async function change(fn) {
  st.msg = null;
  st.busy = t().confirmInExtension;
  render();
  try {
    const said = await fn();
    st.busy = t().loading;
    render();
    await loadAll();
    if (st.history) {
      // The cylinder open in its history (a correction): read again.
      const fresh = st.data.cyls.find((x) => x.tokenId === st.history.cyl.tokenId);
      if (fresh) st.history = { cyl: fresh, entries: await D.history(new Contract(st.reg.address, D.REGISTRY_ABI, st.provider), st.keys, fresh.tokenId, st.reg.block, st.provider, st.data.docs) };
    }
    st.msg = { text: typeof said === "string" ? said : t().done, cls: "ok" };
  } catch (e) {
    st.msg = { text: e.plain ? e.message : failText(e), cls: "err", unsaved: true };
    if (e && e.code === "CHANGED") {
      // Another admin computer changed it first: show what is there now.
      st.msg = { text: t().changedElsewhere, cls: "err" };
      await loadAll().catch(() => {});
    }
  }
  st.busy = null;
  st.editing = null;
  render();
}

async function showHistory(c) {
  st.busy = t().loading;
  render();
  try {
    const reg = new Contract(st.reg.address, D.REGISTRY_ABI, st.provider);
    st.history = { cyl: c, entries: await D.history(reg, st.keys, c.tokenId, st.reg.block, st.provider, st.data.docs) };
  } catch (e) {
    st.msg = { text: failText(e), cls: "err" };
  }
  st.busy = null;
  render();
}

// ------------------------------------------------------------------------------------------------
// Views
// ------------------------------------------------------------------------------------------------

function header() {
  const tx = t();
  return h(
    "header",
    { class: "top" },
    h("div", { class: "brand" }, h("div", { class: "mark", "aria-hidden": "true" }, cylinderIcon()), h("div", {}, h("div", { class: "name" }, tx.title), h("div", { class: "tagline" }, tx.tagline))),
    h(
      "div",
      { class: "top-actions" },
      st.account ? h("span", { class: "who", title: st.account }, st.accountName || (st.data && st.data.settings && st.data.settings.company) || tx.myAccount) : null,
      // Refresh with Sign out, not among the tabs (0.3.6): the tabs stay on one line.
      st.view === "main" && st.data ? btn("↻ " + tx.refresh, () => change(async () => {}), "ghost") : null,
      st.account ? btn(tx.signOut, signOut, "ghost") : null,
      btn(tx.lang, () => {
        st.lang = st.lang === "it" ? "en" : "it";
        store.set("gastrace.lang", st.lang);
        render();
      }, "ghost")
    )
  );
}

function cylinderIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 108 108");
  svg.innerHTML =
    '<rect x="47" y="22" width="14" height="8" rx="2" fill="currentColor" opacity=".85"/><rect x="44" y="28" width="20" height="5" rx="2" fill="currentColor" opacity=".85"/>' +
    '<path d="M41 42 Q41 33 54 33 Q67 33 67 42 L67 82 Q67 86 63 86 L45 86 Q41 86 41 82 Z" fill="var(--brand)"/><rect x="41" y="44" width="26" height="6" fill="#fff" opacity=".9"/>';
  return svg;
}

function viewConnect() {
  const tx = t();
  return h(
    "section",
    { class: "hero" },
    h("h1", {}, tx.connectTitle),
    h("p", {}, tx.connectIntro),
    btn(tx.connectButton, connect, "primary big")
  );
}

function viewNoExtension() {
  const tx = t();
  return h(
    "section",
    { class: "hero" },
    h("h1", {}, tx.connectTitle),
    h("p", { class: "warn" }, tx.noExtension),
    h("a", { class: "button primary big", href: INSTALL_URL, target: "_blank", rel: "noopener" }, tx.installExtension),
    btn(tx.connectButton, connect, "ghost")
  );
}

function viewChoose() {
  const tx = t();
  return [
    st.pending.map((r) => {
      const ready = nowSec() >= r.pending.readyAt;
      return h(
        "section",
        { class: "panel narrow" },
        h("h2", {}, tx.handoverToYou(r.name)),
        h("p", {}, ready ? tx.handoverReady : tx.handoverWait(fmtDate(r.pending.readyAt))),
        ready ? btn(tx.acceptHandover, () => acceptHandover(r), "primary big") : null
      );
    }),
    st.registries.length ? h("section", { class: "panel" }, h("h2", {}, tx.chooseRegistry), st.registries.map((r) => btn(r.name, () => chooseRegistry(r), "big"))) : null,
  ];
}

/** This account accepts a register handed over to it, once the 3 days are over. */
async function acceptHandover(r) {
  st.msg = null;
  try {
    const ctx = await O.context({ provider: st.provider, registry: r.address, owner: extensionOwner(st.wallet, st.account), submit: O.relayerSubmitter(CONFIG.relayer, st.provider), fromBlock: r.block });
    st.busy = t().confirmInExtension;
    render();
    await O.acceptOwnership(ctx);
    st.busy = null;
    st.msg = { text: t().handoverAccepted, cls: "ok" };
    await connect();
  } catch (e) {
    st.busy = null;
    st.msg = { text: failText(e), cls: "err" };
    render();
  }
}

/**
 * An account without a register: GasTrace is not active yet. The owner sends ChainIntegrate a ready-made
 * request with the account's address (not a secret), by e-mail or copied into one. The address is in the
 * request only, not on screen (no technical words in the page).
 */
const SUPPORT_EMAIL = "info@chainintegrate.it";

function viewNoRegistry() {
  const tx = t();
  const body = tx.requestBody(st.account);
  const mailto = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(tx.requestSubject)}&body=${encodeURIComponent(body)}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${SUPPORT_EMAIL}\n${tx.requestSubject}\n\n${body}`);
      say(tx.requestCopied);
    } catch {
      say(tx.copyFailed, "err");
    }
  };
  return h(
    "section",
    { class: "panel narrow" },
    h("h2", {}, tx.notActiveTitle),
    h("p", {}, tx.notActiveIntro),
    h("div", { class: "row" },
      h("a", { class: "button primary", href: mailto }, tx.requestActivation),
      btn(tx.copyRequest, copy, "ghost")),
    h("p", { class: "warn" }, tx.neverSend)
  );
}

function viewSetupKeys() {
  const tx = t();
  const p = st.setup;
  if (!p) {
    const p1 = h("input", { type: "password", autocomplete: "new-password" });
    const p2 = h("input", { type: "password", autocomplete: "new-password" });
    const lang = h("select", {}, h("option", { value: "it", selected: st.lang === "it" }, "Italiano"), h("option", { value: "en", selected: st.lang === "en" }, "English"));
    return h(
      "section",
      { class: "panel narrow" },
      h("h2", {}, tx.keysTitle),
      h("p", {}, tx.keysIntro),
      h("label", {}, tx.newPassword, p1, h("span", { class: "hint" }, tx.keysPasswordHint)),
      h("label", {}, tx.newPasswordAgain, p2),
      h("label", {}, tx.keysLanguage, lang),
      btn(tx.keysContinue, () => prepareSetup(p1.value, p2.value, lang.value), "primary big")
    );
  }
  const words = p.prepared.recoveryCode.split(" ");
  const check = (i) => h("input", { type: "text", autocomplete: "off", spellcheck: "false", value: p.answers[i], oninput: (e) => (p.answers[i] = e.target.value) });
  return h(
    "section",
    { class: "panel code" },
    h("h2", {}, tx.codeTitle),
    h("p", {}, tx.codeIntro),
    h("div", { class: "printable" },
      h("p", { class: "print-only" }, `GasTrace · ${st.reg.name} · ${st.reg.address}`),
      h("ol", { class: "words" }, words.map((w) => h("li", {}, w)))),
    btn(tx.print, () => window.print(), "ghost"),
    h("label", {}, tx.check(p.checks[0]), check(0)),
    h("label", {}, tx.check(p.checks[1]), check(1)),
    [tx.confirmPassword, tx.confirmWords].map((text, i) =>
      h("label", { class: "confirm" },
        h("input", { type: "checkbox", checked: p.confirmed[i], onchange: (e) => (p.confirmed[i] = e.target.checked) }),
        " ", text)),
    h("div", { class: "row" },
      btn(tx.back, () => { p.prepared.dek.fill(0); st.setup = null; st.msg = null; render(); }, "ghost"),
      btn(tx.keysSave, finishSetup, "primary"))
  );
}

function viewUnlock() {
  const tx = t();
  if (st.recovery) {
    const code = h("textarea", { rows: "3", autocomplete: "off", spellcheck: "false" });
    const p1 = h("input", { type: "password", autocomplete: "new-password" });
    const p2 = h("input", { type: "password", autocomplete: "new-password" });
    return h(
      "section",
      { class: "panel narrow" },
      h("h2", {}, tx.recoveryTitle),
      h("p", { class: "dim" }, tx.recoveryIntro),
      h("label", {}, tx.recoveryCode, code),
      h("label", {}, tx.newPassword, p1),
      h("label", {}, tx.newPasswordAgain, p2),
      h("div", { class: "row" }, btn(tx.cancel, () => { st.recovery = false; render(); }, "ghost"), btn(tx.save, () => recover(code.value, p1.value, p2.value), "primary"))
    );
  }
  const pw = h("input", { type: "password", autocomplete: "current-password", onkeydown: (e) => e.key === "Enter" && unlock(pw.value) });
  return h(
    "section",
    { class: "panel narrow" },
    h("h2", {}, tx.unlockTitle),
    st.rememberedUntil ? btn(tx.reopenRemembered(fmtTime(st.rememberedUntil)), () => openRemembered().then((ok) => ok || render()), "primary big") : null,
    h("p", { class: "dim" }, tx.unlockIntro),
    h("label", {}, tx.password, pw),
    h("label", { class: "confirm" }, h("input", { type: "checkbox", checked: st.remember, onchange: (e) => (st.remember = e.target.checked) }), " ", tx.rememberHere),
    btn(tx.open, () => unlock(pw.value), "primary big"),
    h("a", { href: "#", class: "link", onclick: (e) => { e.preventDefault(); st.recovery = true; st.msg = null; render(); } }, tx.lostPassword)
  );
}

function tabs() {
  const tx = t();
  return h(
    "nav",
    { class: "tabs" },
    Object.keys(tx.tabs).map((k) => h("button", { type: "button", class: st.tab === k ? "tab on" : "tab", onclick: () => { st.tab = k; st.history = null; st.msg = null; render(); } }, tx.tabs[k])),
  );
}

/** A tile of the overview; with `filter`, a click opens the cylinders with that filter (0.3.6). */
function stat(label, n, cls = "", filter = null) {
  const inner = [h("div", { class: "n" }, String(n)), h("div", { class: "l" }, label)];
  if (!filter) return h("div", { class: "stat " + cls }, inner);
  return h("button", { type: "button", class: "stat link " + cls, title: t().showCylinders, onclick: () => openCylinders(filter) }, inner);
}

/** The cylinders' page with a filter: "all", a place, "defective", a periodic test's state, or "gas:<key>". */
function openCylinders(filter) {
  Object.assign(st, { tab: "cylinders", filter, search: "", history: null, correcting: null, msg: null });
  render();
  window.scrollTo(0, 0);
}

/** Whether a cylinder passes the cylinders' filter. */
function passesFilter(c, filter, now) {
  if (filter === "all") return true;
  if (filter.startsWith("gas:")) return S.gasKey(c.info) === filter.slice(4);
  const s = c.state;
  if (!s || s.lifecycle === "retired") return false;
  if (filter === "depot" || filter === "customer" || filter === "refill") return s.location.type === filter;
  if (filter === "defective") return s.condition === "defective";
  return S.testStatus(s.test, now) === filter;
}

function docRow(d) {
  const tx = t();
  const doc = d.document;
  if (!doc) return h("tr", {}, h("td", { colspan: "4", class: "dim" }, d.unreadable ? tx.unreadable : d.recorded < d.parts ? tx.incompleteNoContent(d.recorded, d.parts) : "…"));
  const counts = {};
  for (const l of doc.lines) counts[l.movement] = (counts[l.movement] || 0) + 1;
  return h(
    "tr",
    {},
    h("td", {}, fmtDate(doc.date)),
    h("td", {}, docLabel(doc), d.corrects !== "0x" + "0".repeat(64) ? h("div", { class: "dim small" }, tx.corrects) : null),
    h("td", {}, docWho(doc)),
    h("td", {}, Object.entries(counts).map(([m, n]) => h("span", { class: "chip" }, `${tx.movements[m]} ${n}`)))
  );
}

function viewOverview() {
  const tx = t();
  const ov = st.data.ov;
  return [
    h(
      "div",
      { class: "stats" },
      stat(tx.total, ov.total, "main", "all"),
      stat(tx.atDepot, ov.depot, "", "depot"),
      stat(tx.atCustomers, ov.customer, "", "customer"),
      stat(tx.atRefill, ov.refill, "", "refill"),
      stat(tx.defective, ov.defective, ov.defective ? "warn" : "", "defective"),
      stat(tx.testExpiredN, ov.testExpired, ov.testExpired ? "warn" : "", "expired"),
      stat(tx.testSoonN, ov.testSoon, ov.testSoon ? "warn" : "", "soon")
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, tx.byGas),
      Object.keys(ov.byGas).length
        ? h("div", { class: "bars" }, Object.entries(ov.byGas).sort((a, b) => b[1] - a[1]).map(([g, n]) =>
            h("button", { type: "button", class: "bar link", title: tx.showCylinders, onclick: () => openCylinders(`gas:${g}`) }, h("span", { class: "bl" }, tx.gases[g]), h("span", { class: "bt" }, h("span", { class: "bf", style: `width:${Math.max(4, (100 * n) / ov.total)}%` })), h("span", { class: "bn" }, String(n)))
          ))
        : h("p", { class: "dim" }, tx.noCylinders)
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, tx.lastDocuments),
      st.data.docs.length
        ? h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, tx.date), h("th", {}, tx.number), h("th", {}, tx.counterparty), h("th", {}, tx.contents))), h("tbody", {}, st.data.docs.slice(0, 5).map(docRow)))
        : h("p", { class: "dim" }, tx.noDocuments)
    ),
  ];
}

function viewCylinders() {
  const tx = t();
  if (st.history) {
    const c = st.history.cyl;
    return h(
      "section",
      { class: "panel" },
      h("div", { class: "row between" }, h("h2", {}, tx.historyTitle(c.info.serial)), h("div", { class: "row" },
        st.correcting ? null : btn(tx.correct, () => { st.correcting = { mode: "due", month: c.state && c.state.test && c.state.test.due ? c.state.test.due : "" }; render(); }, "ghost small"),
        btn("←", () => { st.history = null; st.correcting = null; render(); }, "ghost small"))),
      h("p", {}, `${tx.gas}: ${tx.gases[S.gasKey(c.info)]}${c.info.capacityL ? ` · ${tx.capacity} ${c.info.capacityL} l` : ""} · ${tx.registeredOn} ${fmtDate(c.info.registeredAt)} · ${tx.ownedBy} ${ownerText(c.info.owner)}`),
      h("p", {}, `${tx.testLabel}: ${
        c.state && c.state.test && !c.state.test.unreadable
          ? `${c.state.test.last ? `${tx.testLast} ${monthText(c.state.test.last)} · ` : ""}${tx.testDue} ${monthText(c.state.test.due)}`
          : c.state && c.state.test ? tx.testUnreadable : "—"
      } (${tx.everyYears(S.testYearsFor(c.info, st.data.settings))})`),
      st.correcting ? correctForm(c) : null,
      h(
        "ol",
        { class: "timeline" },
        st.history.entries.map((e) =>
          e.correction
            ? h("li", {}, h("div", { class: "when" }, fmtDate(e.correction.date)), h("div", {}, h("b", {}, tx.correction), ` · ${e.correction.reason}`), e.correction.line ? h("div", { class: "dim small" }, correctionText(e.correction.line)) : null)
            : e.unreadable
            ? h("li", {}, h("div", { class: "warn" }, tx.unreadableMovement), e.document ? h("div", { class: "dim small" }, docLabel(e.document)) : null)
            : h(
            "li",
            {},
            h("div", { class: "when" }, fmtDate(e.state.at)),
            h("div", {}, h("b", {}, tx.movements[e.state.movement]), ` · ${locationText(e.state)} · ${tx.conditions[e.state.condition]}`),
            e.document ? h("div", { class: "dim small" }, docLabel(e.document)) : null
          )
        )
      )
    );
  }
  const q = st.search.trim().toLowerCase();
  const now = nowSec();
  const byFilter = (c) => passesFilter(c, st.filter, now);
  const list = st.data.cyls.filter((c) => byFilter(c) && (!q || [c.info.serial, tx.gases[S.gasKey(c.info)], locationText(c.state), ownerText(c.info.owner)].join(" ").toLowerCase().includes(q)));
  const filter = h("select", { class: "filter", onchange: (e) => { st.filter = e.target.value; render(); } },
    [["all", tx.filterAll], ["depot", tx.atDepot], ["customer", tx.atCustomers], ["refill", tx.atRefill], ["defective", tx.defective], ["expired", tx.filterExpired], ["soon", tx.filterSoon], ["unknown", tx.filterUnknown],
      ...Object.keys(st.data.ov.byGas).sort().map((g) => [`gas:${g}`, `${tx.gas}: ${tx.gases[g]}`])].map(([v, n]) => h("option", { value: v, selected: v === st.filter }, n)));
  const search = h("input", { type: "search", placeholder: tx.search, value: st.search, oninput: (e) => {
    st.search = e.target.value;
    render();
    const el = document.querySelector("input[type=search]");
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  } });
  return h(
    "section",
    { class: "panel" },
    h("div", { class: "row" }, search, filter, st.filter !== "all" ? h("span", { class: "dim small" }, t().shownOf(list.length, st.data.cyls.length)) : null),
    st.data.cyls.length
      ? h(
          "table",
          { class: "click" },
          h("thead", {}, h("tr", {}, h("th", {}, tx.serial), h("th", {}, tx.gas), h("th", {}, tx.ownedBy), h("th", {}, tx.where), h("th", {}, tx.condition), h("th", {}, tx.testDue), h("th", {}, tx.lastMovement))),
          h(
            "tbody",
            {},
            list.map((c) =>
              h(
                "tr",
                { onclick: () => showHistory(c) },
                h("td", { class: "mono" }, c.info.serial),
                h("td", {}, tx.gases[S.gasKey(c.info)]),
                h("td", {}, ownerText(c.info.owner)),
                h("td", {}, locationText(c.state)),
                h("td", {}, c.state ? h("span", { class: "chip " + c.state.condition }, tx.conditions[c.state.condition]) : "—"),
                h("td", { class: c.state && S.testStatus(c.state.test, now) === "expired" ? "warn" : "" }, testText(c.state && c.state.test)),
                h("td", { class: "dim" }, c.state ? `${tx.movements[c.state.movement]} · ${fmtDate(c.state.at)}` : "—")
              )
            )
          )
        )
      : h("p", { class: "dim" }, tx.noCylinders)
  );
}

/** What a correction wrote, in words. */
function correctionText(l) {
  const tx = t();
  const parts = [`${tx.gas}: ${tx.gases[S.gasKey(l)]}`];
  if (l.capacityL) parts.push(`${l.capacityL} l`);
  if (l.owner) parts.push(`${tx.ownedBy} ${ownerText(l.owner)}`);
  if (l.test) parts.push(`${tx.testDue} ${testText(l.test)}`);
  return parts.join(" · ");
}

/** The owner corrects a registered cylinder (review A06): a correction document with its reason. */
/**
 * Who owns a cylinder, in two steps (0.3.5): ours, a refill plant or other (a customer, not tracked by
 * name); for a refill plant, then which one. A cylinder recorded earlier as a named customer's keeps that
 * choice too. Returns { el, value() }: "supplier", S.OTHER_OWNER, a counterparty id, or "" when no plant
 * is chosen yet.
 */
function ownerPicker(current) {
  const tx = t();
  const cps = st.data.cps.filter((x) => !x.archived || x.id === current);
  const cur = cps.find((x) => x.id === current);
  const kinds = [["supplier", tx.ownerOurs], ["refill", tx.ownerRefill], ["other", tx.otherOwnerKind]];
  if (cur && cur.type === "customer") kinds.push(["named", tx.ownerNamedCustomer(cur.name)]);
  let kind = current === "supplier" ? "supplier" : current === S.OTHER_OWNER ? "other" : cur ? (cur.type === "refill" ? "refill" : "named") : "supplier";
  const kindSel = h("select", { "aria-label": tx.ownerKind }, kinds.map(([v, n]) => h("option", { value: v, selected: v === kind }, n)));
  const sub = h("div", { class: "owner-sub" });
  let pick = null; // the refill plants' select
  const draw = () => {
    sub.replaceChildren();
    pick = null;
    if (kind !== "refill") return;
    const list = cps.filter((x) => x.type === "refill");
    if (!list.length) return sub.append(h("p", { class: "dim small" }, tx.noRefill));
    pick = h("select", { "aria-label": tx.chooseRefillOwner }, h("option", { value: "" }, "—"), list.map((x) => h("option", { value: x.id, selected: x.id === current }, x.name)));
    sub.append(pick);
  };
  kindSel.addEventListener("change", () => {
    kind = kindSel.value;
    draw();
  });
  draw();
  const value = () => (kind === "supplier" ? "supplier" : kind === "other" ? S.OTHER_OWNER : kind === "named" ? cur.id : pick && pick.value ? pick.value : "");
  return { el: h("div", { class: "owner-picker" }, kindSel, sub), value };
}

function correctForm(c) {
  const tx = t();
  const k = st.correcting;
  const gas = h("select", {}, S.GAS_KEYS.map((g) => h("option", { value: g, selected: g === S.gasKey(c.info) }, tx.gases[g])));
  const litres = h("input", { type: "number", inputmode: "decimal", value: c.info.capacityL || "" });
  const owner = ownerPicker(c.info.owner);
  const mode = h("select", { onchange: (e) => (k.mode = e.target.value) }, [["due", tx.testDue], ["last", tx.testLast]].map(([v, n]) => h("option", { value: v, selected: v === k.mode }, n)));
  const month = h("input", { type: "month", value: k.month || "", oninput: (e) => (k.month = e.target.value) });
  const years = h("input", { type: "number", min: "1", max: "30", value: c.info.testYears || "", placeholder: String(S.testYearsFor({ gas: c.info.gas }, st.data.settings)) });
  const reason = h("input", { type: "text", maxlength: "200" });
  const save = () => {
    if (!reason.value.trim()) return say(tx.needReason, "err");
    const changes = {};
    if (gas.value !== S.gasKey(c.info)) Object.assign(changes, S.gasFields(gas.value), gas.value === "pack16" ? {} : { pack: null });
    const l = litres.value ? Number(litres.value) : null;
    if (l !== (c.info.capacityL || null)) changes.capacityL = l;
    if (!owner.value()) return say(tx.chooseOwner, "err");
    if (owner.value() !== c.info.owner) changes.owner = owner.value();
    const y = years.value ? Number(years.value) : undefined;
    if (y !== c.info.testYears) changes.testYears = y;
    const current = c.state && c.state.test ? c.state.test[k.mode] : undefined;
    if (k.month && k.month !== current) changes.test = { [k.mode]: k.month };
    change(async () => {
      await O.correctCylinder(st.ctx, st.keys, c.tokenId, changes, reason.value.trim());
      st.correcting = null;
      return tx.corrected;
    });
  };
  return h(
    "div",
    { class: "form" },
    h("label", {}, tx.gas, gas),
    h("label", {}, tx.capacityLitres, litres),
    h("div", { class: "label-block" }, h("span", {}, tx.ownedBy), owner.el),
    h("div", { class: "row" }, h("label", {}, tx.testLabel, mode), h("label", {}, tx.month, month), h("label", {}, tx.testYears, years)),
    h("label", {}, tx.reason, reason, h("span", { class: "hint" }, tx.reasonHint)),
    h("div", { class: "row" }, btn(tx.cancel, () => { st.correcting = null; render(); }, "ghost"), btn(tx.save, save, "primary"))
  );
}

function viewDocuments() {
  const tx = t();
  return h(
    "section",
    { class: "panel" },
    st.data.docs.length
      ? st.data.docs.map((d) => {
          const doc = d.document;
          if (!doc) return h("p", { class: "dim" }, d.recorded < d.parts ? tx.incompleteNoContent(d.recorded, d.parts) : tx.unreadable);
          return h(
            "details",
            { class: "doc" },
            h("summary", {}, h("span", { class: "dim" }, fmtDate(doc.date)), " ", h("b", {}, docLabel(doc)), " · ", docWho(doc), " ", h("span", { class: "chip" }, String(doc.lines.length)),
              d.recorded < d.parts ? h("span", { class: "chip defective" }, tx.incomplete(d.recorded, d.parts)) : null),
            h(
              "table",
              {},
              // A header (0.3.6): at a phone's width each cylinder is a card, its cells labelled.
              h("thead", {}, h("tr", {}, [tx.serial, tx.gas, tx.movementCol, tx.condition, tx.warningCol].map((x) => h("th", {}, x)))),
              h("tbody", {}, doc.lines.map((l) => h("tr", {}, h("td", { class: "mono" }, l.serial), h("td", {}, tx.gases[S.gasKey(l)]), h("td", {}, tx.movements[l.movement]), h("td", {}, tx.conditions[l.condition]), h("td", { class: "warn small" }, l.anomaly || ""))))
            )
          );
        })
      : h("p", { class: "dim" }, tx.noDocuments)
  );
}

function cpForm(type, cp) {
  const tx = t();
  const name = h("input", { type: "text", value: cp ? cp.name : "" });
  const code = h("input", { type: "text", value: cp && cp.code ? cp.code : "", maxlength: "20" });
  const emails = h("input", { type: "text", value: cp ? cp.emails.join(", ") : "" });
  const dep = type === "customer" ? depositFields(cp) : null;
  const save = () => {
    if (dep && dep.error()) return say(dep.error(), "err");
    change(async () => {
      const fields = { type, name: name.value, code: code.value.trim() || undefined, emails: emailList(emails.value), ...(dep ? { deposit: dep.value() } : {}) };
      if (cp) await O.updateCounterparty(st.ctx, st.keys, cp.id, fields, cp.raw);
      else await O.addCounterparty(st.ctx, st.keys, fields);
    });
  };
  return h(
    "div",
    { class: "form" },
    h("label", {}, tx.name, name),
    h("label", {}, tx.code, code, h("span", { class: "hint" }, tx.codeHint)),
    h("label", {}, tx.emails, emails, h("span", { class: "hint" }, tx.emailsHint)),
    dep ? dep.el : null,
    h("div", { class: "row" }, btn(tx.cancel, () => { st.editing = null; render(); }, "ghost"), btn(tx.save, save, "primary"))
  );
}

const eur = (n) => new Intl.NumberFormat(st.lang === "en" ? "en-GB" : "it-IT", { style: "currency", currency: "EUR" }).format(n);
/** A customer's plan in words: "Mensile · 3,00 €". */
const planText = (d) => (!d ? "" : d.plan === "exempt" || d.price === undefined ? t().dep.plans[d.plan] : `${t().dep.plans[d.plan]} · ${eur(d.price)}`);

/** The deposit's fields of a customer's form (0.3.6): the plan, its price, the Pack 16 price, the contract's date. */
function depositFields(cp) {
  const tx = t().dep;
  const d = (cp && cp.deposit) || {};
  const plan = h("select", {}, [["", tx.none], ...S.DEPOSIT_PLANS.map((p) => [p, tx.plans[p]])].map(([v, n]) => h("option", { value: v, selected: (d.plan || "") === v }, n)));
  const price = h("input", { type: "number", min: "0", step: "0.01", value: d.price === undefined ? "" : String(d.price) });
  const p16 = h("input", { type: "number", min: "0", step: "0.01", value: d.pack16Price === undefined ? "" : String(d.pack16Price) });
  const since = h("input", { type: "date", value: d.since || "" });
  const priceHint = h("span", { class: "hint" });
  const priceLabel = h("label", {}, tx.price, price, priceHint);
  const p16Label = h("label", {}, tx.pack16Price, p16, h("span", { class: "hint" }, tx.pack16Hint));
  const sinceLabel = h("label", {}, tx.since, since);
  const show = () => {
    const p = plan.value;
    priceLabel.style.display = p16Label.style.display = p && p !== "exempt" ? "" : "none";
    sinceLabel.style.display = p === "unlimited" ? "" : "none";
    priceHint.textContent = tx.priceHint[p] || "";
  };
  plan.addEventListener("change", show);
  show();
  const num = (el) => (el.value === "" ? undefined : Number(el.value));
  return {
    el: h("fieldset", { class: "deposit" }, h("legend", {}, tx.title), h("label", {}, tx.plan, plan), priceLabel, p16Label, sinceLabel),
    error: () => (plan.value === "unlimited" && !since.value ? tx.needSince : null),
    value: () => (plan.value ? { plan: plan.value, price: num(price), pack16Price: num(p16), since: plan.value === "unlimited" ? since.value : undefined } : undefined),
  };
}

/** What a counterparty is found by in the search: name, code, e-mails. */
const cpSearchText = (c) => [c.name, c.code || "", ...c.emails].join(" ").toLowerCase();
/** The letter a name is listed under: its first letter without accents, "#" for a digit or a sign. */
function letterOf(name) {
  const ch = String(name).trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").charAt(0).toUpperCase();
  return /[A-Z]/.test(ch) ? ch : "#";
}
/** Counterparties by letter: [[letter, [cp…]]…], letters in order, "#" last. */
function byLetter(list) {
  const m = new Map();
  for (const c of list) {
    const l = letterOf(c.name);
    if (!m.has(l)) m.set(l, []);
    m.get(l).push(c);
  }
  return [...m.entries()].sort(([a], [b]) => (a === "#") - (b === "#") || a.localeCompare(b));
}
const LETTERS_FROM = 20; // a list this long opens on its letters

function cpList(type, title, empty, addLabel) {
  const tx = t();
  const list = st.data.cps.filter((c) => c.type === type && !c.archived); // archived ones stay only for the documents' names
  // A long list opens on its letters: a letter shows its counterparties. The search looks through all of
  // them. Both hide and show rows without drawing the page again (the search field keeps its focus).
  const rows = [];
  const groups = []; // [letter, element, letter button]
  const lettered = list.length >= LETTERS_FROM;
  const editingHere = st.editing && st.editing.cp && st.editing.cp.type === type ? letterOf(st.editing.cp.name) : null;
  st.cpLetter = st.cpLetter || {};
  if (editingHere) st.cpLetter[type] = editingHere;
  const showLetters = (q) => {
    for (const [l, el, b] of groups) {
      const open = q ? rows.some(([r, text, rl]) => rl === l && text.includes(q)) : st.cpLetter[type] === l;
      el.style.display = open ? "" : "none";
      if (b) b.classList.toggle("on", !q && st.cpLetter[type] === l);
    }
  };
  const search = list.length > 10
    ? h("input", {
        type: "search",
        class: "search",
        placeholder: tx.searchCp,
        oninput: (e) => {
          const q = e.target.value.trim().toLowerCase();
          for (const [el, text] of rows) el.style.display = !q || text.includes(q) ? "" : "none";
          if (lettered) showLetters(q);
        },
      })
    : null;
  const section = h(
    "section",
    { class: "panel" },
    h("div", { class: "row between" }, h("h2", {}, `${title}${list.length > 10 ? ` (${list.length})` : ""}`),
      st.editing || st.import ? null : h("div", { class: "row" },
        type === "customer" ? btn(tx.importFromFile, pickImport, "ghost small") : null,
        btn("+ " + addLabel, () => { st.editing = { type, cp: null }; render(); }, "ghost small"))),
    type === "customer" && st.import ? importPanel() : null,
    st.editing && st.editing.type === type && !st.editing.cp ? cpForm(type, null) : null,
    search,
    lettered ? h("div", { class: "letters" }, byLetter(list).map(([l, cps]) => {
      const b = btn(l, () => {
        st.cpLetter[type] = st.cpLetter[type] === l ? null : l;
        if (search) search.value = "";
        for (const [el] of rows) el.style.display = "";
        showLetters("");
      }, "letter");
      b.title = tx.letterCount(cps.length);
      groups.push([l, null, b]);
      return b;
    })) : null,
    lettered ? h("p", { class: "dim small" }, tx.lettersHint) : null,
    list.length
      ? (lettered ? byLetter(list) : [[null, list]]).map(([l, cps]) => {
          const items = cps.map((c) => cpItem(type, c, rows));
          if (!lettered) return items;
          const el = h("div", { class: "letter-group" }, h("h3", { class: "letter-head" }, l), items);
          const g = groups.find((x) => x[0] === l);
          g[1] = el;
          return el;
        })
      : h("p", { class: "dim" }, empty)
  );
  if (lettered) showLetters("");
  return section;
}

/** One counterparty of the list (or its form, when it is being edited). */
function cpItem(type, c, rows) {
  const tx = t();
  if (st.editing && st.editing.cp && st.editing.cp.id === c.id) return cpForm(type, c);
  const el = h(
    "div",
    { class: "item" },
    h("div", {}, h("b", {}, c.name), c.code ? h("span", { class: "chip" }, c.code) : null, c.deposit ? h("span", { class: "chip" }, planText(c.deposit)) : null, h("div", { class: "dim small" }, c.emails.join(", ") || "—")),
    h("div", { class: "row" }, btn(tx.edit, () => { st.editing = { type, cp: c }; render(); }, "ghost small"), btn(tx.remove, () => confirm(tx.confirmRemove(c.name)) && change(() => O.removeCounterparty(st.ctx, st.keys, c.id, c.raw)), "ghost small danger"))
  );
  rows.push([el, cpSearchText(c), letterOf(c.name)]);
  return el;
}

// ------------------------------------------------------------------------------------------------
// Importing customers from a file (0.3.4): read in the browser, written in batches of
// O.IMPORT_BATCH with one signature each. Only the name, the code and the e-mails are kept.
// ------------------------------------------------------------------------------------------------

function pickImport() {
  const tx = t();
  const input = h("input", { type: "file", accept: ".csv,.txt,text/csv,text/plain" });
  input.addEventListener("change", async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    try {
      const r = I.readCustomers(new Uint8Array(await f.arrayBuffer()), st.data.cps);
      st.import = { file: f.name, ...r, batches: I.batches(r.rows, O.IMPORT_BATCH), done: 0 };
      st.msg = null;
    } catch (e) {
      st.import = null;
      say(e.code === "NO_NAME_COLUMN" ? tx.importNoName : tx.importUnreadable, "err");
    }
    render();
  });
  input.click();
}

function importNote(r) {
  const tx = t();
  const notes = [];
  if (r.status === "present") notes.push(tx.importPresent);
  if (r.status === "duplicate") notes.push(tx.importDuplicate);
  if (r.status === "invalid") notes.push(r.name ? tx.importInvalid : tx.importNoNameRow);
  if (r.droppedEmails.length) notes.push(tx.importDropped(r.droppedEmails.join(" ")));
  return notes.join(" · ");
}

function importPanel() {
  const tx = t();
  const im = st.import;
  const n = im.counts.new;
  const flagged = im.rows.filter((r) => r.status !== "new" || r.droppedEmails.length);
  return h(
    "div",
    { class: "form import" },
    h("h3", {}, tx.importTitle(im.file)),
    h("p", {}, tx.importSummary(im.counts)),
    n ? h("p", { class: "dim" }, tx.importHow(im.batches.length)) : null,
    n ? h("p", { class: "dim small" }, tx.importKept) : null,
    flagged.length
      ? h("table", {}, h("tbody", {}, flagged.slice(0, 100).map((r) => h("tr", {}, h("td", { class: "dim" }, String(r.line)), h("td", {}, r.name || "—"), h("td", { class: "mono" }, r.code || ""), h("td", { class: "warn small" }, importNote(r))))))
      : null,
    flagged.length > 100 ? h("p", { class: "dim small" }, tx.importMore(flagged.length - 100)) : null,
    h("div", { class: "row" }, btn(tx.cancel, () => { st.import = null; render(); }, "ghost"), n ? btn(tx.importGo(n), runImport, "primary") : null)
  );
}

async function runImport() {
  const tx = t();
  const im = st.import;
  const total = im.batches.reduce((a, b) => a + b.length, 0);
  const written = () => im.batches.slice(0, im.done).reduce((a, b) => a + b.length, 0);
  st.msg = null;
  try {
    for (; im.done < im.batches.length; im.done++) {
      st.busy = tx.importBatch(im.done + 1, im.batches.length);
      render();
      await O.addCounterparties(st.ctx, st.keys, im.batches[im.done]);
    }
    st.msg = { text: tx.importDone(total), cls: "ok" };
  } catch (e) {
    // What was written stays; choosing the file again skips it (by its code).
    st.msg = { text: tx.importStopped(written(), total, e.plain ? e.message : failText(e)), cls: "err" };
  }
  st.import = null;
  st.busy = tx.loading;
  render();
  await loadAll().catch(() => {});
  st.busy = null;
  lastActive = Date.now(); // the confirmations happened in the extension, not on the page
  render();
}

function viewCounterparties() {
  const tx = t();
  return [cpList("customer", tx.customers, tx.noCustomers, tx.addCustomer), cpList("refill", tx.refillPlants, tx.noRefill, tx.addRefill)];
}

function qrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const wrap = h("div", { class: "qr" });
  wrap.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
  return wrap;
}

function viewPhones() {
  const tx = t();
  const code = h("input", { type: "text", placeholder: "d59F 2E8B …", autocomplete: "off", spellcheck: "false" });
  const add = () => {
    const raw = code.value.replace(/\s+/g, "");
    const addr = raw.startsWith("0x") ? raw : "0x" + raw;
    if (!isAddress(addr.toLowerCase())) return say(tx.badPhoneCode, "err");
    change(() => O.setOperator(st.ctx, getAddress(addr.toLowerCase()), true));
  };
  return [
    h(
      "section",
      { class: "panel" },
      h("h2", {}, tx.tabs.phones),
      h("p", { class: "dim" }, tx.phonesIntro),
      st.data.phones.length
        ? st.data.phones.map((p) => h("div", { class: "item" }, h("code", { class: "phone" }, phoneCodeText(p)), btn(tx.revoke, () => confirm(tx.confirmRevoke) && change(() => O.setOperator(st.ctx, p, false)), "ghost small danger")))
        : h("p", { class: "dim" }, tx.noPhones),
      h("h3", {}, tx.addPhone),
      h("label", {}, tx.phoneCode, code, h("span", { class: "hint" }, tx.phoneCodeHint)),
      btn(tx.authorize, add, "primary")
    ),
    h("section", { class: "panel" }, h("h2", {}, tx.setupTitle), h("div", { class: "setup" }, qrSvg(S.setupCode(st.reg.address, st.reg.block)), h("p", { class: "dim" }, tx.setupIntro))),
  ];
}

function viewSettings() {
  const tx = t();
  const s = st.data.settings || { company: "", emails: [] };
  const company = h("input", { type: "text", value: s.company });
  const emails = h("input", { type: "text", value: s.emails.join(", ") });
  // Years between periodic tests, by gas (empty: the default).
  const yearInputs = Object.fromEntries(S.GASES.map((g) => [g, h("input", { type: "number", min: "1", max: "30", placeholder: String(S.DEFAULT_TEST_YEARS), value: (s.testYears && s.testYears[g]) || "" })]));
  const testYears = () => {
    const out = {};
    for (const [g, el] of Object.entries(yearInputs)) if (el.value) out[g] = Number(el.value);
    return out;
  };
  const p1 = h("input", { type: "password", autocomplete: "new-password" });
  const p2 = h("input", { type: "password", autocomplete: "new-password" });
  const changePw = () => {
    if (p1.value !== p2.value) return say(tx.mismatch, "err");
    const c = S.checkPassword(p1.value);
    if (!c.ok) return say(tx.weak[c.reason], "err");
    change(async () => {
      await O.changePassword(st.ctx, st.dek, p1.value);
      return tx.passwordChanged;
    });
  };
  return [
    h(
      "section",
      { class: "panel" },
      h("h2", {}, tx.tabs.settings),
      h("label", {}, tx.company, company, h("span", { class: "hint" }, tx.companyHint)),
      h("label", {}, tx.supplierEmails, emails, h("span", { class: "hint" }, tx.supplierEmailsHint)),
      h("h3", {}, tx.testYearsTitle),
      h("p", { class: "dim small" }, tx.testYearsHint),
      h("div", { class: "years" }, S.GASES.map((g) => h("label", {}, tx.gases[g], yearInputs[g]))),
      btn(tx.save, () => change(() => O.writeSettings(st.ctx, st.keys, { company: company.value, emails: emailList(emails.value), testYears: testYears() }, st.data.settingsRaw)), "primary")
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, tx.passwordTitle),
      h("label", {}, tx.newPassword, p1),
      h("label", {}, tx.newPasswordAgain, p2),
      btn(tx.changePassword, changePw, "primary")
    ),
    handoverPanel(),
    rekeyPanel(),
  ];
}

/** Handing the register to another account: started here, accepted by it after 3 days, cancellable. */
function handoverPanel() {
  const tx = t();
  const status = st.data.status || {};
  if (status.pendingOwner) {
    return h(
      "section",
      { class: "panel" },
      h("h2", {}, tx.handoverTitle),
      h("p", { class: "warn" }, tx.handoverPending(phoneCodeText(status.pendingOwner), fmtDate(status.handoverReadyAt))),
      btn(tx.cancelHandover, () => confirm(tx.confirmCancelHandover) && change(async () => (await O.cancelOwnershipTransfer(st.ctx), tx.handoverCancelled)), "primary")
    );
  }
  const to = h("input", { type: "text", placeholder: "0x…", autocomplete: "off", spellcheck: "false" });
  const start = () => {
    const a = to.value.trim();
    if (!isAddress(a)) return say(tx.badAddress, "err");
    if (!confirm(tx.confirmHandover)) return;
    change(async () => (await O.transferOwnership(st.ctx, getAddress(a)), tx.handoverStarted));
  };
  return h(
    "details",
    { class: "panel" },
    h("summary", {}, h("b", {}, tx.handoverTitle)),
    h("p", { class: "dim" }, tx.handoverIntro),
    h("label", {}, tx.newAccount, to),
    btn(tx.startHandover, start, "ghost danger")
  );
}

/**
 * Rare cases (review A05): a new data key with a new password and a new recovery code; older data stays
 * readable, a phone or a person with the old key or password reads nothing new.
 */
function rekeyPanel() {
  const tx = t();
  const r = st.rekey;
  if (r) {
    const words = r.prepared.recoveryCode.split(" ");
    const check = (i) => h("input", { type: "text", autocomplete: "off", spellcheck: "false", value: r.answers[i], oninput: (e) => (r.answers[i] = e.target.value) });
    const finish = () => {
      if (r.answers.some((w, i) => w.trim().toLowerCase() !== words[r.checks[i] - 1])) return say(tx.checkFail, "err");
      if (!r.confirmed.every(Boolean)) return say(tx.confirmMissing, "err");
      change(async () => {
        const opened = await O.applyDataKey(st.ctx, r.prepared);
        await R.clear(st.reg.address, st.account); // a key remembered here is the old one
        st.rememberedUntil = null;
        if (st.dek) st.dek.fill(0);
        st.dek = opened.dek;
        st.keys = opened.keys;
        st.ctx.keysEpoch = opened.keys.epoch;
        st.rekey = null;
        return tx.rekeyDone;
      });
    };
    return h(
      "section",
      { class: "panel code" },
      h("h2", {}, tx.codeTitle),
      h("p", {}, tx.rekeyCodeIntro),
      h("div", { class: "printable" },
        h("p", { class: "print-only" }, `GasTrace · ${st.reg.name} · ${st.reg.address}`),
        h("ol", { class: "words" }, words.map((w) => h("li", {}, w)))),
      btn(tx.print, () => window.print(), "ghost"),
      h("label", {}, tx.check(r.checks[0]), check(0)),
      h("label", {}, tx.check(r.checks[1]), check(1)),
      [tx.confirmPassword, tx.confirmWords].map((text, i) =>
        h("label", { class: "confirm" }, h("input", { type: "checkbox", checked: r.confirmed[i], onchange: (e) => (r.confirmed[i] = e.target.checked) }), " ", text)),
      h("div", { class: "row" }, btn(tx.cancel, () => { r.prepared.dek.fill(0); st.rekey = null; render(); }, "ghost"), btn(tx.rekeySave, finish, "primary"))
    );
  }
  const p1 = h("input", { type: "password", autocomplete: "new-password" });
  const p2 = h("input", { type: "password", autocomplete: "new-password" });
  const lang = h("select", {}, h("option", { value: "it", selected: st.lang === "it" }, "Italiano"), h("option", { value: "en", selected: st.lang === "en" }, "English"));
  const prepare = async () => {
    if (p1.value !== p2.value) return say(tx.mismatch, "err");
    const c = S.checkPassword(p1.value);
    if (!c.ok) return say(tx.weak[c.reason], "err");
    try {
      const prepared = await S.replaceDataKey(st.keys, st.dek, p1.value, lang.value);
      st.rekey = { prepared, checks: [1 + Math.floor(Math.random() * 12), 13 + Math.floor(Math.random() * 12)], answers: ["", ""], confirmed: [false, false] };
      st.msg = null;
      render();
    } catch (e) {
      say(failText(e), "err");
    }
  };
  return h(
    "details",
    { class: "panel" },
    h("summary", {}, h("b", {}, tx.rekeyTitle)),
    h("p", { class: "dim" }, tx.rekeyIntro),
    h("label", {}, tx.rekeyPassword, p1),
    h("label", {}, tx.rekeyPasswordAgain, p2),
    h("label", {}, tx.keysLanguage, lang),
    btn(tx.rekeyContinue, prepare, "ghost danger")
  );
}

/** Saves a file from the page (no server involved). */
function saveFile(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = h("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** The local date YYYY-MM-DD of a time in ms. */
const localDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * The stock at a customer on a date (0.3.5): the customer (or every customer) and the day, then the
 * cylinders there at the end of that day, shown and downloadable.
 */
function stockAtPanel() {
  const tx = t();
  const e = tx.export;
  const v = (st.stockAt = st.stockAt || { cpId: "", day: localDay(Date.now()) });
  const customers = st.data.cps.filter((c) => c.type === "customer");
  const sel = h("select", { "aria-label": e.stockAtCustomer },
    h("option", { value: "", selected: !v.cpId }, e.allCustomers),
    byLetter(customers).map(([l, xs]) => h("optgroup", { label: l }, xs.map((c) => h("option", { value: c.id, selected: c.id === v.cpId }, `${c.name}${c.code ? ` · ${c.code}` : ""}${c.archived ? ` (${tx.export.archived})` : ""}`)))));
  const search = customers.length > 10
    ? h("input", {
        type: "search",
        class: "search",
        placeholder: tx.searchCp,
        oninput: (ev) => {
          const q = ev.target.value.trim().toLowerCase();
          for (const g of sel.querySelectorAll("optgroup")) {
            let any = false;
            for (const o of g.querySelectorAll("option")) {
              const c = customers.find((x) => x.id === o.value);
              o.hidden = !!q && !cpSearchText(c).includes(q);
              any = any || !o.hidden;
            }
            g.hidden = !any;
          }
          const first = sel.querySelector("optgroup:not([hidden]) option:not([hidden])");
          if (q && first) sel.value = first.value;
        },
      })
    : null;
  const day = h("input", { type: "date", value: v.day, max: localDay(Date.now()), "aria-label": e.stockAtDay });
  const show = () => {
    if (!day.value) return say(e.stockAtNeedDay, "err");
    v.cpId = sel.value;
    v.day = day.value;
    const until = Math.floor(new Date(`${day.value}T23:59:59`).getTime() / 1000);
    const r = E.stockAt(st.data, v.cpId || null, until);
    v.result = { ...r, until, file: E.stockAtFile(st.data, tx, st.lang, v.cpId || null, day.value, until, ownerText) };
    render();
  };
  const r = v.result;
  const names = Object.fromEntries(st.data.cps.map((c) => [c.id, c.name]));
  return h(
    "div",
    { class: "item export stock-at" },
    h("div", { class: "grow" },
      h("b", {}, e.stockAtTitle),
      h("div", { class: "dim small" }, e.stockAtWhat),
      h("div", { class: "row wrap" }, h("label", {}, e.stockAtCustomer, search, sel), h("label", {}, e.stockAtDay, day)),
      h("div", { class: "row" }, btn(e.stockAtShow, show, "primary small"), r ? btn(e.download, () => saveFile(r.file.name, r.file.text), "small") : null),
      r ? h("p", {}, e.stockAtCount(r.rows.length, fmtDate(r.until))) : null,
      r && r.skipped ? h("p", { class: "warn small" }, e.stockAtSkipped(r.skipped)) : null,
      r && r.rows.length
        ? h("table", {}, h("thead", {}, h("tr", {}, [v.cpId ? null : tx.counterparty, tx.serial, tx.gas, tx.ownedBy, tx.condition, e.since].filter(Boolean).map((x) => h("th", {}, x)))),
            h("tbody", {}, r.rows.slice(0, 200).map((x) => h("tr", {}, v.cpId ? null : h("td", {}, names[x.cpId] || "—"), h("td", { class: "mono" }, x.serial), h("td", {}, tx.gases[x.gas]), h("td", {}, ownerText(x.owner)), h("td", {}, tx.conditions[x.condition]), h("td", { class: "dim" }, fmtDate(x.since))))))
        : null,
      r && r.rows.length > 200 ? h("p", { class: "dim small" }, e.stockAtMore(r.rows.length - 200)) : null
    )
  );
}

function viewExport() {
  const tx = t();
  const day = new Date().toISOString().slice(0, 10);
  const files = E.exportFiles(st.data, tx, st.lang, day);
  const rows = (f) => f.text.split("\r\n").length - 2;
  return h(
    "section",
    { class: "panel" },
    h("h2", {}, tx.tabs.export),
    h("p", {}, tx.export.intro),
    stockAtPanel(),
    h(
      "div",
      { class: "list" },
      Object.entries(tx.export.items).map(([k, [title, what]]) =>
        h(
          "div",
          { class: "item export" },
          h("div", {}, h("b", {}, title), h("div", { class: "dim small" }, what), h("div", { class: "dim small" }, tx.export.rows(rows(files[k])))),
          btn(tx.export.download, () => saveFile(files[k].name, files[k].text), "primary small")
        )
      )
    ),
    h("p", { class: "warn small" }, tx.export.privacy)
  );
}

// ------------------------------------------------------------------------------------------------
// Deposits (0.3.6, docs/deposits.md): for a month, what each customer's plan bills, its amount, how far
// it was invoiced; "Mark as invoiced" writes the customers' marks (one confirmation per 30 customers).
// ------------------------------------------------------------------------------------------------

const periodText = (p) => {
  const tx = t().dep;
  const m = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
  if (p.kind === "month") return tx.kinds.month(`${p.from.slice(5, 7)}/${p.from.slice(0, 4)}`);
  return `${tx.kinds[p.kind]} ${m(p.from)} – ${m(p.to)}`;
};

/** The range's periods as CSV, invoiced or not (0.3.6): each with its state and invoice number. */
function depositsCsv(rows) {
  const tx = t();
  const d = tx.dep;
  const money = (n) => (n === null ? "" : st.lang === "en" ? n.toFixed(2) : n.toFixed(2).replace(".", ","));
  const lines = [];
  for (const r of rows) for (const p of r.listed) lines.push([r.cp.name, r.cp.code || "", d.plans[r.cp.deposit.plan], periodText(p), p.serials.join(" "), p.gas ? tx.gases[p.gas] : "", p.from, p.to, money(p.amount), p.invoiced ? d.stateInvoiced : d.stateDue, p.number || "", p.counted ? d.counted : ""]);
  return E.toCsv([tx.counterparty, tx.export.customerCode, d.plan, d.period, d.serials, tx.gas, d.from, d.to, d.amount, d.state, d.invoiceNumber, d.note], lines, st.lang === "en" ? "," : ";");
}

async function markInvoiced(ids) {
  const tx = t();
  const v = st.dep;
  const end = v.to;
  const at = nowSec();
  const changes = ids.map((id) => {
    const c = st.data.cps.find((x) => x.id === id);
    return { cpId: id, seen: c.raw, fields: { billing: Dp.markInvoiced(c.billing, end, (v.numbers[id] || "").trim() || undefined, at) } };
  });
  const batches = [];
  for (let i = 0; i < changes.length; i += O.IMPORT_BATCH) batches.push(changes.slice(i, i + O.IMPORT_BATCH));
  st.msg = null;
  let done = 0;
  try {
    for (let i = 0; i < batches.length; i++) {
      st.busy = tx.dep.marking(i + 1, batches.length);
      render();
      await O.updateCounterparties(st.ctx, st.keys, batches[i]);
      done += batches[i].length;
    }
    st.msg = { text: tx.dep.marked(done), cls: "ok" };
    v.sel.clear();
    v.numbers = {};
  } catch (e) {
    st.msg = { text: e && e.code === "CHANGED" ? tx.changedElsewhere : tx.dep.markStopped(done, changes.length, e.plain ? e.message : failText(e)), cls: "err" };
  }
  st.busy = tx.loading;
  render();
  await loadAll().catch(() => {});
  st.busy = null;
  lastActive = Date.now();
  render();
}

function viewDeposits() {
  const tx = t();
  const d = tx.dep;
  const today = localDay(Date.now());
  const v = (st.dep = st.dep || { from: `${today.slice(0, 7)}-01`, to: Dp.lastDayOfMonth(today.slice(0, 7)), sel: new Set(), numbers: {}, open: null, onlyDue: true });
  const rows = Dp.range(st.data, v.from, v.to, today);
  const noPlan = st.data.cps.filter((c) => c.type === "customer" && !c.archived && !c.deposit).length;
  const shown = rows.filter((r) => !v.onlyDue || r.due.length || st.dep.open === r.cp.id);
  const due = rows.filter((r) => r.due.length);
  const total = Math.round(due.reduce((a, r) => a + r.dueTotal, 0) * 100) / 100;
  const end = v.to;
  const dmy = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
  const setRange = (from, to) => {
    if (!from || !to || from > to) return say(d.badRange, "err");
    Object.assign(v, { from, to });
    v.sel.clear();
    render();
  };
  const fromIn = h("input", { type: "date", value: v.from, "aria-label": d.rangeFrom, onchange: (e) => setRange(e.target.value, v.to) });
  const toIn = h("input", { type: "date", value: v.to, "aria-label": d.rangeTo, onchange: (e) => setRange(v.from, e.target.value) });
  // Shortcuts: this month, last month.
  const monthRange = (k) => {
    const d0 = new Date();
    const m = new Date(d0.getFullYear(), d0.getMonth() + k, 1);
    const ym = `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`;
    return [`${ym}-01`, Dp.lastDayOfMonth(ym)];
  };
  const trs = [];
  const search = shown.length > 10
    ? h("input", { type: "search", class: "search", placeholder: tx.searchCp, oninput: (e) => { const q = e.target.value.trim().toLowerCase(); for (const [el, text] of trs) el.style.display = !q || text.includes(q) ? "" : "none"; } })
    : null;
  const row = (r) => {
    const c = r.cp;
    const box = r.due.length ? h("input", { type: "checkbox", checked: v.sel.has(c.id), "aria-label": d.select(c.name), onchange: (e) => (e.target.checked ? v.sel.add(c.id) : v.sel.delete(c.id)) }) : null;
    const number = r.due.length ? h("input", { type: "text", class: "number", maxlength: "40", placeholder: d.invoiceNumber, value: v.numbers[c.id] || "", oninput: (e) => (v.numbers[c.id] = e.target.value) }) : null;
    const tr = h("tr", {},
      h("td", {}, box),
      h("td", {}, h("b", {}, c.name), c.code ? h("span", { class: "chip" }, c.code) : null, h("div", { class: "dim small" }, planText(c.deposit))),
      h("td", {}, r.due.length ? `${r.due.length} · ${eur(r.dueTotal)}${r.missingPrice ? " *" : ""}` : h("span", { class: "dim" }, d.nothingDue)),
      h("td", { class: "small" }, r.invoicedTo ? d.invoicedTo(`${r.invoicedTo.slice(8, 10)}/${r.invoicedTo.slice(5, 7)}/${r.invoicedTo.slice(0, 4)}`, r.number) : h("span", { class: "dim" }, d.never)),
      h("td", {}, number),
      h("td", { class: "row" },
        btn(v.open === c.id ? d.hide : d.details, () => { v.open = v.open === c.id ? null : c.id; render(); }, "ghost small"),
        c.billing ? btn(d.undo, () => confirm(d.confirmUndo(c.name)) && change(() => O.updateCounterparty(st.ctx, st.keys, c.id, { billing: Dp.undoMark(c.billing) }, c.raw)), "ghost small danger") : null));
    trs.push([tr, cpSearchText(c)]);
    const out = [tr];
    if (v.open === c.id) {
      const all = r.listed;
      out.push(h("tr", { class: "detail" }, h("td", { colspan: "6" },
        all.length
          ? h("table", {}, h("tbody", {}, all.map((p) => h("tr", {}, h("td", {}, periodText(p)), h("td", { class: "mono" }, p.serials.join(" ")), h("td", {}, p.gas ? tx.gases[p.gas] : ""), h("td", {}, p.amount === null ? d.noPrice : eur(p.amount)), h("td", { class: p.invoiced ? "dim" : "warn" }, p.invoiced ? d.invoicedWith(p.number) : d.toInvoice), h("td", { class: "dim small" }, p.counted ? d.counted : "")))))
          : h("p", { class: "dim" }, d.noPeriods))));
    }
    return out;
  };
  return h(
    "section",
    { class: "panel deposits" },
    h("h2", {}, tx.tabs.deposits),
    h("p", { class: "dim" }, d.intro),
    h("div", { class: "row wrap" }, h("label", {}, d.rangeFrom, fromIn), h("label", {}, d.rangeTo, toIn),
      btn(d.thisMonth, () => setRange(...monthRange(0)), "ghost small"), btn(d.lastMonth, () => setRange(...monthRange(-1)), "ghost small"),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: v.onlyDue, onchange: (e) => { v.onlyDue = e.target.checked; render(); } }), d.onlyDue)),
    h("p", {}, d.summary(due.length, eur(total), dmy(end))),
    noPlan ? h("p", { class: "warn small" }, d.noPlan(noPlan)) : null,
    rows.some((r) => r.missingPrice) ? h("p", { class: "warn small" }, d.missingPrice) : null,
    h("div", { class: "row wrap" },
      btn(d.selectAllDue, () => { for (const r of due) v.sel.add(r.cp.id); render(); }, "ghost small"),
      btn(d.mark(dmy(end)), () => { if (!v.sel.size) return say(d.noneSelected, "err"); if (confirm(d.confirmMark(v.sel.size))) markInvoiced([...v.sel]); }, "primary small"),
      rows.some((r) => r.listed.length) ? btn(d.download, () => saveFile(`gastrace-${tx.export.files.deposits}-${v.from}-${v.to}.csv`, depositsCsv(rows)), "small") : null),
    search,
    shown.length
      ? h("table", { class: "dep-table" }, h("thead", {}, h("tr", {}, h("th", {}, ""), h("th", {}, tx.counterparty), h("th", {}, d.dueCol), h("th", {}, d.invoicedCol), h("th", {}, d.invoiceNumber), h("th", {}, ""))), h("tbody", {}, shown.map(row)))
      : h("p", { class: "dim" }, rows.length ? d.allInvoiced : d.noCustomersWithPlan),
    h("p", { class: "dim small" }, d.howItWorks)
  );
}

function viewMain() {
  const v = { overview: viewOverview, cylinders: viewCylinders, documents: viewDocuments, counterparties: viewCounterparties, deposits: viewDeposits, phones: viewPhones, settings: viewSettings, export: viewExport }[st.tab];
  const problems = st.data.problems || [];
  return [tabs(), problems.length ? h("div", { class: "msg err", role: "status" }, t().problems(problems.length)) : null, v()].filter(Boolean);
}

// An error's popup goes away at the next touch or key elsewhere on the page, without drawing it again: what
// is touched (a field to correct, the Save under it) gets the touch as usual.
for (const ev of ["pointerdown", "keydown", "focusin", "input"]) {
  document.addEventListener(ev, (e) => {
    const p = document.querySelector(".popup");
    if (p && !p.contains(e.target)) {
      p.remove();
      st.msg = null;
    }
  }, true);
}

/** Each cell of a table with a header gets its column's name (the cards at phone width, 0.3.6). */
function labelTables(root) {
  for (const table of root.querySelectorAll("table")) {
    const head = table.querySelector(":scope > thead");
    if (!head) continue;
    const names = [...head.querySelectorAll("th")].map((th) => th.textContent.trim());
    for (const tr of table.querySelectorAll(":scope > tbody > tr")) {
      [...tr.children].forEach((td, i) => {
        if (!td.hasAttribute("data-label")) td.setAttribute("data-label", td.colSpan > 1 ? "" : names[i] || "");
      });
    }
    table.classList.add("cards");
  }
}

/** A "Show" button after each password field (0.3.6): the characters typed can be checked. */
function showPasswords(root) {
  for (const input of root.querySelectorAll('input[type="password"]')) {
    if (input.dataset.pw) continue;
    input.dataset.pw = "1";
    const b = btn(t().showPassword, () => {
      const shown = input.type === "text";
      input.type = shown ? "password" : "text";
      b.textContent = shown ? t().showPassword : t().hidePassword;
    }, "ghost small pw-toggle");
    const at = input.closest("label") || input;
    at.after(b);
  }
}

function render() {
  const tx = t();
  document.documentElement.lang = st.lang;
  document.title = tx.title;
  const views = { connect: viewConnect, noExtension: viewNoExtension, choose: viewChoose, noRegistry: viewNoRegistry, unlock: viewUnlock, setupKeys: viewSetupKeys, main: viewMain };
  const root = document.getElementById("app");
  root.replaceChildren(
    ...[
      header(),
      st.msg && st.msg.cls !== "err" ? h("div", { class: "msg " + st.msg.cls, role: "status" }, st.msg.text) : null,
      // An error in a popup, in sight wherever the page is scrolled (0.3.6).
      st.msg && st.msg.cls === "err"
        ? h("div", { class: "popup", role: "alertdialog", "aria-live": "assertive" },
            h("div", { class: "msg err" }, st.msg.text, st.msg.unsaved ? h("div", { class: "small" }, tx.nothingSaved) : null),
            btn("OK", () => { st.msg = null; render(); }, "primary small"))
        : null,
      h("main", {}, (views[st.view] || viewConnect)()),
      h("footer", {}, tx.footer, " · ", h("a", { href: st.lang === "it" ? "guida.html" : "guide.html", target: "_blank", rel: "noopener" }, tx.guide), " · ", h("a", { href: st.lang === "it" ? "privacy.html" : "privacy-en.html", target: "_blank", rel: "noopener" }, tx.privacy), " · ", tx.support, ": ", h("a", { href: "mailto:info@chainintegrate.it" }, "info@chainintegrate.it")),
      st.busy ? h("div", { class: "busy", role: "status" }, h("span", { class: "spin" }), st.busy) : null,
    ].filter(Boolean)
  );
  labelTables(root);
  showPasswords(root);
}

// After 30 minutes without use the page forgets the data key and the decrypted data and asks the data
// password again (review A09); the sign-in with the extension stays.
const LOCK_AFTER_MS = 30 * 60 * 1000;
let lastActive = Date.now();
for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, () => (lastActive = Date.now()), { passive: true });
function lockIfIdle() {
  if (!st.dek || st.busy || Date.now() - lastActive < LOCK_AFTER_MS) return;
  st.dek.fill(0);
  if (st.setup) st.setup.prepared.dek.fill(0);
  Object.assign(st, { dek: null, keys: null, data: null, history: null, editing: null, import: null, setup: null, view: "unlock", msg: { text: t().lockedIdle, cls: "ok" } });
  render();
  // The idle lock stays; with a key remembered here, "Open again" needs no password until it ends.
  if (st.reg && st.account) R.until(st.reg.address, st.account).then((u) => ((st.rememberedUntil = u), render()));
}
setInterval(lockIfIdle, 30000);
document.addEventListener("visibilitychange", () => !document.hidden && lockIfIdle());

window.addEventListener("DOMContentLoaded", render);
