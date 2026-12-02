import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../analytics.js", import.meta.url), "utf8");
const consentKey = "old2new.analytics-consent.v1";
const measurementId = "G-F8S0K0TGTW";

// Run the actual client script against a small DOM boundary. No Google requests
// or real analytics events are made by this test suite.
function browser({ url = "https://old2new.pl/", consent = null, referrer = "", blockedStorage = false } = {}) {
  const listeners = new Map();
  const windowListeners = new Map();
  const appended = [];
  const storageWrites = [];
  const stored = new Map();
  const cookieWrites = [];
  let reloads = 0;
  if (consent) stored.set(consentKey, JSON.stringify({
    version: 1, value: consent, expires: Date.now() + 86400000,
  }));
  const element = (tag) => ({
    tagName: tag, listeners: new Map(), children: new Map(), dataset: {},
    setAttribute() {}, focus() {}, remove() { this.removed = true; },
    addEventListener(type, handler) { this.listeners.set(type, handler); },
    querySelector(selector) {
      if (!this.children.has(selector)) this.children.set(selector, element("child"));
      return this.children.get(selector);
    },
  });
  const location = new URL(url);
  location.reload = () => { reloads += 1; };
  const settings = element("button");
  const document = {
    title: "Mycie auta w Okuniewie | OLD2NEW",
    currentScript: { dataset: { measurementId } }, referrer,
    head: { append: (value) => appended.push(value) },
    body: { append: (value) => appended.push(value) },
    createElement: element,
    addEventListener: (type, handler) => listeners.set(type, handler),
    querySelector: () => settings,
    getElementById: (id) => appended.find((node) => node.id === id),
    get cookie() { return ""; },
    set cookie(value) { cookieWrites.push(value); },
  };
  const window = {
    addEventListener: (type, handler) => windowListeners.set(type, handler),
  };
  const localStorage = {
    getItem: (key) => {
      if (blockedStorage) throw new Error("Storage blocked");
      return stored.get(key) ?? null;
    },
    setItem: (key, value) => {
      if (blockedStorage) throw new Error("Storage blocked");
      storageWrites.push({ key, value }); stored.set(key, value);
    },
    removeItem: (key) => stored.delete(key),
  };
  vm.runInNewContext(source, {
    window, document, location, localStorage, URL, URLSearchParams,
    setTimeout: () => 1, clearTimeout() {},
  }, { filename: "analytics.js" });
  const panel = appended.find((node) => node.tagName === "section");
  return {
    window, panel, storageWrites, cookieWrites,
    calls: () => Array.from(window.dataLayer || [], (args) => Array.from(args)),
    scripts: () => appended.filter((node) => node.tagName === "script" && !node.removed),
    reloads: () => reloads,
    choose(value) {
      panel.listeners.get("click")({ target: {
        closest: () => ({ dataset: { consentChoice: value } }),
      } });
    },
    click(href, section = "kontakt") {
      const link = { href, closest: (selector) => selector === "section[id]" ? { id: section } : null };
      listeners.get("click")({ target: {
        closest: (selector) => selector === "a[href]" ? link : null,
      } });
    },
    storageEvent() { windowListeners.get("storage")({ key: consentKey }); },
  };
}

const campaigns = [
  ["google", "organic", "business_profile"],
  ["instagram", "social", "profile"],
  ["tiktok", "social", "profile"],
  ["facebook", "social", "local"],
  ["google", "cpc", "local_search"],
];
const campaignUrl = ([source, medium, name], extra = "") =>
  `https://old2new.pl/mycie-reczne-okuniew/?utm_source=${source}&utm_medium=${medium}&utm_campaign=${name}${extra}`;

test("no tag, campaign storage or contact measurement before consent or after refusal", () => {
  for (const consent of [null, "denied"]) {
    const app = browser({ url: campaignUrl(campaigns[1]), consent });
    app.click("https://wa.me/48797843789?text=private");
    assert.equal(app.scripts().length, 0);
    assert.equal(app.calls().length, 0);
    assert.equal(app.storageWrites.length, 0);
    assert.equal(app.cookieWrites.length, 0);
    assert.equal(app.window[`ga-disable-${measurementId}`], true);
  }
});

test("all approved campaigns are passed using GA4 fields after same-page consent", () => {
  for (const campaign of campaigns) {
    const app = browser({ url: campaignUrl(campaign) });
    app.choose("accepted");
    assert.equal(app.scripts().length, 1);
    const config = app.calls().find(([command]) => command === "config")[2];
    const pageView = app.calls().find(([command, event]) => command === "event" && event === "page_view")[2];
    for (const params of [config, pageView]) {
      assert.equal(params.campaign_source, campaign[0]);
      assert.equal(params.campaign_medium, campaign[1]);
      assert.equal(params.campaign_name, campaign[2]);
      assert.equal(params.page_location, "https://old2new.pl/mycie-reczne-okuniew/");
    }
    assert.equal(config.send_page_view, false);
    assert.equal(config.allow_google_signals, false);
    assert.equal(config.allow_ad_personalization_signals, false);
    assert.deepEqual(app.storageWrites.map(({ key }) => key), [consentKey]);
    assert.ok(app.panel.innerHTML.includes('href="/privacy.html"'));
    app.choose("accepted"); app.storageEvent();
    assert.equal(app.scripts().length, 1);
    assert.equal(app.calls().filter(([, event]) => event === "page_view").length, 1);
  }
});

test("private query, fragment, referrer path and unapproved UTM values never enter queued payloads", () => {
  const urls = [
    "https://old2new.pl/?utm_source=alice%40example.com&utm_medium=social&utm_campaign=profile",
    "https://old2new.pl/?utm_source=instagram&utm_medium=social&utm_campaign=+48797843789",
    campaignUrl(campaigns[1], "&utm_source=alice%40example.com"),
    campaignUrl(campaigns[1], "&utm_content=alice%40example.com&utm_term=private-message&utm_id=private-id&email=alice%40example.com#private-hash"),
    "https://old2new.pl/?email=alice%40example.com#private-hash",
    "https://old2new.pl/?utm_source=instagram&utm_medium=social",
  ];
  for (const url of urls) {
    const app = browser({ url, consent: "accepted", referrer: "https://instagram.com/private-message?email=alice%40example.com" });
    const payload = JSON.stringify(app.calls());
    for (const secret of ["alice", "797843789", "private-message", "private-id", "private-hash"]) {
      assert.ok(!payload.includes(secret), `Unexpected secret ${secret} in ${payload}`);
    }
    const config = app.calls().find(([command]) => command === "config")[2];
    assert.equal(config.page_referrer, "https://instagram.com");
    assert.ok(!config.page_location.includes("?"));
    assert.ok(!config.page_location.includes("#"));
  }
});

test("unknown, incomplete and duplicate campaign tuples are rejected as a whole", () => {
  for (const query of [
    "utm_source=instagram&utm_medium=social&utm_campaign=unapproved",
    "utm_source=instagram&utm_medium=social",
    "utm_source=instagram&utm_source=instagram&utm_medium=social&utm_campaign=profile",
  ]) {
    const app = browser({ url: `https://old2new.pl/?${query}`, consent: "accepted" });
    const config = app.calls().find(([command]) => command === "config")[2];
    assert.equal(config.campaign_source, "");
    assert.equal(config.campaign_medium, "");
    assert.equal(config.campaign_name, "");
  }
});

test("internal pages without UTM send no campaign override", () => {
  const app = browser({ url: "https://old2new.pl/czyszczenie-wnetrza-okuniew/", consent: "accepted", referrer: campaignUrl(campaigns[2]) });
  for (const call of app.calls().filter(([command]) => ["config", "event"].includes(command))) {
    assert.ok(!Object.keys(call[2]).some((key) => key.startsWith("campaign_")));
  }
});

test("phone and WhatsApp produce intent events, social profiles and Maps do not", () => {
  const app = browser({ consent: "accepted" });
  for (const url of [
    "tel:+48797843789", "https://wa.me/48797843789?text=private-message",
    "https://www.instagram.com/old2new_myjniaokuniew/", "https://www.tiktok.com/@old2newokuniew",
    "https://www.facebook.com/example", "https://www.google.com/maps/search/?q=Okuniew",
    "https://wa.me.evil.example/", "https://old2new.pl/mycie-reczne-okuniew/",
  ]) app.click(url);
  const events = app.calls().filter(([command]) => command === "event");
  assert.equal(events.filter(([, name]) => name === "contact_click").length, 6);
  assert.deepEqual(events.filter(([, name]) => name === "contact_intent_click").map(([, , params]) => params.contact_method), ["phone", "whatsapp"]);
  assert.ok(!JSON.stringify(events).includes("private-message"));
  assert.ok(!JSON.stringify(events).includes("48797843789"));
  app.choose("denied");
  assert.equal(app.scripts().length, 0);
  assert.equal(app.reloads(), 1);
  assert.equal(app.window[`ga-disable-${measurementId}`], true);
  app.click("tel:+48797843789");
  assert.equal(app.calls().length, 0);
});

test("unavailable preference storage requires explicit consent on the current document", () => {
  const app = browser({ url: campaignUrl(campaigns[2]), blockedStorage: true });
  assert.equal(app.scripts().length, 0);
  app.choose("accepted");
  assert.equal(app.scripts().length, 1);
  assert.equal(app.storageWrites.length, 0);
});

test("preview hosts never load or send analytics", () => {
  const app = browser({ url: "http://localhost:8766/?utm_source=tiktok&utm_medium=social&utm_campaign=profile", consent: "accepted" });
  app.click("tel:+48797843789");
  assert.equal(app.scripts().length, 0);
  assert.equal(app.calls().length, 0);
});
