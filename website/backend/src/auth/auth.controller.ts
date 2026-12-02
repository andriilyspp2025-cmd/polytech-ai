import { Body, Controller, Delete, Post, Req, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { LpnuAuthGuard, AuthedRequest } from './lpnu-auth.guard';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  async login(@Body() dto: LoginDto) {
    if (dto.idToken) return this.auth.loginWithIdToken(dto.idToken);
    return this.auth.loginWithEmail(dto.email || '');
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
