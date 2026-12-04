import { setTimeout } from 'node:timers/promises';
import { createClient } from 'redis';

export function createRedisConnection(url: string) {
  const client = createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: 5_000, socketTimeout: 10_000 },
    pingInterval: 5_000,
    commandsQueueMaxLength: 1_000,
  });
  client.on('error', () => console.error('Redis connection error'));

  async function sendCommand<T>(args: string[]): Promise<T> {
    // node-redis aborts queued commands. The race also bounds time spent waiting
    // for a command Redis has already received.
    const timeout = new AbortController();
    try {
      return await Promise.race([
        client.sendCommand<T>(args, { abortSignal: timeout.signal }),
        setTimeout(2_000, undefined, { signal: timeout.signal, ref: false }).then(() => {
          throw new Error('Redis command timed out');
        }),
      ]);
    } finally {
      timeout.abort();
    }
  }

  return {
    client,
    connect: () => client.connect(),
    async ping() {
      return client.isReady && await sendCommand<string>(['PING']) === 'PONG';
    },
    sendCommand,
    close() {
      if (client.isOpen) client.destroy();
    },
  };
}
