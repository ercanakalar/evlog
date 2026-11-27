import { normalizeProductName } from '../common/utils/normalize';
import { homeName, namesMatch } from '../products/product-matcher';

/** A product counted at home. */
export interface HomeStock {
  id: string;
  name: string;
  count: number;
}

/** A product on the shelf (from a saved receipt, not used up, not gone off). */
export interface ShelfStock {
  name: string;
  /** As printed on the receipt ("TAM YAGLI SUT 1L"): finds Turkish ingredients when names are in English. */
  rawName?: string;
  /** Whole days until it goes off; null when it does not. */
  daysLeft: number | null;
}

export interface Pantry {
  home: HomeStock[];
  shelf: ShelfStock[];
}

/** A shelf product going off within this many days makes a recipe that uses it come first. */
export const USE_SOON_DAYS = 3;

export interface IngredientCheck {
  /** What at home covers it ("Whole milk" for "Milk"); null when nothing does. */
  atHome: { name: string; homeItemId: string | null } | null;
  /** Days left of the shelf product it would use up, when that is soon. */
  useSoonDays: number | null;
}

/** Either name contains the other's words: "Milk" and "Whole milk 1 L", "Süt" and "Tam yağlı süt". */
const sameProduct = (ingredient: string, product: string) =>
  namesMatch(ingredient, product) || namesMatch(product, ingredient);

const wordCount = (name: string) => normalizeProductName(homeName(name)).split(' ').filter(Boolean).length;

/**
 * Of the products that match an ingredient, the closest: the fewest words
 * apart, so "Domates" takes "Domates" before "Domates salçası". Among
 * equals, one that is still there wins.
 */
const closest = <T extends { name: string }>(ingredient: string, matching: T[], has: (p: T) => boolean) => {
  const words = wordCount(ingredient);
  const distance = (p: T) => Math.abs(wordCount(p.name) - words);
  return [...matching].sort((a, b) => distance(a) - distance(b) || Number(has(b)) - Number(has(a)))[0];
};

/**
 * Whether an ingredient is at home. An at-home count decides when one
 * matches (0 means it ran out, whatever the shelf says); otherwise a product
 * on the shelf counts. A shelf product that goes off soon is noted, so
 * recipes that use it can be suggested first.
 */
export function checkIngredient(name: string, pantry: Pantry): IngredientCheck {
  const shelf = pantry.shelf.filter(
    (p) => sameProduct(name, p.name) || (p.rawName ? sameProduct(name, p.rawName) : false),
  );
  const soonest = shelf
    .map((p) => p.daysLeft)
    .filter((d): d is number => d !== null && d <= USE_SOON_DAYS)
    .sort((a, b) => a - b)[0];

  const home = closest(
    name,
    pantry.home.filter((h) => sameProduct(name, h.name)),
    (h) => h.count > 0,
  );
  if (home) {
    return home.count > 0
      ? {
          atHome: { name: home.name, homeItemId: home.id },
          useSoonDays: soonest ?? null,
        }
      : { atHome: null, useSoonDays: null };
  }
  const onShelf = closest(name, shelf, () => true);
  return onShelf
    ? {
        atHome: { name: homeName(onShelf.name), homeItemId: null },
        useSoonDays: soonest ?? null,
      }
    : { atHome: null, useSoonDays: null };
}

export interface CheckedIngredient extends IngredientCheck {
  name: string;
  optional: boolean;
}

/** What a recipe needs that is at home, what is missing, and what it would use before it goes off. */
export const summarize = (ingredients: CheckedIngredient[]) => {
  const needed = ingredients.filter((i) => !i.optional);
  return {
    needed: needed.length,
    have: needed.filter((i) => i.atHome).length,
    missing: needed.filter((i) => !i.atHome).map((i) => i.name),
    useSoon: ingredients.filter((i) => i.atHome && i.useSoonDays !== null).map((i) => i.name),
  };
};

type Ranked = ReturnType<typeof summarize> & { name: string };

/**
 * Suggestions first: what can be cooked with what is at home, then what
 * misses one or two things. Among those, recipes that use up products about
 * to go off, then those that have more of what they need.
 */
export const byRecommendation = (a: Ranked, b: Ranked) =>
  a.missing.length - b.missing.length ||
  b.useSoon.length - a.useSoon.length ||
  b.have / Math.max(1, b.needed) - a.have / Math.max(1, a.needed) ||
  a.name.localeCompare(b.name, 'tr');
