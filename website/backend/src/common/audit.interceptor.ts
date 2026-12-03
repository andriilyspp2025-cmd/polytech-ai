import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Observable, tap, catchError } from 'rxjs';
import { AuditLog } from '../database/entities/audit-log.entity';

/**
 * Aggregate-only audit logging: route, status, latency. Never request/response
 * bodies. Records BOTH success and error responses (incl. 401 guard rejections).
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(@InjectRepository(AuditLog) private readonly audit: Repository<AuditLog>) {}

  private record(route: string, status: number, latencyMs: number) {
    this.audit
      .save(this.audit.create({ route, status, latencyMs: Math.max(0, Math.round(latencyMs)) }))
      .catch(() => void 0);
  }

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest();
    const res = ctx.switchToHttp().getResponse();
    const route = `${req.method} ${req.route?.path || req.url?.split('?')[0]}`;
    const t0 = Date.now();
    return next.handle().pipe(
      tap(() => this.record(route, res.statusCode, Date.now() - t0)),
      catchError((err) => {
        this.record(route, err?.status || 500, Date.now() - t0);
        throw err;
      }),
    );
  }
}
