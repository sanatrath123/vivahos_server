const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { resolve } = require('node:path');
const { mongo } = require('mongoose');
const { freePort } = require('./local-redis.cjs');

async function startLocalMongoReplica(context, executable) {
  const directory = await mkdtemp(resolve('dist', '.onboarding-mongo-'));
  const port = await freePort();
  const address = '127.0.0.1:' + port;
  const name = 'onboarding_test';
  const child = spawn(executable, [
    '--bind_ip', '127.0.0.1', '--port', String(port), '--dbpath', directory, '--replSet', name,
  ]);
  const closed = once(child, 'close');
  void closed.catch(() => {});
  context.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
    await rm(directory, { recursive: true, force: true });
  });

  const deadline = AbortSignal.timeout(8_000);
  await Promise.race([
    (async () => {
      let output = '';
      while (!output.includes('Waiting for connections')) {
        const [chunk] = await once(child.stdout, 'data', { signal: deadline });
        output = (output + chunk).slice(-16_384);
      }
      child.stdout.resume();
    })(),
    closed.then(() => { throw new Error('Isolated MongoDB exited before it was ready'); }),
  ]);

  const direct = new mongo.MongoClient(`mongodb://${address}/?directConnection=true`, { serverSelectionTimeoutMS: 5_000 });
  try {
    await direct.db('admin').command({
      replSetInitiate: { _id: name, members: [{ _id: 0, host: address }] },
    }, { signal: deadline });
  } finally {
    await direct.close();
  }
  return `mongodb://${address}/?replicaSet=${name}`;
}

module.exports = { startLocalMongoReplica };
