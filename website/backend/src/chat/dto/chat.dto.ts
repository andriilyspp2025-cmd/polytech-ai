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

export class ChatDto {
  /** Plaintext prompt (rejected when E2E_ENFORCE=true). Prefer `enc`. */
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  message?: string;

  /** E2E-encrypted prompt: AES-256-GCM under HKDF(sessionToken). */
  @IsOptional()
  @ValidateNested()
  @Type(() => EncBlobDto)
  enc?: EncBlobDto;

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
