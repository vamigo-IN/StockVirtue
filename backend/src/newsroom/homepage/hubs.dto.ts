import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { MAX_HUB_CATEGORIES } from './hubs';

/** Category ids per section page, in the order they were put. */
export class HubCategoriesDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_HUB_CATEGORIES)
  @IsUUID('all', { each: true })
  markets?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_HUB_CATEGORIES)
  @IsUUID('all', { each: true })
  ipo?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_HUB_CATEGORIES)
  @IsUUID('all', { each: true })
  commodities?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_HUB_CATEGORIES)
  @IsUUID('all', { each: true })
  education?: string[];
}

export class UpdateHubsDto {
  /** The version the editor loaded (0 = never saved); stale saves get 409. */
  @IsInt()
  @Min(0)
  version!: number;

  @ValidateNested()
  @Type(() => HubCategoriesDto)
  hubs!: HubCategoriesDto;
}
