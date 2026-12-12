// scan-offline.cjs: preloaded (node --require) into a scanner that would
// otherwise reach the network on every run, so security-scan stays offline
// (SPEC D30: the only fetches are the tools and their rule packs).
// electronegativity 1.10.3 asks GitHub for translations at start-up
// (src/locales/i18n.js); with this loaded that request fails at once and it
// falls back to its bundled English strings. Loopback stays open.
"use strict";
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const tls = require("node:tls");

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function hostOf(args) {
  for (const a of args) {
    if (typeof a === "string") {
      try {
        return new URL(a).hostname;
      } catch {
        return a;
      }
    }
    if (a instanceof URL) return a.hostname;
    if (a && typeof a === "object") return a.hostname || a.host || "";
  }
  return "";
}

function refuse(name, orig) {
  return function (...args) {
    const host = String(hostOf(args)).replace(/:\d+$/, "");
    if (host && LOOPBACK.has(host)) return orig.apply(this, args);
    throw Object.assign(new Error(`security-scan runs offline: ${name} to ${host || "?"} refused`), { code: "EFOSOFFLINE" });
  };
}

http.request = refuse("http.request", http.request);
http.get = refuse("http.get", http.get);
https.request = refuse("https.request", https.request);
https.get = refuse("https.get", https.get);
net.connect = refuse("net.connect", net.connect);
net.createConnection = refuse("net.createConnection", net.createConnection);
tls.connect = refuse("tls.connect", tls.connect);
if (typeof globalThis.fetch === "function") {
  const orig = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const host = hostOf([typeof input === "string" || input instanceof URL ? input : input && input.url]);
    if (LOOPBACK.has(host)) return orig(input, init);
    return Promise.reject(new Error(`security-scan runs offline: fetch to ${host || "?"} refused`));
  };
}
