import { gaxios, OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { AppError } from '../utils/AppError.util';

const claims = z.object({
  sub: z.string().min(1),
  email: z.email().transform((email) => email.toLowerCase()),
  email_verified: z.literal(true),
  name: z.string().trim().min(1).max(100),
  picture: z.url({ protocol: /^https$/ }).optional(),
  exp: z.number().int().positive(),
});

export type GoogleIdentity = { googleId: string; email: string; name: string; avatarUrl: string | null };
export type VerifyGoogleIdentity = (idToken: string) => Promise<GoogleIdentity>;

export function createGoogleVerifier(clientId: string): VerifyGoogleIdentity {
  const client = new OAuth2Client({ clientId });

  return async (idToken) => {
    let payload: unknown;
    try {
      const ticket = await client.verifyIdToken({ idToken, audience: clientId });
      payload = ticket.getPayload();
    } catch (error) {
      if (error instanceof gaxios.GaxiosError) throw new Error('Google signing keys are unavailable');
      throw new AppError('UNAUTHENTICATED');
    }

    const verified = claims.safeParse(payload);
    if (!verified.success || verified.data.exp <= Date.now() / 1_000) {
      throw new AppError('UNAUTHENTICATED');
    }
    const { sub, email, name, picture } = verified.data;
    return { googleId: sub, email, name, avatarUrl: picture ?? null };
  };
}
