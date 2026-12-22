import { useEffect, useState } from "react";
import {
  collection, doc, onSnapshot, query, orderBy, where,
} from "firebase/firestore";
import { db, auth } from "../lib/firebase";
import { useAuth } from "../auth/useAuth";
import { toMillis } from "../lib/format";
import type { GameDoc, PlayerPublic, PlayerPrivate, LogEntry } from "../types";
import { listDecks, type DeckSummary } from "./decks";

/** Normalizes a raw Firestore game snapshot (Timestamps -> epoch millis). */
export function toGameDoc(id: string, data: any): GameDoc {
  return { id, ...data, updatedAt: toMillis(data?.updatedAt), createdAt: toMillis(data?.createdAt) };
}

export type GameLoadError = "denied" | "error" | null;

/**
 * Live game doc. game: undefined = loading, null = not found / not readable, object = loaded.
 * error: "denied" when the signed-in user is not seated at a game that has started.
 */
export function useGameState(gameId: string | undefined) {
  const [game, setGame] = useState<GameDoc | null | undefined>(undefined);
  const [error, setError] = useState<GameLoadError>(null);
  useEffect(() => {
    if (!gameId) return;
    setGame(undefined);
    setError(null);
    return onSnapshot(
      doc(db, "games", gameId),
      (s) => { setError(null); setGame(s.exists() ? toGameDoc(s.id, s.data()) : null); },
      (e) => { setError(e.code === "permission-denied" ? "denied" : "error"); setGame(null); },
    );
  }, [gameId]);
  return { game, error };
}

// Returns: undefined = loading (no snapshot yet), null = not found, object = loaded.
export function useGame(gameId: string | undefined) {
  return useGameState(gameId).game;
}

export function usePlayersPublic(gameId: string | undefined) {
  const [players, setPlayers] = useState<Record<string, PlayerPublic>>({});
  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(collection(db, "games", gameId, "players"), (snap) => {
      const next: Record<string, PlayerPublic> = {};
      snap.docs.forEach((d) => { next[d.id] = { uid: d.id, ...(d.data() as any) }; });
      setPlayers(next);
    }, (e) => console.warn("players listener:", e.code));
  }, [gameId]);
  return players;
}

export function useMyPrivate(gameId: string | undefined) {
  const [priv, setPriv] = useState<PlayerPrivate>({ hand: [], library: [] });
  useEffect(() => {
    const u = auth.currentUser?.uid;
    if (!gameId || !u) return;
    return onSnapshot(doc(db, "games", gameId, "players", u, "private", "state"),
      (s) => setPriv(s.exists() ? (s.data() as PlayerPrivate) : { hand: [], library: [] }),
      (e) => console.warn("private state listener:", e.code));
  }, [gameId]);
  return priv;
}

export function useLog(gameId: string | undefined) {
  const [log, setLog] = useState<LogEntry[]>([]);
  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(query(collection(db, "games", gameId, "log"), orderBy("ts")),
      (snap) => setLog(snap.docs.map((d) => { const x = d.data(); return { ...x, ts: toMillis(x.ts) } as LogEntry; })),
      (e) => console.warn("log listener:", e.code));
  }, [gameId]);
  return log;
}

export function useMyDecks(refreshKey = 0) {
  const [decks, setDecks] = useState<DeckSummary[] | null>(null);
  const [error, setError] = useState<string>("");
  useEffect(() => {
    listDecks().then(setDecks).catch((e) => setError(e.message));
  }, [refreshKey]);
  return { decks, error };
}

export interface GameSummary extends GameDoc {}

/**
 * Live list of every game the signed-in user is seated in (lobby, active and complete),
 * newest activity first. Returns null while loading. `error` is set if the query fails
 * (previously failures were swallowed and shown as "No games").
 */
export function useMyGamesState() {
  const { user } = useAuth();
  const uid = user?.uid;
  const [games, setGames] = useState<GameSummary[] | null>(null);
  const [error, setError] = useState<string>("");
  useEffect(() => {
    if (!uid) return;
    setGames(null);
    const q = query(collection(db, "games"), where("seatUids", "array-contains", uid), orderBy("updatedAt", "desc"));
    return onSnapshot(
      q,
      (snap) => { setError(""); setGames(snap.docs.map((d) => toGameDoc(d.id, d.data()))); },
      (e) => { console.error("my games query failed:", e); setError(e.message); setGames([]); },
    );
  }, [uid]);
  return { games, error };
}

export function useMyGames() {
  return useMyGamesState().games;
}
