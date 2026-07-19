import { lazy, Suspense, useCallback, useState } from 'react';
import type { JoinProfile } from '../shared/contracts';
import { JoinScreen } from './components/JoinScreen';
import { gameAudio } from './game/audio';
import {
  loadSession,
  normalizeRoomCode,
  roomRequestFromUrl,
} from './game/storage';

const GameView = lazy(() => import('./game/GameView'));

function GameLoader() {
  return (
    <main className="game-loader" aria-live="polite">
      <div className="game-loader__map" />
      <div className="game-loader__status">
        <span>Preparando el mapa</span>
        <span className="loading-line" />
      </div>
    </main>
  );
}

export function App() {
  const [profile, setProfile] = useState<JoinProfile | null>(null);
  const [roomRequest, setRoomRequest] = useState(() => {
    const fromUrl = roomRequestFromUrl();
    return fromUrl.supplied
      ? { roomCode: fromUrl.roomCode, isInvite: true }
      : { roomCode: loadSession()?.roomCode, isInvite: false };
  });
  const handleRoomResolved = useCallback((roomCode: string) => {
    setRoomRequest((current) =>
      current.roomCode === roomCode && !current.isInvite
        ? current
        : { roomCode, isInvite: false });
  }, []);

  if (!profile) {
    return (
      <JoinScreen
        roomCode={normalizeRoomCode(roomRequest.roomCode)}
        onPlay={(nextProfile) => {
          gameAudio.unlock();
          setProfile(nextProfile);
        }}
      />
    );
  }

  return (
    <Suspense fallback={<GameLoader />}>
      <GameView
        profile={profile}
        requestedRoomCode={roomRequest.roomCode}
        requestedRoomIsInvite={roomRequest.isInvite}
        onRoomResolved={handleRoomResolved}
        onLeave={() => setProfile(null)}
      />
    </Suspense>
  );
}
