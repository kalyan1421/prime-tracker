import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export const UPLOAD_KINDS = ['image', 'model', 'document'] as const;

export class WebsiteUploadDto {
  /** e.g. `properties/riverbend/model`. The website checks it again. */
  @IsString() @MaxLength(200) @Matches(/^[a-z0-9][a-z0-9/_-]*$/i)
  folder!: string;
}

export class UpdateWebsiteLeadDto {
  @IsOptional() @IsIn(['new', 'read', 'contacted', 'qualified', 'closed'])
  status?: string;

  /** false moves an enquiry the spam checks caught into the inbox. */
  @IsOptional() @IsBoolean()
  spam?: boolean;
}

export class HandOverDto {
  @IsString() @IsNotEmpty()
  userId!: string;
}
