import { createConnection } from 'mongoose';
import { setTimeout } from 'node:timers/promises';

export const MONGODB_DATABASE_NAME = 'VivahOS';

export function createMongoConnection(uri: string) {
  const connection = createConnection();
  connection.on('error', () => console.error('MongoDB connection error'));

  return {
    connection,
    async connect(signal: AbortSignal) {
      while (!signal.aborted) {
        try {
          await connection.openUri(uri, {
            dbName: MONGODB_DATABASE_NAME,
            serverSelectionTimeoutMS: 5_000,
            bufferCommands: false,
          });
          // After the first successful connection the driver manages reconnection.
          return;
        } catch {
          try {
            await setTimeout(5_000, undefined, { signal });
          } catch (error) {
            if (!signal.aborted) throw error;
          }
        }
      }
    },
    async ping() {
      if (connection.readyState !== 1 || !connection.db) return false;
      const reply = await connection.db.command({ ping: 1 }, { signal: AbortSignal.timeout(2_000) });
      return reply.ok === 1;
    },
    close: () => connection.close(),
  };
}
