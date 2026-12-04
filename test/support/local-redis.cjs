const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

async function startLocalRedis(context) {
  const port = await freePort();
  const child = spawn('redis-server', [
    '--bind', '127.0.0.1', '--port', String(port), '--save', '', '--appendonly', 'no',
  ]);
  const closed = once(child, 'close');
  void closed.catch(() => {});
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  };
  context.after(stop);
  let output = '';
  const ready = AbortSignal.timeout(5_000);
  await Promise.race([
    (async () => {
      while (!output.includes('Ready to accept connections')) {
        const [chunk] = await once(child.stdout, 'data', { signal: ready });
        output += chunk;
      }
    })(),
    closed.then(() => { throw new Error('The isolated redis-server exited before it was ready'); }),
  ]);
  return { url: 'redis://127.0.0.1:' + port, stop };
}

module.exports = { freePort, startLocalRedis };
