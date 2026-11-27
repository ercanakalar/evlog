import { Injectable, NotFoundException } from '@nestjs/common';
import type { Member } from '../common/decorators/current-user.decorator';
import { Prisma } from '../generated/prisma/client';
import { addRunOut } from '../lists/run-out';
import type { ProductLanguage } from '../products/product-matcher';
import { PrismaService } from '../prisma/prisma.service';
import { amountIn, CATALOG, catalogRecipe, type CatalogRecipe } from './catalog/catalog';
import {
  byRecommendation,
  pantryChecker,
  productNamed,
  sameProduct,
  summarize,
  type Named,
  type PantryCheck,
} from './recipe-match';
import { RecipesService } from './recipes.service';

/** How many ideas the lists show at most. */
export const IDEAS_LIMIT = 20;
/** Suggestions for one receipt: own recipes and built-in ones, each at most. */
const RECEIPT_SUGGESTIONS = 10;

/** A built-in recipe in the app's language, each ingredient checked against what is at home. */
export const ideaFor = (recipe: CatalogRecipe, language: ProductLanguage, check: PantryCheck) => {
  const ingredients = recipe.ingredients.map((i, index) => ({
    id: `${recipe.key}:${index}`,
    name: i.names[language === 'tr' ? 1 : 0],
    amount: amountIn(i, language),
    optional: i.optional,
    staple: i.staple,
    ...check([...i.names]),
  }));
  return {
    key: recipe.key,
    name: recipe.name[language],
    servings: recipe.servings,
    steps: recipe.steps[language],
    ingredients,
    ...summarize(ingredients),
  };
};

type Suggestion = ReturnType<typeof summarize> & { name: string; uses: string[] };

/** Cookable now, then one or two things short, then the rest; within each, what uses more of what was bought. */
const tier = (s: Suggestion) => (s.missing.length === 0 ? 0 : s.missing.length <= 2 ? 1 : 2);
const byUse = (a: Suggestion, b: Suggestion) =>
  tier(a) - tier(b) || b.uses.length - a.uses.length || byRecommendation(a, b);

/**
 * Built-in recipes (catalog/): suggested from what is at home, or from what
 * one receipt bought. A household can save one as its own recipe, which
 * stops it being suggested, and put what one is missing on the market list.
 */
@Injectable()
export class RecipeIdeasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly recipes: RecipesService,
  ) {}

  /** Built-in recipes the household has not saved that use something at home, best first. */
  async list(householdId: string, language: ProductLanguage, limit = IDEAS_LIMIT) {
    const [check, saved] = await Promise.all([this.checker(householdId), this.saved(householdId)]);
    return CATALOG.filter((r) => !saved.has(r.key))
      .map((r) => ideaFor(r, language, check))
      .filter((idea) => idea.have > 0)
      .sort(byRecommendation)
      .slice(0, limit);
  }

  /** One built-in recipe, and the household's copy of it if they saved it. */
  async get(key: string, householdId: string, language: ProductLanguage) {
    const recipe = this.find(key);
    const [check, saved] = await Promise.all([this.checker(householdId), this.saved(householdId)]);
    return { ...ideaFor(recipe, language, check), savedAs: saved.get(key) ?? null };
  }

  /**
   * Recipes that use what a receipt bought: the household's own, and
   * built-in ones it has not saved. `uses` names the ingredients the
   * receipt brought home.
   */
  async forReceipt(receiptId: string, householdId: string, language: ProductLanguage) {
    const receipt = await this.prisma.receipt.findFirst({
      where: { id: receiptId, householdId },
      select: { items: { select: { name: true, rawName: true } } },
    });
    if (!receipt) throw new NotFoundException('Receipt not found');
    const bought = receipt.items.map((line) => productNamed(line.name, line.rawName));
    const seen = new Map<string, boolean>();
    const fromReceipt = (names: string[]) => {
      const key = names.join('\n');
      let found = seen.get(key);
      if (found === undefined) {
        const ingredient: Named = productNamed(...names);
        found = bought.some((line) => sameProduct(ingredient, line));
        seen.set(key, found);
      }
      return found;
    };

    const [check, saved] = await Promise.all([this.checker(householdId), this.saved(householdId)]);
    const own = (await this.recipes.list(householdId, check))
      .map((r) => ({ ...r, uses: r.ingredients.filter((i) => fromReceipt([i.name])).map((i) => i.name) }))
      .filter((r) => r.uses.length > 0)
      .sort(byUse)
      .slice(0, RECEIPT_SUGGESTIONS);
    const ideas = CATALOG.filter((r) => !saved.has(r.key))
      .map((r) => {
        const idea = ideaFor(r, language, check);
        const uses = r.ingredients.flatMap((i, index) =>
          !i.staple && fromReceipt([...i.names]) ? [idea.ingredients[index]!.name] : [],
        );
        return { ...idea, uses };
      })
      .filter((idea) => idea.uses.length > 0)
      .sort(byUse)
      .slice(0, RECEIPT_SUGGESTIONS);
    return { recipes: own, ideas };
  }

  /** Puts what a built-in recipe needs and is not at home on the market list. */
  async missingToList(key: string, householdId: string, language: ProductLanguage, newListName?: string) {
    const { missing } = ideaFor(this.find(key), language, await this.checker(householdId));
    const addedToList = await this.prisma.$transaction((tx) => addRunOut(tx, householdId, missing, newListName));
    return { addedToList };
  }

  /**
   * Saves a built-in recipe as the household's own, in the app's language,
   * so it can be changed. Staples become nice to have. Saving it again
   * returns the copy already there.
   */
  async save({ id: userId, householdId }: Member, key: string, language: ProductLanguage) {
    const recipe = this.find(key);
    const existing = await this.prisma.recipe.findUnique({
      where: { householdId_catalogKey: { householdId, catalogKey: key } },
      select: { id: true },
    });
    if (existing) return this.recipes.get(existing.id, householdId);
    try {
      const created = await this.prisma.recipe.create({
        data: {
          householdId,
          userId,
          catalogKey: key,
          name: recipe.name[language],
          servings: recipe.servings,
          steps: recipe.steps[language],
          ingredients: {
            create: recipe.ingredients.map((i, position) => ({
              position,
              name: i.names[language === 'tr' ? 1 : 0],
              amount: amountIn(i, language),
              optional: i.optional || i.staple,
            })),
          },
        },
        select: { id: true },
      });
      return this.recipes.get(created.id, householdId);
    } catch (error) {
      // Someone else in the household saved it at the same moment.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const theirs = await this.prisma.recipe.findUniqueOrThrow({
        where: { householdId_catalogKey: { householdId, catalogKey: key } },
        select: { id: true },
      });
      return this.recipes.get(theirs.id, householdId);
    }
  }

  private find(key: string) {
    const recipe = catalogRecipe(key);
    if (!recipe) throw new NotFoundException('Recipe not found');
    return recipe;
  }

  private async checker(householdId: string) {
    return pantryChecker(await this.recipes.pantry(householdId));
  }

  /** Built-in recipes the household saved, by key, with the id of their copy. */
  private async saved(householdId: string) {
    const rows = await this.prisma.recipe.findMany({
      where: { householdId, catalogKey: { not: null } },
      select: { id: true, catalogKey: true },
    });
    return new Map(rows.map((r) => [r.catalogKey!, r.id]));
  }
}
