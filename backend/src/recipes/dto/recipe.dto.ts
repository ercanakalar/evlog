import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** Blank text clears the field. */
const blankToNull = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);

export class IngredientDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  /** As the user writes it: "3", "200 g", "1 cup". */
  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(40)
  amount?: string | null;

  /** Nice to have: a recipe missing only these can still be cooked. */
  @IsOptional()
  @IsBoolean()
  optional?: boolean;
}

export class CreateRecipeDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99)
  servings?: number | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(5000)
  steps?: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => IngredientDto)
  ingredients: IngredientDto[];
}

export class UpdateRecipeDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  /** null clears it. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99)
  servings?: number | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(5000)
  steps?: string | null;

  /** Replaces every ingredient when present. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => IngredientDto)
  ingredients?: IngredientDto[];
}

export class MissingToListDto {
  /** Name for the market list made if the household has none (in the app's language). */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  newListName?: string;
}

export class IdeasQueryDto {
  /** At most this many (default 20). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit?: number;
}
