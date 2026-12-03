import { CanActivate, ExecutionContext, Injectable, HttpException, HttpStatus } from '@nestjs/common';

/**
 * Simple in-memory fixed-window rate limiter (per IP + route group).
 * Protects /auth/login (credential probing / JWKS-fetch abuse) and /chat.
 * For multi-instance prod, swap for a Redis-backed limiter.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private static buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || 'unknown';
    const route = req.route?.path || req.url;
    const key = `${ip}:${route}`;
    const now = Date.now();
    let b = RateLimitGuard.buckets.get(key);
    if (!b || b.resetAt < now) {
      b = { count: 0, resetAt: now + this.windowMs };
      RateLimitGuard.buckets.set(key, b);
    }
    b.count++;
    if (b.count > this.limit) {
      throw new HttpException('Too many requests. Спробуйте пізніше.', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
