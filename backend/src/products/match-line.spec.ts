import type { BrandEntry, ShelfLifeEntry } from './product-matcher';
import { matchLine } from './products.service';

const catalog: ShelfLifeEntry[] = [
  {
    keyword: 'peynir',
    displayName: 'White cheese',
    category: 'DAIRY_EGGS',
    storage: 'FRIDGE',
    shelfLifeDays: 30,
    openedShelfLifeDays: 7,
  },
];
const brands: BrandEntry[] = [
  { id: 'sutas', name: 'Sütaş', keywords: ['sutas'] },
];

describe('matchLine', () => {
  it('matches by the printed name alone when it can', () => {
    const match = matchLine(
      { name: 'SUTAS PEYNIR 500GR', quantity: 1, unit: 'pcs' },
      catalog,
      brands,
      'en',
    );
    expect(match).toMatchObject({
      name: 'White cheese 500 g',
      needsReview: false,
      brandId: 'sutas',
      packAmount: 500,
    });
  });

  it('tries the barcode’s product name when the printed one matches nothing', () => {
    const match = matchLine(
      {
        name: 'SUT.PEYN.SUZME',
        quantity: 1,
        unit: 'pcs',
        hint: {
          name: 'Süzme Peynir',
          brand: 'Sütaş',
          quantity: '500 g',
          category: 'DAIRY_EGGS',
        },
      },
      catalog,
      brands,
      'en',
    );
    expect(match).toMatchObject({
      name: 'White cheese 500 g',
      category: 'DAIRY_EGGS',
      shelfLifeDays: 30,
      needsReview: false,
      brandId: 'sutas',
      packAmount: 500,
      packUnit: 'g',
    });
  });

  it('takes only the category when neither name matches, and still asks the user', () => {
    const match = matchLine(
      {
        name: 'MASTER POTATO SOGAN.EKST',
        hint: {
          name: 'Master Potato Soğanlı Cips',
          brand: 'Gold Harvest',
          quantity: '160 g',
          category: 'PANTRY',
        },
      },
      catalog,
      brands,
      'en',
    );
    expect(match).toMatchObject({
      category: 'PANTRY',
      shelfLifeDays: null,
      needsReview: true,
      brandId: null,
      packAmount: 160,
    });
  });
});
