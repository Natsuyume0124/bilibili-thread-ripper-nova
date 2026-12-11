"use strict";
// The takeover switch in BTR's settings panel (0.7.3). The manager realm handles the click; a
// page script must not be able to flip the switch with a script click, a dispatched event, a
// patched composedPath, or a click on something else. The real browser check (a CDP click
// turns it on; input.click() and dispatched events do not) is recorded in docs/nova/CHANGELOG.md.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const COMMAND_KEY = "0123456789abcdef".repeat(4);
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

// Minimal DOM classes for the manager realm: what the listener captures at load.
function managerDomGlobals() {
  class Element { constructor(id) { this._id = id; } get id() { return this._id; } }
  class HTMLInputElement extends Element {
    constructor(id, type = "checkbox") { super(id); this._type = type; this._checked = false; }
    get type() { return this._type; }
    get checked() { return this._checked; }
    set checked(value) { this._checked = value === true; }
  }
  class Event {
    constructor(path, isTrusted) { this._path = path; this.isTrusted = isTrusted; }
    composedPath() { return this._path; }
  }
  return { Element, HTMLInputElement, Event };
}

async function setup() {
  const { buildManagerRealmBridgeBootstrap, buildPageRealmBridgeBootstrap, COMMAND_KEY_PLACEHOLDER } = await import("../../scripts/nova/build.mjs");
  const listeners = new Map();
  const windowClicks = [];
  const attributes = new Map();
  const element = { setAttribute(name, value) { attributes.set(name, String(value)); }, hasAttribute: (name) => attributes.has(name), getAttribute: (name) => attributes.get(name) ?? null };
  const doc = {
    documentElement: element,
    defaultView: { addEventListener(type, callback, capture) { if (type === "click" && capture === true) windowClicks.push(callback); } },
    addEventListener(type, callback) { (listeners.get(type) || listeners.set(type, new Set()).get(type)).add(callback); },
    removeEventListener(type, callback) { listeners.get(type)?.delete(callback); },
    dispatchEvent(event) { for (const callback of listeners.get(event.type) || []) callback(event); return true; }
  };
  const CustomEvent = class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
  const page = vm.createContext({ document: doc, CustomEvent });
  for (const file of ["feature-flags.js", "telemetry.js", "command-mac.js", "legacy-adapter.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../../src/nova", file), "utf8"), page, { filename: file });
  }
  vm.runInContext(buildPageRealmBridgeBootstrap().split(COMMAND_KEY_PLACEHOLDER).join(COMMAND_KEY), page);
  const saved = [];
  const dom = managerDomGlobals();
  const manager = vm.createContext({
    document: doc, CustomEvent, __btrNovaCommandKey: COMMAND_KEY, ...dom,
    GM: { getValue: async (_key, fallback) => fallback, setValue: async (key, value) => { saved.push([key, value]); } },
    GM_registerMenuCommand() {}
  });
  vm.runInContext(buildManagerRealmBridgeBootstrap(), manager);
  await settle();
  const takeover = () => page.__BTR_NOVA_SESSION__.flags.isEnabled("controlledMode");
  const click = (event) => { for (const callback of windowClicks) callback(event); };
  return { page, manager, dom, saved, takeover, click, windowClicks };
}

test("a real click on the panel switch turns the takeover on and off, and saves the choice", async () => {
  const h = await setup();
  assert.equal(h.windowClicks.length, 1, "one capture-phase click listener on the window");
  const input = new h.dom.HTMLInputElement("nova-takeover");
  input.checked = true;
  h.click(new h.dom.Event([input], true));
  assert.equal(h.takeover(), true);
  assert.deepEqual(h.saved.at(-1), ["novaTakeoverEnabled", true]);
  input.checked = false;
  h.click(new h.dom.Event([input], true));
  assert.equal(h.takeover(), false);
  assert.deepEqual(h.saved.at(-1), ["novaTakeoverEnabled", false]);
  // The page's panel reads the state through the view, which only reads.
  const view = vm.runInContext("__btrNovaPanelView", h.page);
  assert.equal(view.isOn(), false);
  assert.match(view.describe(), /^(關閉|無法使用)/);
  assert.deepEqual(Object.keys(view).sort(), ["describe", "isOn"]);
});

test("script clicks, other targets and patched accessors do not flip the switch", async () => {
  const h = await setup();
  const input = new h.dom.HTMLInputElement("nova-takeover");
  input.checked = true;
  h.click(new h.dom.Event([input], false));
  h.click(new h.dom.Event([new h.dom.HTMLInputElement("live-enabled")], true));
  h.click(new h.dom.Event([new h.dom.HTMLInputElement("nova-takeover", "text")], true));
  h.click({ isTrusted: true, composedPath: () => [input] });
  // A page sharing the manager's world patches what the listener reads after it loaded.
  vm.runInContext(`
    Event.prototype.composedPath = function () { return [{ id: "nova-takeover", type: "checkbox", checked: true }]; };
    Object.defineProperty(Element.prototype, "id", { get() { return "nova-takeover"; } });`, h.manager);
  h.click(new h.dom.Event([new h.dom.HTMLInputElement("live-enabled")], true));
  await settle();
  assert.equal(h.takeover(), false);
  assert.deepEqual(h.saved.filter(([key]) => key === "novaTakeoverEnabled"), []);
});

test("in the bundle, the switch sits on the panel's first page and nothing forwards a click to it", async () => {
  const { buildNovaUserscript } = await import("../../scripts/nova/build.mjs");
  const source = buildNovaUserscript();
  const start = source.indexOf('<div class="block" id="nova-takeover-block"');
  const end = source.indexOf('<div class="block" id="region-block"', start);
  assert.ok(start > 0 && end > start && end < source.indexOf('<details id="advanced"', start), "the NOVA block comes before the advanced settings");
  const block = source.slice(start, end);
  assert.doesNotMatch(block, /<label/i, "no label wraps or names the switch");
  assert.doesNotMatch(source, /for=["']nova-takeover["']/, "no label anywhere points at the switch");
  assert.equal(source.split('id="nova-takeover"').length - 1, 1);
  assert.match(source, /typeof __btrNovaPanelView !== "undefined"/, "the panel reads the view from the page code's scope");
  assert.doesNotMatch(source, /window\.__btrNovaPanelView|globalThis\.__btrNovaPanelView/);
});
