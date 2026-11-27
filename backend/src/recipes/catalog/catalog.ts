import type { ProductLanguage } from '../../products/product-matcher';
import { BREAD_AND_PASTRY } from './bread-and-pastry.data';
import { BREAKFAST } from './breakfast.data';
import { DESSERTS } from './desserts.data';
import { FISH } from './fish.data';
import { INGREDIENTS, type IngredientKey } from './ingredients.data';
import { MEAT_AND_CHICKEN } from './meat-and-chicken.data';
import { PULSES_AND_GRAINS } from './pulses-and-grains.data';
import { SALADS_AND_MEZE } from './salads-and-meze.data';
import { SOUPS } from './soups.data';
import { VEGETABLES } from './vegetables.data';
import { WORLD } from './world.data';

/**
 * A built-in recipe as written in the data files:
 * [key, English name, Turkish name, servings, ingredients, English steps, Turkish steps].
 *
 * Ingredients are comma-separated: an ingredient key (ingredients.data.ts),
 * then the amount, a number and an optional unit from UNITS: "eggs 3",
 * "olive-oil 2 tbsp", "rice 1/2 cup". A leading "?" makes it nice to have.
 */
export type CatalogEntry = readonly [
  key: string,
  en: string,
  tr: string,
  servings: number,
  ingredients: string,
  stepsEn: string,
  stepsTr: string,
];

/** Units an amount can have: [English one, English many, Turkish]. */
const UNITS: Record<string, readonly [string, string, string]> = {
  g: ['g', 'g', 'g'],
  kg: ['kg', 'kg', 'kg'],
  ml: ['ml', 'ml', 'ml'],
  l: ['L', 'L', 'L'],
  tbsp: ['tbsp', 'tbsp', 'yemek kaşığı'],
  tsp: ['tsp', 'tsp', 'tatlı kaşığı'],
  cup: ['cup', 'cups', 'su bardağı'],
  clove: ['clove', 'cloves', 'diş'],
  bunch: ['bunch', 'bunches', 'demet'],
  slice: ['slice', 'slices', 'dilim'],
  pinch: ['pinch', 'pinches', 'tutam'],
  can: ['tin', 'tins', 'kutu'],
  pack: ['pack', 'packs', 'paket'],
  sheet: ['sheet', 'sheets', 'yaprak'],
  handful: ['handful', 'handfuls', 'avuç'],
};

/** "3", "1/2", "1.5", "2-3". */
const QUANTITY = /^\d+(?:[./]\d+)?(?:-\d+(?:[./]\d+)?)?$/;

export interface CatalogIngredient {
  key: IngredientKey;
  /** English and Turkish: an ingredient is at home under either name. */
  names: readonly [string, string];
  quantity: string | null;
  unit: string | null;
  optional: boolean;
  staple: boolean;
}

export interface CatalogRecipe {
  key: string;
  name: Record<ProductLanguage, string>;
  servings: number;
  ingredients: CatalogIngredient[];
  steps: Record<ProductLanguage, string>;
}

const isIngredient = (key: string): key is IngredientKey => Object.hasOwn(INGREDIENTS, key);

/** Reads one entry; a typo in a data file stops the API from starting, and the catalog test finds it first. */
export function parseEntry([key, en, tr, servings, spec, stepsEn, stepsTr]: CatalogEntry): CatalogRecipe {
  const fail = (why: string) => new Error(`Built-in recipe "${key}": ${why}`);
  const ingredients = spec.split(',').map((part): CatalogIngredient => {
    const text = part.trim();
    const optional = text.startsWith('?');
    const [name = '', quantity, unit, ...rest] = (optional ? text.slice(1) : text).split(/\s+/);
    if (!isIngredient(name)) throw fail(`unknown ingredient "${name}"`);
    if (quantity !== undefined && !QUANTITY.test(quantity)) throw fail(`"${text}" has no number`);
    if (unit !== undefined && !UNITS[unit]) throw fail(`"${text}" has an unknown unit`);
    if (rest.length > 0) throw fail(`"${text}" has more than a number and a unit`);
    const entry: readonly [string, string, true?] = INGREDIENTS[name];
    return {
      key: name,
      names: [entry[0], entry[1]],
      quantity: quantity ?? null,
      unit: unit ?? null,
      optional,
      staple: entry[2] === true,
    };
  });
  if (new Set(ingredients.map((i) => i.key)).size !== ingredients.length) throw fail('an ingredient is listed twice');
  if (!ingredients.some((i) => !i.staple && !i.optional)) throw fail('it needs something besides staples');
  if (!en.trim() || !tr.trim() || !stepsEn.trim() || !stepsTr.trim()) throw fail('a name or the steps are empty');
  return { key, name: { en, tr }, servings, ingredients, steps: { en: stepsEn, tr: stepsTr } };
}

/** "2 cups", "1/2 su bardağı", "1,5 kg". */
export const amountIn = (ingredient: CatalogIngredient, language: ProductLanguage): string | null => {
  const { quantity, unit } = ingredient;
  if (!quantity) return null;
  if (!unit) return language === 'tr' ? quantity.replace('.', ',') : quantity;
  const [one, many, tr] = UNITS[unit]!;
  if (language === 'tr') return `${quantity.replace('.', ',')} ${tr}`;
  const plural = !quantity.includes('/') && Number(quantity.split('-').at(-1)) > 1;
  return `${quantity} ${plural ? many : one}`;
};

export const CATALOG: readonly CatalogRecipe[] = [
  ...BREAKFAST,
  ...SOUPS,
  ...VEGETABLES,
  ...PULSES_AND_GRAINS,
  ...MEAT_AND_CHICKEN,
  ...FISH,
  ...SALADS_AND_MEZE,
  ...BREAD_AND_PASTRY,
  ...DESSERTS,
  ...WORLD,
].map(parseEntry);

const BY_KEY = new Map(CATALOG.map((r) => [r.key, r]));
if (BY_KEY.size !== CATALOG.length) throw new Error('Two built-in recipes have the same key');

export const catalogRecipe = (key: string) => BY_KEY.get(key);
