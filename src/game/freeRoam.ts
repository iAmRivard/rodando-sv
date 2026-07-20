import type {
  FreeRoamAward,
  FreeRoamDelta,
  FreeRoamState,
  FreeRoamStanding,
} from '../../shared/contracts';

const FREE_ROAM_BEST_KEY = 'rodando-sv:free-roam-best:v1';
const FREE_ROAM_ONBOARDING_KEY = 'rodando-sv:free-roam-onboarding:v1';

export function applyFreeRoamDelta(
  current: FreeRoamState,
  delta: FreeRoamDelta,
  selfId: string | null,
): FreeRoamState {
  if (delta.revision <= current.revision) return current;

  const pickups = new Map(current.pickups.map((pickup) => [pickup.pickupId, pickup]));
  delta.removedPickupIds.forEach((pickupId) => pickups.delete(pickupId));
  delta.upsertedPickups.forEach((pickup) => pickups.set(pickup.pickupId, pickup));

  const ownStanding = selfId
    ? delta.standings.find((standing) => standing.playerId === selfId)
    : undefined;

  return {
    ...current,
    revision: delta.revision,
    serverTime: delta.serverTime,
    pickups: [...pickups.values()],
    standings: delta.standings,
    self: ownStanding
      ? {
          ...ownStanding,
          expiresAt: current.self?.expiresAt ?? null,
          currentStreak: ownStanding.currentStreak,
          bestStreak: ownStanding.bestStreak,
          auraTier: ownStanding.auraTier,
        }
      : current.self,
  };
}

export function applyFreeRoamAward(
  current: FreeRoamState,
  award: FreeRoamAward,
): FreeRoamState {
  const selfId = current.self?.playerId;
  return {
    ...current,
    serverTime: Math.max(current.serverTime, award.serverTime),
    pickups: current.pickups.filter((pickup) => pickup.pickupId !== award.pickupId),
    standings: current.standings.map((standing) => standing.playerId === selfId
      ? {
          ...standing,
          currentStreak: award.currentStreak,
          bestStreak: award.bestStreak,
          auraTier: award.auraTier,
        }
      : standing),
    self: current.self
      ? {
          ...current.self,
          currentStreak: award.currentStreak,
          bestStreak: award.bestStreak,
          expiresAt: award.expiresAt,
          auraTier: award.auraTier,
        }
      : null,
  };
}

export function visibleFreeRoamStandings(
  standings: FreeRoamStanding[],
  selfId: string | null,
): FreeRoamStanding[] {
  const ordered = [...standings].sort((left, right) => left.position - right.position);
  const topThree = ordered.slice(0, 3);
  const ownStanding = selfId
    ? ordered.find((standing) => standing.playerId === selfId)
    : undefined;
  return ownStanding && !topThree.some((standing) => standing.playerId === ownStanding.playerId)
    ? [...topThree, ownStanding]
    : topThree;
}

export function loadFreeRoamBest(): number {
  try {
    const value = Number(localStorage.getItem(FREE_ROAM_BEST_KEY));
    return Number.isInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function saveValidatedFreeRoamBest(bestStreak: number): number {
  const validated = Number.isFinite(bestStreak) ? Math.max(0, Math.floor(bestStreak)) : 0;
  const best = Math.max(loadFreeRoamBest(), validated);
  try {
    localStorage.setItem(FREE_ROAM_BEST_KEY, String(best));
  } catch {
    // The current validated result is still useful for this session.
  }
  return best;
}

export function claimFreeRoamOnboarding(): boolean {
  try {
    if (localStorage.getItem(FREE_ROAM_ONBOARDING_KEY) === 'seen') return false;
    localStorage.setItem(FREE_ROAM_ONBOARDING_KEY, 'seen');
    return true;
  } catch {
    return true;
  }
}
