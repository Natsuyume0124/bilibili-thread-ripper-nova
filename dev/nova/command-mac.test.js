"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createCommandMac, hmacSha256Hex } = require("../../src/nova/command-mac.js");

test("HMAC-SHA256 matches RFC 4231 test cases 1 and 2", () => {
  assert.equal(hmacSha256Hex("0b".repeat(20), "Hi There"),
    "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
  assert.equal(hmacSha256Hex("4a656665", "what do ya want for nothing?"),
    "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
});

test("command tags match node:crypto for random keys, commands and sequences, across block sizes", () => {
  for (let round = 0; round < 300; round += 1) {
    const key = crypto.randomBytes(32).toString("hex");
    const command = ["enable", "takeover-on", "x".repeat(round % 140)][round % 3];
    const sequence = round * 7919 + 1;
    const expected = crypto.createHmac("sha256", Buffer.from(key, "hex"))
      .update(`btr-nova-command|2|${command}|${sequence}`).digest("hex");
    const mac = createCommandMac(key);
    assert.equal(mac.tag(command, sequence), expected);
    assert.equal(mac.verify(command, sequence, expected), true);
  }
});

test("verify refuses another key, command, sequence or a changed digit, and bad input", () => {
  const key = "0123456789abcdef".repeat(4);
  const mac = createCommandMac(key);
  const good = mac.tag("takeover-on", 5);
  assert.equal(mac.verify("takeover-on", 5, good), true);
  assert.equal(createCommandMac("f".repeat(64)).verify("takeover-on", 5, good), false);
  assert.equal(mac.verify("takeover-off", 5, good), false);
  assert.equal(mac.verify("takeover-on", 6, good), false);
  assert.equal(mac.verify("takeover-on", 5, (good[0] === "0" ? "1" : "0") + good.slice(1)), false);
  assert.equal(mac.verify("takeover-on", 5, good.toUpperCase()), false);
  assert.equal(mac.verify("takeover-on", 5, good.slice(1)), false);
  assert.equal(mac.verify("takeover-on", 5, { length: 64 }), false);
  assert.equal(mac.verify("takeover-on", "5", good), false);
  assert.equal(mac.tag("é", 1), "", "non-ASCII text is refused");
  assert.equal(mac.tag("x".repeat(300), 1), "", "over-long text is refused");
  for (const bad of [null, "", "0".repeat(63), "0".repeat(65), "G".repeat(64), "A".repeat(64)]) {
    assert.equal(createCommandMac(bad), null);
  }
});

test("page patches after load change nothing", () => {
  const key = crypto.randomBytes(32).toString("hex");
  const mac = createCommandMac(key);
  const expected = mac.tag("enable", 9);
  const saved = { charCodeAt: String.prototype.charCodeAt, freeze: Object.freeze };
  String.prototype.charCodeAt = () => 0;
  try {
    assert.equal(mac.tag("enable", 9), expected);
    assert.equal(mac.verify("enable", 9, expected), true);
    assert.equal(mac.verify("enable", 9, "0".repeat(64)), false);
  } finally { String.prototype.charCodeAt = saved.charCodeAt; }
});
