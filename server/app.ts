import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '../shared/contracts.js';
import { LOBBY_CAPACITY } from '../shared/world.js';
import { loadServerConfig, type ServerConfig } from './config.js';
import { createLogger } from './logger.js';
import { GameWorld, type GameWorldOptions } from './world.js';

export interface RealtimeServerOptions {
  config?: Partial<ServerConfig>;
  world?: GameWorldOptions;
}

export interface RealtimeServer {
  world: GameWorld;
  io: Server<ClientToServerEvents, ServerToClientEvents>;
  listen(port?: number, host?: string): Promise<AddressInfo>;
  close(): Promise<void>;
}

function sendHealth(
  request: IncomingMessage,
  response: ServerResponse,
  world: GameWorld,
): void {
  const body = JSON.stringify(world.getHealth());
  response.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') response.end();
  else response.end(body);
}

export function createRealtimeServer(options: RealtimeServerOptions = {}): RealtimeServer {
  const mergedConfig = { ...loadServerConfig(), ...options.config };
  const config: ServerConfig = {
    ...mergedConfig,
    lobbyCapacity: Math.min(
      LOBBY_CAPACITY,
      mergedConfig.maxPlayers,
      mergedConfig.lobbyCapacity,
    ),
  };
  const logger = createLogger(config.logLevel);
  let world: GameWorld;
  const httpServer = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://realtime.local').pathname;
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      (pathname === '/healthz' || pathname === '/api/healthz')
    ) {
      sendHealth(request, response, world);
      return;
    }
    response.writeHead(404, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(JSON.stringify({ error: 'not_found' }));
  });

  const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    path: '/socket.io/',
    serveClient: false,
    maxHttpBufferSize: 16 * 1024,
    perMessageDeflate: false,
    allowRequest: config.publicOrigin
      ? (request, callback) => {
          const origin = request.headers.origin;
          callback(null, origin === undefined || origin === config.publicOrigin);
        }
      : undefined,
    cors: config.publicOrigin
      ? { origin: config.publicOrigin, methods: ['GET', 'POST'] }
      : undefined,
  });
  world = new GameWorld(io, config, logger, options.world);
  io.on('connection', (socket) => world.attach(socket));

  const timer = setInterval(() => world.tick(), Math.max(1, 1_000 / config.snapshotHz));
  timer.unref();

  return {
    world,
    io,
    listen(port = config.port, host = '0.0.0.0') {
      return new Promise<AddressInfo>((resolve, reject) => {
        const onError = (error: Error): void => reject(error);
        httpServer.once('error', onError);
        httpServer.listen(port, host, () => {
          httpServer.off('error', onError);
          const address = httpServer.address();
          if (!address || typeof address === 'string') {
            reject(new Error('Realtime server did not expose a TCP address'));
            return;
          }
          logger.info('realtime_listening', {
            host: address.address,
            port: address.port,
            worldId: config.worldId,
          });
          resolve(address);
        });
      });
    },
    close() {
      clearInterval(timer);
      return new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
    },
  };
}
