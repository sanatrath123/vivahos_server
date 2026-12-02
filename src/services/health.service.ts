export type HealthProbes = {
  mongodb: () => Promise<boolean>;
  redis: () => Promise<boolean>;
};

export type HealthData = {
  status: 'OK';
  uptimeSeconds: number;
  timestampUtc: string;
  services: { mongodb: 'CONNECTED'; redis: 'CONNECTED' };
};

async function isConnected(probe: () => Promise<boolean>) {
  try {
    return await probe();
  } catch {
    return false;
  }
}

export async function checkHealth(probes: HealthProbes): Promise<HealthData | null> {
  const [mongodb, redis] = await Promise.all([isConnected(probes.mongodb), isConnected(probes.redis)]);
  if (!mongodb || !redis) return null;

  return {
    status: 'OK',
    uptimeSeconds: Math.floor(process.uptime()),
    timestampUtc: new Date().toISOString(),
    services: { mongodb: 'CONNECTED', redis: 'CONNECTED' },
  };
}
