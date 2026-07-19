import { describe, expect, it } from 'vitest';
import { createRoomCode, RoomDirectory } from '../../server/rooms.js';

describe('public room directory', () => {
  it('creates deterministic eight-character base32 codes', () => {
    expect(createRoomCode(new Uint8Array([0, 0, 0, 0, 0]))).toBe('22222222');
    expect(createRoomCode(new Uint8Array([255, 255, 255, 255, 255]))).toBe('ZZZZZZZZ');
  });

  it('fills the most occupied room first and counts reservations as occupied', () => {
    const codes = ['22222222', '33333333'];
    const rooms = new RoomDirectory('test', {
      capacity: 2,
      codeFactory: () => codes.shift() ?? '44444444',
      now: () => 100,
    });
    const first = rooms.resolve();
    expect(first.kind).toBe('resolved');
    if (first.kind !== 'resolved') return;
    rooms.activate(first.room, 'p1');

    const same = rooms.resolve();
    expect(same).toMatchObject({ kind: 'resolved', room: { code: '22222222' } });
    if (same.kind !== 'resolved') return;
    rooms.activate(same.room, 'p2');
    expect(rooms.resolve('22222222').kind).toBe('full');

    const second = rooms.resolve();
    expect(second).toMatchObject({ kind: 'resolved', room: { code: '33333333' } });
    rooms.detach(first.room, 'p1');
    rooms.release(first.room, 'p2');
    expect(rooms.occupancy(first.room)).toBe(1);
    expect(rooms.resolve()).toMatchObject({ kind: 'resolved', room: { code: '22222222' } });
  });

  it('keeps exact invite errors distinct and destroys empty rooms', () => {
    const rooms = new RoomDirectory('test', {
      capacity: 1,
      codeFactory: () => 'ABCDEFGH',
    });
    expect(rooms.resolve('ZZZZZZZZ').kind).toBe('not-found');
    const resolved = rooms.resolve();
    if (resolved.kind !== 'resolved') throw new Error('room not created');
    rooms.activate(resolved.room, 'p1');
    expect(rooms.resolve('ABCDEFGH').kind).toBe('full');
    rooms.release(resolved.room, 'p1');
    expect(rooms.size).toBe(0);
  });

  it('retries invalid and colliding code factories', () => {
    const codes = ['invalid!', 'ABCDEFGH', 'ABCDEFGH', 'BCDEFGHJ'];
    const rooms = new RoomDirectory('test', {
      capacity: 1,
      codeFactory: () => codes.shift() ?? 'CDEFGHJK',
    });
    const first = rooms.resolve();
    if (first.kind !== 'resolved') throw new Error('first room not created');
    rooms.activate(first.room, 'p1');
    const second = rooms.resolve();
    expect(second).toMatchObject({ kind: 'resolved', room: { code: 'BCDEFGHJ' } });
  });
});
