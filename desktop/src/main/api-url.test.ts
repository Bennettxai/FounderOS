import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_API_URL,
  apiUrlArgument,
  apiUrlFromArgv,
  resolveApiUrl,
  sessionCookieTarget,
} from "./api-url";

test("the API defaults to the dev-local backend, never a cloud URL", () => {
  assert.equal(DEFAULT_API_URL, "http://127.0.0.1:8801");
  assert.equal(resolveApiUrl({}), DEFAULT_API_URL);
  assert.equal(resolveApiUrl({ FOUNDEROS_API_URL: "  " }), DEFAULT_API_URL);
  assert.doesNotMatch(resolveApiUrl({}), /businessos|miosa/i);
});

test("FOUNDEROS_API_URL is used as given, without a trailing slash", () => {
  assert.equal(resolveApiUrl({ FOUNDEROS_API_URL: "https://api.example.com/" }), "https://api.example.com");
  assert.equal(resolveApiUrl({ FOUNDEROS_API_URL: "http://10.0.0.5:9000/fos/" }), "http://10.0.0.5:9000/fos");
});

test("an unusable FOUNDEROS_API_URL falls back to the default", () => {
  assert.equal(resolveApiUrl({ FOUNDEROS_API_URL: "not a url" }), DEFAULT_API_URL);
  assert.equal(resolveApiUrl({ FOUNDEROS_API_URL: "ftp://x" }), DEFAULT_API_URL);
});

test("the session cookie follows the API URL", () => {
  // Default: loopback http can hold a Secure, SameSite=None cookie, which is
  // what a cross-site call from app://localhost needs.
  assert.deepEqual(sessionCookieTarget("http://127.0.0.1:8801"), {
    url: "http://127.0.0.1:8801",
    secure: true,
    sameSite: "no_restriction",
  });
  assert.deepEqual(sessionCookieTarget("https://api.example.com/fos"), {
    url: "https://api.example.com",
    secure: true,
    sameSite: "no_restriction",
  });
  assert.equal(sessionCookieTarget("http://localhost:8801").secure, true);
  // Plain http on a remote host cannot be Secure.
  assert.deepEqual(sessionCookieTarget("http://10.0.0.5:8801"), {
    url: "http://10.0.0.5:8801",
    secure: false,
    sameSite: "lax",
  });
});

test("the renderer gets the runtime API URL through its argv (X32)", () => {
  const arg = apiUrlArgument("http://127.0.0.1:8899");
  assert.equal(apiUrlFromArgv(["electron", "--type=renderer", arg]), "http://127.0.0.1:8899");
  assert.equal(apiUrlFromArgv(["electron", "--type=renderer"]), undefined);
  assert.equal(apiUrlFromArgv(["--fos-api-url=javascript:alert(1)"]), undefined);
});
