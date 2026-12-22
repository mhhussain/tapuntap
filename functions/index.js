import { onCall, HttpsError } from "firebase-functions/v2/https";
import { initializeApp, getApps } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { makeCode } from "./lib/invite.js";
import { buildSeatState } from "./lib/deal.js";
import { handleGameAction } from "./lib/actions.js";

if (!getApps().length) initializeApp();
const db = getFirestore();
const MAX_SEATS = 4;

// Seat numbers must stay contiguous (0..n-1): the client and startGame index seats by number.
function renumber(seats) {
  return seats.map((s, i) => ({ ...s, seat: i }));
}

async function uniqueCode(database) {
  for (let i = 0; i < 10; i++) {
    const code = makeCode(4);
    const dup = await database.collection("games")
      .where("inviteCode", "==", code)
      .where("status", "in", ["lobby", "active"]).limit(1).get();
    if (dup.empty) return code;
  }
  throw new HttpsError("resource-exhausted", "Could not allocate invite code");
}

export async function _createGame(uid, data, database) {
  const { name, format, deckId } = data || {};
  if (!name || !deckId) throw new HttpsError("invalid-argument", "name and deckId required");
  const deck = await database.doc(`users/${uid}/decks/${deckId}`).get();
  if (!deck.exists) throw new HttpsError("not-found", "Deck not found");
  const code = await uniqueCode(database);
  const ref = database.collection("games").doc();
  const seat = { seat: 0, uid, displayName: data.displayName || "Player",
    deckId, deckName: deck.data().name, ready: false };
  await ref.set({
    name, format: format || "commander", status: "lobby",
    hostUid: uid, inviteCode: code,
    seats: [seat], seatUids: [uid],
    turnOrder: [], turn: 0, activeSeat: 0,
    phase: "beginning", phaseIndex: 0,
    phases: ["beginning", "main1", "combat", "main2", "end"],
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  });
  return { gameId: ref.id, inviteCode: code };
}

export async function _joinGame(uid, data, database) {
  const { inviteCode, deckId } = data || {};
  const code = String(inviteCode || "").trim().toUpperCase();
  if (!code) throw new HttpsError("invalid-argument", "inviteCode required");
  // Look up open AND in-progress tables so a player who is already seated can rejoin by code.
  const q = await database.collection("games")
    .where("inviteCode", "==", code).where("status", "in", ["lobby", "active"]).limit(5).get();
  if (q.empty) throw new HttpsError("not-found", "No open game with that code");
  const seated = q.docs.find((d) => (d.data().seatUids || []).includes(uid));
  if (seated) return { gameId: seated.id, status: seated.data().status, rejoined: true };
  const lobbyDoc = q.docs.find((d) => d.data().status === "lobby");
  if (!lobbyDoc) throw new HttpsError("failed-precondition", "That game has already started");
  if (!deckId) throw new HttpsError("invalid-argument", "deckId required");
  const deck = await database.doc(`users/${uid}/decks/${deckId}`).get();
  if (!deck.exists) throw new HttpsError("not-found", "Deck not found");
  const ref = lobbyDoc.ref;
  return database.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Game not found");
    const g = snap.data();
    if (g.seatUids.includes(uid)) return { gameId: ref.id, status: g.status, rejoined: true };
    if (g.status !== "lobby") throw new HttpsError("failed-precondition", "That game has already started");
    if (g.seats.length >= MAX_SEATS) throw new HttpsError("failed-precondition", "Game full");
    const seat = { seat: g.seats.length, uid, displayName: data.displayName || "Player",
      deckId, deckName: deck.data().name, ready: false };
    tx.update(ref, {
      seats: [...g.seats, seat], seatUids: [...g.seatUids, uid],
      updatedAt: FieldValue.serverTimestamp()
    });
    return { gameId: ref.id, status: "lobby", rejoined: false };
  });
}

export const createGame = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in required");
  return _createGame(req.auth.uid, req.data, db);
});

export const joinGame = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in required");
  return _joinGame(req.auth.uid, req.data, db);
});

export async function _startGame(uid, data, database) {
  const { gameId } = data || {};
  if (!gameId) throw new HttpsError("invalid-argument", "gameId required");
  const ref = database.doc(`games/${gameId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Game not found");
  const g = snap.data();
  if (g.hostUid !== uid) throw new HttpsError("permission-denied", "Host only");
  if (g.status !== "lobby") throw new HttpsError("failed-precondition", "Not in lobby");

  const seats = renumber(g.seats || []);
  if (seats.length < 1) throw new HttpsError("failed-precondition", "No players seated");
  const seatStates = await Promise.all(seats.map(async (seat) => {
    const deckSnap = await database.doc(`users/${seat.uid}/decks/${seat.deckId}`).get();
    if (!deckSnap.exists) throw new HttpsError("failed-precondition", `Deck missing for ${seat.displayName}`);
    return { seat, ...buildSeatState(seat, deckSnap.data(), g.format) };
  }));

  const batch = database.batch();
  for (const { seat, publicDoc, privateDoc } of seatStates) {
    batch.set(database.doc(`games/${gameId}/players/${seat.uid}`), publicDoc);
    batch.set(database.doc(`games/${gameId}/players/${seat.uid}/private/state`), privateDoc);
  }
  batch.update(ref, {
    status: "active", seats,
    turnOrder: seats.map(s => s.uid),
    activeSeat: 0, turn: 1, phase: "beginning", phaseIndex: 0,
    updatedAt: FieldValue.serverTimestamp()
  });
  batch.set(database.collection(`games/${gameId}/log`).doc(), {
    ts: FieldValue.serverTimestamp(), seat: 0, turn: 1, text: `Game "${g.name}" started`
  });
  await batch.commit();
  return { ok: true };
}

export const startGame = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in required");
  return _startGame(req.auth.uid, req.data, db);
});

export const gameAction = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in required");
  return handleGameAction(req.auth.uid, req.data, db);
});

export async function _leaveGame(uid, data, database) {
  const { gameId } = data || {};
  if (!gameId) throw new HttpsError("invalid-argument", "gameId required");
  const ref = database.doc(`games/${gameId}`);
  return database.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Game not found");
    const g = snap.data();
    if (!g.seatUids.includes(uid)) return { ok: true };
    if (g.status !== "lobby") {
      // In a live or finished game the seat is held so the player can resume (rejoin) later.
      // Removing them would orphan their cards and break turn order.
      return { ok: true, held: true };
    }
    if (g.hostUid === uid) {
      // Host leaving an unstarted lobby cancels it.
      tx.delete(ref);
      return { cancelled: true };
    }
    tx.update(ref, {
      seats: renumber(g.seats.filter((s) => s.uid !== uid)),
      seatUids: g.seatUids.filter((u) => u !== uid),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true };
  });
}

export async function _toggleReady(uid, data, database) {
  const { gameId } = data || {};
  if (!gameId) throw new HttpsError("invalid-argument", "gameId required");
  const ref = database.doc(`games/${gameId}`);
  return database.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Game not found");
    const g = snap.data();
    if (g.status !== "lobby") throw new HttpsError("failed-precondition", "Not in lobby");
    if (!g.seatUids.includes(uid)) throw new HttpsError("permission-denied", "Not a participant");
    const seats = g.seats.map((s) => s.uid === uid ? { ...s, ready: !s.ready } : s);
    tx.update(ref, { seats, updatedAt: FieldValue.serverTimestamp() });
    return { ok: true };
  });
}

export async function _removePlayer(uid, data, database) {
  const { gameId, targetUid } = data || {};
  if (!gameId || !targetUid) throw new HttpsError("invalid-argument", "gameId and targetUid required");
  const ref = database.doc(`games/${gameId}`);
  return database.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Game not found");
    const g = snap.data();
    if (g.hostUid !== uid) throw new HttpsError("permission-denied", "Host only");
    if (targetUid === g.hostUid) throw new HttpsError("failed-precondition", "Cannot remove the host");
    if (g.status !== "lobby") throw new HttpsError("failed-precondition", "Not in lobby");
    tx.update(ref, {
      seats: renumber(g.seats.filter((s) => s.uid !== targetUid)),
      seatUids: g.seatUids.filter((u) => u !== targetUid),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true };
  });
}

export async function _endGame(uid, data, database) {
  const { gameId, winnerUid } = data || {};
  if (!gameId) throw new HttpsError("invalid-argument", "gameId required");
  const ref = database.doc(`games/${gameId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Game not found");
  const g = snap.data();
  if (g.hostUid !== uid) throw new HttpsError("permission-denied", "Host only");
  if (g.status === "lobby") throw new HttpsError("failed-precondition", "Game has not started");
  if (winnerUid && !(g.seatUids || []).includes(winnerUid)) {
    throw new HttpsError("invalid-argument", "Winner must be a player in this game");
  }
  await ref.update({ status: "complete", winnerUid: winnerUid || null, updatedAt: FieldValue.serverTimestamp() });
  return { ok: true };
}

export const leaveGame = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in required");
  return _leaveGame(req.auth.uid, req.data, db);
});

export const endGame = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in required");
  return _endGame(req.auth.uid, req.data, db);
});

export const toggleReady = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in required");
  return _toggleReady(req.auth.uid, req.data, db);
});

export const removePlayer = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in required");
  return _removePlayer(req.auth.uid, req.data, db);
});

export async function _deleteGame(uid, data, database) {
  const { gameId } = data || {};
  if (!gameId) throw new HttpsError("invalid-argument", "gameId required");
  const ref = database.doc(`games/${gameId}`);
  const snap = await ref.get();
  if (!snap.exists) return { ok: true };
  const g = snap.data();
  if (g.hostUid !== uid) throw new HttpsError("permission-denied", "Host only");
  if (g.status === "active") throw new HttpsError("failed-precondition", "End the game before deleting it");
  // Removes the game and its players/private/log subcollections.
  await database.recursiveDelete(ref);
  return { ok: true };
}

export const deleteGame = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in required");
  return _deleteGame(req.auth.uid, req.data, db);
});
