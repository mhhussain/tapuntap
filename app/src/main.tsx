import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider } from "./auth/AuthProvider";
import { RequireAuth } from "./auth/RequireAuth";
import { AppShell } from "./components/AppShell";
import { ToastProvider } from "./components/Toast";
import { HomeView } from "./features/home/HomeView";
import { LandingView } from "./features/landing/LandingView";
import { LoginView } from "./auth/LoginView";

// Route-level code splitting: heavy screens (game table, deck builder, playtest) load on demand.
const BuilderView = lazy(() => import("./features/decks/BuilderView").then((m) => ({ default: m.BuilderView })));
const LobbyNewView = lazy(() => import("./features/lobby/LobbyNewView").then((m) => ({ default: m.LobbyNewView })));
const LobbyView = lazy(() => import("./features/lobby/LobbyView").then((m) => ({ default: m.LobbyView })));
const GameView = lazy(() => import("./features/game/GameView").then((m) => ({ default: m.GameView })));
const EndGameView = lazy(() => import("./features/game/endgame/EndGameView").then((m) => ({ default: m.EndGameView })));
const SettingsView = lazy(() => import("./features/settings/SettingsView").then((m) => ({ default: m.SettingsView })));
const PlaytestListView = lazy(() => import("./features/playtest/PlaytestListView").then((m) => ({ default: m.PlaytestListView })));
const PlaytestNewView = lazy(() => import("./features/playtest/PlaytestNewView").then((m) => ({ default: m.PlaytestNewView })));
const PlaytestView = lazy(() => import("./features/playtest/PlaytestView").then((m) => ({ default: m.PlaytestView })));
const DecksView = lazy(() => import("./features/decks/DecksView").then((m) => ({ default: m.DecksView })));
const GamesView = lazy(() => import("./features/games/GamesView").then((m) => ({ default: m.GamesView })));

const routeFallback = <div className="empty-state" style={{ flex: 1, display: "flex" }}><div className="empty-title">Loading…</div></div>;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthProvider>
      <ToastProvider>
        <BrowserRouter>
          <Suspense fallback={routeFallback}>
          <Routes>
            <Route path="/welcome" element={<LandingView />} />
            <Route path="/login" element={<LoginView />} />
            <Route
              element={
                <RequireAuth>
                  <AppShell />
                </RequireAuth>
              }
            >
                <Route path="/" element={<HomeView />} />
                <Route path="/decks" element={<DecksView />} />
                <Route path="/decks/new" element={<BuilderView />} />
                <Route path="/decks/:deckId" element={<BuilderView />} />
                <Route path="/games" element={<GamesView />} />
                <Route path="/lobby/new" element={<LobbyNewView />} />
                <Route path="/lobby/:gameId" element={<LobbyView />} />
                <Route path="/games/:gameId" element={<GameView />} />
                <Route path="/games/:gameId/end" element={<EndGameView />} />
                <Route path="/playtest" element={<PlaytestListView />} />
                <Route path="/playtest/new" element={<PlaytestNewView />} />
                <Route path="/playtest/:sessionId" element={<PlaytestView />} />
                <Route path="/settings" element={<SettingsView />} />
                <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
          </Suspense>
        </BrowserRouter>
      </ToastProvider>
    </AuthProvider>
  </React.StrictMode>
);
