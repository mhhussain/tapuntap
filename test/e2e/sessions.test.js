// End-to-end smoke test of the session lifecycle through the real client SDK, Auth,
// security rules and callable functions, all on the local emulators:
//   npm run test:e2e
import { test } from "node:test";
import assert from "node:assert";
import { initializeApp, deleteApp } from "firebase/app";
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, updateProfile } from "firebase/auth";
import {
  getFirestore, connectFirestoreEmulator, doc, setDoc, getDoc, collection, query, where, orderBy, getDocs,
} from "firebase/firestore";
import { getFunctions, connectFunctionsEmulator, httpsCallable } from "firebase/functions";

const PROJECT = "iammoo-tapuntap";
const apps = [];

async function player(name) {
  const app = initializeApp({ apiKey: "fake", projectId: PROJECT, authDomain: "localhost" }, `${name}-${Date.now()}`);
  apps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  const fns = getFunctions(app);
  connectFunctionsEmulator(fns, "127.0.0.1", 5001);
  const cred = await createUserWithEmailAndPassword(auth, `${name}-${Date.now()}@example.com`, "password123");
  await updateProfile(cred.user, { displayName: name });
  const uid = cred.user.uid;
  await setDoc(doc(db, "users", uid), { displayName: name });
  await setDoc(doc(db, "users", uid, "decks", "d1"), {
    ownerUid: uid, name: `${name}'s deck`, format: "commander",
    cards: [{ cardId: "c1", name: "Forest", quantity: 10 }],
  });
  const call = (fn) => (data) => httpsCallable(fns, fn)(data).then((r) => r.data);
  return { uid, db, call };
}

const myGames = (p) => getDocs(query(collection(p.db, "games"),
  where("seatUids", "array-contains", p.uid), orderBy("updatedAt", "desc")));

test("create → join → start → leave → resume/rejoin → end → past sessions", async () => {
  try {
    const host = await player("Host");
    const bob = await player("Bob");
    const eve = await player("Eve");

    const { gameId, inviteCode } = await host.call("createGame")({ name: "E2E", format: "commander", deckId: "d1", displayName: "Host" });
    const j = await bob.call("joinGame")({ inviteCode: inviteCode.toLowerCase(), deckId: "d1", displayName: "Bob" });
    assert.equal(j.gameId, gameId);

    await host.call("toggleReady")({ gameId });
    await bob.call("toggleReady")({ gameId });
    await host.call("startGame")({ gameId });

    // Bob draws, steps away (seat held), then rejoins by code without picking a deck.
    await bob.call("gameAction")({ type: "draw", gameId, count: 7 });
    const left = await bob.call("leaveGame")({ gameId });
    assert.equal(left.held, true);
    const re = await bob.call("joinGame")({ inviteCode });
    assert.deepEqual([re.gameId, re.status, re.rejoined], [gameId, "active", true]);
    const priv = (await getDoc(doc(bob.db, "games", gameId, "players", bob.uid, "private", "state"))).data();
    assert.equal(priv.hand.length, 7, "hand survives leave + rejoin");

    // Outsiders can neither join a started table nor read it.
    await assert.rejects(() => eve.call("joinGame")({ inviteCode, deckId: "d1" }), /already started/);
    await assert.rejects(() => getDoc(doc(eve.db, "games", gameId)));

    // Past sessions: both players see the game in their list, live and complete.
    assert.ok((await myGames(bob)).docs.some((d) => d.id === gameId));
    await host.call("endGame")({ gameId, winnerUid: bob.uid });
    const listed = (await myGames(bob)).docs.find((d) => d.id === gameId);
    assert.equal(listed.data().status, "complete");
    assert.equal(listed.data().winnerUid, bob.uid);
    // Finished game and its board are still readable for the summary screen.
    assert.ok((await getDoc(doc(bob.db, "games", gameId, "players", host.uid))).exists());
    assert.equal((await myGames(eve)).size, 0);
  } finally {
    await Promise.all(apps.map((a) => deleteApp(a)));
  }
});
