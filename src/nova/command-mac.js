(function installNovaCommandMac(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module && "exports" in module) module.exports = api;
  else if (root) root.__BTR_NOVA_COMMAND_MAC__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaCommandMacApi() {
  "use strict";

  // HMAC-SHA256 for the userscript menu's commands (NOVA 0.7.3), in plain JavaScript and
  // synchronous. The manager tags each command and the page bridge checks it in the same turn.
  // Every built-in it needs is captured when this file runs, at document-start, before any
  // page script; at call time it uses only operators, typed-array elements and those captured
  // functions. A page script that later patches String, Array, Promise, Object or WebCrypto
  // cannot change a result, see the key, or hand back a key of its own through a promise.
  // Commands are rare and short, so speed does not matter.
  const Bytes = Uint8Array;
  const Words = Uint32Array;
  const freeze = Object.freeze;
  const charCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
  const HEX = "0123456789abcdef";
  const MAX_TEXT = 200;
  const ROUND = new Words([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  const START = new Words([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);

  const rotate = (value, count) => (value >>> count) | (value << (32 - count));

  // SHA-256 of the first "length" bytes (under 2^29) of "input".
  function sha256(input, length) {
    const blocks = (length + 9 + 63) >>> 6;
    const padded = new Bytes(blocks * 64);
    for (let index = 0; index < length; index += 1) padded[index] = input[index];
    padded[length] = 0x80;
    const bits = length * 8;
    const end = blocks * 64;
    padded[end - 4] = (bits >>> 24) & 255;
    padded[end - 3] = (bits >>> 16) & 255;
    padded[end - 2] = (bits >>> 8) & 255;
    padded[end - 1] = bits & 255;
    const state = new Words(8);
    for (let index = 0; index < 8; index += 1) state[index] = START[index];
    const schedule = new Words(64);
    for (let offset = 0; offset < end; offset += 64) {
      for (let index = 0; index < 16; index += 1) {
        const at = offset + index * 4;
        schedule[index] = (padded[at] << 24) | (padded[at + 1] << 16) | (padded[at + 2] << 8) | padded[at + 3];
      }
      for (let index = 16; index < 64; index += 1) {
        const before15 = schedule[index - 15];
        const before2 = schedule[index - 2];
        const s0 = rotate(before15, 7) ^ rotate(before15, 18) ^ (before15 >>> 3);
        const s1 = rotate(before2, 17) ^ rotate(before2, 19) ^ (before2 >>> 10);
        schedule[index] = (schedule[index - 16] + s0 + schedule[index - 7] + s1) | 0;
      }
      let a = state[0]; let b = state[1]; let c = state[2]; let d = state[3];
      let e = state[4]; let f = state[5]; let g = state[6]; let h = state[7];
      for (let index = 0; index < 64; index += 1) {
        const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
        const choose = (e & f) ^ (~e & g);
        const first = (h + sum1 + choose + ROUND[index] + schedule[index]) | 0;
        const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
        const majority = (a & b) ^ (a & c) ^ (b & c);
        const second = (sum0 + majority) | 0;
        h = g; g = f; f = e; e = (d + first) | 0;
        d = c; c = b; b = a; a = (first + second) | 0;
      }
      state[0] = (state[0] + a) | 0; state[1] = (state[1] + b) | 0;
      state[2] = (state[2] + c) | 0; state[3] = (state[3] + d) | 0;
      state[4] = (state[4] + e) | 0; state[5] = (state[5] + f) | 0;
      state[6] = (state[6] + g) | 0; state[7] = (state[7] + h) | 0;
    }
    const digest = new Bytes(32);
    for (let index = 0; index < 8; index += 1) {
      const word = state[index];
      digest[index * 4] = (word >>> 24) & 255;
      digest[index * 4 + 1] = (word >>> 16) & 255;
      digest[index * 4 + 2] = (word >>> 8) & 255;
      digest[index * 4 + 3] = word & 255;
    }
    return digest;
  }

  function hexDigit(code) {
    if (code >= 48 && code <= 57) return code - 48;
    if (code >= 97 && code <= 102) return code - 87;
    return -1;
  }

  // HMAC-SHA256 of ASCII "text" under a key already folded into the inner and outer pads.
  function hmacHex(innerPad, outerPad, text) {
    const length = text.length;
    if (length > MAX_TEXT) return "";
    const inner = new Bytes(64 + length);
    for (let index = 0; index < 64; index += 1) inner[index] = innerPad[index];
    for (let index = 0; index < length; index += 1) {
      const code = charCodeAt(text, index);
      if (code > 127) return "";
      inner[64 + index] = code;
    }
    const innerDigest = sha256(inner, 64 + length);
    const outer = new Bytes(96);
    for (let index = 0; index < 64; index += 1) outer[index] = outerPad[index];
    for (let index = 0; index < 32; index += 1) outer[64 + index] = innerDigest[index];
    const digest = sha256(outer, 96);
    let hex = "";
    for (let index = 0; index < 32; index += 1) hex += HEX[digest[index] >>> 4] + HEX[digest[index] & 15];
    return hex;
  }

  // The keyed signer and checker for one page load. "keyHex" is 64 lowercase hex digits; the
  // key is folded into its pads at once and not kept. Anything else gives null.
  function createCommandMac(keyHex) {
    if (typeof keyHex !== "string" || keyHex.length !== 64) return null;
    const innerPad = new Bytes(64);
    const outerPad = new Bytes(64);
    for (let index = 0; index < 64; index += 1) {
      let value = 0;
      if (index < 32) {
        const high = hexDigit(charCodeAt(keyHex, index * 2));
        const low = hexDigit(charCodeAt(keyHex, index * 2 + 1));
        if (high < 0 || low < 0) return null;
        value = high * 16 + low;
      }
      innerPad[index] = value ^ 0x36;
      outerPad[index] = value ^ 0x5c;
    }
    const message = (command, sequence) => "btr-nova-command|2|" + command + "|" + sequence;
    function tag(command, sequence) {
      if (typeof command !== "string" || typeof sequence !== "number") return "";
      return hmacHex(innerPad, outerPad, message(command, sequence));
    }
    function verify(command, sequence, macHex) {
      if (typeof macHex !== "string" || macHex.length !== 64) return false;
      const expected = tag(command, sequence);
      if (expected.length !== 64) return false;
      let difference = 0;
      for (let index = 0; index < 64; index += 1) difference |= charCodeAt(expected, index) ^ charCodeAt(macHex, index);
      return difference === 0;
    }
    return freeze({ tag, verify });
  }

  // Exposed for tests: HMAC-SHA256 of ASCII text under a hex key of 64 digits or fewer bytes.
  function hmacSha256Hex(keyHex, text) {
    if (typeof keyHex !== "string" || keyHex.length > 128 || keyHex.length % 2 || typeof text !== "string") return "";
    const innerPad = new Bytes(64);
    const outerPad = new Bytes(64);
    for (let index = 0; index < 64; index += 1) {
      let value = 0;
      if (index * 2 < keyHex.length) {
        const high = hexDigit(charCodeAt(keyHex, index * 2));
        const low = hexDigit(charCodeAt(keyHex, index * 2 + 1));
        if (high < 0 || low < 0) return "";
        value = high * 16 + low;
      }
      innerPad[index] = value ^ 0x36;
      outerPad[index] = value ^ 0x5c;
    }
    return hmacHex(innerPad, outerPad, text);
  }

  return freeze({ createCommandMac, hmacSha256Hex });
});
