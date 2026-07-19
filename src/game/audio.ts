import { MAX_PLAYER_SPEED_MPS } from '../../shared/world';

type SoundName = 'engine' | 'brake' | 'countdown' | 'finish' | 'horn' | 'checkpoint';

const SOURCES: Record<SoundName, string> = {
  engine: '/audio/engine.wav',
  brake: '/audio/brake.wav',
  countdown: '/audio/countdown.wav',
  finish: '/audio/finish.wav',
  horn: '/audio/horn.wav',
  checkpoint: '/audio/checkpoint.wav',
};

export class GameAudio {
  private sounds = new Map<SoundName, HTMLAudioElement>();
  private unlocked = false;
  private wasBraking = false;
  private visibilityBound = false;

  unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    if (!this.visibilityBound) {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
      this.visibilityBound = true;
    }
    (Object.keys(SOURCES) as SoundName[]).forEach((name) => {
      const audio = new Audio(SOURCES[name]);
      audio.preload = 'auto';
      audio.loop = name === 'engine';
      audio.volume = name === 'engine' ? 0 : 0.48;
      this.sounds.set(name, audio);
      audio.load();
    });

    const engine = this.sounds.get('engine');
    if (engine) {
      void engine.play().then(() => {
        engine.pause();
        engine.currentTime = 0;
      }).catch(() => undefined);
    }
  }

  updateEngine(speed: number): void {
    const engine = this.sounds.get('engine');
    if (!this.unlocked || !engine) return;
    if (document.hidden) {
      if (!engine.paused) engine.pause();
      return;
    }
    const amount = Math.min(Math.abs(speed) / MAX_PLAYER_SPEED_MPS, 1);
    engine.volume = 0.05 + amount * 0.16;
    engine.playbackRate = 0.72 + amount * 0.62;
    if (Math.abs(speed) > 0.35 && engine.paused) void engine.play().catch(() => undefined);
    if (Math.abs(speed) <= 0.2 && !engine.paused) engine.pause();
  }

  updateBrake(braking: boolean, speed: number): void {
    if (braking && !this.wasBraking && Math.abs(speed) > 2) this.play('brake');
    this.wasBraking = braking;
  }

  play(name: Exclude<SoundName, 'engine'>): void {
    const sound = this.sounds.get(name);
    if (!this.unlocked || !sound || document.hidden) return;
    sound.currentTime = 0;
    void sound.play().catch(() => undefined);
  }

  playHorn(): void {
    this.play('horn');
  }

  playCheckpoint(): void {
    this.play('checkpoint');
  }

  stop(): void {
    this.sounds.forEach((sound) => {
      sound.pause();
      sound.currentTime = 0;
    });
  }

  private onVisibilityChange = (): void => {
    if (!document.hidden) return;
    this.sounds.forEach((sound) => {
      sound.pause();
      sound.currentTime = 0;
    });
  };
}

export const gameAudio = new GameAudio();
