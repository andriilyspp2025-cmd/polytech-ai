import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { config } from './config';
import { User } from './database/entities/user.entity';
import { Session } from './database/entities/session.entity';
import { Conversation } from './database/entities/conversation.entity';
import { Message } from './database/entities/message.entity';
import { AuditLog } from './database/entities/audit-log.entity';
import { VerificationCode } from './database/entities/verification-code.entity';
import { AuthModule } from './auth/auth.module';
import { ChatModule } from './chat/chat.module';
import { RagModule } from './rag/rag.module';
import { HealthController } from './health/health.controller';
import { PqcController } from './pqc/pqc.controller';
import { AuditInterceptor } from './common/audit.interceptor';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: config.db.host,
      port: config.db.port,
      username: config.db.username,
      password: config.db.password,
      database: config.db.database,
      entities: [User, Session, Conversation, Message, AuditLog, VerificationCode],
      synchronize: config.db.synchronize,
      logging: false,
    }),
    TypeOrmModule.forFeature([AuditLog]),
    RagModule,
    AuthModule,
    ChatModule,
  ],
  controllers: [HealthController, PqcController],
  providers: [{ provide: APP_INTERCEPTOR, useClass: AuditInterceptor }],
})
export class AppModule {}
