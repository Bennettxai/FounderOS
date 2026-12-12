import assert from "node:assert/strict";
import test from "node:test";
import { developmentRelayPort, startDevelopmentOAuthRelay } from "./development-oauth-relay";

// W01-SEC-05g: the relay hands the query to the app's state check and
// installs nothing itself; a callback the app didn't start is a 403.

test("development OAuth relay passes the callback query to the app", async () => {
  let received: URLSearchParams | null = null;
  const relay = await startDevelopmentOAuthRelay(async (params) => {
    received = params;
    return true;
  }, 0);
  try {
    const response = await fetch(`${relay.url}?code=abc&state=xyz`);
    assert.equal(response.status, 200);
    assert.equal(received!.get("code"), "abc");
    assert.equal(received!.get("state"), "xyz");
    assert.match(await response.text(), /signed in/i);
  } finally {
    await relay.close();
  }
});

test("development OAuth relay refuses a callback the app didn't accept, such as ?token=", async () => {
  const relay = await startDevelopmentOAuthRelay(async () => false, 0);
  try {
    const response = await fetch(`${relay.url}?token=attacker-session`);
    assert.equal(response.status, 403);
    assert.doesNotMatch(await response.text(), /signed in/i);
  } finally {
    await relay.close();
  }
});

test("development OAuth relay answers 404 off its path", async () => {
  const relay = await startDevelopmentOAuthRelay(async () => true, 0);
  try {
    const response = await fetch(relay.url.replace("/auth/callback", "/other"));
    assert.equal(response.status, 404);
  } finally {
    await relay.close();
  }
});

test("FOS_DEV_OAUTH_RELAY_PORT moves the relay, and a bad value keeps the default", () => {
  assert.equal(developmentRelayPort({}), 43821);
  assert.equal(developmentRelayPort({ FOS_DEV_OAUTH_RELAY_PORT: "0" }), 0);
  assert.equal(developmentRelayPort({ FOS_DEV_OAUTH_RELAY_PORT: "51234" }), 51234);
  assert.equal(developmentRelayPort({ FOS_DEV_OAUTH_RELAY_PORT: "nope" }), 43821);
  assert.equal(developmentRelayPort({ FOS_DEV_OAUTH_RELAY_PORT: "70000" }), 43821);
});
