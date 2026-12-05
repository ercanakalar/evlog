import type { BarcodeProduct } from '../generated/prisma/client';
import { BarcodeProductsService } from './barcode-products.service';

const NUTELLA = '80176800';
const SUTAS = '8690767675089';
const BAG = '8682257707059';

const row = (
  barcode: string,
  fields: Partial<BarcodeProduct> = {},
): BarcodeProduct => ({
  barcode,
  found: true,
  name: 'Kept',
  brand: null,
  quantity: null,
  categories: [],
  imageUrl: null,
  fetchedAt: new Date(),
  ...fields,
});

function setup(kept: BarcodeProduct[], env = 'development') {
  const prisma = {
    barcodeProduct: {
      findMany: jest.fn().mockResolvedValue(kept),
      upsert: jest.fn(({ create }: { create: BarcodeProduct }) =>
        Promise.resolve(create),
      ),
    },
  };
  const config = { get: () => env };
  return {
    prisma,
    service: new BarcodeProductsService(prisma as never, config as never),
  };
}

const answer = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );

describe('BarcodeProductsService.lookupMany', () => {
  let fetchMock: jest.SpyInstance;
  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  it('asks only about barcodes it has not kept, and keeps unknown ones too', async () => {
    const { prisma, service } = setup([row(NUTELLA)]);
    fetchMock.mockImplementation((url: string) =>
      url.includes(SUTAS)
        ? answer(200, {
            status: 1,
            product: { product_name: 'Süzme Peynir', brands: 'Sütaş' },
          })
        : answer(404, { status: 0 }),
    );

    const found = await service.lookupMany([
      NUTELLA,
      SUTAS,
      BAG,
      '123',
      null,
      SUTAS,
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect([...found.keys()].sort()).toEqual([NUTELLA, SUTAS]);
    expect(found.get(SUTAS)).toMatchObject({
      name: 'Süzme Peynir',
      brand: 'Sütaş',
    });
    expect(prisma.barcodeProduct.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { barcode: BAG },
        create: expect.objectContaining({ found: false }),
      }),
    );
  });

  it('asks again about a barcode kept for over a month, and keeps the old answer if that fails', async () => {
    const old = row(NUTELLA, {
      fetchedAt: new Date(Date.now() - 40 * 24 * 60 * 60_000),
    });
    const { service } = setup([old]);
    fetchMock.mockRejectedValue(new Error('offline'));

    const found = await service.lookupMany([NUTELLA]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(found.get(NUTELLA)).toBe(old);
  });

  it('stops asking when Open Food Facts says to slow down, and waits before asking again', async () => {
    const { service } = setup([]);
    fetchMock.mockImplementation(() => answer(429, {}));

    expect((await service.lookupMany([SUTAS, NUTELLA, BAG])).size).toBe(0);
    // One at a time: the first answer stops the rest.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await service.lookupMany([NUTELLA]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never reaches Open Food Facts in tests', async () => {
    const { service } = setup([], 'test');
    expect((await service.lookupMany([NUTELLA])).size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
