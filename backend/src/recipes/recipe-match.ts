import { homeName, nameWords, wordsMatch } from '../products/product-matcher';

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

/** A name split into words once: every spelling of it, and how many words it has without a pack size. */
export interface Named {
  words: string[][];
  size: number;
}

const size = (name: string) => nameWords(homeName(name)).length;

/** An ingredient or a product by all its names ("Eggs" and "Yumurta", or a clean and a printed name). */
export const productNamed = (...names: string[]): Named => {
  const all = names.filter(Boolean);
  return { words: all.map(nameWords), size: Math.min(...all.map(size)) };
};

/** Either name contains the other's words: "Milk" and "Whole milk 1 L", "Süt" and "Tam yağlı süt". */
export const sameProduct = (a: Named, b: Named) =>
  a.words.some((x) => b.words.some((y) => wordsMatch(x, y) || wordsMatch(y, x)));

/** Products to match many ingredients against, their names split once. */
export const preparePantry = (pantry: Pantry) => ({
  home: pantry.home.map((h) => ({ ...h, ...productNamed(h.name) })),
  shelf: pantry.shelf.map((s) => ({ ...s, ...productNamed(s.name, s.rawName ?? '') })),
});

export type PreparedPantry = ReturnType<typeof preparePantry>;

/**
 * Of the products that match an ingredient, the closest: the fewest words
 * apart, so "Domates" takes "Domates" before "Domates salçası". Among
 * equals, one that is still there wins.
 */
const closest = <T extends Named>(ingredient: Named, matching: T[], has: (p: T) => boolean) => {
  const distance = (p: T) => Math.abs(p.size - ingredient.size);
  return [...matching].sort((a, b) => distance(a) - distance(b) || Number(has(b)) - Number(has(a)))[0];
};

/**
 * Whether an ingredient is at home. An at-home count decides when one
 * matches (0 means it ran out, whatever the shelf says); otherwise a product
 * on the shelf counts. A shelf product that goes off soon is noted, so
 * recipes that use it can be suggested first. An ingredient can have
 * several names (built-in recipes have an English and a Turkish one).
 */
export function checkIngredient(names: string | string[], pantry: PreparedPantry): IngredientCheck {
  const ingredient = productNamed(...(typeof names === 'string' ? [names] : names));
  const shelf = pantry.shelf.filter((p) => sameProduct(ingredient, p));
  const soonest = shelf
    .map((p) => p.daysLeft)
    .filter((d): d is number => d !== null && d <= USE_SOON_DAYS)
    .sort((a, b) => a - b)[0];

  const home = closest(
    ingredient,
    pantry.home.filter((h) => sameProduct(ingredient, h)),
    (h) => h.count > 0,
  );
  if (home) {
    return home.count > 0
      ? { atHome: { name: home.name, homeItemId: home.id }, useSoonDays: soonest ?? null }
      : { atHome: null, useSoonDays: null };
  }
  const onShelf = closest(ingredient, shelf, () => true);
  return onShelf
    ? { atHome: { name: homeName(onShelf.name), homeItemId: null }, useSoonDays: soonest ?? null }
    : { atHome: null, useSoonDays: null };
}

/** Checks ingredients against one pantry. */
export type PantryCheck = (names: string | string[]) => IngredientCheck;

/** `checkIngredient` against one pantry, remembering ingredients that many recipes share. */
export const pantryChecker = (pantry: Pantry): PantryCheck => {
  const prepared = preparePantry(pantry);
  const seen = new Map<string, IngredientCheck>();
  return (names: string | string[]) => {
    const key = typeof names === 'string' ? names : names.join('\n');
    let check = seen.get(key);
    if (!check) {
      check = checkIngredient(names, prepared);
      seen.set(key, check);
    }
    return check;
  };
};

export interface CheckedIngredient extends IngredientCheck {
  name: string;
  optional: boolean;
  /** Salt, oil, spices: taken to be at home, never missing. */
  staple?: boolean;
}

/** What a recipe needs that is at home, what is missing, and what it would use before it goes off. */
export const summarize = (ingredients: CheckedIngredient[]) => {
  const needed = ingredients.filter((i) => !i.optional && !i.staple);
  return {
    needed: needed.length,
    have: needed.filter((i) => i.atHome).length,
    missing: needed.filter((i) => !i.atHome).map((i) => i.name),
    useSoon: ingredients.filter((i) => !i.staple && i.atHome && i.useSoonDays !== null).map((i) => i.name),
  };
};

type Ranked = ReturnType<typeof summarize> & { name: string };

/**
 * Suggestions first: what can be cooked with what is at home, then what
 * misses one or two things. Among those, recipes that use up products about
 * to go off, then those that use more of what is at home (a dish before
 * ayran), then those that have more of what they need.
 */
export const byRecommendation = (a: Ranked, b: Ranked) =>
  a.missing.length - b.missing.length ||
  b.useSoon.length - a.useSoon.length ||
  b.have - a.have ||
  b.have / Math.max(1, b.needed) - a.have / Math.max(1, a.needed) ||
  a.name.localeCompare(b.name, 'tr');
