"use strict";
// The demonstration phone (Google Play's reviewers): the same interface as the phone's key
// (native.js, deviceKey), with the key of the demonstration code kept in the app's storage instead of the
// Android Keystore, and no fingerprint or PIN. Used only for the demonstration register named in the
// app's configuration (sample data only): its key and password are not secrets.

const { SigningKey, computeAddress, getBytes, hexlify } = require("ethers");

const KEY = "gcr.demo";

function demoDeviceKey(store) {
  const get = () => store.get(KEY);
  return {
    async status() {
      const d = get();
      return { exists: !!d, address: d ? computeAddress(d.key) : null, canAuth: true, hasDataKey: !!(d && d.dataKey) };
    },
    async create() {
      const d = get();
      if (!d) throw Object.assign(new Error("no demonstration key"), { code: "NO_KEY" });
      return { address: computeAddress(d.key) };
    },
    async signDigests(digests) {
      const d = get();
      if (!d) throw Object.assign(new Error("no demonstration key"), { code: "NO_KEY" });
      const k = new SigningKey(d.key);
      return digests.map((x) => {
        const b = getBytes(x);
        if (b.length !== 32) throw Object.assign(new Error("a digest is 32 bytes"), { code: "BAD_INPUT" });
        return k.sign(b).serialized;
      });
    },
    async storeDataKey(dataKey) {
      const d = get();
      if (!d) throw Object.assign(new Error("no demonstration key"), { code: "NO_KEY" });
      store.set(KEY, { ...d, dataKey: hexlify(dataKey) });
    },
    async loadDataKey() {
      const d = get();
      if (!d || !d.dataKey) throw Object.assign(new Error("no data key"), { code: "NO_KEY" });
      return d.dataKey;
    },
    async remove() {
      store.del(KEY);
    },
  };
}

/** Keeps the demonstration phone's key (the app then uses demoDeviceKey in place of the native key). */
function importDemoKey(store, phoneKey) {
  new SigningKey(phoneKey); // a valid key, or this throws
  store.set(KEY, { key: phoneKey });
  return computeAddress(phoneKey);
}

const isDemoPhone = (store) => !!store.get(KEY);

module.exports = { demoDeviceKey, importDemoKey, isDemoPhone };
