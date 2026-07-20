import { randomBytes } from 'node:crypto';
import { LOBBY_CAPACITY } from '../shared/world.js';
import { FreeRoamManager, type FreeRoamManagerOptions } from './free-roam.js';
import { RaceManager, type RaceManagerOptions } from './race.js';

const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_CODE_ATTEMPTS = 32;
const ROOM_CODE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;

export interface RoomRuntime {
  code: string;
  socketRoom: string;
  createdAt: number;
  activePlayerIds: Set<string>;
  reservedPlayerIds: Set<string>;
  race: RaceManager;
  freeRoam: FreeRoamManager;
}

export type RoomResolution =
  | { kind: 'resolved'; room: RoomRuntime }
  | { kind: 'not-found' }
  | { kind: 'full' };

export interface RoomDirectoryOptions {
  capacity?: number;
  codeFactory?: () => string;
  race?: RaceManagerOptions;
  freeRoam?: FreeRoamManagerOptions;
  now?: () => number;
}

export function createRoomCode(bytes: Uint8Array = randomBytes(5)): string {
  if (bytes.length < 5) throw new Error('Room codes require five random bytes');
  let value = 0n;
  for (const byte of bytes.slice(0, 5)) value = (value << 8n) | BigInt(byte);
  let code = '';
  for (let index = 0; index < 8; index += 1) {
    code = ROOM_CODE_ALPHABET[Number(value & 31n)]! + code;
    value >>= 5n;
  }
  return code;
}

export class RoomDirectory {
  readonly capacity: number;

  private readonly roomsByCode = new Map<string, RoomRuntime>();
  private readonly codeFactory: () => string;
  private readonly raceOptions: RaceManagerOptions;
  private readonly freeRoamOptions: FreeRoamManagerOptions;
  private readonly now: () => number;

  constructor(
    private readonly worldId: string,
    options: RoomDirectoryOptions = {},
  ) {
    this.capacity = Math.max(1, options.capacity ?? LOBBY_CAPACITY);
    this.codeFactory = options.codeFactory ?? createRoomCode;
    this.raceOptions = options.race ?? {};
    this.freeRoamOptions = options.freeRoam ?? { enabled: false };
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.roomsByCode.size;
  }

  get rooms(): readonly RoomRuntime[] {
    return [...this.roomsByCode.values()];
  }

  get(code: string): RoomRuntime | undefined {
    return this.roomsByCode.get(code);
  }

  resolve(requestedCode?: string): RoomResolution {
    if (requestedCode) {
      const requested = this.roomsByCode.get(requestedCode);
      if (!requested) return { kind: 'not-found' };
      if (this.occupancy(requested) >= this.capacity) return { kind: 'full' };
      return { kind: 'resolved', room: requested };
    }

    const available = [...this.roomsByCode.values()]
      .filter((room) => this.occupancy(room) < this.capacity)
      .sort((left, right) => {
        const occupancyDifference = this.occupancy(right) - this.occupancy(left);
        if (occupancyDifference !== 0) return occupancyDifference;
        const activeDifference = right.activePlayerIds.size - left.activePlayerIds.size;
        if (activeDifference !== 0) return activeDifference;
        return left.createdAt - right.createdAt;
      });
    return { kind: 'resolved', room: available[0] ?? this.create() };
  }

  activate(room: RoomRuntime, playerId: string): void {
    room.reservedPlayerIds.delete(playerId);
    room.activePlayerIds.add(playerId);
  }

  detach(room: RoomRuntime, playerId: string): void {
    room.activePlayerIds.delete(playerId);
    room.reservedPlayerIds.add(playerId);
  }

  release(room: RoomRuntime, playerId: string): void {
    room.activePlayerIds.delete(playerId);
    room.reservedPlayerIds.delete(playerId);
    if (this.occupancy(room) === 0) this.roomsByCode.delete(room.code);
  }

  occupancy(room: RoomRuntime): number {
    return room.activePlayerIds.size + room.reservedPlayerIds.size;
  }

  private create(): RoomRuntime {
    let code = '';
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
      const candidate = this.codeFactory().trim().toUpperCase();
      if (ROOM_CODE_PATTERN.test(candidate) && !this.roomsByCode.has(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) throw new Error('Unable to allocate a unique room code');
    const room: RoomRuntime = {
      code,
      socketRoom: `world:${this.worldId}:room:${code}`,
      createdAt: this.now(),
      activePlayerIds: new Set(),
      reservedPlayerIds: new Set(),
      race: new RaceManager(this.raceOptions),
      freeRoam: new FreeRoamManager(this.freeRoamOptions),
    };
    this.roomsByCode.set(code, room);
    return room;
  }
}
