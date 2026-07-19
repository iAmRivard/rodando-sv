import { useEffect, useState, type FormEvent } from 'react';
import {
  CAR_BODIES,
  CAR_COLORS,
  type CarBody,
  type CarColor,
  type JoinProfile,
} from '../../shared/contracts';
import { preloadMapWhenIdle, warmMapEngine } from '../map/preload';
import { loadProfile, saveProfile } from '../game/storage';
import { CarPreview } from './CarPreview';

const BODY_LABELS: Record<CarBody, string> = {
  torogoz: 'Torogoz',
  'volcan-gt': 'Volcán GT',
  'coyote-4x4': 'Coyote 4x4',
};

const COLOR_LABELS: Record<CarColor, string> = {
  cielo: 'cielo',
  copinol: 'copinol',
  magma: 'magma',
  obsidiana: 'obsidiana',
  bosque: 'bosque',
  arena: 'arena',
};

function cleanNickname(value: string): string {
  return value.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 18);
}

interface JoinScreenProps {
  roomCode?: string;
  onPlay: (profile: JoinProfile) => void;
}

export function JoinScreen({ roomCode, onPlay }: JoinScreenProps) {
  const saved = loadProfile();
  const [nickname, setNickname] = useState(saved.nickname);
  const [body, setBody] = useState<CarBody>(saved.body);
  const [color, setColor] = useState<CarColor>(saved.color);
  const [error, setError] = useState('');

  useEffect(() => preloadMapWhenIdle(), []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const normalized = nickname.trim().replace(/\s+/g, ' ');
    if (normalized.length < 2 || normalized.length > 18) {
      setError('Usá entre 2 y 18 caracteres.');
      return;
    }
    const profile: JoinProfile = { nickname: normalized, body, color };
    saveProfile(profile);
    onPlay(profile);
  };

  return (
    <main className="join-screen" data-testid="join-screen">
      <section className="join-intro" aria-labelledby="join-title">
        <div className="brand-lockup" aria-label="Rodando SV">
          <span className="brand-lockup__mark">SV</span>
          <span>RODANDO</span>
        </div>
        <div className="join-copy">
          <p className="eyebrow">San Salvador en tiempo real</p>
          <h1 id="join-title">Elegí tu carro. Salí a rodar.</h1>
          <p className="join-description">Recorré El Salvador y encontrá a otros jugadores en el mapa.</p>
          {roomCode && (
            <p className="join-room" data-testid="requested-room">
              Tu invitación está lista. Vas a rodar con tu grupo.
            </p>
          )}
        </div>
        <div className="garage-stage" aria-hidden="true">
          <span className="garage-stage__lane" />
          <div className="garage-stage__car">
            <CarPreview body={body} color={color} label="" />
          </div>
          <span className="garage-stage__caption">{BODY_LABELS[body]}</span>
        </div>
        <p className="join-hint">WASD o flechas en escritorio. Joystick en móvil.</p>
      </section>

      <section className="join-customizer" aria-label="Personalizar carro">
        <form onSubmit={submit} className="join-form">
          <div className="field-group">
            <label htmlFor="nickname">Apodo</label>
            <input
              id="nickname"
              name="nickname"
              value={nickname}
              minLength={2}
              maxLength={18}
              autoComplete="nickname"
              placeholder="Tu nombre en la calle"
              onChange={(event) => {
                setNickname(cleanNickname(event.target.value));
                if (error) setError('');
              }}
              aria-describedby="nickname-help nickname-error"
              aria-invalid={Boolean(error)}
            />
            <div className="field-meta">
              <span id="nickname-help">Visible para jugadores cercanos</span>
              <span>{nickname.trim().length}/18</span>
            </div>
            <span id="nickname-error" className="field-error" aria-live="polite">
              {error}
            </span>
          </div>

          <fieldset className="choice-fieldset">
            <legend>Carrocería</legend>
            <div className="body-options">
              {CAR_BODIES.map((option) => (
                <label
                  key={option}
                  className={`body-option${body === option ? ' is-selected' : ''}`}
                  onPointerEnter={() => void warmMapEngine().catch(() => undefined)}
                >
                  <input
                    type="radio"
                    name="body"
                    value={option}
                    checked={body === option}
                    onChange={() => setBody(option)}
                    aria-label={BODY_LABELS[option]}
                  />
                  <CarPreview body={option} color={color} label="" compact />
                  <span>{BODY_LABELS[option]}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="choice-fieldset">
            <legend>Color</legend>
            <div className="color-options">
              {CAR_COLORS.map((option) => (
                <label
                  key={option}
                  className={`color-option color-${option}${color === option ? ' is-selected' : ''}`}
                >
                  <input
                    type="radio"
                    name="color"
                    value={option}
                    checked={color === option}
                    onChange={() => setColor(option)}
                    aria-label={`Color ${COLOR_LABELS[option]}`}
                  />
                  <span className="color-option__swatch" />
                  <span className="sr-only">{COLOR_LABELS[option]}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <button className="primary-button" type="submit">
            Salir a rodar
          </button>
          <p className="privacy-note">Sin cuenta, chat ni ubicación GPS.</p>
        </form>
      </section>
    </main>
  );
}
