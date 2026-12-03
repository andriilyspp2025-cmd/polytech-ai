import { Controller, Get } from '@nestjs/common';
import { getServerKeys, publicKeysJson } from '../common/pqc';

/**
 * Public post-quantum keys for the E2E v2 handshake:
 * ML-KEM-768 (FIPS 203) KEM public key + ML-DSA-65 (FIPS 204) signature public key.
 * Secret keys never leave the server (env PQC_KEM_SK / PQC_SIG_SK or in-memory).
 */
@Controller('pqc')
export class PqcController {
  @Get('keys')
  keys() {
    return publicKeysJson(getServerKeys());
  }
}
