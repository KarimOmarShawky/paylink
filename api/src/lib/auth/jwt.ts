import jwt from 'jsonwebtoken';
import { env } from '../config/env';

// What we put inside the token. Keep it small: identity + role only,
// never passwords or personal data.
export interface TokenPayload {
  sub: string; // user id
  role: string;
}

export function signAccessToken(user: {
  id: string;
  role: string;
}): string {
  const payload: TokenPayload = { sub: user.id, role: user.role };

  return jwt.sign(payload, env.jwt.secret, {
    expiresIn: env.jwt.expiresIn as jwt.SignOptions['expiresIn'],
  });
}

// Throws when the token is invalid or expired; the auth middleware
// turns that into a 401 response.
export function verifyAccessToken(token: string): TokenPayload {
  const decoded = jwt.verify(token, env.jwt.secret);

  if (typeof decoded === 'string' || !decoded.sub || !decoded.role) {
    throw new Error('Invalid token payload');
  }

  return { sub: String(decoded.sub), role: String(decoded.role) };
}
