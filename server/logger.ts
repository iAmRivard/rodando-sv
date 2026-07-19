import type { ServerConfig } from './config.js';

const priorities = {
  silent: 100,
  error: 40,
  warn: 30,
  info: 20,
  debug: 10,
} as const;

export interface Logger {
  error(message: string, details?: Record<string, unknown>): void;
  warn(message: string, details?: Record<string, unknown>): void;
  info(message: string, details?: Record<string, unknown>): void;
  debug(message: string, details?: Record<string, unknown>): void;
}

export function createLogger(level: ServerConfig['logLevel']): Logger {
  function write(
    entryLevel: Exclude<ServerConfig['logLevel'], 'silent'>,
    message: string,
    details?: Record<string, unknown>,
  ): void {
    if (priorities[entryLevel] < priorities[level]) return;
    const payload = JSON.stringify({
      level: entryLevel,
      time: new Date().toISOString(),
      message,
      ...details,
    });
    if (entryLevel === 'error') {
      console.error(payload);
    } else if (entryLevel === 'warn') {
      console.warn(payload);
    } else {
      console.log(payload);
    }
  }

  return {
    error: (message, details) => write('error', message, details),
    warn: (message, details) => write('warn', message, details),
    info: (message, details) => write('info', message, details),
    debug: (message, details) => write('debug', message, details),
  };
}
