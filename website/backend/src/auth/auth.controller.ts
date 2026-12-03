import { Body, Controller, Delete, Post, Req, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service';
import { LoginDto, VerifyDto } from './dto/login.dto';
import { LpnuAuthGuard, AuthedRequest } from './lpnu-auth.guard';
import { RateLimitGuard } from '../common/rate-limit.guard';
import { config } from '../config';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @UseGuards(new RateLimitGuard(config.auth.loginRateLimit, 60_000))
  @Post('login')
  async login(@Req() req: any, @Body() dto: LoginDto) {
    if (dto.idToken) return this.auth.loginWithIdToken(dto.idToken);
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip;
    return this.auth.loginWithEmail(dto.email || '', ip);
  }

  /** OTP step 1: send a 6-digit code to the @lpnu.ua mailbox. */
  @UseGuards(new RateLimitGuard(config.auth.loginRateLimit, 60_000))
  @Post('request-code')
  async requestCode(@Req() req: any, @Body() dto: LoginDto) {
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip;
    return this.auth.requestEmailCode(dto.email || '', ip);
  }

  /** OTP step 2: verify code -> session. */
  @UseGuards(new RateLimitGuard(config.auth.loginRateLimit, 60_000))
  @Post('verify')
  async verify(@Body() dto: VerifyDto) {
    return this.auth.verifyEmailCode(dto.email || '', dto.code || '');
  }

  @UseGuards(LpnuAuthGuard)
  @Post('logout')
  async logout(@Req() req: AuthedRequest) {
    await this.auth.logout(req.sessionToken);
    return { ok: true };
  }

  /** GDPR Art. 17 — erasure. Sessions, conversations (if consented), and the account are deleted. */
  @UseGuards(LpnuAuthGuard)
  @Delete('me')
  async deleteMe(@Req() req: AuthedRequest) {
    await this.auth.logout(req.sessionToken);
    return this.auth.deleteMe(req.user.id);
  }
}
