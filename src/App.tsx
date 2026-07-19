import { lazy, Suspense, useState } from 'react';
import type { JoinProfile } from '../shared/contracts';
import { JoinScreen } from './components/JoinScreen';
import { gameAudio } from './game/audio';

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

  if (!profile) {
    return (
      <JoinScreen
        onPlay={(nextProfile) => {
          gameAudio.unlock();
          setProfile(nextProfile);
        }}
      />
    );
  }

  return (
    <Suspense fallback={<GameLoader />}>
      <GameView profile={profile} onLeave={() => setProfile(null)} />
    </Suspense>
  );
}
