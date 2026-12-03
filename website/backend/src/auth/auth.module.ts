import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../database/entities/user.entity';
import { Session } from '../database/entities/session.entity';
import { VerificationCode } from '../database/entities/verification-code.entity';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { LpnuAuthGuard } from './lpnu-auth.guard';

@Module({
  imports: [TypeOrmModule.forFeature([User, Session, VerificationCode])],
  providers: [AuthService, LpnuAuthGuard],
  controllers: [AuthController],
  exports: [AuthService, LpnuAuthGuard],
})
export class AuthModule {}
