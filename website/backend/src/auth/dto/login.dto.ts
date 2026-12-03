import { IsEmail, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';

export class LoginDto {
  @ValidateIf((o) => !o.idToken)
  @IsEmail()
  email?: string;

  @ValidateIf((o) => !o.email)
  @IsString()
  @MaxLength(8192)
  idToken?: string;
}

export class VerifyDto {
  @IsEmail()
  email: string;

  @IsString()
  @MaxLength(8)
  code: string;
}
