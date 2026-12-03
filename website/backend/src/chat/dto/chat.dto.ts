import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class EncBlobDto {
  @IsString() @MaxLength(64) iv: string;
  @IsString() @MaxLength(64) tag: string;
  @IsString() @MaxLength(200000) ct: string;
}

export class HistoryMessageDto {
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  @IsString()
  @MaxLength(8000)
  content: string;
}

export class PqcDto {
  /** KEM algorithm identifier — only ML-KEM-768 (FIPS 203) is accepted. */
  @IsIn(['ML-KEM-768'])
  alg: string;

  /** base64 ML-KEM-768 ciphertext produced by encapsulating to the server KEM public key. */
  @IsString()
  @MaxLength(4000)
  ct: string;
}

export class ChatDto {
  /** Plaintext prompt (rejected when E2E_ENFORCE=true). Prefer `enc`. */
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  message?: string;

  /** E2E-encrypted prompt: AES-256-GCM under HKDF(sessionToken) (v1) or the hybrid PQC v2 key. */
  @IsOptional()
  @ValidateNested()
  @Type(() => EncBlobDto)
  enc?: EncBlobDto;

  /** Post-quantum v2: ML-KEM-768 ciphertext — with `enc` it switches to the hybrid PQC key. */
  @IsOptional()
  @ValidateNested()
  @Type(() => PqcDto)
  pqc?: PqcDto;

  /** Optional client-encrypted blob stored verbatim when history saving is on. */
  @IsOptional()
  @ValidateNested()
  @Type(() => EncBlobDto)
  storeEnc?: EncBlobDto;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => HistoryMessageDto)
  history?: HistoryMessageDto[];

  @IsOptional()
  @IsIn(['uk', 'en'])
  lang?: 'uk' | 'en';
}

export class SettingsDto {
  @IsOptional()
  saveHistory?: boolean;
}
