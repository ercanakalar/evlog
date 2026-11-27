import { Module } from '@nestjs/common';
import { RecipeIdeasController } from './recipe-ideas.controller';
import { RecipeIdeasService } from './recipe-ideas.service';
import { RecipesController } from './recipes.controller';
import { RecipesService } from './recipes.service';

@Module({
  controllers: [RecipesController, RecipeIdeasController],
  providers: [RecipesService, RecipeIdeasService],
})
export class RecipesModule {}
