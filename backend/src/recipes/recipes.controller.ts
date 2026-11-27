import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { CreateRecipeDto, MissingToListDto, UpdateRecipeDto } from './dto/recipe.dto';
import { RecipesService } from './recipes.service';

/** The household's recipes, each ingredient checked against what is at home. */
@ApiTags('recipes')
@ApiBearerAuth()
@Controller('recipes')
export class RecipesController {
  constructor(private readonly recipes: RecipesService) {}

  /** Every recipe, what can be cooked with what is at home first. */
  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.recipes.list(user.householdId);
  }

  @Get(':recipeId')
  get(@CurrentUser() user: AuthUser, @Param('recipeId', ParseUUIDPipe) recipeId: string) {
    return this.recipes.get(recipeId, user.householdId);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateRecipeDto) {
    return this.recipes.create(user, dto);
  }

  @Patch(':recipeId')
  update(
    @CurrentUser() user: AuthUser,
    @Param('recipeId', ParseUUIDPipe) recipeId: string,
    @Body() dto: UpdateRecipeDto,
  ) {
    return this.recipes.update(recipeId, user.householdId, dto);
  }

  @Delete(':recipeId')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('recipeId', ParseUUIDPipe) recipeId: string) {
    return this.recipes.remove(recipeId, user.householdId);
  }

  /** Put what is missing on the first market list (made if there is none); skips what is already on one. */
  @Post(':recipeId/shopping-list')
  @HttpCode(200)
  missingToList(
    @CurrentUser() user: AuthUser,
    @Param('recipeId', ParseUUIDPipe) recipeId: string,
    @Body() dto: MissingToListDto,
  ) {
    return this.recipes.missingToList(recipeId, user.householdId, dto.newListName);
  }
}
