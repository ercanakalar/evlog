/**
 * Open Food Facts (openfoodfacts.org): a free, open database of food products
 * by barcode, under the Open Database License. Anything showing its data
 * credits it. No key is needed; product reads are limited to 100 a minute.
 */
import { z } from 'zod';
import type { Category } from '../generated/prisma/enums';

export const OFF_URL = 'https://world.openfoodfacts.org';
/** Open Food Facts asks every client to name itself. */
export const OFF_USER_AGENT = 'Raf/0.1 (grocery receipt app)';
export const OFF_FIELDS =
  'product_name,product_name_tr,product_name_en,brands,quantity,categories_tags,image_front_small_url';

export interface OffProduct {
  name: string | null;
  brand: string | null;
  quantity: string | null;
  categories: string[];
  imageUrl: string | null;
}

const text = (max: number) =>
  z
    .string()
    .nullish()
    .transform((v) => v?.trim().replace(/\s+/g, ' ').slice(0, max) || null)
    .catch(null);

const Answer = z.object({
  status: z.union([z.literal(0), z.literal(1)]).catch(0),
  product: z
    .object({
      product_name: text(200),
      product_name_tr: text(200),
      product_name_en: text(200),
      brands: text(200),
      quantity: text(50),
      categories_tags: z
        .array(z.string().max(100))
        .max(50)
        .catch([])
        .default([]),
      image_front_small_url: z
        .url({ protocol: /^https$/ })
        .nullish()
        .catch(null),
    })
    .optional(),
});

/** What an answer of GET /api/v2/product/{barcode} says, or null when the barcode is unknown. */
export function parseOffAnswer(body: unknown): OffProduct | null {
  const answer = Answer.safeParse(body);
  if (!answer.success || answer.data.status !== 1 || !answer.data.product)
    return null;
  const p = answer.data.product;
  const image = p.image_front_small_url;
  return {
    name: p.product_name ?? p.product_name_tr ?? p.product_name_en,
    // "Ferrero, Nutella": the first is the maker's brand.
    brand: p.brands?.split(',')[0].trim() || null,
    quantity: p.quantity,
    categories: p.categories_tags,
    // Only its own image server: the app loads this address.
    imageUrl:
      image && new URL(image).hostname.endsWith('.openfoodfacts.org')
        ? image
        : null,
  };
}

/**
 * Open Food Facts categories (with all their parents, as it lists them) to
 * Raf's. Checked in this order: crisps are also "vegetables-based foods" and
 * kefir is also a beverage, so snacks and dairy come first.
 */
const CATEGORY_TAGS: [Category, string[]][] = [
  ['DAIRY_EGGS', ['en:dairies', 'en:eggs']],
  ['MEAT_FISH', ['en:meats', 'en:fishes', 'en:seafood', 'en:poultries']],
  ['BAKERY', ['en:breads', 'en:viennoiseries', 'en:cakes']],
  [
    'PANTRY',
    ['en:snacks', 'en:spreads', 'en:sweeteners', 'en:breakfast-cereals'],
  ],
  ['DRINKS', ['en:beverages', 'en:waters']],
  [
    'FRUIT_VEG',
    [
      'en:fruits',
      'en:vegetables',
      'en:fresh-fruits',
      'en:fresh-vegetables',
      'en:fresh-plant-based-foods',
    ],
  ],
  [
    'PANTRY',
    [
      'en:condiments',
      'en:sauces',
      'en:pastas',
      'en:cereals-and-their-products',
      'en:legumes',
      'en:canned-foods',
      'en:groceries',
    ],
  ],
];

/** Raf's category for a product, when its Open Food Facts categories say. */
export function offCategory(tags: readonly string[]): Category | null {
  return (
    CATEGORY_TAGS.find(([, wanted]) =>
      wanted.some((tag) => tags.includes(tag)),
    )?.[0] ?? null
  );
}
