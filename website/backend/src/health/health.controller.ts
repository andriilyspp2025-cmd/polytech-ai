import { Controller, Get } from '@nestjs/common';
import { RagService } from '../rag/rag.service';
import { config } from '../config';

@Controller()
export class HealthController {
  constructor(private readonly rag: RagService) {}

  @Get('health')
  health() {
    return { status: 'ok', name: 'Polytech AI backend', rag: this.rag.stats, time: new Date().toISOString() };
  }

  @Get('sources')
  sources() {
    return { sources: this.rag.allSources() };
  }

  @Get('privacy')
  privacy() {
    return {
      data_collected: ['@lpnu.ua email (access control only)'],
      e2e_prompt_encryption:
        'hybrid PQC v2: ML-KEM-768 (FIPS 203) + HKDF-SHA256 + AES-256-GCM, responses signed with ML-DSA-65 (FIPS 204); v1 AES-256-GCM fallback',
      conversations_stored_by_default: false,
      conversations_stored_only_with_consent: true,
      queries_logged: config.privacy.logQueries,
      bodies_logged: config.privacy.logBodies,
      retention_days: config.privacy.retentionDays,
      audit_log: 'aggregate only (route/status/latency), no content',
      allowed_domains: config.auth.allowedDomains,
      erasure: 'DELETE /auth/me (hard delete of account + sessions + consented data)',
      legislation: ['GDPR (EU)', "Закон України «Про захист персональних даних»"],
    };
  }
}
