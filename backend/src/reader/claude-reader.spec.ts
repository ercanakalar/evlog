import { ConfigService } from '@nestjs/config';
import { OcrClient } from '../receipts/ocr.client';
import {
  type ClaudeReceiptRead,
  toLabelResult,
  toReceiptResult,
} from './claude-reader';

const read = (fields: Partial<ClaudeReceiptRead>): ClaudeReceiptRead => ({
  merchantName: null,
  date: null,
  time: null,
  receiptNo: null,
  currency: null,
  total: null,
  items: [],
  ...fields,
});
const item = (
  fields: Partial<ClaudeReceiptRead['items'][number]>,
): ClaudeReceiptRead['items'][number] => ({
  name: 'SÜT 1LT',
  quantity: null,
  unit: null,
  unitPrice: null,
  totalPrice: 42.75,
  barcode: null,
  ...fields,
});
const client = () =>
  new OcrClient(new ConfigService({}) as never, {} as never, {} as never);

describe('toReceiptResult', () => {
  it('keeps what was read, in the built-in reader’s shape', () => {
    const result = toReceiptResult(
      read({
        merchantName: ' MİGROS ',
        date: '2026-11-09',
        time: '18:24',
        receiptNo: '0045',
        currency: 'try',
        total: 245.94,
        items: [
          item({
            name: 'PORTAKAL FILE (KG)',
            quantity: 4.072,
            unit: 'kg',
            unitPrice: 49.9,
            totalPrice: 203.19,
          }),
          item({ barcode: '8682257707059' }),
        ],
      }),
    );
    expect(result).toMatchObject({
      merchantName: 'MİGROS',
      issuedAt: '2026-11-09T18:24:00+03:00',
      receiptNo: '45',
      currency: 'TRY',
      total: 245.94,
      items: [
        {
          name: 'PORTAKAL FILE (KG)',
          quantity: 4.072,
          unit: 'kg',
          unitPrice: 49.9,
          totalPrice: 203.19,
        },
        { name: 'SÜT 1LT', totalPrice: 42.75, barcode: '8682257707059' },
      ],
    });
  });

  it('leaves out values the reader contract would reject, not the receipt', () => {
    const result = toReceiptResult(
      read({
        date: '2026-02-30',
        currency: '₺',
        items: [
          item({ name: '  ', totalPrice: 5 }),
          item({ totalPrice: -1 }),
          item({
            quantity: 0,
            unit: 'pcs',
            unitPrice: 1.005,
            barcode: '8682257707058',
          }),
        ],
      }),
    );
    expect(result.issuedAt).toBeUndefined();
    expect(result.currency).toBeUndefined();
    expect(result.items).toEqual([
      {
        name: 'SÜT 1LT',
        quantity: undefined,
        unit: undefined,
        unitPrice: 1,
        totalPrice: 42.75,
        barcode: undefined,
      },
    ]);
  });

  it('reports a photo without items so the app can say so', async () => {
    const result = toReceiptResult(read({ merchantName: 'BIM' }));
    expect(await client().parse(result)).toEqual({
      kind: 'failed',
      error: 'NO_ITEMS',
    });
  });

  it('passes the reader contract', async () => {
    const result = toReceiptResult(
      read({
        date: '2026-11-09',
        items: [item({ quantity: 1.0004, unit: 'kg', unitPrice: 12.345 })],
      }),
    );
    expect((await client().parse(result)).kind).toBe('parsed');
  });
});

describe('toLabelResult', () => {
  const today = new Date('2026-12-05T12:00:00Z');

  it('keeps a real expiry date and a valid barcode', () => {
    expect(
      toLabelResult(
        {
          expiresOn: '2027-03-31',
          barcode: '8682257707059',
          text: 'SKT:  03/2027\nÜT: 03/2026',
        },
        today,
      ),
    ).toEqual({
      expiresOn: '2027-03-31',
      barcode: '8682257707059',
      text: 'SKT: 03/2027 ÜT: 03/2026',
    });
  });

  it('says no date was found for an impossible or far-off date', () => {
    for (const expiresOn of ['2027-02-30', '2099-01-01', null]) {
      expect(
        toLabelResult({ expiresOn, barcode: '123', text: 'LOT 990101' }, today),
      ).toEqual({
        expiresOn: null,
        barcode: null,
        text: 'LOT 990101',
        error:
          'No expiry date found. Photograph the date printed on the pack, close up.',
      });
    }
  });
});
