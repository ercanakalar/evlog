import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { productLanguage } from '../products/product-matcher';
import { IdeasQueryDto, MissingToListDto } from './dto/recipe.dto';
import { RecipeIdeasService } from './recipe-ideas.service';

/** Built-in recipes, in the app's language (Accept-Language), checked against what is at home. */
@ApiTags('recipes')
@ApiBearerAuth()
@Controller('recipe-ideas')
export class RecipeIdeasController {
  constructor(private readonly ideas: RecipeIdeasService) {}

  /** Built-in recipes that use something at home, what can be cooked now first. */
  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: IdeasQueryDto, @Headers('accept-language') language?: string) {
    return this.ideas.list(user.householdId, productLanguage(language), query.limit);
  }

  /** The household's recipes and built-in ones that use what this receipt bought. */
  @Get('for-receipt/:receiptId')
  forReceipt(
    @CurrentUser() user: AuthUser,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
    @Headers('accept-language') language?: string,
  ) {
    return this.ideas.forReceipt(receiptId, user.householdId, productLanguage(language));
  }

  @Get(':key')
  get(@CurrentUser() user: AuthUser, @Param('key') key: string, @Headers('accept-language') language?: string) {
    return this.ideas.get(key, user.householdId, productLanguage(language));
  }

  /** Save it as the household's own recipe (once; saving again returns that copy). */
  @Post(':key/save')
  save(@CurrentUser() user: AuthUser, @Param('key') key: string, @Headers('accept-language') language?: string) {
    return this.ideas.save(user, key, productLanguage(language));
  }

  /** Put what is missing on the first market list; skips what is already on one. */
  @Post(':key/shopping-list')
  @HttpCode(200)
  missingToList(
    @CurrentUser() user: AuthUser,
    @Param('key') key: string,
    @Body() dto: MissingToListDto,
    @Headers('accept-language') language?: string,
  ) {
    return this.ideas.missingToList(key, user.householdId, productLanguage(language), dto.newListName);
  }
}
