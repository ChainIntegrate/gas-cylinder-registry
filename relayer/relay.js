#!/usr/bin/env node
"use strict";
// gas-cylinder-registry relayer: sends the operations signed by phones and owners to their registry,
// pays the gas on LUKSO, and sends a document's e-mail once its transaction is confirmed.
//
//   node relay.js new-key <file>                 create the relayer's key file (prints its address)
//   node relay.js serve --config <config.json>   run the service
//
// See relayer/README.md.

const fs = require("fs");
const http = require("http");
const path = require("path");

// shared/ (outside this folder) requires ethers: resolve it from the relayer's own node_modules, also when
// the script is run by hand (the systemd unit sets NODE_PATH; a plain "node relay.js …" does not).
process.env.NODE_PATH = [path.join(__dirname, "node_modules"), process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
require("module").Module._initPaths();
const { URL } = require("url");
const { Wallet, JsonRpcProvider, Contract, getAddress, isAddress, keccak256, formatEther, parseEther, getBytes, verifyMessage, hashMessage } =
  require("ethers");
// Version 2 of the contracts (DESIGN.md §6).
const REGISTRY_ABI = require("../shared/abi/GasCylinderRegistryV2.json");
const FACTORY_ABI = require("../shared/abi/GasCylinderRegistryFactoryV2.json");
const { validateMail, mailDigest, renderMail } = require("../shared/mail");
const { recordDocumentDigest, validityTuple } = require("../shared/eip712");

// Signed operations sent through /gcr/owner. recordDocument there is the owner's (a correction: the
// signer must be the owner); cancelNoncesSigned by a phone for itself, or by the owner.
const OWNER_METHODS = [
  "setOperatorSigned",
  "setDataSigned",
  "transferOwnershipSigned",
  "cancelOwnershipTransferSigned",
  "acceptOwnershipSigned",
  "cancelNoncesSigned",
  "recordDocument",
];
const ERC1271_ABI = ["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)"];

const DEFAULT_LIMITS = {
  perIpPerMinute: 20,
  perRegistryPerDay: 300,
  mailsPerRegistryPerDay: 100, // e-mails a registry's documents may send in a day (review G-03)
  maxMints: 25,
  maxUpdates: 60,
  maxDocumentBytes: 16384,
  maxDataBytes: 65536,
  maxBodyBytes: 700 * 1024,
  gasLimitCap: 16000000,
  rpcPerIpPerMinute: 3000, // read requests through /gcr/rpc (each request of a batch counts)
  rpcMaxBatch: 50,
  rpcMaxLogRange: 100000, // blocks per eth_getLogs
};

// /gcr/rpc: the app's and the pages' reads, forwarded to ChainIntegrate's node (its URL and token stay on
// the server). A closed list of read methods, as supplier-trust-registry's /api/rpc: no transactions,
// calls and logs only on the factory and its registers (and, for the operator page, an account's
// supportsInterface), log ranges bounded, a per-IP budget.
const RPC_METHODS = new Set([
  "eth_chainId",
  "net_version",
  "eth_blockNumber",
  "eth_call",
  "eth_getLogs",
  "eth_getTransactionReceipt",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getCode",
]);
const SUPPORTS_INTERFACE = "0x01ffc9a7";

// /gcr/profile: an account's public name (LSP3Profile), so that the pages show it instead of an address.
// The profile's JSON is read from IPFS (ChainIntegrate's gateway, LUKSO's as a fallback) and accepted only
// if it matches the hash the profile records.
const LSP3_PROFILE_KEY = "0x5ef83ad9559033e6e941db7d7c495acdce616347d28e90c7ce47cbfcfcad3bc5";
const KECCAK256_UTF8 = "6f357c6a";
const PROFILE_GATEWAYS = ["https://ipfs.chainintegrate.it/ipfs/", "https://api.universalprofile.cloud/ipfs/"];

/** A profile name as text to show: one line, no control characters, at most 64 characters. */
function cleanProfileName(name) {
  if (typeof name !== "string") return null;
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, "").trim().slice(0, 64);
  return clean || null;
}

/** The URL and the keccak256 hash in a VerifiableURI value (or the older JSONURL). */
function parseVerifiableUri(hex) {
  const v = String(hex || "").toLowerCase().replace(/^0x/, "");
  let method, hash, urlHex;
  if (v.startsWith("0000") && v.length >= 16) {
    method = v.slice(4, 12);
    const len = parseInt(v.slice(12, 16), 16);
    hash = "0x" + v.slice(16, 16 + len * 2);
    urlHex = v.slice(16 + len * 2);
  } else if (v.length > 72) {
    method = v.slice(0, 8);
    hash = "0x" + v.slice(8, 72);
    urlHex = v.slice(72);
  } else return null;
  if (method !== KECCAK256_UTF8 || hash.length !== 66) return null;
  try {
    return { hash, url: Buffer.from(urlHex, "hex").toString("utf8") };
  } catch {
    return null;
  }
}

class Refused extends Error {
  constructor(message, status = 400, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

let log = (...a) => console.log(new Date().toISOString(), ...a);

// ------------------------------------------------------------------------------------------------
// Configuration and key
// ------------------------------------------------------------------------------------------------

function loadConfig(file) {
  const c = JSON.parse(fs.readFileSync(file, "utf8"));
  // rpcFile: a file holding the RPC URL (ChainIntegrate's node, whose URL carries an access key), readable
  // only by the service; it takes the place of "rpc".
  if (c.rpcFile) c.rpc = fs.readFileSync(c.rpcFile, "utf8").trim();
  if (!c.rpc || !c.factory || !c.chainId) throw new Error("config: rpc (or rpcFile), chainId and factory are required");
  c.listen = { host: "127.0.0.1", port: 8789, ...(c.listen || {}) };
  c.allowedOrigins = c.allowedOrigins || [];
  c.limits = { ...DEFAULT_LIMITS, ...(c.limits || {}) };
  c.minBalanceWarn = c.minBalanceWarn || "0.5";
  // The journal (review A07): systemd's StateDirectory makes /var/lib/gcr-relayer, writable by the service.
  if (c.stateFile === undefined) c.stateFile = "/var/lib/gcr-relayer/journal.json";
  // The handover alert addresses set from the operator page, beside the journal.
  if (c.alertsFile === undefined) c.alertsFile = "/var/lib/gcr-relayer/alerts.json";
  // The activity's counts per day (the operator page, the alerts), beside the journal.
  if (c.statsFile === undefined) c.statsFile = "/var/lib/gcr-relayer/stats.json";
  return c;
}

function loadKey(file) {
  const st = fs.statSync(file);
  if (st.mode & 0o077) throw new Error(`${file} is readable by other users: chmod 600 it`);
  const pk = fs.readFileSync(file, "utf8").trim();
  return new Wallet(pk);
}

// ------------------------------------------------------------------------------------------------
// The service
// ------------------------------------------------------------------------------------------------

/**
 * Builds the relayer. `wallet` is connected to `provider`; `sendMail({ to, subject, text, attachments })`
 * sends an e-mail (or is null when SMTP is not configured). `logger` replaces the console log.
 */
function createRelayer({ provider, wallet, config, sendMail = null, logger = null }) {
  if (logger) log = logger;
  const limits = { ...DEFAULT_LIMITS, ...(config.limits || {}) };
  const factory = new Contract(config.factory, FACTORY_ABI, provider);
  const knownRegistries = new Set();
  const byOperation = new Map(); // keccak256(signature) -> hash
  const txs = new Map(); // hash -> { state, blockNumber, mail } (what /gcr/status answers)
  const pendingMail = new Map(); // hash -> the e-mail still to send (kept on disk until sent)
  const sentAt = new Map(); // hash -> when it was sent (ms), to forget old entries
  const ipHits = new Map(); // ip -> [timestamps]
  const registryDay = new Map(); // registry|day -> count
  let queue = Promise.resolve();
  let lastLowBalanceMail = 0;
  const startedAt = Math.floor(Date.now() / 1000);

  // --- The activity (0.3.6): counts per day, for the operator page (/gcr/stats) and the alerts ---
  // Only numbers: operations sent, failed or refused, e-mails sent or not, LYX spent, per day and per
  // register; never an address that receives e-mail or what a document says. The same numbers can be
  // read by anyone from the relayer's transactions on the explorer. Kept in config.statsFile, 400 days.
  const STATS_DAYS = 400;
  const statsDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: config.mailTimeZone || "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const FIELDS = ["docs", "owner", "mailSent", "mailFailed", "failed", "refused"];
  let stats = { since: statsDay(), days: {} };
  if (config.statsFile && fs.existsSync(config.statsFile)) {
    try {
      const s = JSON.parse(fs.readFileSync(config.statsFile, "utf8"));
      if (s && s.days && typeof s.days === "object") stats = { since: s.since || statsDay(), days: s.days };
    } catch (e) {
      log(`stats ${config.statsFile} unreadable (${e.message}): starting again`);
    }
  }
  let statsTimer = null;
  function saveStats() {
    if (!config.statsFile || statsTimer) return;
    statsTimer = setTimeout(() => {
      statsTimer = null;
      try {
        const tmp = `${config.statsFile}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(stats), { mode: 0o600 });
        fs.renameSync(tmp, config.statsFile);
      } catch (e) {
        log(`stats not saved: ${e.message}`);
      }
    }, 1000);
    if (statsTimer.unref) statsTimer.unref();
  }
  function today() {
    const day = statsDay();
    if (!stats.days[day]) {
      stats.days[day] = { regs: {}, gasWei: "0", alerted: [] };
      const keep = Object.keys(stats.days).sort().slice(-STATS_DAYS);
      for (const k of Object.keys(stats.days)) if (!keep.includes(k)) delete stats.days[k];
    }
    return stats.days[day];
  }
  /** Counts `field` for today, and for the register when known. */
  function count(registry, field, n = 1) {
    const d = today();
    d[field] = (d[field] || 0) + n;
    if (registry && isAddress(registry)) {
      const r = (d.regs[registry.toLowerCase()] = d.regs[registry.toLowerCase()] || {});
      r[field] = (r[field] || 0) + n;
    }
    saveStats();
    return registry && isAddress(registry) ? d.regs[registry.toLowerCase()][field] : d[field];
  }
  function spent(registry, wei) {
    const d = today();
    d.gasWei = (BigInt(d.gasWei || "0") + wei).toString();
    if (registry && isAddress(registry)) {
      const r = (d.regs[registry.toLowerCase()] = d.regs[registry.toLowerCase()] || {});
      r.gasWei = (BigInt(r.gasWei || "0") + wei).toString();
    }
    saveStats();
  }
  /** The LYX spent per day over the last `n` days with activity, in wei (for the autonomy). */
  function averageDailyWei(n = 30) {
    const days = Object.keys(stats.days).sort().slice(-n);
    if (!days.length) return 0n;
    return days.reduce((a, k) => a + BigInt(stats.days[k].gasWei || "0"), 0n) / BigInt(days.length);
  }
  /**
   * An alert to ChainIntegrate (NOTIFICATION_EMAIL), at most once a day for each kind and register, so
   * that a problem repeated a hundred times sends one e-mail.
   */
  function alertOnce(kind, registry, subject, text) {
    const d = today();
    const key = `${kind}|${registry || ""}`;
    if (d.alerted.includes(key)) return;
    d.alerted.push(key);
    saveStats();
    log(`ALERT ${kind}${registry ? ` ${registry}` : ""}: ${subject}`);
    if (sendMail) sendMail({ subject: `GasTrace relayer: ${subject}`, text }).catch((e) => log(`alert mail failed: ${e.message}`));
  }
  const REFUSALS_ALERT = 20; // refusals of one register in a day worth an alert

  // --- the journal (external review A07) ---
  // With config.stateFile, what the relayer sent survives a restart: each transaction's state, the
  // operation it carried, the registries' daily counts, and an e-mail until it is sent (its content is
  // then dropped). At start the relayer reads it back, waits for the transactions left pending and sends
  // the e-mails left unsent. An e-mail can leave twice if the relayer stops between the SMTP server's
  // answer and the journal's update: a duplicate rather than a loss. Entries older than seven days go.
  const KEEP_MS = 7 * 24 * 3600 * 1000;
  function saveJournal() {
    if (!config.stateFile) return;
    const now = Date.now();
    const ops = [];
    for (const [opKey, hash] of byOperation) {
      const t = txs.get(hash);
      if (!t || now - (sentAt.get(hash) || now) > KEEP_MS) continue;
      ops.push({ opKey, hash, at: sentAt.get(hash) || now, ...t, ...(pendingMail.has(hash) ? { pendingMail: pendingMail.get(hash) } : {}) });
    }
    const data = JSON.stringify({ v: 1, ops, registryDay: [...registryDay] });
    const tmp = `${config.stateFile}.tmp`;
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, config.stateFile);
  }
  function loadJournal() {
    if (!config.stateFile || !fs.existsSync(config.stateFile)) return [];
    let j;
    try {
      j = JSON.parse(fs.readFileSync(config.stateFile, "utf8"));
    } catch (e) {
      log(`journal ${config.stateFile} unreadable (${e.message}): starting empty`);
      return [];
    }
    const now = Date.now();
    const resume = [];
    for (const o of j.ops || []) {
      if (now - o.at > KEEP_MS) continue;
      byOperation.set(o.opKey, o.hash);
      txs.set(o.hash, { state: o.state, ...(o.blockNumber ? { blockNumber: o.blockNumber } : {}), mail: o.mail, registry: o.registry });
      sentAt.set(o.hash, o.at);
      if (o.pendingMail) pendingMail.set(o.hash, o.pendingMail);
      if (o.state === "pending" || o.mail === "pending") resume.push(o.hash);
    }
    for (const [k, n] of j.registryDay || []) registryDay.set(k, n);
    return resume;
  }

  // --- checks ---

  // Two limits (external review G-01). Per IP, checked first, before any call to the node: it costs
  // nothing and it bounds what one source can make the relayer do. Per registry per day, the registry's
  // own budget: charged only for an operation that passed every check and the simulation, right before it
  // is sent, so requests that are malformed, badly signed or from unauthorized signers never use it up.
  function ipLimit(ip) {
    const now = Date.now();
    const hits = (ipHits.get(ip) || []).filter((t) => now - t < 60000);
    if (hits.length >= limits.perIpPerMinute) throw new Refused("too many requests, wait a minute", 429);
    hits.push(now);
    ipHits.set(ip, hits);
    if (ipHits.size > 10000) ipHits.clear();
  }

  // Demonstration registers (Google Play's reviewers, sample data only), in the configuration:
  // "demoRegistries": { "<address>": { "perDay": 30, "mailTo": ["..."] } }. A demonstration code is given
  // to others, so such a register has its own, lower daily limit, and its documents' e-mails go only to
  // mailTo (none when empty), whatever the phone signed.
  function demoOf(registry) {
    for (const [a, d] of Object.entries(config.demoRegistries || {})) {
      if (a.toLowerCase() === String(registry).toLowerCase()) return d || {};
    }
    return null;
  }
  const dailyLimit = (registry) => {
    const demo = demoOf(registry);
    return demo ? Number(demo.perDay ?? 30) : limits.perRegistryPerDay;
  };

  const dayKey = (registry) => `${registry}|${new Date().toISOString().slice(0, 10)}`;
  function checkQuota(registry) {
    if ((registryDay.get(dayKey(registry)) || 0) >= dailyLimit(registry)) {
      throw new Refused("this registry reached its daily limit of operations", 429);
    }
  }
  function chargeQuota(registry) {
    checkQuota(registry);
    const key = dayKey(registry);
    if (registryDay.size > 10000) registryDay.clear();
    registryDay.set(key, (registryDay.get(key) || 0) + 1);
    const max = dailyLimit(registry);
    if (registryDay.get(key) === Math.ceil(max * 0.8)) {
      alertOnce("near_limit", registry, "a register is near its daily limit", `The register ${registry} sent ${registryDay.get(key)} operations today, of its ${max}: past the limit its documents wait until tomorrow.`);
    }
  }

  // A factory's answer: yes is kept for good (a registry stays one), no for ten minutes, so that repeated
  // requests naming a foreign address do not each cost a call to the node.
  const notRegistries = new Map(); // address -> time of the answer
  async function checkRegistry(address) {
    if (!isAddress(address)) throw new Refused("registry: not an address");
    const a = getAddress(address);
    if (knownRegistries.has(a)) return a;
    const no = notRegistries.get(a);
    if (no && Date.now() - no < 600000) throw new Refused("registry: not created by this service's factory", 403);
    if (!(await factory.isRegistry(a))) {
      if (notRegistries.size > 10000) notRegistries.clear();
      notRegistries.set(a, Date.now());
      throw new Refused("registry: not created by this service's factory", 403);
    }
    knownRegistries.add(a);
    return a;
  }

  function hexBytes(what, v, max) {
    if (typeof v !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(v)) throw new Refused(`${what}: not hex bytes`);
    if ((v.length - 2) / 2 > max) throw new Refused(`${what}: too large`);
    return v;
  }

  async function checkMailSignature(registry, signer, operationDigest, mail, mailSignature) {
    const digest = getBytes(mailDigest(registry, operationDigest, mail));
    hexBytes("mailSignature", mailSignature, 2048);
    let ok = false;
    try {
      ok = getAddress(verifyMessage(digest, mailSignature)) === getAddress(signer);
    } catch {
      ok = false;
    }
    if (!ok && (await provider.getCode(signer)) !== "0x") {
      try {
        const res = await new Contract(signer, ERC1271_ABI, provider).isValidSignature(hashMessage(digest), mailSignature);
        ok = res === "0x1626ba7e";
      } catch {
        ok = false;
      }
    }
    if (!ok) throw new Refused("mail: not signed by the operation's signer", 403);
  }

  // --- sending ---

  function decodeRevert(e) {
    const data = e && (e.data || (e.info && e.info.error && e.info.error.data) || (e.error && e.error.data));
    if (e && e.revert && e.revert.name) return { error: e.revert.name, args: e.revert.args.map(String) };
    try {
      const parsed = new Contract(config.factory, REGISTRY_ABI).interface.parseError(data);
      if (parsed) return { error: parsed.name, args: parsed.args.map(String) };
    } catch {
      /* not a registry error */
    }
    return { error: e && (e.shortMessage || e.message) ? String(e.shortMessage || e.message) : "reverted" };
  }

  async function relay(registry, method, args, opSignature, mail, kind = "owner") {
    const opKey = keccak256(opSignature);
    if (byOperation.has(opKey)) return { hash: byOperation.get(opKey), repeated: true };
    checkQuota(registry); // before the simulation: a registry at its limit costs no call to the node

    const reg = new Contract(registry, REGISTRY_ABI, wallet);
    let gas = null;
    try {
      // Simulated within the per-transaction cap, so that an operation too large for one transaction is
      // refused here rather than by the network.
      const cap = { gasLimit: BigInt(limits.gasLimitCap) };
      await reg[method].staticCall(...args, cap);
      try {
        gas = await reg[method].estimateGas(...args, cap);
      } catch {
        // The simulation within the cap succeeded, but some nodes' estimates overshoot large writes
        // (seen on the local test network): use the cap, only the gas actually used is paid.
        gas = null;
      }
    } catch (e) {
      const r = decodeRevert(e);
      throw new Refused(`refused by the registry: ${r.error}`, 400, r);
    }
    const capGas = BigInt(limits.gasLimitCap);
    const gasLimit = gas === null || (gas * 125n) / 100n > capGas ? capGas : (gas * 125n) / 100n;

    // One transaction at a time, so that the relayer's nonces never collide.
    const send = queue.then(async () => {
      if (byOperation.has(opKey)) return byOperation.get(opKey);
      chargeQuota(registry);
      const tx = await reg[method](...args, { gasLimit });
      byOperation.set(opKey, tx.hash);
      txs.set(tx.hash, { state: "pending", mail: mail ? "pending" : "none", registry });
      sentAt.set(tx.hash, Date.now());
      if (mail) pendingMail.set(tx.hash, mail);
      if (txs.size > 5000) {
        const old = txs.keys().next().value;
        txs.delete(old);
        sentAt.delete(old);
        pendingMail.delete(old);
      }
      if (byOperation.size > 5000) byOperation.delete(byOperation.keys().next().value);
      saveJournal();
      log(`sent ${method} to ${registry}: ${tx.hash}`);
      count(registry, kind);
      follow(tx.hash);
      return tx.hash;
    });
    queue = send.catch(() => {});
    try {
      return { hash: await send };
    } catch (e) {
      // Checked and simulated, but the network did not take it (the node, the balance, the nonce).
      count(registry, "failed");
      alertOnce("send_failed", registry, "an operation could not be sent", `The relayer could not send a ${method} to the register ${registry}: ${e.shortMessage || e.message}. The phone or the page keeps it and tries again; check the relayer (journalctl -u gcr-relayer) and its balance.`);
      throw e;
    }
  }

  /** Waits for a transaction (sent now, or left pending by a restart), then sends its e-mail. */
  async function follow(hash) {
    const entry = txs.get(hash);
    if (entry.state === "pending") {
      try {
        // The receipt, asked every few seconds for at most 30 minutes (any provider can answer this).
        let receipt = null;
        const poll = config.receiptPollMs || 2000;
        for (const until = Date.now() + 30 * 60 * 1000; !receipt; ) {
          receipt = await provider.getTransactionReceipt(hash);
          if (!receipt) {
            if (Date.now() > until) throw new Error("no receipt after 30 minutes");
            await new Promise((r) => setTimeout(r, poll));
          }
        }
        entry.state = receipt.status === 1 ? "confirmed" : "failed";
        if (receipt) entry.blockNumber = receipt.blockNumber;
        const price = receipt.gasPrice || receipt.effectiveGasPrice || 0n;
        spent(entry.registry, BigInt(receipt.gasUsed || 0n) * BigInt(price));
        if (entry.state === "failed") {
          count(entry.registry, "failed");
          alertOnce("tx_failed", entry.registry, "an operation failed on the network", `The transaction ${hash} to the register ${entry.registry} failed (block ${receipt.blockNumber}): what it carried is not recorded. The phone or the page sees it as refused.`);
        }
        log(`${hash} ${entry.state}${receipt ? ` in block ${receipt.blockNumber}, gas ${receipt.gasUsed}` : ""}`);
      } catch (e) {
        // Still unknown after 30 minutes (or the node failed): left pending, taken up at the next start.
        log(`${hash}: no receipt yet (${e.shortMessage || e.message})`);
        return;
      }
      saveJournal();
    }
    const mail = pendingMail.get(hash);
    if (mail && entry.mail === "pending") {
      if (entry.state !== "confirmed") entry.mail = "not_sent";
      else if (!sendMail) entry.mail = "failed";
      else {
        try {
          // Written here from the fixed template (review G-03): the phone sent only the document's facts.
          const mailKey = `mail|${entry.registry}|${new Date().toISOString().slice(0, 10)}`;
          if ((registryDay.get(mailKey) || 0) >= limits.mailsPerRegistryPerDay) throw new Error("daily e-mail limit of the registry reached");
          registryDay.set(mailKey, (registryDay.get(mailKey) || 0) + 1);
          const m = renderMail(mail, { timeZone: config.mailTimeZone || "Europe/Rome" });
          const demo = demoOf(entry.registry);
          const to = demo ? (Array.isArray(demo.mailTo) ? demo.mailTo : []) : m.to;
          if (to.length) {
            await sendMail({ to: to.join(", "), subject: m.subject, text: m.text });
            entry.mail = "sent";
            count(entry.registry, "mailSent");
          } else entry.mail = "not_sent";
        } catch (e) {
          entry.mail = "failed";
          log(`mail for ${hash} failed: ${e.message}`);
          count(entry.registry, "mailFailed");
          alertOnce("mail_failed", entry.registry, "a document's e-mail did not leave", `The e-mail of the document ${hash} (register ${entry.registry}) was not sent: ${e.message}. The document is recorded; the phone shows "e-mail not sent" and can send it itself.`);
        }
      }
      pendingMail.delete(hash); // its content leaves the disk with the next save
      saveJournal();
      // What was sent is logged, never to whom or what it said.
      log(`mail for ${hash}: ${entry.mail}, ${mail.to.length} recipient(s)`);
    }
    checkBalance().catch(() => {});
  }

  async function checkBalance() {
    const balance = await provider.getBalance(wallet.address);
    const avg = averageDailyWei();
    if (avg > 0n && balance / avg < 30n) {
      alertOnce("autonomy", null, "the balance lasts less than 30 days", `The relayer ${wallet.address} has ${formatEther(balance)} LYX; at the last 30 days' use (${formatEther(avg)} LYX a day) it lasts about ${balance / avg} days. Top it up on LUKSO.`);
    }
    if (balance >= parseEther(String(config.minBalanceWarn || "0.5"))) return;
    log(`WARNING: relayer balance ${formatEther(balance)} LYX, below ${config.minBalanceWarn}`);
    if (sendMail && Date.now() - lastLowBalanceMail > 24 * 3600 * 1000) {
      lastLowBalanceMail = Date.now();
      await sendMail({
        subject: "gas-cylinder-registry relayer: low balance",
        text: `The relayer ${wallet.address} has ${formatEther(balance)} LYX, below ${config.minBalanceWarn}. Top it up on LUKSO.`,
      }).catch((e) => log(`low-balance mail failed: ${e.message}`));
    }
  }

  // --- the read proxy (/gcr/rpc) ---

  const rpcHits = new Map(); // ip -> [timestamps]
  function rpcLimit(ip, n) {
    const now = Date.now();
    const hits = (rpcHits.get(ip) || []).filter((t) => now - t < 60000);
    if (hits.length + n > limits.rpcPerIpPerMinute) throw new Refused("too many requests, wait a minute", 429);
    for (let i = 0; i < n; i++) hits.push(now);
    rpcHits.set(ip, hits);
    if (rpcHits.size > 10000) rpcHits.clear();
  }

  const isHexBlock = (v) => typeof v === "string" && /^0x[0-9a-fA-F]{1,16}$/.test(v);
  async function allowedTarget(address) {
    if (!isAddress(address)) return false;
    if (getAddress(address) === getAddress(config.factory)) return true;
    try {
      await checkRegistry(address);
      return true;
    } catch {
      return false;
    }
  }

  /** Why a read request is refused, or null. */
  async function rpcRejection(r) {
    if (!r || typeof r !== "object" || r.jsonrpc !== "2.0" || typeof r.method !== "string") return "invalid request";
    if (!RPC_METHODS.has(r.method)) return "method not allowed";
    const p = Array.isArray(r.params) ? r.params : [];
    if (r.method === "eth_call") {
      const call = p[0];
      if (!call || typeof call.to !== "string" || typeof call.data !== "string") return "invalid call";
      try {
        if (call.value && BigInt(call.value) !== 0n) return "invalid call";
      } catch {
        return "invalid call";
      }
      if (await allowedTarget(call.to)) return null;
      // The operator page asks whether an account is a Universal Profile: supportsInterface only.
      if (call.data.slice(0, 10).toLowerCase() === SUPPORTS_INTERFACE && call.data.length === 10 + 64) return null;
      return "contract not allowed";
    }
    if (r.method === "eth_getLogs") {
      const f = p[0];
      if (!f || typeof f !== "object" || typeof f.address !== "string" || f.blockHash !== undefined) return "logs: one address and a block range";
      if (!(await allowedTarget(f.address))) return "contract not allowed";
      if (!isHexBlock(f.fromBlock) || !isHexBlock(f.toBlock)) return "logs: numeric block range";
      const range = Number(BigInt(f.toBlock) - BigInt(f.fromBlock));
      if (range < 0 || range >= limits.rpcMaxLogRange) return `logs: at most ${limits.rpcMaxLogRange} blocks`;
      return null;
    }
    if (r.method === "eth_getBlockByNumber" || r.method === "eth_getBlockByHash") {
      if (p[1] !== false) return "blocks without their transactions only";
      return null;
    }
    return null;
  }

  async function postRpc(body, ip) {
    const batch = Array.isArray(body);
    const list = batch ? body : [body];
    if (!list.length || list.length > limits.rpcMaxBatch) throw new Refused(`1 to ${limits.rpcMaxBatch} requests`);
    rpcLimit(ip, list.length);
    const refused = [];
    for (const r of list) {
      const why = await rpcRejection(r);
      if (why) refused.push({ jsonrpc: "2.0", id: r && r.id !== undefined ? r.id : null, error: { code: -32601, message: why } });
    }
    if (refused.length) return { status: 403, body: batch ? refused : refused[0] };
    let res;
    try {
      res = await fetch(config.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    } catch (e) {
      log(`rpc proxy: ${e.message}`);
      return { status: 502, body: { jsonrpc: "2.0", id: batch ? null : body.id ?? null, error: { code: -32000, message: "node not reachable" } } };
    }
  }

  // --- account names (/gcr/profile) ---

  const profileNames = new Map(); // address -> { name, at }
  async function fetchBytes(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) return null;
      const b = Buffer.from(await res.arrayBuffer());
      return b.length > 262144 ? null : b;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  async function profileName(address) {
    if (!isAddress(address)) throw new Refused("address: not an address");
    const a = getAddress(address);
    const kept = profileNames.get(a);
    if (kept && Date.now() - kept.at < 10 * 60 * 1000) return kept.name;
    let name = null;
    if ((await provider.getCode(a)) !== "0x") {
      let value = "0x";
      try {
        value = await new Contract(a, ["function getData(bytes32) view returns (bytes)"], provider).getData(LSP3_PROFILE_KEY);
      } catch {
        value = "0x"; // not an ERC725Y account
      }
      const v = parseVerifiableUri(value);
      if (v) {
        let bytes = null;
        const inline = /^data:application\/json;base64,(.+)$/i.exec(v.url);
        if (inline) bytes = Buffer.from(inline[1], "base64");
        else {
          const m = /^ipfs:\/\/([A-Za-z0-9]{46,100})$/.exec(v.url) || /\/ipfs\/([A-Za-z0-9]{46,100})$/.exec(v.url);
          if (m) for (const g of PROFILE_GATEWAYS) if ((bytes = await fetchBytes(g + m[1]))) break;
        }
        if (bytes && keccak256(bytes) === v.hash) {
          try {
            const json = JSON.parse(bytes.toString("utf8"));
            name = cleanProfileName(json && json.LSP3Profile && json.LSP3Profile.name);
          } catch {
            name = null;
          }
        }
      }
    }
    if (profileNames.size > 5000) profileNames.clear();
    profileNames.set(a, { name, at: Date.now() });
    return name;
  }

  // --- the handover alert addresses (set from the operator page) ---
  // Kept in config.alertsFile (/var/lib/gcr-relayer/alerts.json) as { "<register>": ["mail", …] }; the
  // configuration's handoverAlerts stays as a fallback. Written only with a message signed by the
  // factory's owner (ChainIntegrate's profile, ERC-1271), made in the operator page within 10 minutes.
  function readAlerts() {
    if (!config.alertsFile || !fs.existsSync(config.alertsFile)) return {};
    try {
      return JSON.parse(fs.readFileSync(config.alertsFile, "utf8")) || {};
    } catch {
      return {};
    }
  }
  function alertAddresses(registry) {
    const a = getAddress(registry);
    const fromFile = readAlerts()[a];
    const fromConfig = (config.handoverAlerts || {})[a] || (config.handoverAlerts || {})[a.toLowerCase()];
    return (fromFile || fromConfig || []).filter((m) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m));
  }
  const maskMail = (m) => {
    const [user, domain] = m.split("@");
    return `${user.slice(0, 1)}***@${domain}`;
  };
  /** The text the operator signs to set a register's alert addresses. */
  function alertsMessage(registry, emails, at) {
    return `GasTrace: handover alert addresses of register ${getAddress(registry)}: ${emails.join(", ")} (${at})`;
  }
  async function signedByFactoryOwner(message, signature) {
    hexBytes("signature", signature, 2048);
    const owner = getAddress(await factory.owner());
    try {
      if (getAddress(verifyMessage(message, signature)) === owner) return true;
    } catch {
      /* not a plain key's signature */
    }
    if ((await provider.getCode(owner)) === "0x") return false;
    try {
      return (await new Contract(owner, ERC1271_ABI, provider).isValidSignature(hashMessage(message), signature)) === "0x1626ba7e";
    } catch {
      return false;
    }
  }
  async function getAlerts(registryParam) {
    const registry = await checkRegistry(registryParam);
    const list = alertAddresses(registry);
    return { configured: list.length > 0, addresses: list.map(maskMail) };
  }
  async function postAlerts(body, ip) {
    ipLimit(ip);
    const registry = await checkRegistry(body.registry);
    const emails = Array.isArray(body.emails) ? body.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean) : [];
    if (!emails.length || emails.length > 5 || emails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 254)) throw new Refused("emails: 1 to 5 e-mail addresses");
    const at = Date.parse(body.at);
    if (!Number.isFinite(at) || Math.abs(Date.now() - at) > 10 * 60 * 1000) throw new Refused("at: the signature's time, within 10 minutes");
    if (!(await signedByFactoryOwner(alertsMessage(registry, emails, body.at), body.signature))) throw new Refused("not signed by the factory's owner", 403);
    if (!config.alertsFile) throw new Refused("alerts: no file configured", 500);
    const all = readAlerts();
    all[registry] = emails;
    const tmp = `${config.alertsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, config.alertsFile);
    log(`handover alert addresses of ${registry} set: ${emails.length}`);
    return { configured: true, addresses: emails.map(maskMail) };
  }

  // --- handover alerts (DESIGN.md §7, review A01 / X-01) ---
  // A register's ownership transfer can be accepted only 3 days after it starts. Whoever starts it (through
  // this relayer or with their own LYX), the relayer sees OwnershipTransferStarted on the chain and e-mails
  // the register's alert addresses (config.handoverAlerts: { "<registry>": ["mail", …] }, written by
  // ChainIntegrate when it creates the register) and ChainIntegrate, so that an unwanted one is cancelled.
  const OWNERSHIP_STARTED = new Contract(config.factory, REGISTRY_ABI).interface.getEvent("OwnershipTransferStarted").topicHash;
  let watchedTo = null;
  async function watchHandovers() {
    const latest = await provider.getBlockNumber();
    if (watchedTo === null) watchedTo = config.watchFromBlock !== undefined ? Number(config.watchFromBlock) - 1 : latest - 1;
    for (let from = watchedTo + 1; from <= latest; from += 5000) {
      const to = Math.min(from + 4999, latest);
      const logs = await provider.getLogs({ fromBlock: from, toBlock: to, topics: [OWNERSHIP_STARTED] });
      for (const l of logs) {
        let registry;
        try {
          registry = await checkRegistry(l.address);
        } catch {
          continue; // another contract's event
        }
        const ev = new Contract(registry, REGISTRY_ABI).interface.parseLog(l);
        await handoverAlert(registry, ev.args.previousOwner, ev.args.newOwner, Number(ev.args.readyAt), l.transactionHash);
      }
      watchedTo = to;
    }
  }
  async function handoverAlert(registry, previousOwner, newOwner, readyAt, txHash) {
    const alerts = alertAddresses(registry);
    const when = new Date(readyAt * 1000).toLocaleString("it-IT", { timeZone: config.mailTimeZone || "Europe/Rome", dateStyle: "long", timeStyle: "short" });
    const text =
      `È iniziata la cessione del registro GasTrace ${registry} a un altro account (${newOwner}).\n` +
      `Si potrà completare dal ${when}.\n\n` +
      `Se l'avete chiesta voi, non dovete fare nulla.\n` +
      `Se NON l'avete chiesta: aprite gastrace.chainintegrate.it dal computer amministratore, Impostazioni, ` +
      `"Annulla la cessione", e scrivete subito a info@chainintegrate.it.\n\n` +
      `The handover of the GasTrace register ${registry} to another account (${newOwner}) has started; it can ` +
      `complete from ${new Date(readyAt * 1000).toISOString()}. If you did not ask for it, cancel it from the page ` +
      `(Settings, "Cancel the handover") and write to info@chainintegrate.it.\n`;
    log(`handover of ${registry} started (${txHash}) to ${newOwner}, ready at ${readyAt}: ${alerts.length} alert address(es)`);
    if (!sendMail) return;
    const subject = "GasTrace: cessione del registro avviata / register handover started";
    for (const to of alerts.length ? [alerts.join(", "), null] : [null]) {
      await sendMail({ ...(to ? { to } : {}), subject, text: to ? text : `${text}\n(previous owner ${previousOwner}, transaction ${txHash})` }).catch((e) =>
        log(`handover alert mail failed: ${e.message}`)
      );
    }
  }

  // --- endpoints ---

  // The latest released app, from a file the operator updates after each release (appReleaseFile), or the
  // config itself (appRelease): { version: "x.y.z", url: the release's APK on GitHub }. Read at every
  // request, so updating the file needs no restart. Anything else is not announced.
  const APK_URL = /^https:\/\/github\.com\/ChainIntegrate\/gas-cylinder-registry\/releases\/download\/v(\d+\.\d+\.\d+)\/[\w.-]+\.apk$/;
  function appRelease() {
    let a = config.appRelease || null;
    if (!a && config.appReleaseFile) {
      try {
        a = JSON.parse(fs.readFileSync(config.appReleaseFile, "utf8"));
      } catch {
        return null;
      }
    }
    if (!a || !/^\d+\.\d+\.\d+$/.test(String(a.version))) return null;
    const m = APK_URL.exec(String(a.url));
    if (!m || m[1] !== a.version) return null;
    return { version: a.version, url: a.url };
  }

  async function info() {
    const balance = await provider.getBalance(wallet.address);
    const app = appRelease();
    return {
      relayer: wallet.address,
      chainId: Number(config.chainId),
      factory: getAddress(config.factory),
      balance: formatEther(balance),
      mail: Boolean(sendMail),
      limits: { maxMints: limits.maxMints, maxUpdates: limits.maxUpdates, maxDocumentBytes: limits.maxDocumentBytes },
      ...(app ? { app } : {}),
    };
  }

  /** The activity for the operator page (0.3.6): the relayer, its balance and autonomy, the last `days` days. */
  async function getStats(days) {
    const n = Math.max(1, Math.min(STATS_DAYS, Number(days) || 90));
    const balance = await provider.getBalance(wallet.address);
    const avg = averageDailyWei();
    const keys = Object.keys(stats.days).sort().slice(-n);
    return {
      relayer: wallet.address,
      balance: formatEther(balance),
      minBalanceWarn: String(config.minBalanceWarn || "0.5"),
      avgDaily: formatEther(avg),
      daysLeft: avg > 0n ? Number(balance / avg) : null,
      mail: Boolean(sendMail),
      startedAt,
      since: stats.since,
      perRegistryPerDay: limits.perRegistryPerDay,
      pending: [...txs.values()].filter((t) => t.state === "pending").length,
      days: keys.map((k) => {
        const d = stats.days[k];
        const pick = (o) => ({ ...Object.fromEntries(FIELDS.map((f) => [f, o[f] || 0])), lyx: formatEther(BigInt(o.gasWei || "0")) });
        return { day: k, ...pick(d), regs: Object.fromEntries(Object.entries(d.regs || {}).map(([a, r]) => [a, pick(r)])) };
      }),
    };
  }

  async function postDocument(body, ip) {
    ipLimit(ip);
    const registry = await checkRegistry(body.registry);
    const p = body.payload || {};
    if (!Array.isArray(p.mints) || !Array.isArray(p.updates)) throw new Refused("payload: mints and updates are required");
    if (p.mints.length > limits.maxMints || p.updates.length > limits.maxUpdates) {
      throw new Refused(`payload: at most ${limits.maxMints} new cylinders and ${limits.maxUpdates} updates per operation`);
    }
    hexBytes("payload.document", p.document || "0x", limits.maxDocumentBytes);
    for (const u of p.updates) hexBytes("payload.updates.newValue", u.newValue, 1024);
    if (!isAddress(body.signer)) throw new Refused("signer: not an address");
    const signature = hexBytes("signature", body.signature, 2048);

    const reg = new Contract(registry, REGISTRY_ABI, provider);
    if (!(await reg.isAuthorized(body.signer))) throw new Refused("signer: not the owner nor an authorized phone", 403);

    let mail = null;
    if (body.mail) {
      try {
        mail = validateMail(body.mail);
      } catch (e) {
        throw new Refused(e.message);
      }
    }

    let validity;
    try {
      validity = validityTuple(body.validity);
    } catch {
      throw new Refused("validity: { nonce, validFrom, deadline } required");
    }
    const payload = {
      docId: p.docId,
      part: p.part,
      parts: p.parts,
      manifest: p.manifest,
      corrects: p.corrects,
      mints: p.mints,
      updates: p.updates.map((u) => ({ tokenId: u.tokenId, dataKey: u.dataKey, expectedHash: u.expectedHash, newValue: u.newValue })),
      document: p.document || "0x",
    };
    if (mail) {
      let digest;
      try {
        digest = recordDocumentDigest(registry, config.chainId, getAddress(body.signer), payload, validity);
      } catch {
        throw new Refused("payload: malformed");
      }
      await checkMailSignature(registry, body.signer, digest, mail, body.mailSignature);
    }
    return relay(registry, "recordDocument", [payload, getAddress(body.signer), validity, signature], signature, mail, "docs");
  }

  async function postOwner(body, ip) {
    ipLimit(ip);
    const registry = await checkRegistry(body.registry);
    if (!OWNER_METHODS.includes(body.method)) throw new Refused(`method: one of ${OWNER_METHODS.join(", ")}`);
    if (!Array.isArray(body.args)) throw new Refused("args: an array");
    if (JSON.stringify(body.args).length > limits.maxDataBytes * 2 + 4096) throw new Refused("args: too large");
    const signature = body.args[body.args.length - 1];
    hexBytes("signature", signature, 2048);
    const reg = new Contract(registry, REGISTRY_ABI, provider);
    if (body.method === "recordDocument") {
      // The owner's own documents (corrections); a phone's documents go through /gcr/document.
      if (!isAddress(body.args[1]) || getAddress(body.args[1]) !== getAddress(await reg.owner())) throw new Refused("recordDocument here: the owner's only", 403);
    }
    if (body.method === "cancelNoncesSigned") {
      // By a phone for itself, or by the owner (the contract checks the signature).
      if (!isAddress(body.args[2]) || !(await reg.isAuthorized(body.args[2]))) throw new Refused("cancel: not the owner nor an authorized phone", 403);
    }
    return relay(registry, body.method, body.args, signature, null);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > limits.maxBodyBytes) {
          reject(new Refused("request too large", 413));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const send = (status, obj) => {
      const headers = { "content-type": "application/json", "cache-control": "no-store" };
      if (origin && config.allowedOrigins.includes(origin)) {
        headers["access-control-allow-origin"] = origin;
        headers["vary"] = "Origin";
      }
      res.writeHead(status, headers);
      res.end(JSON.stringify(obj));
    };
    try {
      if (origin && config.allowedOrigins.length && !config.allowedOrigins.includes(origin)) throw new Refused("origin not allowed", 403);
      const url = new URL(req.url, "http://localhost");
      // nginx sets X-Real-IP; Apache's mod_proxy appends the client to X-Forwarded-For (the last entry is
      // the one Apache saw, the earlier ones come from the client and are not trusted).
      const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((x) => x.trim()).filter(Boolean);
      const ip = req.headers["x-real-ip"] || xff[xff.length - 1] || req.socket.remoteAddress;
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "access-control-allow-origin": origin || "*",
          "access-control-allow-methods": "GET, POST",
          "access-control-allow-headers": "content-type",
          "access-control-max-age": "600",
        });
        return res.end();
      }
      if (req.method === "GET" && url.pathname === "/gcr/info") return send(200, await info());
      if (req.method === "GET" && url.pathname === "/gcr/stats") {
        rpcLimit(ip, 1);
        return send(200, await getStats(url.searchParams.get("days")));
      }
      if (req.method === "GET" && url.pathname === "/gcr/status") {
        const t = txs.get(String(url.searchParams.get("hash") || "").toLowerCase()) || txs.get(String(url.searchParams.get("hash") || ""));
        return t ? send(200, t) : send(404, { error: "unknown transaction" });
      }
      if (req.method === "GET" && url.pathname === "/gcr/alerts") return send(200, await getAlerts(String(url.searchParams.get("registry") || "")));
      if (req.method === "POST" && url.pathname === "/gcr/alerts") {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          if (e instanceof Refused) throw e;
          throw new Refused("body is not JSON");
        }
        return send(200, await postAlerts(body, ip));
      }
      if (req.method === "GET" && url.pathname === "/gcr/profile") {
        rpcLimit(ip, 1);
        return send(200, { name: await profileName(String(url.searchParams.get("address") || "")) });
      }
      if (req.method === "POST" && url.pathname === "/gcr/rpc") {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          if (e instanceof Refused) throw e;
          throw new Refused("body is not JSON");
        }
        const out = await postRpc(body, ip);
        return send(out.status, out.body);
      }
      if (req.method === "POST" && (url.pathname === "/gcr/document" || url.pathname === "/gcr/owner")) {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          if (e instanceof Refused) throw e;
          throw new Refused("body is not JSON");
        }
        let out;
        try {
          out = url.pathname === "/gcr/document" ? await postDocument(body, ip) : await postOwner(body, ip);
        } catch (e) {
          // A refusal counted for its register (not the per-IP limit: that is not a register's problem).
          if (e instanceof Refused && e.status !== 429 && body && isAddress(body.registry)) {
            const n = count(body.registry, "refused");
            if (n === REFUSALS_ALERT) alertOnce("refusals", body.registry, "many operations refused", `The register ${body.registry} had ${n} operations refused today (the last: ${e.message}). A phone may be revoked, out of date, or repeating a document.`);
          }
          throw e;
        }
        return send(200, out);
      }
      send(404, { error: "not found" });
    } catch (e) {
      if (e instanceof Refused) {
        log(`refused (${e.status}): ${e.message}`);
        return send(e.status, { error: e.message, ...(e.extra ? { detail: e.extra } : {}) });
      }
      log(`error: ${e.stack || e.message}`);
      send(500, { error: "internal error" });
    }
  });

  // Taken up after a restart: transactions left pending, e-mails left unsent.
  const toResume = loadJournal();
  if (toResume.length) log(`journal: taking up ${toResume.length} operation(s) left pending`);
  const resumed = Promise.all(toResume.map((h) => follow(h).catch((e) => log(`resume ${h}: ${e.message}`))));

  return { server, info, checkBalance, resumed, watchHandovers };
}

// ------------------------------------------------------------------------------------------------
// Command line
// ------------------------------------------------------------------------------------------------

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "new-key") {
    const file = rest[0];
    if (!file) throw new Error("usage: node relay.js new-key <file>");
    if (fs.existsSync(file)) throw new Error(`${file} already exists`);
    const w = Wallet.createRandom();
    fs.writeFileSync(file, w.privateKey + "\n", { mode: 0o600 });
    console.log(`Relayer address: ${w.address}\nFund it with LYX on LUKSO.`);
    return;
  }
  if (cmd === "serve") {
    const i = rest.indexOf("--config");
    const config = loadConfig(i >= 0 ? rest[i + 1] : "/etc/gcr-relayer/config.json");
    const provider = new JsonRpcProvider(config.rpc, Number(config.chainId), { staticNetwork: true });
    // The node is asked for its chain (a provider with a static network would only repeat the configured
    // one: review A15), and the factory must answer as GasTrace's factory, with its implementation in place.
    const chainId = Number(await provider.send("eth_chainId", []));
    if (chainId !== Number(config.chainId)) throw new Error(`the RPC is on chain ${chainId}, not ${config.chainId}`);
    const factoryCheck = new Contract(config.factory, FACTORY_ABI, provider);
    let impl;
    try {
      impl = await factoryCheck.implementation();
    } catch {
      throw new Error(`no GasTrace factory at ${config.factory}`);
    }
    if ((await provider.getCode(impl)) === "0x") throw new Error(`the factory's implementation ${impl} has no code`);
    const wallet = loadKey(config.keyFile).connect(provider);
    const mail = require("./mail");
    const relayer = createRelayer({ provider, wallet, config, sendMail: mail.smtpReady() ? mail.sendMail : null });
    await new Promise((r) => relayer.server.listen(config.listen.port, config.listen.host, r));
    const i0 = await relayer.info();
    log(`relayer ${i0.relayer} on chain ${i0.chainId}, balance ${i0.balance} LYX, factory ${i0.factory}, mail ${i0.mail ? "on" : "OFF (no SMTP settings)"}`);
    log(`listening on http://${config.listen.host}:${config.listen.port}`);
    relayer.checkBalance().catch(() => {});
    const watch = () => relayer.watchHandovers().catch((e) => log(`handover watch: ${e.shortMessage || e.message}`));
    watch();
    setInterval(watch, Number(config.watchEveryMs || 60000));
    return;
  }
  console.log("usage: node relay.js new-key <file> | serve --config <file>");
}

if (require.main === module) {
  main().catch((e) => {
    console.error("Error: " + (e.shortMessage || e.message));
    process.exit(1);
  });
}

module.exports = { createRelayer, loadConfig, Refused, DEFAULT_LIMITS };
