import { createRealtimeServer } from './app.js';

const service = createRealtimeServer();
await service.listen();

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await service.close();
  process.exit(0);
}

process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
