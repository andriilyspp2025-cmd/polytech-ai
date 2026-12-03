import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { User } from '../database/entities/user.entity';

export interface AuthedRequest extends Request {
  user: User;
  sessionToken: string;
}

/** Requires a valid session (Bearer token or polytech_session cookie). @lpnu.ua accounts only. */
@Injectable()
export class LpnuAuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string = req.headers['authorization'] || '';
    const cookie: string = req.cookies?.polytech_session || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : cookie;
    if (!token) throw new UnauthorizedException('Missing session. Sign in with your @lpnu.ua account.');
    const user = await this.auth.validateToken(token);
    req.user = user;
    req.sessionToken = token;
    return true;
  }
}
