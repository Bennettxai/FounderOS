import assert from "node:assert/strict";
import test from "node:test";
import { NEVER_GLOBAL, QUICK_CHAT_ACCELERATOR, globalShortcutsToRegister, readShortcutSettings } from "./shortcuts";

// W02-23: Quick Chat on Cmd+Shift+Space when on; never Cmd+Space, Cmd+D or Option+Space.

const UPSTREAM_STORE = {
  shortcuts: { quickChat: "CommandOrControl+Space", spotlight: "CommandOrControl+Space", voiceInput: "CommandOrControl+D" },
  accessibilityPrompted: false,
};

test("by default only Quick Chat is registered, on Cmd+Shift+Space", () => {
  assert.deepEqual(globalShortcutsToRegister({}, {}), [QUICK_CHAT_ACCELERATOR]);
  assert.equal(QUICK_CHAT_ACCELERATOR, "CommandOrControl+Shift+Space");
});

test("an upstream store with Spotlight, voice and a rebound Quick Chat registers none of them", () => {
  const list = globalShortcutsToRegister(UPSTREAM_STORE, {});
  assert.deepEqual(list, [QUICK_CHAT_ACCELERATOR]);
  for (const a of NEVER_GLOBAL) assert.equal(list.includes(a), false, a);
});

test("Quick Chat off in Settings registers nothing", () => {
  assert.deepEqual(globalShortcutsToRegister({ quickChatEnabled: false }, {}), []);
  assert.equal(readShortcutSettings({ quickChatEnabled: false }).quickChatEnabled, false);
  assert.equal(readShortcutSettings({ quickChatEnabled: "no" }).quickChatEnabled, true);
  assert.equal(readShortcutSettings(null).quickChatEnabled, true);
});

test("FOUNDEROS_NO_GLOBAL_SHORTCUTS=1 registers nothing", () => {
  assert.deepEqual(globalShortcutsToRegister({}, { FOUNDEROS_NO_GLOBAL_SHORTCUTS: "1" }), []);
});
