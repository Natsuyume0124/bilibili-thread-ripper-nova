"use strict";

const assert = require("node:assert/strict");

const SEED = Number(process.env.BTR_FUZZ_SEED || 0x7b74a31d) >>> 0;
const SEQUENCES = Number(process.env.BTR_FUZZ_SEQUENCES || 10000);
const ACTIONS_PER_SEQUENCE = Number(process.env.BTR_FUZZ_ACTIONS || 80);

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function runSequence(sequenceSeed) {
  const random = rng(sequenceSeed);
  const resources = new Map();
  let nextId = 0;
  let generation = 0;
  let committed = null;
  let pending = null;
  let source = "native";
  let logicalOwner = "native";
  let latestPosition = 0;
  let selectedPosition = 0;
  let paused = true;
  let rate = 1;
  let muted = false;
  let volume = 1;
  let destroyed = false;

  const makeCandidate = () => {
    destroyed = false;
    const candidate = { id: ++nextId, generation, url: `blob:fuzz-${sequenceSeed}-${nextId}`, status: "pending", target: latestPosition };
    resources.set(candidate.url, { revoked: false, attached: false, candidate });
    if (pending) cleanup(pending);
    pending = candidate;
    return candidate;
  };
  const cleanup = (candidate) => {
    if (!candidate) return;
    const resource = resources.get(candidate.url);
    if (resource?.attached || source === candidate.url) throw new Error(`attempted to revoke attached URL ${candidate.url}`);
    if (resource && !resource.revoked) resource.revoked = true;
    candidate.status = "disposed";
    if (pending === candidate) pending = null;
  };
  const detachCommitted = () => {
    if (!committed) return;
    const resource = resources.get(committed.url);
    if (source === committed.url) source = "native";
    if (resource) resource.attached = false;
    committed.status = "disposed";
    cleanup(committed);
    committed = null;
    logicalOwner = "native";
  };
  const assertInvariants = (step) => {
    const active = [...resources.values()].filter((item) => item.attached && !item.revoked);
    assert.ok(active.length <= 1, `multiple attached BTR owners at ${step}`);
    if (String(source).startsWith("blob:")) {
      assert.ok(committed, `attached BTR URL without committed owner at ${step}`);
      assert.equal(committed.url, source, `physical owner mismatch at ${step}`);
      assert.equal(logicalOwner, committed.id, `logical owner mismatch at ${step}`);
      assert.equal(resources.get(source)?.revoked, false, `attached URL revoked at ${step}`);
      assert.equal(resources.get(source)?.candidate.status, "committed", `disposed attached owner at ${step}`);
    } else {
      assert.equal(logicalOwner, "native", `native source with BTR logical owner at ${step}`);
      assert.equal(active.length, 0, `native source with orphan attached BTR URL at ${step}`);
    }
    if (pending) {
      assert.notEqual(pending, committed, `same object is pending and committed at ${step}`);
      assert.equal(pending.status, "pending", `invalid pending status at ${step}`);
    }
    for (const [url, item] of resources) {
      if (item.revoked) assert.notEqual(source, url, `revoked resource remains attached at ${step}`);
    }
    assert.ok(Number.isFinite(latestPosition) && latestPosition >= 0, `invalid latest position at ${step}`);
    if (committed && committed.lastCommittedPositionGeneration === committed.positionGeneration) {
      assert.equal(selectedPosition, latestPosition, `newer valid seek was lost at ${step}`);
    }
  };

  const actions = [
    "create", "commit", "abort_target", "abort_source", "supersede", "route", "destroy",
    "seek", "seek_zero", "pause", "play", "rate", "mute", "volume", "external_source", "stale_callback"
  ];
  for (let index = 0; index < ACTIONS_PER_SEQUENCE; index += 1) {
    const action = actions[Math.floor(random() * actions.length)];
    const step = `${sequenceSeed}:${index}:${action}`;
    switch (action) {
      case "create":
      case "supersede":
        makeCandidate();
        break;
      case "commit":
        if (pending && !destroyed) {
          const next = pending;
          const old = committed;
          const nextResource = resources.get(next.url);
          source = next.url;
          nextResource.attached = true;
          next.status = "committed";
          next.positionGeneration = next.targetGeneration ?? 0;
          next.lastCommittedPositionGeneration = next.positionGeneration;
          committed = next;
          pending = null;
          logicalOwner = next.id;
          selectedPosition = latestPosition;
          next.committedPosition = selectedPosition;
          next.lastCommittedPositionGeneration = next.positionGeneration;
          if (old) {
            resources.get(old.url).attached = false;
            cleanup(old);
          }
        }
        break;
      case "abort_target":
      case "abort_source":
        if (pending) cleanup(pending);
        break;
      case "route":
        generation += 1;
        if (pending) cleanup(pending);
        detachCommitted();
        break;
      case "destroy":
        destroyed = true;
        generation += 1;
        if (pending) cleanup(pending);
        detachCommitted();
        break;
      case "external_source":
        source = `https://native.example/${index}.mp4`;
        if (pending) cleanup(pending);
        if (committed) {
          resources.get(committed.url).attached = false;
          cleanup(committed);
          committed = null;
        }
        logicalOwner = "native";
        break;
      case "seek":
        latestPosition = Math.floor(random() * 1200 * 1000) / 1000;
        if (pending) { pending.target = latestPosition; pending.targetGeneration = (pending.targetGeneration || 0) + 1; }
        if (committed) { selectedPosition = latestPosition; committed.positionGeneration = (committed.positionGeneration || 0) + 1; committed.lastCommittedPositionGeneration = committed.positionGeneration; }
        break;
      case "seek_zero":
        latestPosition = 0;
        if (pending) { pending.target = 0; pending.targetGeneration = (pending.targetGeneration || 0) + 1; }
        if (committed) { selectedPosition = 0; committed.positionGeneration = (committed.positionGeneration || 0) + 1; committed.lastCommittedPositionGeneration = committed.positionGeneration; }
        break;
      case "pause": paused = true; break;
      case "play": paused = false; break;
      case "rate": rate = [0.5, 1, 1.5, 2, 8, 16][Math.floor(random() * 6)]; break;
      case "mute": muted = !muted; break;
      case "volume": volume = Math.floor(random() * 101) / 100; break;
      case "stale_callback": {
        const stale = [...resources.values()].map((item) => item.candidate)
          .find((candidate) => candidate.status === "disposed" || candidate.generation !== generation);
        if (stale) {
          const before = { source, committed, pending, logicalOwner, selectedPosition };
          const mayMutate = stale === pending && stale.generation === generation && !destroyed;
          if (mayMutate) source = stale.url;
          assert.deepEqual({ source, committed, pending, logicalOwner, selectedPosition }, before,
            `stale callback mutated a newer lifecycle at ${step}`);
        }
        break;
      }
    }
    assert.ok([0.5, 1, 1.5, 2, 8, 16].includes(rate));
    assert.equal(typeof paused, "boolean");
    assert.equal(typeof muted, "boolean");
    assert.ok(volume >= 0 && volume <= 1);
    assertInvariants(step);
  }
  if (pending) cleanup(pending);
  detachCommitted();
  assertInvariants(`${sequenceSeed}:final`);
  const created = resources.size;
  const revoked = [...resources.values()].filter((item) => item.revoked).length;
  assert.equal(created, revoked, `resource leak at sequence ${sequenceSeed}`);
}

for (let sequence = 0; sequence < SEQUENCES; sequence += 1) {
  const seed = (SEED + Math.imul(sequence, 0x9e3779b1)) >>> 0;
  try { runSequence(seed); }
  catch (error) {
    error.message = `seed=${seed} sequence=${sequence}: ${error.message}`;
    throw error;
  }
}

console.log(`PASS seeded handoff state model: seed=${SEED} sequences=${SEQUENCES} actionsPerSequence=${ACTIONS_PER_SEQUENCE} transitions=${SEQUENCES * ACTIONS_PER_SEQUENCE}`);
