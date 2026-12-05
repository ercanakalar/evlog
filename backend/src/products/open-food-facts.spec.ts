import { offCategory, parseOffAnswer } from './open-food-facts';

describe('parseOffAnswer', () => {
  it('reads a known product', () => {
    expect(
      parseOffAnswer({
        code: '80176800',
        status: 1,
        product: {
          product_name: ' Nutella ',
          brands: 'Ferrero, Nutella',
          quantity: '750g',
          categories_tags: ['en:spreads', 'en:sweet-spreads'],
          image_front_small_url:
            'https://images.openfoodfacts.org/images/products/80176800/front.200.jpg',
        },
      }),
    ).toEqual({
      name: 'Nutella',
      brand: 'Ferrero',
      quantity: '750g',
      categories: ['en:spreads', 'en:sweet-spreads'],
      imageUrl:
        'https://images.openfoodfacts.org/images/products/80176800/front.200.jpg',
    });
  });

  it('falls back to the Turkish or English name and drops what it cannot use', () => {
    expect(
      parseOffAnswer({
        status: 1,
        product: {
          product_name: '',
          product_name_tr: 'Süzme Peynir',
          brands: 42,
          categories_tags: 'en:cheeses',
          image_front_small_url: 'https://tracker.example.com/pixel.jpg',
        },
      }),
    ).toEqual({
      name: 'Süzme Peynir',
      brand: null,
      quantity: null,
      categories: [],
      imageUrl: null,
    });
  });

  it('says an unknown barcode is unknown', () => {
    expect(
      parseOffAnswer({
        code: '8682257707059',
        status: 0,
        status_verbose: 'product not found',
      }),
    ).toBeNull();
    expect(parseOffAnswer('not json')).toBeNull();
  });
});

describe('offCategory', () => {
  it('puts each product in Raf’s category', () => {
    expect(
      offCategory([
        'en:dairies',
        'en:fermented-milk-products',
        'en:cheeses',
        'en:white-cheeses',
      ]),
    ).toBe('DAIRY_EGGS');
    // Kefir is a dairy and a beverage; crisps are snacks and "vegetables-based foods".
    expect(offCategory(['en:beverages', 'en:dairies', 'en:kefir'])).toBe(
      'DAIRY_EGGS',
    );
    expect(
      offCategory([
        'en:plant-based-foods',
        'en:vegetables-based-foods',
        'en:snacks',
        'en:crisps',
      ]),
    ).toBe('PANTRY');
    expect(
      offCategory([
        'en:plant-based-foods',
        'en:vegetables',
        'en:fresh-vegetables',
        'en:fresh-garlics',
      ]),
    ).toBe('FRUIT_VEG');
    expect(offCategory(['en:beverages', 'en:waters', 'en:spring-waters'])).toBe(
      'DRINKS',
    );
    expect(offCategory(['en:plastic-bags'])).toBeNull();
  });
});
