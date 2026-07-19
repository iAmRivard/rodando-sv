import { QUICK_MESSAGE_IDS, type SocialAction } from '../../shared/contracts';

export type QuickMessageId = (typeof QUICK_MESSAGE_IDS)[number];

export const QUICK_MESSAGES: ReadonlyArray<{ id: QuickMessageId; label: string; shortcut: string }> = [
  { id: 'hello', label: '¡Hola!', shortcut: '1' },
  { id: 'race', label: '¿Carrera?', shortcut: '2' },
  { id: 'follow', label: '¡Seguime!', shortcut: '3' },
  { id: 'good-game', label: '¡Buen juego!', shortcut: '4' },
];

const QUICK_MESSAGE_LABELS = Object.fromEntries(
  QUICK_MESSAGES.map((message) => [message.id, message.label]),
) as Record<QuickMessageId, string>;

export function socialActionLabel(action: SocialAction): string {
  return action.kind === 'horn' ? '¡Pii!' : QUICK_MESSAGE_LABELS[action.messageId];
}

export function bindSocialKeyboard(onAction: (action: SocialAction) => void): () => void {
  const shortcutActions = new Map<string, SocialAction>([
    ['KeyH', { kind: 'horn' }],
    ...QUICK_MESSAGE_IDS.map((messageId, index) => [
      `Digit${index + 1}`,
      { kind: 'quick-message', messageId } as SocialAction,
    ] as const),
  ]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
      return;
    }
    const action = shortcutActions.get(event.code);
    if (!action) return;
    event.preventDefault();
    onAction(action);
  };

  window.addEventListener('keydown', onKeyDown, { passive: false });
  return () => window.removeEventListener('keydown', onKeyDown);
}
