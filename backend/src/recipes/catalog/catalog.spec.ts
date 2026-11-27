import { TURKISH_NAMES } from '../../products/turkish-names.data';
import { checkIngredient, preparePantry } from '../recipe-match';
import { amountIn, CATALOG, catalogRecipe, parseEntry } from './catalog';
import { INGREDIENTS } from './ingredients.data';

describe('the built-in recipes', () => {
  it('are plenty, each with a unique key', () => {
    expect(CATALOG.length).toBeGreaterThanOrEqual(200);
    expect(new Set(CATALOG.map((r) => r.key)).size).toBe(CATALOG.length);
    expect(CATALOG.every((r) => /^[a-z0-9-]+$/.test(r.key))).toBe(true);
  });

  it('use only known ingredients, with numbers and units that read', () => {
    for (const recipe of CATALOG) {
      expect(recipe.servings).toBeGreaterThan(0);
      expect(recipe.ingredients.some((i) => !i.staple && !i.optional)).toBe(true);
    }
    expect(() => parseEntry(['x', 'X', 'X', 1, 'eggs 3, unicorn 1', 'a', 'b'])).toThrow('unknown ingredient "unicorn"');
    expect(() => parseEntry(['x', 'X', 'X', 1, 'eggs three', 'a', 'b'])).toThrow('has no number');
    expect(() => parseEntry(['x', 'X', 'X', 1, 'eggs 3 dozen', 'a', 'b'])).toThrow('unknown unit');
    expect(() => parseEntry(['x', 'X', 'X', 1, 'salt', 'a', 'b'])).toThrow('besides staples');
  });

  it('write amounts in each language', () => {
    const [rice] = parseEntry(['x', 'X', 'X', 1, 'rice 1/2 cup', 'a', 'b']).ingredients;
    const [oil] = parseEntry(['x', 'X', 'X', 1, 'eggs 2, olive-oil 1.5 tbsp', 'a', 'b']).ingredients.slice(1);
    const [flour] = parseEntry(['x', 'X', 'X', 1, 'eggs 1, flour 2 cup', 'a', 'b']).ingredients.slice(1);
    expect(amountIn(rice!, 'en')).toBe('1/2 cup');
    expect(amountIn(rice!, 'tr')).toBe('1/2 su bardağı');
    expect(amountIn(oil!, 'tr')).toBe('1,5 yemek kaşığı');
    expect(amountIn(flour!, 'en')).toBe('2 cups');
    expect(catalogRecipe('menemen')?.name.tr).toBe('Menemen');
  });

  it('find the products Raf puts at home, in English and in Turkish', () => {
    const products = ['Whole milk', 'Eggs', 'Ground beef', 'Tomato paste', 'Tomatoes', 'Onions', 'White cheese'];
    const names = [...products, ...products.map((p) => TURKISH_NAMES[p]!)];
    const pantry = preparePantry({ home: names.map((name, i) => ({ id: `h${i}`, name, count: 1 })), shelf: [] });
    for (const key of ['milk', 'eggs', 'ground-beef', 'tomato-paste', 'tomatoes', 'onions', 'white-cheese'] as const) {
      expect(checkIngredient([...INGREDIENTS[key]].slice(0, 2), pantry).atHome).not.toBeNull();
    }
    // Pepper paste is not tomato paste, red lentils are not green ones.
    const salca = preparePantry({ home: [{ id: 's', name: 'Salça', count: 1 }], shelf: [] });
    expect(checkIngredient(['Pepper paste', 'Biber salçası'], salca).atHome).toBeNull();
    const red = preparePantry({ home: [{ id: 'r', name: 'Kırmızı mercimek', count: 1 }], shelf: [] });
    expect(checkIngredient(['Green lentils', 'Yeşil mercimek'], red).atHome).toBeNull();
  });
});
