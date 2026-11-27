import { Injectable, NotFoundException } from '@nestjs/common';
import type { Member } from '../common/decorators/current-user.decorator';
import { DAY_MS } from '../common/utils/normalize';
import { Prisma } from '../generated/prisma/client';
import { addRunOut } from '../lists/run-out';
import { PrismaService } from '../prisma/prisma.service';
import { catalogRecipe } from './catalog/catalog';
import { CreateRecipeDto, IngredientDto, UpdateRecipeDto } from './dto/recipe.dto';
import { byRecommendation, pantryChecker, summarize, type Pantry, type PantryCheck } from './recipe-match';

/** A shelf product that never goes off counts as at home for this long after it was bought. */
const NO_EXPIRY_DAYS = 30;

const recipeSelect = {
  id: true,
  name: true,
  servings: true,
  steps: true,
  createdAt: true,
  updatedAt: true,
  addedBy: { select: { id: true, fullName: true } },
  catalogKey: true,
  ingredients: {
    select: { id: true, name: true, amount: true, optional: true },
    orderBy: { position: 'asc' },
  },
} satisfies Prisma.RecipeSelect;

type RecipeRow = Prisma.RecipeGetPayload<{ select: typeof recipeSelect }>;

/** Start of today in UTC; countdowns are whole days. */
const today = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};

/**
 * The names to look an ingredient up by: a recipe saved from a built-in one
 * keeps the other language's name of each ingredient it still has, so
 * "Yumurta" finds "Eggs" at home.
 */
const namesOf = (recipe: RecipeRow) => {
  const original = recipe.catalogKey ? catalogRecipe(recipe.catalogKey) : undefined;
  return (name: string): string | string[] => {
    const same = name.toLocaleLowerCase('tr-TR');
    const known = original?.ingredients.find((i) => i.names.some((n) => n.toLocaleLowerCase('tr-TR') === same));
    return known ? [...known.names] : name;
  };
};

/** Each ingredient with whether it is at home, and the recipe's totals. */
export const withChecks = (recipe: RecipeRow, check: PantryCheck) => {
  const names = namesOf(recipe);
  const ingredients = recipe.ingredients.map((i) => ({ ...i, ...check(names(i.name)) }));
  return { ...recipe, ingredients, ...summarize(ingredients) };
};

const ingredientRows = (ingredients: IngredientDto[]) =>
  ingredients.map((i, position) => ({
    position,
    name: i.name,
    amount: i.amount ?? null,
    optional: i.optional ?? false,
  }));

/**
 * The household's recipes. Each ingredient is checked against what is at
 * home (at-home counts, then the shelf), so the list doubles as suggestions:
 * what can be cooked now comes first, and what is missing can go on the
 * market list in one tap.
 */
@Injectable()
export class RecipesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Every recipe, best suggestion first. Pass `check` to reuse a pantry already loaded. */
  async list(householdId: string, check?: PantryCheck) {
    const recipes = await this.prisma.recipe.findMany({
      where: { householdId },
      select: recipeSelect,
    });
    if (recipes.length === 0) return [];
    const checker = check ?? pantryChecker(await this.pantry(householdId));
    return recipes.map((r) => withChecks(r, checker)).sort(byRecommendation);
  }

  async get(recipeId: string, householdId: string) {
    const [recipe, pantry] = await Promise.all([
      this.prisma.recipe.findFirst({
        where: { id: recipeId, householdId },
        select: recipeSelect,
      }),
      this.pantry(householdId),
    ]);
    if (!recipe) throw new NotFoundException('Recipe not found');
    return withChecks(recipe, pantryChecker(pantry));
  }

  async create({ id: userId, householdId }: Member, dto: CreateRecipeDto) {
    const recipe = await this.prisma.recipe.create({
      data: {
        householdId,
        userId,
        name: dto.name,
        servings: dto.servings ?? null,
        steps: dto.steps ?? null,
        ingredients: { create: ingredientRows(dto.ingredients) },
      },
    });
    return this.get(recipe.id, householdId);
  }

  async update(recipeId: string, householdId: string, dto: UpdateRecipeDto) {
    await this.own(recipeId, householdId);
    await this.prisma.$transaction(async (tx) => {
      await tx.recipe.update({
        where: { id: recipeId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.servings !== undefined ? { servings: dto.servings } : {}),
          ...(dto.steps !== undefined ? { steps: dto.steps } : {}),
        },
      });
      if (dto.ingredients) {
        await tx.recipeIngredient.deleteMany({ where: { recipeId } });
        await tx.recipeIngredient.createMany({
          data: ingredientRows(dto.ingredients).map((row) => ({
            ...row,
            recipeId,
          })),
        });
      }
    });
    return this.get(recipeId, householdId);
  }

  async remove(recipeId: string, householdId: string) {
    await this.own(recipeId, householdId);
    await this.prisma.recipe.delete({ where: { id: recipeId } });
  }

  /**
   * Puts what the recipe needs and is not at home on the market list.
   * `addedToList` is null when all of it is there or already on a list.
   */
  async missingToList(recipeId: string, householdId: string, newListName?: string) {
    const { missing } = await this.get(recipeId, householdId);
    const addedToList = await this.prisma.$transaction((tx) => addRunOut(tx, householdId, missing, newListName));
    return { addedToList };
  }

  /** What is at home: counted products, and shelf products that have not gone off. */
  async pantry(householdId: string): Promise<Pantry> {
    const start = today();
    const [home, shelf] = await Promise.all([
      this.prisma.homeItem.findMany({
        where: { householdId },
        select: { id: true, name: true, count: true },
      }),
      this.prisma.receiptItem.findMany({
        where: {
          usedUpAt: null,
          onShelf: true,
          receipt: { householdId, status: 'CONFIRMED' },
          OR: [
            { expiresAt: { gte: start } },
            {
              expiresAt: null,
              receipt: {
                issuedAt: {
                  gte: new Date(start.getTime() - NO_EXPIRY_DAYS * DAY_MS),
                },
              },
            },
          ],
        },
        select: { name: true, rawName: true, expiresAt: true },
      }),
    ]);
    return {
      home: home.map((h) => ({ ...h, count: h.count.toNumber() })),
      shelf: shelf.map((s) => ({
        name: s.name,
        rawName: s.rawName,
        daysLeft: s.expiresAt ? Math.floor((s.expiresAt.getTime() - start.getTime()) / DAY_MS) : null,
      })),
    };
  }

  private async own(recipeId: string, householdId: string) {
    const recipe = await this.prisma.recipe.findUnique({
      where: { id: recipeId },
      select: { householdId: true },
    });
    if (!recipe || recipe.householdId !== householdId) throw new NotFoundException('Recipe not found');
  }
}
