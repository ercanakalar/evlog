import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation';
import type { BarcodeProduct } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { eanValid } from '../reader/barcode';
import {
  OFF_FIELDS,
  OFF_URL,
  OFF_USER_AGENT,
  offCategory,
  parseOffAnswer,
} from './open-food-facts';
import type { ProductHint } from './product-matcher';

/** A barcode is asked about again after this long: products change, and unknown ones get added. */
const KEEP_MS = 30 * 24 * 60 * 60_000;
/** Open Food Facts allows 100 product reads a minute; this API stays below it. */
const PER_MINUTE = 90;
/** Reads go one at a time, this far apart: Open Food Facts turns away bursts. */
const GAP_MS = 700;
/** A lookup waiting longer than this behind others gives up; the barcode is asked next time. */
const MAX_WAIT_MS = 5000;
const TIMEOUT_MS = 4000;

/** What the app shows about a product from its barcode. */
export interface ProductDetails {
  name: string | null;
  brand: string | null;
  quantity: string | null;
  imageUrl: string | null;
}

export const hintOf = (row: BarcodeProduct): ProductHint => ({
  name: row.name,
  brand: row.brand,
  quantity: row.quantity,
  category: offCategory(row.categories),
});

export const detailsOf = (row: BarcodeProduct): ProductDetails => ({
  name: row.name,
  brand: row.brand,
  quantity: row.quantity,
  imageUrl: row.imageUrl,
});

/**
 * Product details by barcode from Open Food Facts, kept in the database.
 * Never throws: when Open Food Facts cannot be reached, what is kept (even if
 * old) is used, and the barcode is asked about the next time.
 */
@Injectable()
export class BarcodeProductsService {
  private readonly logger = new Logger(BarcodeProductsService.name);
  /** When the last reads were sent, for the per-minute limit. */
  private sent: number[] = [];
  /** When the next read may go. */
  private nextAt = 0;
  /** After Open Food Facts says to slow down, nothing is sent until then. */
  private blockedUntil = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** The known products among these barcodes, by barcode; invalid and unknown ones are left out. */
  async lookupMany(
    barcodes: (string | null | undefined)[],
  ): Promise<Map<string, BarcodeProduct>> {
    const codes = [
      ...new Set(barcodes.filter((b): b is string => !!b && eanValid(b))),
    ];
    if (codes.length === 0) return new Map();
    try {
      const kept = new Map(
        (
          await this.prisma.barcodeProduct.findMany({
            where: { barcode: { in: codes } },
          })
        ).map((r) => [r.barcode, r]),
      );
      const due = codes.filter((code) => {
        const row = kept.get(code);
        return !row || Date.now() - row.fetchedAt.getTime() > KEEP_MS;
      });
      for (const row of await this.fetchAll(due)) kept.set(row.barcode, row);
      return new Map([...kept].filter(([, row]) => row.found));
    } catch (error) {
      this.logger.warn(`Could not look up barcodes: ${String(error)}`);
      return new Map();
    }
  }

  private async fetchAll(codes: string[]): Promise<BarcodeProduct[]> {
    // Tests never reach Open Food Facts.
    if (
      codes.length === 0 ||
      this.config.get('NODE_ENV', { infer: true }) === 'test'
    )
      return [];
    const rows: BarcodeProduct[] = [];
    for (const code of codes) {
      if (Date.now() < this.blockedUntil) break;
      const at = Math.max(Date.now(), this.nextAt);
      if (at - Date.now() > MAX_WAIT_MS || !this.mayAsk()) break;
      this.nextAt = at + GAP_MS;
      if (at > Date.now())
        await new Promise((resolve) => setTimeout(resolve, at - Date.now()));
      const row = await this.fetchOne(code);
      if (row) rows.push(row);
    }
    if (rows.length < codes.length) {
      this.logger.warn(
        `Open Food Facts answered ${rows.length} of ${codes.length} barcodes; the rest are asked next time`,
      );
    }
    return rows;
  }

  /** Counts a read against the per-minute limit, or says there is none left. */
  private mayAsk(): boolean {
    const now = Date.now();
    this.sent = this.sent.filter((at) => now - at < 60_000);
    if (this.sent.length >= PER_MINUTE) return false;
    this.sent.push(now);
    return true;
  }

  /** The stored row, or undefined when Open Food Facts did not answer. */
  private async fetchOne(barcode: string): Promise<BarcodeProduct | undefined> {
    try {
      const url = `${OFF_URL}/api/v2/product/${barcode}?fields=${OFF_FIELDS}`;
      const response = await fetch(url, {
        headers: { 'User-Agent': OFF_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 429) {
        const wait = Number(response.headers.get('retry-after')) || 60;
        this.blockedUntil = Date.now() + Math.min(wait, 3600) * 1000;
        return undefined;
      }
      // An unknown barcode is a 404 with a JSON body saying so.
      if (!response.ok && response.status !== 404) return undefined;
      const product = parseOffAnswer(await response.json());
      const data = {
        found: product !== null,
        name: product?.name ?? null,
        brand: product?.brand ?? null,
        quantity: product?.quantity ?? null,
        categories: product?.categories ?? [],
        imageUrl: product?.imageUrl ?? null,
        fetchedAt: new Date(),
      };
      return await this.prisma.barcodeProduct.upsert({
        where: { barcode },
        create: { barcode, ...data },
        update: data,
      });
    } catch (error) {
      this.logger.warn(
        `Open Food Facts lookup of ${barcode} failed: ${String(error)}`,
      );
      return undefined;
    }
  }
}
