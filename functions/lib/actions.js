import { HttpsError } from "firebase-functions/v2/https";
import { FieldValue } from "firebase-admin/firestore";

const PRIVATE = (gameId, uid) => `games/${gameId}/players/${uid}/private/state`;
const PUBLIC = (gameId, uid) => `games/${gameId}/players/${uid}`;

// Public zones a client may name as a source/destination. Anything else (e.g. "life",
// "handCount") would let a caller overwrite a scalar field with an array.
const PUBLIC_ZONES = new Set(["battlefield", "graveyard", "exile", "command"]);
const MAX_COUNT = 200;

const ACTION_TYPES = new Set([
  "draw", "mill", "shuffleLibrary", "mulligan", "shuffleGraveyardIntoLibrary", "scry",
  "tutorToHand", "moveToHand", "moveToLibrary", "playFromHand", "adjustOpponentLife",
  "advancePhase", "endTurn",
]);

function shuffleInPlace(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
}

function clampCount(n) {
  const v = Math.floor(Number(n) || 1);
  return Math.min(Math.max(1, v), MAX_COUNT);
}

function requireZone(zone, label = "zone") {
  if (!PUBLIC_ZONES.has(zone)) throw new HttpsError("invalid-argument", `Invalid ${label}: ${zone}`);
  return zone;
}

function takeById(arr, instanceId, msg) {
  const idx = arr.findIndex((c) => c.instanceId === instanceId);
  if (idx === -1) throw new HttpsError("not-found", msg);
  return arr.splice(idx, 1)[0];
}

function leaveBattlefield(card, from) {
  if (from === "battlefield") { card.tapped = false; card.counters = {}; card.attachedTo = null; }
  return card;
}

/**
 * Applies one game action atomically. Every action runs inside a Firestore transaction so
 * concurrent calls (a double-tapped Draw, two players acting at once) cannot lose or
 * duplicate cards: Firestore retries the transaction if any document it read has changed.
 */
export async function handleGameAction(uid, data, db) {
  const { type, gameId } = data || {};
  if (!type || !gameId) throw new HttpsError("invalid-argument", "type and gameId required");
  if (!ACTION_TYPES.has(type)) throw new HttpsError("invalid-argument", `Unknown action: ${type}`);

  return db.runTransaction(async (tx) => {
    // ---------- Reads (all reads must happen before any write) ----------
    const gameRef = db.doc(`games/${gameId}`);
    const gSnap = await tx.get(gameRef);
    if (!gSnap.exists) throw new HttpsError("not-found", "Game not found");
    const g = gSnap.data();
    if (!(g.seatUids || []).includes(uid)) throw new HttpsError("permission-denied", "Not a participant");
    if (g.status !== "active") throw new HttpsError("failed-precondition", "Game not active");

    const mySeat = (g.seats || []).find((s) => s.uid === uid);
    const seatNum = mySeat ? mySeat.seat : 0;
    const who = mySeat ? mySeat.displayName : uid;

    const privRef = db.doc(PRIVATE(gameId, uid));
    const pubRef = db.doc(PUBLIC(gameId, uid));
    const [privSnap, pubSnap] = await tx.getAll(privRef, pubRef);
    const privData = privSnap.data() || {};
    const priv = { hand: [...(privData.hand || [])], library: [...(privData.library || [])] };
    const pub = pubSnap.data() || {};

    const phases = g.phases || [];
    const order = g.turnOrder || [];
    if ((type === "endTurn" || type === "advancePhase") && order[g.activeSeat] !== uid) {
      throw new HttpsError("permission-denied", "Not your turn");
    }
    const goesToEndTurn = type === "endTurn" ||
      (type === "advancePhase" && data.direction !== "prev" && (g.phaseIndex ?? 0) + 1 >= phases.length);

    let target = null;
    if (type === "adjustOpponentLife") {
      if (!(g.seatUids || []).includes(data.targetUid)) throw new HttpsError("invalid-argument", "Target not in game");
      const tSnap = await tx.get(db.doc(PUBLIC(gameId, data.targetUid)));
      target = { ref: tSnap.ref, data: tSnap.data() || {} };
    }

    let next = null;
    if (goesToEndTurn) {
      const nextSeat = (g.activeSeat + 1) % order.length;
      const nextUid = order[nextSeat];
      const nSnap = nextUid ? await tx.get(db.doc(PUBLIC(gameId, nextUid))) : null;
      next = { seat: nextSeat, ref: nSnap?.ref, data: nSnap?.exists ? nSnap.data() : null };
    }

    // ---------- Writes ----------
    const log = (text) => tx.set(db.collection(`games/${gameId}/log`).doc(), {
      ts: FieldValue.serverTimestamp(), seat: seatNum, who, turn: g.turn, text,
    });
    const writePrivate = () => tx.set(privRef, { hand: priv.hand, library: priv.library });
    const counts = () => ({ handCount: priv.hand.length, libraryCount: priv.library.length });
    const touchGame = (extra = {}) => tx.update(gameRef, { ...extra, updatedAt: FieldValue.serverTimestamp() });

    switch (type) {
      case "draw": {
        const n = clampCount(data.count);
        const drawn = priv.library.splice(0, Math.min(n, priv.library.length));
        priv.hand.push(...drawn);
        writePrivate();
        tx.update(pubRef, counts());
        log(`drew ${drawn.length} card${drawn.length === 1 ? "" : "s"}`);
        touchGame();
        return { drawn: drawn.length };
      }
      case "mill": {
        const n = clampCount(data.count);
        const milled = priv.library.splice(0, Math.min(n, priv.library.length));
        writePrivate();
        tx.update(pubRef, { libraryCount: priv.library.length, graveyard: [...(pub.graveyard || []), ...milled] });
        log(`milled ${milled.length}`);
        touchGame();
        return { milled: milled.length };
      }
      case "shuffleLibrary": {
        shuffleInPlace(priv.library);
        writePrivate();
        tx.update(pubRef, counts());
        log("shuffled library");
        touchGame();
        return { ok: true };
      }
      case "mulligan": {
        const n = priv.hand.length;
        priv.library = priv.library.concat(priv.hand);
        priv.hand = [];
        shuffleInPlace(priv.library);
        writePrivate();
        tx.update(pubRef, counts());
        log(`mulliganed (${n} card${n === 1 ? "" : "s"})`);
        touchGame();
        return { mulliganed: n };
      }
      case "shuffleGraveyardIntoLibrary": {
        priv.library = priv.library.concat(pub.graveyard || []);
        shuffleInPlace(priv.library);
        writePrivate();
        tx.update(pubRef, { graveyard: [], libraryCount: priv.library.length });
        log("shuffled graveyard into library");
        touchGame();
        return { ok: true };
      }
      case "scry": {
        // data.order: instanceIds kept on top (in order); data.toBottom: instanceIds sent to bottom
        const ids = [...(data.order || []), ...(data.toBottom || [])];
        const n = ids.length;
        const top = priv.library.slice(0, n);
        const rest = priv.library.slice(n);
        const byId = new Map(top.map((c) => [c.instanceId, c]));
        // Integrity guard: the client must account for exactly the top-n cards, each once.
        // Without the uniqueness check, ["a","a"] could duplicate one card and drop another.
        if (top.length !== n || new Set(ids).size !== n || !ids.every((id) => byId.has(id))) {
          throw new HttpsError("invalid-argument", "scry order must reference exactly the scried cards");
        }
        priv.library = [
          ...(data.order || []).map((id) => byId.get(id)),
          ...rest,
          ...(data.toBottom || []).map((id) => byId.get(id)),
        ];
        writePrivate();
        tx.update(pubRef, counts());
        log(`scried ${n}`);
        touchGame();
        return { ok: true };
      }
      case "tutorToHand": {
        const card = takeById(priv.library, data.instanceId, "Card not in library");
        priv.hand.push(card);
        writePrivate();
        tx.update(pubRef, counts());
        log(`tutored ${card.name} to hand`);
        touchGame();
        return { ok: true };
      }
      case "moveToHand": {
        const from = data.fromZone;
        let card;
        const patch = {};
        if (from === "library") {
          card = takeById(priv.library, data.instanceId, "Card not in library");
        } else {
          requireZone(from, "fromZone");
          const arr = [...(pub[from] || [])];
          card = leaveBattlefield(takeById(arr, data.instanceId, "Card not found"), from);
          patch[from] = arr;
        }
        priv.hand.push(card);
        writePrivate();
        tx.update(pubRef, { ...patch, ...counts() });
        log(from === "library" ? `tutored ${card.name} to hand` : `${card.name} → hand`);
        touchGame();
        return { ok: true };
      }
      case "moveToLibrary": {
        const from = data.fromZone;
        let card;
        const patch = {};
        if (from === "hand") {
          card = takeById(priv.hand, data.instanceId, "Card not in hand");
        } else {
          requireZone(from, "fromZone");
          const arr = [...(pub[from] || [])];
          card = leaveBattlefield(takeById(arr, data.instanceId, "Card not found"), from);
          patch[from] = arr;
        }
        const position = data.position === "bottom" ? "bottom" : "top";
        if (position === "bottom") priv.library.push(card); else priv.library.unshift(card);
        writePrivate();
        tx.update(pubRef, { ...patch, ...counts() });
        log(`${card.name} → library (${position})`);
        touchGame();
        return { ok: true };
      }
      case "playFromHand": {
        const toZone = requireZone(data.toZone || "battlefield", "toZone");
        const card = takeById(priv.hand, data.instanceId, "Card not in hand");
        if (data.tapped) card.tapped = true;
        writePrivate();
        tx.update(pubRef, { [toZone]: [...(pub[toZone] || []), card], handCount: priv.hand.length });
        log(`played ${card.name} → ${toZone}`);
        touchGame();
        return { ok: true };
      }
      case "adjustOpponentLife": {
        const delta = Number(data.delta) || 0;
        const newLife = (target.data.life ?? 20) + delta;
        tx.update(target.ref, { life: newLife });
        log(`set ${target.data.displayName}'s life to ${newLife}`);
        touchGame();
        return { life: newLife };
      }
      case "advancePhase":
      case "endTurn": {
        if (!goesToEndTurn) {
          const idx = Math.max(0, (g.phaseIndex ?? 0) + (data.direction === "prev" ? -1 : 1));
          touchGame({ phaseIndex: idx, phase: phases[idx] });
          return { phaseIndex: idx };
        }
        const newTurn = next.seat === 0 ? g.turn + 1 : g.turn;
        touchGame({ activeSeat: next.seat, turn: newTurn, phaseIndex: 0, phase: phases[0] || "beginning" });
        // Untap the player whose turn now begins.
        if (next.data) {
          tx.update(next.ref, {
            battlefield: (next.data.battlefield || []).map((c) => ({ ...c, tapped: false, summoningSick: false })),
          });
        }
        log("ended their turn");
        return { activeSeat: next.seat, turn: newTurn };
      }
      default:
        throw new HttpsError("invalid-argument", `Unknown action: ${type}`);
    }
  });
}
