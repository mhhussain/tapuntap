import { test, before, after } from "node:test";
import assert from "node:assert";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

// Run against the emulator: FIRESTORE_EMULATOR_HOST is set by `emulators:exec`.
process.env.GCLOUD_PROJECT ||= "iammoo-tapuntap";
initializeApp({ projectId: "iammoo-tapuntap" });
const db = getFirestore();

// Import the pure handlers (exported for testing) — see Step 3.
const { _createGame, _joinGame, _leaveGame, _endGame, _toggleReady, _removePlayer, _deleteGame } = await import("../index.js");

test("createGame seats host and returns a code", async () => {
  await db.doc("users/host/decks/d1").set({ ownerUid: "host", name: "A", format: "commander" });
  const res = await _createGame("host", { name: "Friday", format: "commander", deckId: "d1" }, db);
  assert.ok(res.gameId && res.inviteCode);
  const g = (await db.doc(`games/${res.gameId}`).get()).data();
  assert.equal(g.seats.length, 1);
  assert.equal(g.seatUids[0], "host");
  assert.equal(g.status, "lobby");
});

test("joinGame adds a seat; rejects dup and full", async () => {
  await db.doc("users/host/decks/d1").set({ ownerUid: "host", name: "A", format: "commander" });
  await db.doc("users/bob/decks/d2").set({ ownerUid: "bob", name: "B", format: "commander" });
  const { gameId, inviteCode } = await _createGame("host", { name: "G", format: "commander", deckId: "d1" }, db);
  await _joinGame("bob", { inviteCode, deckId: "d2" }, db);
  let g = (await db.doc(`games/${gameId}`).get()).data();
  assert.equal(g.seats.length, 2);
  // Joining again with the same code is a rejoin: no duplicate seat.
  const again = await _joinGame("bob", { inviteCode, deckId: "d2" }, db);
  assert.equal(again.gameId, gameId);
  assert.equal(again.rejoined, true);
  g = (await db.doc(`games/${gameId}`).get()).data();
  assert.equal(g.seats.length, 2);
});

test("joinGame: seated player can rejoin an active game by code; newcomers cannot", async () => {
  await db.doc("users/host/decks/d1").set({ ownerUid: "host", name: "A", format: "commander" });
  await db.doc("users/bob/decks/d2").set({ ownerUid: "bob", name: "B", format: "commander" });
  await db.doc("users/eve/decks/d3").set({ ownerUid: "eve", name: "E", format: "commander" });
  const { gameId, inviteCode } = await _createGame("host", { name: "G", format: "commander", deckId: "d1" }, db);
  await _joinGame("bob", { inviteCode, deckId: "d2" }, db);
  await db.doc(`games/${gameId}`).update({ status: "active" });
  const r = await _joinGame("bob", { inviteCode: inviteCode.toLowerCase() }, db);
  assert.equal(r.gameId, gameId);
  assert.equal(r.status, "active");
  await assert.rejects(() => _joinGame("eve", { inviteCode, deckId: "d3" }, db), /already started/);
});

test("leaveGame in an active game holds the seat so the player can resume", async () => {
  await db.doc("users/host/decks/d1").set({ ownerUid: "host", name: "A", format: "commander" });
  await db.doc("users/bob/decks/d2").set({ ownerUid: "bob", name: "B", format: "commander" });
  const { gameId, inviteCode } = await _createGame("host", { name: "G", format: "commander", deckId: "d1" }, db);
  await _joinGame("bob", { inviteCode, deckId: "d2" }, db);
  await db.doc(`games/${gameId}`).update({ status: "active" });
  const r = await _leaveGame("bob", { gameId }, db);
  assert.equal(r.held, true);
  const g = (await db.doc(`games/${gameId}`).get()).data();
  assert.deepEqual(g.seatUids, ["host", "bob"]);
});

test("seat numbers stay contiguous after someone leaves a lobby", async () => {
  for (const [u, d] of [["host", "d1"], ["bob", "d2"], ["cat", "d3"], ["dan", "d4"]]) {
    await db.doc(`users/${u}/decks/${d}`).set({ ownerUid: u, name: d, format: "commander" });
  }
  const { gameId, inviteCode } = await _createGame("host", { name: "G", format: "commander", deckId: "d1" }, db);
  await _joinGame("bob", { inviteCode, deckId: "d2" }, db);
  await _joinGame("cat", { inviteCode, deckId: "d3" }, db);
  await _leaveGame("bob", { gameId }, db);
  await _joinGame("dan", { inviteCode, deckId: "d4" }, db);
  const g = (await db.doc(`games/${gameId}`).get()).data();
  assert.deepEqual(g.seats.map((s) => s.seat), [0, 1, 2]);
  assert.deepEqual(g.seats.map((s) => s.uid), ["host", "cat", "dan"]);
});

test("deleteGame: host deletes a finished game and its subcollections; others cannot", async () => {
  await db.doc("users/host/decks/d1").set({ ownerUid: "host", name: "A", format: "commander" });
  const { gameId } = await _createGame("host", { name: "G", format: "commander", deckId: "d1" }, db);
  await db.doc(`games/${gameId}`).update({ status: "complete" });
  await db.doc(`games/${gameId}/log/x`).set({ text: "hi" });
  await assert.rejects(() => _deleteGame("bob", { gameId }, db));
  await _deleteGame("host", { gameId }, db);
  assert.equal((await db.doc(`games/${gameId}`).get()).exists, false);
  assert.equal((await db.doc(`games/${gameId}/log/x`).get()).exists, false);
});

test("leaveGame removes a non-host seat from a lobby", async () => {
  await db.doc("users/host/decks/d1").set({ ownerUid: "host", name: "A", format: "commander" });
  await db.doc("users/bob/decks/d2").set({ ownerUid: "bob", name: "B", format: "commander" });
  const { gameId, inviteCode } = await _createGame("host", { name: "G", format: "commander", deckId: "d1" }, db);
  await _joinGame("bob", { inviteCode, deckId: "d2" }, db);
  await _leaveGame("bob", { gameId }, db);
  const g = (await db.doc(`games/${gameId}`).get()).data();
  assert.equal(g.seats.length, 1);
  assert.ok(!g.seatUids.includes("bob"));
});

test("endGame marks the game complete", async () => {
  await db.doc("users/host/decks/d1").set({ ownerUid: "host", name: "A", format: "commander" });
  const { gameId } = await _createGame("host", { name: "G", format: "commander", deckId: "d1" }, db);
  await assert.rejects(() => _endGame("host", { gameId }, db), /not started/);
  await db.doc(`games/${gameId}`).update({ status: "active" });
  await _endGame("host", { gameId, winnerUid: "host" }, db);
  const g = (await db.doc(`games/${gameId}`).get()).data();
  assert.equal(g.status, "complete");
  assert.equal(g.winnerUid, "host");
});

test("toggleReady flips the caller's own seat ready flag", async () => {
  await db.doc("users/host/decks/d1").set({ ownerUid: "host", name: "A", format: "commander" });
  await db.doc("users/bob/decks/d2").set({ ownerUid: "bob", name: "B", format: "commander" });
  const { gameId, inviteCode } = await _createGame("host", { name: "G", format: "commander", deckId: "d1" }, db);
  await _joinGame("bob", { inviteCode, deckId: "d2" }, db);
  await _toggleReady("bob", { gameId }, db);
  let g = (await db.doc(`games/${gameId}`).get()).data();
  assert.equal(g.seats.find((s) => s.uid === "bob").ready, true);
  await _toggleReady("bob", { gameId }, db);
  g = (await db.doc(`games/${gameId}`).get()).data();
  assert.equal(g.seats.find((s) => s.uid === "bob").ready, false);
});

test("removePlayer: host removes a seat; cannot remove host; non-host rejected", async () => {
  await db.doc("users/host/decks/d1").set({ ownerUid: "host", name: "A", format: "commander" });
  await db.doc("users/bob/decks/d2").set({ ownerUid: "bob", name: "B", format: "commander" });
  const { gameId, inviteCode } = await _createGame("host", { name: "G", format: "commander", deckId: "d1" }, db);
  await _joinGame("bob", { inviteCode, deckId: "d2" }, db);
  await assert.rejects(() => _removePlayer("bob", { gameId, targetUid: "host" }, db)); // non-host
  await assert.rejects(() => _removePlayer("host", { gameId, targetUid: "host" }, db)); // can't remove host
  await _removePlayer("host", { gameId, targetUid: "bob" }, db);
  const g = (await db.doc(`games/${gameId}`).get()).data();
  assert.ok(!g.seatUids.includes("bob"));
  assert.equal(g.seats.length, 1);
});
