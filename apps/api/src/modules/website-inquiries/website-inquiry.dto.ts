import { IsBoolean, IsEmail, IsISO8601, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * One form as the website sends it. The limits are the website's own (its lead.dto.ts), so
 * anything it accepted from a visitor is accepted here. A stricter rule on this side would
 * refuse a real enquiry on every retry.
 */
export class IntakeInquiryDto {
  @IsString() @IsNotEmpty() @MaxLength(100)
  externalId!: string;

  @IsString() @IsNotEmpty() @MaxLength(40)
  form!: string;

  @IsString() @MaxLength(200)
  name!: string;

  @IsEmail() @MaxLength(320)
  email!: string;

  @IsOptional() @IsString() @MaxLength(50)
  phone?: string;

  @IsOptional() @IsString() @MaxLength(5000)
  message?: string;

  @IsOptional() @IsString() @MaxLength(200)
  propertySlug?: string;

  @IsOptional() @IsString() @MaxLength(300)
  propertyName?: string;

  @IsOptional() @IsString() @MaxLength(100)
  unitLabel?: string;

  @IsOptional() @IsString() @MaxLength(100)
  buildingLabel?: string;

  @IsOptional() @IsObject()
  details?: Record<string, unknown>;

  @IsISO8601()
  submittedAt!: string;
}

export class AssignInquiryDto {
  @IsString() @IsNotEmpty()
  projectId!: string;

  /** Send later enquiries about the same website property to this project too. */
  @IsOptional() @IsBoolean()
  remember?: boolean;
}
