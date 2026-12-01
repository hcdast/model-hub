import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, Equals, IsArray, IsBoolean, IsDefined, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { PublishMode, TargetInput } from '../social.types';
export class SocialSourceDto {
  @IsIn(['workflow', 'short-drama']) kind!: 'workflow' | 'short-drama';
  @IsString() @MaxLength(128) id!: string;
  @IsOptional() @IsInt() @Min(0) revision?: number;
}
export class SocialContentDto {
  @IsString() @MaxLength(1000) title!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(9) @ArrayUnique() @IsUUID('4', { each: true }) assetIds!: string[];
  @IsOptional() @IsUUID('4') coverAssetId?: string;
  @IsBoolean() aiGenerated!: boolean;
  @IsBoolean() rightsConfirmed!: boolean;
  @IsBoolean() aiLabelConfirmed!: boolean;
  @IsOptional() @ValidateNested() @Type(() => SocialSourceDto) source?: SocialSourceDto;
}
export class SocialDraftDto {
  @IsDefined() @ValidateNested() @Type(() => SocialContentDto) content!: SocialContentDto;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => SocialTargetDto) targets?: SocialTargetDto[];
}
export class SocialUpdateDto extends SocialDraftDto {
  @IsInt() @Min(0) revision!: number;
}
export class SocialTargetDto implements TargetInput {
  @IsUUID('4') accountId!: string;
  @IsIn(['direct', 'platform_confirm']) mode!: PublishMode;
  @IsString() @MinLength(1) @MaxLength(1000) title!: string;
  @IsOptional() @IsISO8601({ strict: true }) scheduledAt?: string;
  @IsString() @MaxLength(80) timezone!: string;
}
export class SocialPreflightDto {
  @IsInt() @Min(0) revision!: number;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => SocialTargetDto) targets!: SocialTargetDto[];
}
export class SocialConfirmDto extends SocialPreflightDto {
  @Equals(true) accepted!: boolean;
}
export class SocialListDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10000) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) pageSize = 20;
}
export class SocialAuthorizationDto {
  @IsOptional() @IsUUID('4') accountId?: string;
}
export class SocialRemarkDto { @IsString() @MaxLength(100) remark!: string }
export class SocialControlDto {
  @IsString() @MaxLength(100) key!: string;
  @IsBoolean() paused!: boolean;
}
export class SocialResolveDto {
  @IsString() @MinLength(1) @MaxLength(512) remoteId!: string;
}
