import { byRecommendation, checkIngredient, summarize, type Pantry } from './recipe-match';

const pantry = (home: [string, number][], shelf: [string, number | null, string?][] = []): Pantry => ({
  home: home.map(([name, count], i) => ({ id: `h${i}`, name, count })),
  shelf: shelf.map(([name, daysLeft, rawName]) => ({
    name,
    daysLeft,
    rawName,
  })),
});

describe('checkIngredient', () => {
  it('finds an at-home product by either name', () => {
    const p = pantry([
      ['Whole milk', 2],
      ['Süt', 1],
    ]);
    expect(checkIngredient('Milk', p).atHome).toEqual({
      name: 'Whole milk',
      homeItemId: 'h0',
    });
    expect(checkIngredient('Tam yağlı süt', p).atHome).toEqual({
      name: 'Süt',
      homeItemId: 'h1',
    });
    expect(checkIngredient('Eggs', p).atHome).toBeNull();
  });

  it('takes the closest product, so tomato paste does not stand in for tomatoes', () => {
    const p = pantry([
      ['Domates', 0],
      ['Domates salçası', 3],
    ]);
    expect(checkIngredient('Domates', p).atHome).toBeNull();
    expect(checkIngredient('Domates salçası', p).atHome).toEqual({
      name: 'Domates salçası',
      homeItemId: 'h1',
    });
  });

  it('lets an at-home count of 0 win over the shelf', () => {
    expect(checkIngredient('Eggs', pantry([['Eggs', 0]], [['Eggs 15 pack', 10]])).atHome).toBeNull();
  });

  it('uses the shelf when nothing is counted at home, by clean or printed name', () => {
    expect(checkIngredient('Spinach', pantry([], [['Spinach 500 g', 4]])).atHome).toEqual({
      name: 'Spinach',
      homeItemId: null,
    });
    expect(checkIngredient('Ispanak', pantry([], [['Spinach 500 g', 4, 'ISPANAK 500G']])).atHome).not.toBeNull();
  });

  it('notes a product that goes off soon', () => {
    const p = pantry(
      [['Whole milk', 1]],
      [
        ['Whole milk 1 L', 1],
        ['Whole milk 1 L', 6],
      ],
    );
    expect(checkIngredient('Milk', p).useSoonDays).toBe(1);
    expect(checkIngredient('Milk', pantry([['Whole milk', 1]], [['Whole milk 1 L', 6]])).useSoonDays).toBeNull();
  });
});

describe('summarize and byRecommendation', () => {
  const recipe = (name: string, ingredients: [string, boolean, boolean?][]) => ({
    name,
    ...summarize(
      ingredients.map(([n, atHome, optional = false]) => ({
        name: n,
        optional,
        atHome: atHome ? { name: n, homeItemId: null } : null,
        useSoonDays: null,
      })),
    ),
  });

  it('leaves optional ingredients out of what is missing', () => {
    const menemen = recipe('Menemen', [
      ['Eggs', true],
      ['Tomatoes', true],
      ['Parsley', false, true],
    ]);
    expect(menemen).toMatchObject({ needed: 2, have: 2, missing: [] });
  });

  it('puts what can be cooked now first, then what uses products going off, then the most complete', () => {
    const ready = recipe('Pilav', [['Rice', true]]);
    const oneShort = recipe('Sütlaç', [
      ['Milk', true],
      ['Rice', true],
      ['Sugar', false],
    ]);
    const oneShortLess = recipe('Börek', [
      ['Yufka', false],
      ['Cheese', false],
      ['Eggs', true],
    ]);
    const soon = {
      ...recipe('Omlet', [
        ['Eggs', true],
        ['Cheese', false],
      ]),
      useSoon: ['Eggs'],
    };
    expect([oneShortLess, soon, oneShort, ready].sort(byRecommendation).map((r) => r.name)).toEqual([
      'Pilav',
      'Omlet',
      'Sütlaç',
      'Börek',
    ]);
  });
});
