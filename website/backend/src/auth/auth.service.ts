import { Injectable, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, MoreThan } from 'typeorm';
import { createHash, randomBytes, createPublicKey, verify as cryptoVerify } from 'crypto';
import { User } from '../database/entities/user.entity';
import { Session } from '../database/entities/session.entity';
import { config } from '../config';

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})$/;

export function checkLpnuEmail(email: string): string {
  const m = EMAIL_RE.exec((email || '').trim());
  if (!m) throw new BadRequestException('Invalid email format');
  const domain = m[1].toLowerCase();
  if (!config.auth.allowedDomains.includes(domain)) {
    throw new UnauthorizedException(
      `Access restricted: only accounts @${config.auth.allowedDomains.join(' , @')} are allowed`,
    );
  }
  return (email || '').trim().toLowerCase();
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

interface Jwk { kid?: string; kty?: string; n?: string; e?: string; [k: string]: unknown }

/** Cached JWKS to avoid an unauthenticated remote fetch per login (rate-limit friendly). */
let jwksCache: { keys: Jwk[]; fetchedAt: number } | null = null;
const JWKS_TTL_MS = 5 * 60 * 1000;

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(Session) private sessions: Repository<Session>,
  ) {}

  /** Dev mode (AUTH_DEV_MODE=true AND non-production AND loopback client): email + domain check only. */
  async loginWithEmail(email: string, clientIp?: string) {
    const loopback = !clientIp || clientIp === '127.0.0.1' || clientIp === '::1' || clientIp === '::ffff:127.0.0.1';
    if (!config.auth.devModeAllowEmail || config.nodeEnv === 'production' || !loopback) {
      throw new UnauthorizedException('Dev email login is disabled. Use OIDC id_token.');
    }
    console.warn('[auth] DEV email login used — never enable in production');
    const valid = checkLpnuEmail(email);
    return this.createSessionFor(valid);
  }

  /** Production: verify an OIDC ID token (RS256) from the LPNU IdP, then check the domain. */
  async loginWithIdToken(idToken: string) {
    if (!config.auth.oidcIssuer || !config.auth.oidcJwksUrl) {
      throw new BadRequestException('OIDC is not configured (OIDC_ISSUER / OIDC_JWKS_URL)');
    }
    const parts = idToken.split('.');
    if (parts.length !== 3) throw new UnauthorizedException('Malformed ID token');
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    if (payload.iss !== config.auth.oidcIssuer) throw new UnauthorizedException('Invalid issuer');
    if (config.auth.oidcAudience && payload.aud !== config.auth.oidcAudience) {
      throw new UnauthorizedException('Invalid audience');
    }
    if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now()) {
      throw new UnauthorizedException('Token expired');
    }
    if (payload.email_verified !== true) throw new UnauthorizedException('Email not verified by IdP');

    const now = Date.now();
    if (!jwksCache || now - jwksCache.fetchedAt > JWKS_TTL_MS) {
      const jwks: any = await fetch(config.auth.oidcJwksUrl).then((r) => r.json());
      jwksCache = { keys: jwks.keys as Jwk[], fetchedAt: now };
    }
    const jwk: Jwk | undefined = jwksCache.keys.find((k) => k.kid === header.kid);
    if (!jwk || !jwk.n || !jwk.e) throw new UnauthorizedException('Unknown signing key');
    const key = createPublicKey({ key: jwk as unknown as import('crypto').JsonWebKey, format: 'jwk' });
    const ok = cryptoVerify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      key,
      Buffer.from(parts[2], 'base64url'),
    );
    if (!ok) throw new UnauthorizedException('Invalid token signature');

    const email = checkLpnuEmail(payload.email);
    return this.createSessionFor(email);
  }

  private async createSessionFor(email: string) {
    let user = await this.users.findOne({ where: { email } });
    if (!user) {
      user = this.users.create({ email });
    }
    user.lastLoginAt = new Date();
    await this.users.save(user);

    const token = randomBytes(32).toString('base64url');
    const session = this.sessions.create({
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + config.auth.sessionTtlSec * 1000),
    });
    await this.sessions.save(session);
    return { sessionToken: token, email: user.email, ttlSec: config.auth.sessionTtlSec };
  }

  async validateToken(token: string): Promise<User> {
    const session = await this.sessions.findOne({
      where: { tokenHash: hashToken(token), expiresAt: MoreThan(new Date()) },
      relations: ['user'],
    });
    if (!session) throw new UnauthorizedException('Invalid or expired session');
    return session.user;
  }

  async logout(token: string): Promise<void> {
    await this.sessions.delete({ tokenHash: hashToken(token) });
  }

  /** GDPR Art. 17 erasure: hard-delete the account and everything linked to it. */
  async deleteMe(userId: string): Promise<{ deleted: boolean }> {
    await this.users.delete({ id: userId }); // cascades sessions/conversations/messages
    return { deleted: true };
  }
}
