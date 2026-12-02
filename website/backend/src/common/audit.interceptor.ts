import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Observable, tap } from 'rxjs';
import { AuditLog } from '../database/entities/audit-log.entity';

/**
 * Aggregate-only audit logging: route, status, latency. Never request/response
 * bodies (privacy: LOG_BODIES/LOG_QUERIES must stay false in production).
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(@InjectRepository(AuditLog) private readonly audit: Repository<AuditLog>) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest();
    const t0 = Date.now();
    return next.handle().pipe(
      tap(() => {
        const res = ctx.switchToHttp().getResponse();
        this.audit
          .save(
            this.audit.create({
              route: `${req.method} ${req.route?.path || req.url?.split('?')[0]}`,
              status: res.statusCode,
              latencyMs: Date.now() - t0,
            }),
          )
          .catch(() => void 0);
      }),
    );
  }
}
