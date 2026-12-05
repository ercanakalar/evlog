import Anthropic, { APIError, CredentialsError } from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';
import { z } from 'zod';
import { eanValid } from './barcode';
import type { ReceiptResult } from './receipt-parser';
import { round } from './words';

const MODEL = 'claude-opus-5-5';
/** The image types Claude reads; others (HEIC from iPhones) are turned into JPEG first. */
const CLAUDE_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
] as const;
/** Claude takes up to 10 MB of base64 per image (7.5 MB of bytes); larger photos are shrunk. */
const MAX_IMAGE_BYTES = 7_000_000;
/** Claude reads images up to this long edge at full detail; larger ones it shrinks itself. */
const MAX_SIDE = 2576;

// ───────── Receipts ─────────

const ItemRead = z.object({
  name: z.string(),
  quantity: z.number().nullable(),
  unit: z.enum(['kg', 'g', 'L', 'pcs']).nullable(),
  unitPrice: z.number().nullable(),
  totalPrice: z.number(),
  barcode: z.string().nullable(),
});

const ReceiptRead = z.object({
  merchantName: z.string().nullable(),
  /** YYYY-MM-DD */
  date: z.string().nullable(),
  /** HH:MM */
  time: z.string().nullable(),
  receiptNo: z.string().nullable(),
  currency: z.string().nullable(),
  total: z.number().nullable(),
  items: z.array(ItemRead),
});

export type ClaudeReceiptRead = z.infer<typeof ReceiptRead>;

const RECEIPT_INSTRUCTIONS = `You read photos of shop receipts, mostly from Turkish supermarkets (till receipts and e-Arşiv invoices), and report what was bought.

The photo may be one part of a long receipt photographed top to bottom in several parts. Report only what this photo shows: the store name, date or total may be on another part, so use null for anything you cannot see rather than guessing.

Items, one per purchased product line, in the order printed (a product printed on two lines is two items):
- name: the product name as printed, keeping Turkish letters (İ, Ş, Ğ, Ü, Ö, Ç), without product codes, PLU numbers, VAT rates, quantities or prices. Where letters are hard to read, give your best reading.
- quantity and unit: a weighed product prints its weight, e.g. "4,072 KG x 49,90" is 4.072 "kg"; a counted product its count, e.g. "2 ADET x 15,50" is 2 "pcs". Use "g" or "L" only when the quantity is printed in grams or litres. When no quantity is printed, use null for both.
- unitPrice: the price per kg, litre or piece when printed, otherwise null.
- totalPrice: what was charged for the line. When a discount for that product is printed right under it, use the amount after the discount.
- barcode: the EAN-13 or EAN-8 number printed for the line, digits only, otherwise null.
Lines that are not products are left out: subtotals (ARA TOPLAM), VAT (KDV, TOPKDV), discounts on the whole receipt, payment (NAKİT, KREDİ KARTI), change (PARA ÜSTÜ), loyalty points.

Turkish receipts write 1.234,56 for one thousand two hundred thirty-four and 56 kuruş; report plain numbers (1234.56). The ₺ sign or a * before an amount marks a price.

The rest of the receipt:
- merchantName: the store's name as printed at the top (the brand, e.g. "MİGROS", not the full legal company name).
- date: the purchase date as YYYY-MM-DD (receipts print it as DD.MM.YYYY or DD/MM/YYYY); time: HH:MM when printed.
- receiptNo: the number after "FİŞ NO", digits only, without leading zeros.
- currency: the ISO 4217 code; "TRY" for ₺ or TL.
- total: the grand total paid (TOPLAM or GENEL TOPLAM), not a subtotal or the VAT total.

If the photo is not a receipt, or no product line can be read, report an empty list of items.`;

/** What the app shows when no item was found (read-error.ts turns it into NO_ITEMS). */
const NO_ITEMS =
  'Could not find any items. Take a closer, straight photo of the receipt.';
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "YYYY-MM-DD" when it is a real day, else undefined. */
function day(date: string | null): string | undefined {
  const m = date ? DATE.exec(date.trim()) : null;
  if (!m) return undefined;
  const [year, month, dayOfMonth] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return month >= 1 && month <= 12 && dayOfMonth >= 1 && dayOfMonth <= lastDay
    ? m[0]
    : undefined;
}

/** The date as stored by the built-in reader: a day, or a day and Turkish time. */
function issuedAt(
  date: string | null,
  time: string | null,
): string | undefined {
  const printed = day(date);
  if (!printed) return undefined;
  const clock = time ? TIME.exec(time.trim()) : null;
  return clock ? `${printed}T${clock[1]}:${clock[2]}:00+03:00` : printed;
}

/** Within the reader contract's limits (dto/ocr-result.dto.ts), else left out. */
const price = (value: number | null, max = 10_000_000) =>
  value !== null && Number.isFinite(value) && value >= 0 && value <= max
    ? round(value, 2)
    : undefined;
const text = (value: string | null, max: number) =>
  value?.trim().slice(0, max) || undefined;
const ean = (value: string | null) => {
  const digits = value?.replace(/\D/g, '');
  return digits && eanValid(digits) ? digits : undefined;
};

/**
 * What Claude read, in the shape the built-in reader returns. Values that
 * would fail the reader contract are left out, not the whole receipt.
 */
export function toReceiptResult(read: ClaudeReceiptRead): ReceiptResult {
  const items = read.items.flatMap((item) => {
    const name = text(item.name, 200);
    const totalPrice = price(item.totalPrice);
    if (!name || totalPrice === undefined) return [];
    const quantity =
      item.quantity !== null &&
      Number.isFinite(item.quantity) &&
      item.quantity > 0 &&
      item.quantity <= 100_000
        ? round(item.quantity, 3)
        : undefined;
    return [
      {
        name,
        quantity,
        unit: quantity !== undefined ? (item.unit ?? undefined) : undefined,
        unitPrice: price(item.unitPrice),
        totalPrice,
        barcode: ean(item.barcode),
      },
    ];
  });
  if (items.length === 0) return { error: NO_ITEMS, items: [] };
  const currency = read.currency?.trim().toUpperCase();
  return {
    merchantName: text(read.merchantName, 200),
    issuedAt: issuedAt(read.date, read.time),
    receiptNo:
      read.receiptNo
        ?.replace(/\D/g, '')
        .replace(/^0+(?=\d)/, '')
        .slice(0, 20) || undefined,
    currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : undefined,
    total: price(read.total, 100_000_000),
    items: items.slice(0, 300),
  };
}

// ───────── Pack labels ─────────

const LabelRead = z.object({
  /** YYYY-MM-DD */
  expiresOn: z.string().nullable(),
  barcode: z.string().nullable(),
  text: z.string(),
});

export type ClaudeLabelRead = z.infer<typeof LabelRead>;

const LABEL_INSTRUCTIONS = `You read the expiry date from photos of food and household product packs, mostly sold in Turkey. The photo may be turned or upside down, and the date is often small inkjet or embossed print on a lid, can bottom or box side.

- expiresOn: the use-by or best-before date as YYYY-MM-DD. Turkish packs print it after "SKT" (son tüketim tarihi) or "TETT" (tavsiye edilen tüketim tarihi), imported ones after "EXP", "BEST BEFORE", "BB" or "USE BY". The production date is often printed right beside it, after "ÜT", "ÜRT", "ÜRETİM", "İMAL", "PROD" or "MFG": never report that one. When no date is labelled, report the latest date that is not labelled as a production date. A date with only a month and year (03/2027) means the last day of that month; a two-digit year (27) means 2027. Use null when no date can be read.
- barcode: the EAN-13 or EAN-8 number under the barcode, digits only, when visible; otherwise null.
- text: the text printed around the dates, as read, at most 300 characters, so the user can check it when no date was found.`;

/** What the app shows when no date was read (read-error.ts turns it into NO_DATE). */
const NO_DATE =
  'No expiry date found. Photograph the date printed on the pack, close up.';

/** The fields of LabelResultDto, filled from what Claude read. */
export function toLabelResult(read: ClaudeLabelRead, today = new Date()) {
  const printed = day(read.expiresOn);
  const year = printed ? Number(printed.slice(0, 4)) : 0;
  // As the built-in reader: lot numbers can look like dates far in the past or future.
  const plausible =
    year >= today.getUTCFullYear() - 3 && year <= today.getUTCFullYear() + 10;
  const expiresOn = printed && plausible ? printed : null;
  return {
    expiresOn,
    barcode: ean(read.barcode) ?? null,
    text: read.text.split(/\s+/).filter(Boolean).join(' ').slice(0, 300),
    ...(expiresOn ? {} : { error: NO_DATE }),
  };
}

// ───────── Asking Claude ─────────

/** True when Claude could not be reached or refused the credentials, as opposed to a photo it could not read. */
export const claudeUnavailable = (error: unknown) =>
  error instanceof APIError || error instanceof CredentialsError;

/**
 * Reads receipt and pack-label photos with Claude, through Anthropic's API.
 * Credentials come from ANTHROPIC_API_KEY or `ant auth login`.
 */
@Injectable()
export class ClaudeReader {
  private readonly logger = new Logger(ClaudeReader.name);
  private client?: Anthropic;

  /** Throws when Claude cannot be reached (see claudeUnavailable) or answers with something unusable. */
  async readReceipt(file: Buffer, mimeType: string): Promise<ReceiptResult> {
    const read = await this.ask('receipt', file, mimeType, {
      schema: ReceiptRead,
      instructions: RECEIPT_INSTRUCTIONS,
      request: 'Read this receipt.',
      // A long receipt is thousands of tokens of items.
      maxTokens: 64000,
      effort: 'medium',
    });
    return toReceiptResult(read);
  }

  /** Throws like readReceipt. */
  async readLabel(file: Buffer, mimeType: string) {
    const read = await this.ask('pack label', file, mimeType, {
      schema: LabelRead,
      instructions: LABEL_INSTRUCTIONS,
      request: 'Read the expiry date on this pack.',
      maxTokens: 16000,
      // The user waits on the screen; finding a date needs little thought.
      effort: 'low',
    });
    return toLabelResult(read);
  }

  private async ask<T extends z.ZodType>(
    what: string,
    file: Buffer,
    mimeType: string,
    options: {
      schema: T;
      instructions: string;
      request: string;
      maxTokens: number;
      effort: 'low' | 'medium';
    },
  ): Promise<z.infer<T>> {
    const image = await forClaude(file, mimeType);
    const started = performance.now();
    this.client ??= new Anthropic();
    const message = await this.client.beta.messages
      .stream({
        model: MODEL,
        max_tokens: options.maxTokens,
        // Should a safety check decline the photo, Anthropic's recommended model reads it instead.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: {
          effort: options.effort,
          format: betaZodOutputFormat(options.schema),
        },
        system: options.instructions,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: image.mimeType,
                  data: image.data.toString('base64'),
                },
              },
              { type: 'text', text: options.request },
            ],
          },
        ],
      })
      .finalMessage();
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    const { input_tokens, output_tokens } = message.usage;
    this.logger.log(
      `Read a ${what} in ${seconds}s (${input_tokens} tokens in, ${output_tokens} out)`,
    );
    if (message.stop_reason === 'refusal') {
      throw new Error(
        `Claude declined the photo (${message.stop_details?.category ?? 'no category'})`,
      );
    }
    if (message.stop_reason === 'max_tokens')
      throw new Error('Claude ran out of output tokens');
    if (message.parsed_output == null)
      throw new Error(`Claude answered without a ${what}`);
    return message.parsed_output as z.infer<T>;
  }
}

/** The photo as Claude takes it: a supported type within the size limit. */
async function forClaude(file: Buffer, mimeType: string) {
  const supported = (CLAUDE_IMAGE_TYPES as readonly string[]).includes(
    mimeType,
  );
  if (supported && file.length <= MAX_IMAGE_BYTES) {
    return {
      data: file,
      mimeType: mimeType as (typeof CLAUDE_IMAGE_TYPES)[number],
    };
  }
  const data = await sharp(file, { failOn: 'none' })
    .autoOrient()
    .resize({
      width: MAX_SIDE,
      height: MAX_SIDE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { data, mimeType: 'image/jpeg' as const };
}
