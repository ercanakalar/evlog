import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup-app';
import { GoogleVerifier } from '../src/auth/google-verifier';
import { MailService } from '../src/mail/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { ReceiptsService } from '../src/receipts/receipts.service';
import { FakeOcr } from './fake-ocr';
import cityGross from './fixtures/city-gross.json';

/** A minimal JPEG header plus random bytes: passes magic-number checks, unique hash. */
const jpeg = () =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
    randomBytes(256),
  ]);

/** Photos on disk right now. */
const storedFiles = () =>
  existsSync('./uploads-test')
    ? readdirSync('./uploads-test', { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length
    : 0;

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

describe('Raf API (e2e)', () => {
  let app: INestApplication<App>;
  const ocr = new FakeOcr();
  let token: string;

  const api = () => request(app.getHttpServer());
  const auth = (t = token) => ({ Authorization: `Bearer ${t}` });

  const register = async (email: string) => {
    const res = await api()
      .post('/api/v1/auth/register')
      .send({ email, password: 'Sup3rSecret', fullName: email.split('@')[0] })
      .expect(201);
    return res.body.accessToken as string;
  };

  const scan = (parts = 1, t = token) => {
    const req = api().post('/api/v1/receipts').set(auth(t));
    for (let i = 0; i < parts; i++) {
      void req.attach('files', jpeg(), { filename: `r${i}.jpg`, contentType: 'image/jpeg' });
    }
    return req;
  };

  /** Uploads are read in the background: sends the request and waits until that is done. */
  const read = async (upload: request.Test, t = token) => {
    const { body } = await upload.expect(201);
    expect(body.status).toBe('PROCESSING');
    for (let i = 0; i < 200; i++) {
      const res = await api().get(`/api/v1/receipts/${body.id}`).set(auth(t)).expect(200);
      if (!['PENDING', 'PROCESSING'].includes(res.body.status)) return res;
      await new Promise((done) => setTimeout(done, 20));
    }
    throw new Error('The receipt was not read');
  };

  beforeAll(async () => {
    await ocr.start(4599);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    token = await register('deniz@example.com');
  });

  afterAll(async () => {
    await app.close();
    await ocr.stop();
  });

  it('answers health checks, with and without the database', async () => {
    expect((await api().get('/health').expect(200)).body.details.database.status).toBe('up');
    await api().get('/health/live').expect(200, { status: 'ok' });
  });

  it('rejects unknown fields and weak passwords', async () => {
    const res = await api()
      .post('/api/v1/auth/register')
      .send({ email: 'x@example.com', password: 'weak', fullName: 'X', isAdmin: true })
      .expect(400);
    expect(res.body.message).toEqual(expect.arrayContaining(['property isAdmin should not exist']));
  });

  it('turns Google sign-in off when no client id is configured', async () => {
    await api().post('/api/v1/auth/google').send({ idToken: 'x' }).expect(503);
  });

  it('reads a receipt, matches products, and on save starts countdowns and counts', async () => {
    await api().post('/api/v1/home-items').set(auth()).send({ name: 'Whole milk', count: 1 }).expect(201);
    // None at home yet: the receipt alone makes it 1.
    const pasta = await api().post('/api/v1/home-items').set(auth()).send({ name: 'Pasta', count: 0 }).expect(201);
    expect(pasta.body.count).toBe(0);
    // Counted by weight: the weighed bananas and the 500 g pasta pack add kilograms.
    await api().post('/api/v1/home-items').set(auth()).send({ name: 'Bananas', unit: 'KG', count: 0.25 }).expect(201);
    await api().post('/api/v1/home-items').set(auth()).send({ name: 'Pasta 500', unit: 'KG', count: 0 }).expect(201);
    await api().post('/api/v1/home-items').set(auth()).send({ name: 'Eggs', count: 1.5 }).expect(400);

    ocr.respond = () => ({
      status: 200,
      body: {
        merchantName: 'BİM',
        issuedAt: daysAgo(1),
        total: 349.2,
        items: [
          { name: 'TAM YAGLI SUT 1L', quantity: 2, totalPrice: 112 },
          { name: 'MAKARNA 500G', totalPrice: 34.5 },
          { name: 'MUZ KG', quantity: 1.12, unit: 'kg', totalPrice: 96.3 },
          { name: 'BULASIK DET 750ML', totalPrice: 89.9 },
          { name: 'XQ URUN', totalPrice: 16.5 },
        ],
      },
    });
    const scanned = await read(scan());
    expect(scanned.body.status).toBe('PARSED');
    expect(scanned.body.items.map((i: { name: string }) => i.name)).toEqual([
      'Whole milk 1 L', 'Pasta 500 g', 'Bananas 1.12 kg', 'Dish soap 750 ml', 'Xq Urun',
    ]);
    expect(scanned.body.items[4]).toMatchObject({ category: 'OTHER', needsReview: true });
    expect(scanned.body.items[0]).toMatchObject({ category: 'DAIRY_EGGS', shelfLifeDays: 7 });

    // The user fixes the unknown line before saving.
    const lines = scanned.body.items.map((i: Record<string, unknown>) => ({
      name: i.name, rawName: i.rawName, quantity: Number(i.quantity), unit: i.unit ?? undefined,
      totalPrice: Number(i.totalPrice),
    }));
    lines[4] = { ...lines[4], name: 'Sponges', category: 'HOUSEHOLD', checked: true };
    const edited = await api()
      .patch(`/api/v1/receipts/${scanned.body.id}`)
      .set(auth())
      .send({ items: lines })
      .expect(200);
    expect(edited.body.items[4]).toMatchObject({ name: 'Sponges', needsReview: false });

    await api().post(`/api/v1/receipts/${scanned.body.id}/confirm`).set(auth()).expect(200);

    const home = await api().get('/api/v1/home-items').set(auth()).expect(200);
    const counts = Object.fromEntries(
      home.body.map((h: { name: string; count: number }) => [h.name, h.count]),
    );
    // Checked lines no at-home product matched are added: the dish soap, and the sponges the user fixed.
    expect(counts).toEqual({ 'Whole milk': 3, Pasta: 1, Bananas: 1.37, 'Pasta 500': 0.5, 'Dish soap': 1, Sponges: 1 });
    expect(home.body.find((h: { name: string }) => h.name === 'Bananas')).toMatchObject({
      unit: 'KG',
      lastMatchAdded: 1.12,
    });
    expect(home.body.find((h: { name: string }) => h.name === 'Whole milk')).toMatchObject({
      lastMatchAdded: 2,
      lastMatchMarket: 'BİM',
    });

    const shelf = await api().get('/api/v1/items?expiring=true').set(auth()).expect(200);
    expect(shelf.body[0]).toMatchObject({ name: 'Bananas 1.12 kg', daysLeft: 4, totalDays: 5 });
    expect(shelf.body.some((i: { name: string }) => i.name.startsWith('Dish soap'))).toBe(false);

    // Opening the milk shortens its countdown.
    const milk = shelf.body.find((i: { name: string }) => i.name === 'Whole milk 1 L');
    expect(milk.daysLeft).toBe(6);
    const opened = await api().patch(`/api/v1/items/${milk.id}`).set(auth()).send({ opened: true }).expect(200);
    expect(opened.body.daysLeft).toBe(3);
    expect(opened.body.history).toHaveLength(1);
    // Using it up takes the 2 bottles back off the count at home (3 -> 1).
    const usedUp = await api().patch(`/api/v1/items/${milk.id}`).set(auth()).send({ usedUp: true }).expect(200);
    expect(usedUp.body.addedToList).toBeNull();
    const after = await api().get('/api/v1/items').set(auth()).expect(200);
    expect(after.body.some((i: { id: string }) => i.id === milk.id)).toBe(false);
    const homeAfter = await api().get('/api/v1/home-items').set(auth()).expect(200);
    expect(homeAfter.body.find((h: { name: string }) => h.name === 'Whole milk').count).toBe(1);
  });

  it('matches lines typed in by hand when the reader fails', async () => {
    ocr.respond = () => ({ status: 200, body: { error: 'Too blurry' } });
    const failed = await read(scan());
    expect(failed.body).toMatchObject({ status: 'FAILED', ocrError: 'UNREADABLE' });
    const typed = await api()
      .patch(`/api/v1/receipts/${failed.body.id}`)
      .set(auth())
      .send({
        merchantName: 'Şok',
        issuedAt: daysAgo(2),
        totalAmount: 128.5,
        items: [{ name: 'KRM PEYN 200G', totalPrice: 72.5 }, { name: 'ZZ URUN', totalPrice: 56 }],
      })
      .expect(200);
    expect(typed.body.status).toBe('PARSED');
    expect(typed.body.items).toEqual([
      expect.objectContaining({ name: 'Cream cheese 200 g', rawName: 'KRM PEYN 200G', needsReview: false }),
      expect.objectContaining({ name: 'Zz Urun', category: 'OTHER', needsReview: true }),
    ]);
    await api().delete(`/api/v1/receipts/${failed.body.id}`).set(auth()).expect(204);
  });

  it('joins the parts of a long receipt', async () => {
    let part = 0;
    ocr.respond = () => {
      part += 1;
      return part === 1
        ? { status: 200, body: { merchantName: 'Migros', issuedAt: daysAgo(3), items: [
            { name: 'YUMURTA 15LI', totalPrice: 139.5 }, { name: 'EKMEK', totalPrice: 20 },
          ] } }
        : { status: 200, body: { total: 199.5, items: [
            { name: 'EKMEK', totalPrice: 20 }, { name: 'DOMATES', totalPrice: 40 },
          ] } };
    };
    const res = await read(scan(2));
    expect(res.body.merchantName).toBe('Migros');
    expect(res.body.totalAmount).toBe('199.5');
    expect(res.body.items.map((i: { name: string }) => i.name)).toEqual(['Eggs 15 pack', 'Bread', 'Tomatoes']);
    await api().post(`/api/v1/receipts/${res.body.id}/confirm`).set(auth()).expect(200);
  });

  it('lists trips by market and reports spending', async () => {
    const all = await api().get('/api/v1/receipts?status=CONFIRMED').set(auth()).expect(200);
    expect(all.body.map((r: { merchantName: string }) => r.merchantName)).toEqual(['BİM', 'Migros']);
    const bim = await api().get(`/api/v1/receipts?market=${encodeURIComponent('BİM')}`).set(auth()).expect(200);
    expect(bim.body).toHaveLength(1);
    expect(bim.body[0]._count.items).toBe(5);

    const markets = await api().get('/api/v1/receipts/markets').set(auth()).expect(200);
    expect(markets.body).toHaveLength(2);

    const spending = await api().get('/api/v1/insights/spending?months=6&utcOffset=180').set(auth()).expect(200);
    expect(spending.body.months).toHaveLength(6);
    const total = spending.body.months.reduce((sum: number, m: { total: string }) => sum + Number(m.total), 0);
    expect(total).toBeCloseTo(548.7, 2);
    expect(spending.body.byCategory[0].category).toBeDefined();

    const home = await api().get('/api/v1/insights/home?utcOffset=180').set(auth()).expect(200);
    expect(home.body.lastTrip).toMatchObject({ merchantName: 'BİM', itemCount: 5 });
    expect(home.body.useSoon.length).toBeGreaterThan(0);
  });

  it('keeps market lists with last prices and running-low suggestions', async () => {
    const list = await api().post('/api/v1/lists').set(auth()).send({ name: 'Weekend shop' }).expect(201);
    const pasta = await api()
      .post(`/api/v1/lists/${list.body.id}/items`)
      .set(auth())
      .send({ name: 'Pasta' })
      .expect(201);
    await api().post(`/api/v1/lists/${list.body.id}/items`).set(auth()).send({ name: 'Saffron' }).expect(201);
    await api().patch(`/api/v1/list-items/${pasta.body.id}`).set(auth()).send({ done: true }).expect(200);
    await api().post('/api/v1/home-items').set(auth()).send({ name: 'Olive oil', count: 1 }).expect(201);

    const res = await api().get('/api/v1/lists').set(auth()).expect(200);
    expect(res.body.lists[0].items).toEqual([
      expect.objectContaining({ name: 'Pasta', done: true, lastPrice: '34.50' }),
      expect.objectContaining({ name: 'Saffron', done: false, lastPrice: null }),
    ]);
    expect(res.body.runningLow[0]).toMatchObject({ name: 'Pasta 500', unit: 'KG', count: 0.5 });
    expect(res.body.runningLow).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Pasta', unit: 'PIECE', count: 1 }),
        expect.objectContaining({ name: 'Olive oil', unit: 'PIECE', count: 1 }),
        expect.objectContaining({ name: 'Whole milk', unit: 'PIECE', count: 1 }),
      ]),
    );

    // Switching a kg item to pieces rounds its amount.
    const items = await api().get('/api/v1/home-items').set(auth()).expect(200);
    const bananas = items.body.find((h: { name: string }) => h.name === 'Bananas');
    const switched = await api()
      .patch(`/api/v1/home-items/${bananas.id}`)
      .set(auth())
      .send({ unit: 'PIECE' })
      .expect(200);
    expect(switched.body).toMatchObject({ unit: 'PIECE', count: 1, lastMatchAdded: null });
  });

  it('puts products that run out at home on the market list', async () => {
    const counts = async () =>
      Object.fromEntries(
        (await api().get('/api/v1/home-items').set(auth()).expect(200)).body.map(
          (h: { name: string; count: number }) => [h.name, h.count],
        ),
      );
    const shelf = await api().get('/api/v1/items').set(auth()).expect(200);
    const pasta = shelf.body.find((i: { name: string }) => i.name === 'Pasta 500 g');
    const useUp = (usedUp: boolean) =>
      api().patch(`/api/v1/items/${pasta.id}`).set(auth()).send({ usedUp, newListName: 'Market' }).expect(200);

    // The 500 g pack matches "Pasta" (1 piece) and "Pasta 500" (0.5 kg): both reach 0
    // and go on the first list; the ticked-off "Pasta" there does not count.
    const first = await useUp(true);
    expect(first.body.addedToList).toMatchObject({ name: 'Weekend shop', added: ['Pasta', 'Pasta 500'] });
    expect(await counts()).toMatchObject({ Pasta: 0, 'Pasta 500': 0 });

    // Marking it again changes nothing; undoing gives the counts back.
    expect((await useUp(true)).body.addedToList).toBeNull();
    expect(await counts()).toMatchObject({ Pasta: 0, 'Pasta 500': 0 });
    await useUp(false);
    expect(await counts()).toMatchObject({ Pasta: 1, 'Pasta 500': 0.5 });

    // Already on the list and not bought yet: not added twice.
    expect((await useUp(true)).body.addedToList).toBeNull();
    const lists = await api().get('/api/v1/lists').set(auth()).expect(200);
    expect(lists.body.lists).toHaveLength(1);
    expect(lists.body.lists[0].items.map((i: { name: string; done: boolean }) => [i.name, i.done])).toEqual([
      ['Pasta', true],
      ['Saffron', false],
      ['Pasta', false],
      ['Pasta 500', false],
    ]);
  });

  it('makes a list for products that run out when there is none', async () => {
    const token = await register('lists@example.com');
    await api().post('/api/v1/home-items').set(auth(token)).send({ name: 'Whole milk', count: 0 }).expect(201);
    ocr.respond = () => ({
      status: 200,
      body: { merchantName: 'A101', issuedAt: daysAgo(1), total: 56, items: [{ name: 'TAM YAGLI SUT 1L', totalPrice: 56 }] },
    });
    const scanned = await read(scan(1, token), token);
    const confirmed = await api().post(`/api/v1/receipts/${scanned.body.id}/confirm`).set(auth(token)).expect(200);
    const milk = confirmed.body.items[0];

    const res = await api()
      .patch(`/api/v1/items/${milk.id}`)
      .set(auth(token))
      .send({ usedUp: true, newListName: 'Market' })
      .expect(200);
    expect(res.body.addedToList).toMatchObject({ name: 'Market', added: ['Whole milk'] });

    // Deleting the receipt takes back nothing more: the milk it added was used up.
    await api().delete(`/api/v1/receipts/${scanned.body.id}`).set(auth(token)).expect(204);
    const home = await api().get('/api/v1/home-items').set(auth(token)).expect(200);
    expect(home.body[0]).toMatchObject({ name: 'Whole milk', count: 0 });
    await api().delete('/api/v1/me').set(auth(token)).expect(204);
  });

  it('starts new products at 1 and adds one lowered to 0 to the list only when asked', async () => {
    const token = await register('zero@example.com');
    const kefir = await api().post('/api/v1/home-items').set(auth(token)).send({ name: 'Kefir' }).expect(201);
    expect(kefir.body.count).toBe(1);
    const rice = await api().post('/api/v1/home-items').set(auth(token)).send({ name: 'Rice', unit: 'KG' }).expect(201);
    expect(rice.body).toMatchObject({ unit: 'KG', count: 1 });

    // Lowering to 0 only changes the count; the app asks before adding.
    await api().patch(`/api/v1/home-items/${kefir.body.id}`).set(auth(token)).send({ count: 0 }).expect(200);
    expect((await api().get('/api/v1/lists').set(auth(token)).expect(200)).body.lists).toEqual([]);

    const addToList = () =>
      api().post(`/api/v1/home-items/${kefir.body.id}/shopping-list`).set(auth(token)).send({ newListName: 'Market' }).expect(200);
    expect((await addToList()).body.addedToList).toMatchObject({ name: 'Market', added: ['Kefir'] });
    // Already on the list and not bought yet: not added twice.
    expect((await addToList()).body.addedToList).toBeNull();
    const lists = await api().get('/api/v1/lists').set(auth(token)).expect(200);
    expect(lists.body.lists).toEqual([
      expect.objectContaining({ name: 'Market', items: [expect.objectContaining({ name: 'Kefir', done: false })] }),
    ]);
    await api().delete('/api/v1/me').set(auth(token)).expect(204);
  });

  it('keeps recipes and suggests what can be cooked with what is at home', async () => {
    const token = await register('chef@example.com');
    const add = (name: string, count: number) =>
      api().post('/api/v1/home-items').set(auth(token)).send({ name, count }).expect(201);
    await add('Eggs', 6);
    await add('Tomatoes', 0);
    await add('Tomato paste', 2);
    await add('Pasta', 1);
    const recipe = (name: string, ingredients: { name: string; amount?: string; optional?: boolean }[]) =>
      api().post('/api/v1/recipes').set(auth(token)).send({ name, ingredients });

    const menemen = await recipe('Menemen', [
      { name: 'Eggs', amount: '3' },
      { name: 'Tomatoes', amount: '2' },
      { name: 'Parsley', optional: true },
    ]).expect(201);
    expect(menemen.body).toMatchObject({
      addedBy: { fullName: 'chef' },
      needed: 2,
      have: 1,
      // Tomato paste is not tomatoes, and parsley is only nice to have.
      missing: ['Tomatoes'],
      ingredients: [
        { name: 'Eggs', amount: '3', atHome: { name: 'Eggs' } },
        { name: 'Tomatoes', atHome: null },
        { name: 'Parsley', amount: null, optional: true, atHome: null },
      ],
    });
    await recipe('Pasta', [{ name: 'Pasta' }, { name: 'Tomato paste', amount: '1 tbsp' }]).expect(201);
    await recipe('Börek', [{ name: 'Yufka' }, { name: 'Cheese' }, { name: 'Eggs' }]).expect(201);
    await recipe('Nothing', []).expect(400);

    const names = async () =>
      (await api().get('/api/v1/recipes').set(auth(token)).expect(200)).body.map((r: { name: string }) => r.name);
    expect(await names()).toEqual(['Pasta', 'Menemen', 'Börek']);

    // What is missing goes on the list once.
    const toList = () =>
      api().post(`/api/v1/recipes/${menemen.body.id}/shopping-list`).set(auth(token)).send({ newListName: 'Market' }).expect(200);
    expect((await toList()).body.addedToList).toMatchObject({ name: 'Market', added: ['Tomatoes'] });
    expect((await toList()).body.addedToList).toBeNull();

    // Tomatoes bought: Menemen can be cooked now.
    const tomatoes = (await api().get('/api/v1/home-items').set(auth(token))).body.find(
      (h: { name: string }) => h.name === 'Tomatoes',
    );
    await api().patch(`/api/v1/home-items/${tomatoes.id}`).set(auth(token)).send({ count: 4 }).expect(200);
    // Both can be cooked now: by name.
    expect(await names()).toEqual(['Menemen', 'Pasta', 'Börek']);
    expect((await api().get(`/api/v1/recipes/${menemen.body.id}`).set(auth(token)).expect(200)).body.missing).toEqual([]);

    const edited = await api()
      .patch(`/api/v1/recipes/${menemen.body.id}`)
      .set(auth(token))
      .send({ name: 'Menemen with cheese', steps: '  ', ingredients: [{ name: 'Eggs' }, { name: 'Cheese' }] })
      .expect(200);
    expect(edited.body).toMatchObject({ name: 'Menemen with cheese', steps: null, missing: ['Cheese'] });
    expect(edited.body.ingredients.map((i: { name: string }) => i.name)).toEqual(['Eggs', 'Cheese']);

    // Someone else's recipe is not found.
    const other = await register('notchef@example.com');
    await api().get(`/api/v1/recipes/${menemen.body.id}`).set(auth(other)).expect(404);
    await api().delete(`/api/v1/recipes/${menemen.body.id}`).set(auth(other)).expect(404);
    await api().delete(`/api/v1/recipes/${menemen.body.id}`).set(auth(token)).expect(204);
    expect(await names()).toEqual(['Pasta', 'Börek']);
    await api().delete('/api/v1/me').set(auth(other)).expect(204);
    await api().delete('/api/v1/me').set(auth(token)).expect(204);
  });

  it('suggests built-in recipes from what is at home and from what a receipt bought', async () => {
    const token = await register('ideas@example.com');
    for (const name of ['Eggs', 'Tomatoes', 'Peppers']) {
      await api().post('/api/v1/home-items').set(auth(token)).send({ name, count: 3 }).expect(201);
    }
    const ideas = async (lang = 'en') =>
      (await api().get('/api/v1/recipe-ideas').set(auth(token)).set('Accept-Language', lang).expect(200)).body as {
        key: string;
        missing: string[];
      }[];
    // Salt and oil are staples: menemen can be cooked with eggs, tomatoes and peppers.
    const first = await ideas();
    expect(first.length).toBeGreaterThan(0);
    expect(first.find((i) => i.key === 'menemen')).toMatchObject({ missing: [] });
    expect(first[0]!.missing).toEqual([]);

    const menemen = await api().get('/api/v1/recipe-ideas/menemen').set(auth(token)).set('Accept-Language', 'tr').expect(200);
    expect(menemen.body).toMatchObject({ name: 'Menemen', savedAs: null });
    expect(menemen.body.ingredients).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Yumurta', amount: '3', atHome: expect.objectContaining({ name: 'Eggs' }) }),
        expect.objectContaining({ name: 'Zeytinyağı', amount: '2 yemek kaşığı', staple: true }),
      ]),
    );
    await api().get('/api/v1/recipe-ideas/no-such-dish').set(auth(token)).expect(404);

    // Saved once, in the app's language, and no longer suggested.
    const saved = await api().post('/api/v1/recipe-ideas/menemen/save').set(auth(token)).set('Accept-Language', 'tr').expect(201);
    expect(saved.body).toMatchObject({ name: 'Menemen', catalogKey: 'menemen', missing: [] });
    expect(saved.body.ingredients).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Tuz', optional: true })]));
    const again = await api().post('/api/v1/recipe-ideas/menemen/save').set(auth(token)).expect(201);
    expect(again.body.id).toBe(saved.body.id);
    expect((await ideas()).map((i) => i.key)).not.toContain('menemen');
    expect((await api().get('/api/v1/recipe-ideas/menemen').set(auth(token)).expect(200)).body.savedAs).toBe(saved.body.id);

    const list = await api()
      .post('/api/v1/recipe-ideas/kuru-fasulye/shopping-list')
      .set(auth(token))
      .send({ newListName: 'Market' })
      .expect(200);
    expect(list.body.addedToList).toMatchObject({ name: 'Market', added: expect.arrayContaining(['White beans', 'Onions']) });

    // A receipt with chicken and spinach: dishes that use them, and the saved menemen is not one.
    ocr.respond = () => ({
      status: 200,
      body: {
        merchantName: 'Migros',
        issuedAt: daysAgo(0),
        total: 331,
        items: [
          { name: 'TAVUK GOGUS 1KG', totalPrice: 289 },
          { name: 'ISPANAK 500G', totalPrice: 42 },
        ],
      },
    });
    const receipt = await read(scan(1, token), token);
    await api().post(`/api/v1/receipts/${receipt.body.id}/confirm`).set(auth(token)).expect(200);
    const forReceipt = await api().get(`/api/v1/recipe-ideas/for-receipt/${receipt.body.id}`).set(auth(token)).expect(200);
    expect(forReceipt.body.recipes).toEqual([]);
    const uses = forReceipt.body.ideas.map((i: { key: string; uses: string[] }) => [i.key, i.uses]);
    expect(uses.length).toBeGreaterThan(3);
    expect(uses).toEqual(expect.arrayContaining([['ispanakli-yumurta', ['Spinach']], ['tavuk-sote', ['Chicken breast']]]));
    expect(uses.map(([key]: [string]) => key)).not.toContain('menemen');
    await api().get(`/api/v1/recipe-ideas/for-receipt/${receipt.body.id}`).set(auth(await register('other-ideas@example.com'))).expect(404);
    await api().delete('/api/v1/me').set(auth(token)).expect(204);
  });

  it('shows what is at home by brand and pack size', async () => {
    const token = await register('brands@example.com');
    const ayran = await api().post('/api/v1/home-items').set(auth(token)).send({ name: 'Ayran', count: 0 }).expect(201);
    expect(ayran.body.variants).toEqual([]);
    ocr.respond = () => ({
      status: 200,
      body: {
        merchantName: 'Migros',
        issuedAt: daysAgo(1),
        total: 75,
        items: [
          { name: 'SUTAS AYRAN 1000ML', totalPrice: 45 },
          { name: 'SUTAS AYRAN 250 ML', totalPrice: 15, quantity: 2 },
        ],
      },
    });
    const scanned = await read(scan(1, token), token);
    expect(scanned.body.items[0]).toMatchObject({ name: 'Ayran 1000 ml', brand: { name: 'Sütaş' }, packAmount: '1000', packUnit: 'ml' });
    const confirmed = await api().post(`/api/v1/receipts/${scanned.body.id}/confirm`).set(auth(token)).expect(200);

    const detail = await api().get(`/api/v1/home-items/${ayran.body.id}`).set(auth(token)).expect(200);
    expect(detail.body).toMatchObject({ name: 'Ayran', count: 3 });
    expect(detail.body.variants).toEqual([
      expect.objectContaining({ brand: 'Sütaş', name: 'Ayran 250 ml', packAmount: 250, packUnit: 'ml', count: 2, lastMarket: 'Migros' }),
      expect.objectContaining({ brand: 'Sütaş', name: 'Ayran 1000 ml', packAmount: 1000, packUnit: 'ml', count: 1 }),
    ]);
    const list = await api().get('/api/v1/home-items').set(auth(token)).expect(200);
    expect(list.body[0].variants).toHaveLength(2);

    // The shelf shows the brand too; using up the big bottle removes it from the breakdown.
    const big = confirmed.body.items[0];
    const item = await api().get(`/api/v1/items/${big.id}`).set(auth(token)).expect(200);
    expect(item.body).toMatchObject({ brand: { name: 'Sütaş' }, packAmount: 1000, packUnit: 'ml' });
    await api().patch(`/api/v1/items/${big.id}`).set(auth(token)).send({ usedUp: true }).expect(200);
    const after = await api().get(`/api/v1/home-items/${ayran.body.id}`).set(auth(token)).expect(200);
    expect(after.body.count).toBe(2);
    expect(after.body.variants).toEqual([expect.objectContaining({ packAmount: 250, count: 2 })]);
    await api().delete('/api/v1/me').set(auth(token)).expect(204);
  });

  it('tracks only the checked lines and adds the ones missing at home', async () => {
    const token = await register('choices@example.com');
    await api().post('/api/v1/home-items').set(auth(token)).send({ name: 'Bread', count: 0 }).expect(201);
    ocr.respond = () => ({
      status: 200,
      body: {
        merchantName: 'Şok',
        issuedAt: daysAgo(1),
        total: 95,
        items: [
          { name: 'SUTAS AYRAN 1000ML', totalPrice: 45 },
          { name: 'EKMEK', totalPrice: 20 },
          { name: 'TAM YAGLI SUT 1L', totalPrice: 30 },
        ],
      },
    });
    const scanned = await read(scan(1, token), token);
    const lines = scanned.body.items.map((i: Record<string, unknown>) => ({
      name: i.name, rawName: i.rawName, quantity: Number(i.quantity), totalPrice: Number(i.totalPrice), checked: true,
    }));
    // Every line starts checked; the user unchecks the bread, which matches an at-home product.
    expect(scanned.body.items.map((i: { onShelf: boolean; countAtHome: boolean | null }) => [i.onShelf, i.countAtHome])).toEqual([
      [true, true], [true, true], [true, true],
    ]);
    lines[1].onShelf = false;
    lines[1].countAtHome = false;
    const edited = await api().patch(`/api/v1/receipts/${scanned.body.id}`).set(auth(token)).send({ items: lines }).expect(200);
    expect(edited.body.items.map((i: { onShelf: boolean; countAtHome: boolean | null }) => [i.onShelf, i.countAtHome])).toEqual([
      [true, true], [false, false], [true, true],
    ]);
    await api().post(`/api/v1/receipts/${scanned.body.id}/confirm`).set(auth(token)).expect(200);

    const home = await api().get('/api/v1/home-items').set(auth(token)).expect(200);
    expect(Object.fromEntries(home.body.map((h: { name: string; count: number }) => [h.name, h.count]))).toEqual({ Ayran: 1, Bread: 0, 'Whole milk': 1 });
    const shelf = await api().get('/api/v1/items').set(auth(token)).expect(200);
    expect(shelf.body.map((i: { name: string }) => i.name).sort()).toEqual(['Ayran 1000 ml', 'Whole milk 1 L']);
    // Spending is still the whole receipt.
    const trips = await api().get('/api/v1/receipts?status=CONFIRMED').set(auth(token)).expect(200);
    expect(trips.body[0].totalAmount).toBe('95');
    await api().delete('/api/v1/me').set(auth(token)).expect(204);
  });

  it('keeps users apart and deletes accounts', async () => {
    const other = await register('other@example.com');
    const mine = await api().get('/api/v1/receipts').set(auth()).expect(200);
    await api().get(`/api/v1/receipts/${mine.body[0].id}`).set(auth(other)).expect(404);

    const me = await api().get('/api/v1/me').set(auth()).expect(200);
    expect(me.body).toMatchObject({ marketCount: 2, signInMethods: ['password'], reminderLeadDays: 2 });
    const updated = await api().patch('/api/v1/me/settings').set(auth()).send({ reminderLeadDays: 3 }).expect(200);
    expect(updated.body.reminderLeadDays).toBe(3);

    await api().delete('/api/v1/me').set(auth(other)).expect(204);
  });

  it('deletes photos with their receipt and with the account', async () => {
    const before = storedFiles();
    const leaver = await register('leaver@example.com');
    const first = await read(scan(2, leaver), leaver);
    await read(scan(1, leaver), leaver);
    expect(storedFiles()).toBe(before + 3);

    await api().delete(`/api/v1/receipts/${first.body.id}`).set(auth(leaver)).expect(204);
    expect(storedFiles()).toBe(before + 1);

    await api().delete('/api/v1/me').set(auth(leaver)).expect(204);
    expect(storedFiles()).toBe(before);

    // The access token outlives the account, but is refused: no photo is left.
    await scan(1, leaver).expect(401);
    expect(storedFiles()).toBe(before);
  });

  describe('reading in the background', () => {
    let user: string;
    beforeAll(async () => {
      user = await register('reader@example.com');
    });

    it('lists receipts that are not saved yet, and limits how many wait', async () => {
      // Answered later through the callback, so they stay in the queue.
      ocr.respond = () => ({ status: 202 });
      const sent: string[] = [];
      for (let i = 0; i < 3; i++) sent.push((await scan(1, user).expect(201)).body.id);
      const refused = await scan(1, user).expect(429);
      expect(refused.body.code).toBe('TOO_MANY_READING');
      const unsaved = await api().get('/api/v1/receipts?unsaved=true').set(auth(user)).expect(200);
      expect(unsaved.body.map((r: { id: string }) => r.id).sort()).toEqual([...sent].sort());
      for (const id of sent) await api().delete(`/api/v1/receipts/${id}`).set(auth(user)).expect(204);
    });

    it('names products in the language of the app', async () => {
      ocr.respond = () => ({
        status: 200,
        body: { merchantName: 'BİM', issuedAt: daysAgo(1), items: [{ name: 'TAM YAGLI SUT 1L', totalPrice: 50 }] },
      });
      const { body } = await read(scan(1, user).set('accept-language', 'tr'), user);
      expect(body.items[0]).toMatchObject({ name: 'Tam yağlı süt 1 L', rawName: 'TAM YAGLI SUT 1L' });
    });

    it('takes up receipts that were being read when the API stopped', async () => {
      ocr.respond = () => ({ status: 202 });
      const { body } = await scan(1, user).expect(201);
      ocr.respond = () => ({
        status: 200,
        body: { merchantName: 'Şok', issuedAt: daysAgo(1), items: [{ name: 'EKMEK', totalPrice: 20 }] },
      });
      await app.get(ReceiptsService).resume();
      for (let i = 0; i < 100; i++) {
        const res = await api().get(`/api/v1/receipts/${body.id}`).set(auth(user)).expect(200);
        if (res.body.status === 'PARSED') {
          expect(res.body.merchantName).toBe('Şok');
          return;
        }
        await new Promise((done) => setTimeout(done, 20));
      }
      throw new Error('The receipt was not read');
    });
  });

  describe('sign-in security', () => {
    const login = (email: string, password: string) =>
      api().post('/api/v1/auth/login').send({ email, password });
    const refresh = (refreshToken: string) => api().post('/api/v1/auth/refresh').send({ refreshToken });
    const google = (email: string, sub: string) => {
      jest.spyOn(app.get(GoogleVerifier), 'verify').mockResolvedValue({ sub, email, name: 'Real Person' });
      return api().post('/api/v1/auth/google').send({ idToken: 'x' });
    };
    const sent: { to: string; subject: string; text: string }[] = [];

    beforeAll(() => {
      const mail = app.get(MailService);
      jest.spyOn(mail, 'configured', 'get').mockReturnValue(true);
      jest.spyOn(mail, 'send').mockImplementation((m) => {
        sent.push(m);
        return Promise.resolve();
      });
    });
    afterAll(() => jest.restoreAllMocks());

    const codeFor = async (email: string, lang = 'en') => {
      await api().post('/api/v1/auth/password/forgot').send({ email, lang }).expect(202);
      return /\d{4} \d{4}/.exec(sent.at(-1)!.text)![0];
    };
    const reset = (email: string, code: string, password = 'N3wPassword') =>
      api().post('/api/v1/auth/password/reset').send({ email, code, password });
    const prisma = () => app.get(PrismaService);

    it('says when an email is taken or a password is wrong, in codes', async () => {
      const taken = await api()
        .post('/api/v1/auth/register')
        .send({ email: 'deniz@example.com', password: 'Sup3rSecret' })
        .expect(409);
      expect(taken.body.code).toBe('EMAIL_TAKEN');
      expect((await login('deniz@example.com', 'Wrong1234').expect(401)).body.code).toBe('INVALID_CREDENTIALS');
    });

    it('does not let someone who signed up with your address stay in your account', async () => {
      const { body: attacker } = await api()
        .post('/api/v1/auth/register')
        .send({ email: 'victim@example.com', password: 'Attack3rPass' })
        .expect(201);
      await google('victim@example.com', 'google-victim').expect(200);
      await login('victim@example.com', 'Attack3rPass').expect(401);
      await refresh(attacker.refreshToken).expect(401);
      // Signing in with Google again keeps working, and other devices with it.
      const { body: again } = await google('victim@example.com', 'google-victim').expect(200);
      await refresh(again.refreshToken).expect(200);
    });

    it('keeps the password when the address was verified before linking Google', async () => {
      await register('both@example.com');
      await reset('both@example.com', await codeFor('both@example.com')).expect(200);
      await google('both@example.com', 'google-both').expect(200);
      await login('both@example.com', 'N3wPassword').expect(200);
    });

    it('resets a password with the emailed code, once, and signs out other devices', async () => {
      const { body: old } = await api()
        .post('/api/v1/auth/register')
        .send({ email: 'forgot@example.com', password: 'Sup3rSecret' })
        .expect(201);
      const code = await codeFor('forgot@example.com', 'tr');
      expect(sent.at(-1)).toMatchObject({ to: 'forgot@example.com', subject: expect.stringContaining('şifre') });
      expect((await reset('forgot@example.com', '00000000x').expect(400)).body.code).toBe('RESET_CODE_INVALID');
      await reset('forgot@example.com', code, 'weak').expect(400);

      const { body: tokens } = await reset('forgot@example.com', code).expect(200);
      await api().get('/api/v1/me').set(auth(tokens.accessToken)).expect(200);
      await login('forgot@example.com', 'Sup3rSecret').expect(401);
      await login('forgot@example.com', 'N3wPassword').expect(200);
      await refresh(old.refreshToken).expect(401);
      await reset('forgot@example.com', code, 'An0therPass').expect(400);
    });

    it('answers the same for unknown addresses and sends at most one code a minute', async () => {
      const before = sent.length;
      await api().post('/api/v1/auth/password/forgot').send({ email: 'nobody@example.com' }).expect(202);
      await register('again@example.com');
      await codeFor('again@example.com');
      await api().post('/api/v1/auth/password/forgot').send({ email: 'again@example.com' }).expect(202);
      expect(sent.length).toBe(before + 1);
      expect((await reset('nobody@example.com', '12345678').expect(400)).body.code).toBe('RESET_CODE_INVALID');
    });

    it('stops accepting a code after five wrong guesses, also parallel ones, or when it expires', async () => {
      await register('guess@example.com');
      const code = await codeFor('guess@example.com');
      const wrong = code === '0000 0000' ? '1111 1111' : '0000 0000';
      await Promise.all(Array.from({ length: 5 }, () => reset('guess@example.com', wrong).expect(400)));
      await reset('guess@example.com', code).expect(400);

      await register('late@example.com');
      const late = await codeFor('late@example.com');
      await prisma().passwordReset.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
      await reset('late@example.com', late).expect(400);
    });

    it('accepts a replaced refresh token for a moment, then no longer', async () => {
      await register('lost@example.com');
      const { body: first } = await login('lost@example.com', 'Sup3rSecret').expect(200);
      await refresh(first.refreshToken).expect(200);
      // The answer was lost on the way: the phone tries again with the old token.
      const { body: second } = await refresh(first.refreshToken).expect(200);
      await prisma().authSession.updateMany({
        where: { id: first.refreshToken.split('.')[0] },
        data: { rotatedAt: new Date(Date.now() - 120_000) },
      });
      await refresh(first.refreshToken).expect(401);
      const { body: third } = await refresh(second.refreshToken).expect(200);
      await api().post('/api/v1/auth/logout').send({ refreshToken: third.refreshToken }).expect(204);
      await refresh(third.refreshToken).expect(401);
      // The session past its grace period was cleaned up.
      expect(await prisma().authSession.count({ where: { id: first.refreshToken.split('.')[0] } })).toBe(0);
    });

    it('limits sign-in attempts per email, not per address', async () => {
      for (let i = 0; i < 10; i++) await login('target@example.com', 'Wrong1234').expect(401);
      await login('target@example.com', 'Wrong1234').expect(429);
      // Someone else behind the same address is not affected.
      await login('deniz@example.com', 'Sup3rSecret').expect(200);
    });
  });

  it('serves the legal pages in both languages, with the operator escaped', async () => {
    const en = await api().get('/privacy').expect(200).expect('content-type', /text\/html/);
    expect(en.text).toContain('Test &lt;Ltd&gt;');
    expect(en.text).toContain('mailto:help@example.com');
    expect(en.text).not.toContain('{{');
    const tr = await api().get('/privacy').set('accept-language', 'tr-TR,tr;q=0.9').expect(200);
    expect(tr.text).toContain('lang="tr"');
    for (const path of ['/terms', '/delete-account']) {
      expect((await api().get(`${path}?lang=tr`).expect(200)).text).not.toContain('{{');
    }
  });

  describe('at-home counts from the City Gross receipt (reader output of the real photo)', () => {
    let user: string;
    const homeAuth = () => ({ Authorization: `Bearer ${user}` });
    // Only the two products added by hand; the receipt's other checked lines add their own.
    const counts = async () => {
      const res = await api().get('/api/v1/home-items').set(homeAuth()).expect(200);
      return Object.fromEntries(
        res.body
          .filter((h: { name: string }) => ['Kefir', 'Labneh'].includes(h.name))
          .map((h: { name: string; count: number }) => [h.name, h.count]),
      );
    };
    const saveReceipt = async () => {
      ocr.respond = () => ({ status: 200, body: { ...cityGross, issuedAt: daysAgo(10) } });
      const scanned = await read(
        api()
          .post('/api/v1/receipts')
          .set(homeAuth())
          .attach('files', jpeg(), { filename: 'r.jpg', contentType: 'image/jpeg' }),
        user,
      );
      await api().post(`/api/v1/receipts/${scanned.body.id}/confirm`).set(homeAuth()).expect(200);
      return scanned.body.id as string;
    };

    beforeAll(async () => {
      user = await register('counts@example.com');
      await api().post('/api/v1/home-items').set(homeAuth()).send({ name: 'Kefir', count: 1 }).expect(201);
      await api().post('/api/v1/home-items').set(homeAuth()).send({ name: 'Labneh', count: 1 }).expect(201);
    });

    it('adds one kefir for the one kefir line and shows it on that line', async () => {
      const id = await saveReceipt();
      expect(await counts()).toEqual({ Kefir: 2, Labneh: 2 });
      const receipt = await api().get(`/api/v1/receipts/${id}`).set(homeAuth()).expect(200);
      const kefir = receipt.body.items.find((i: { rawName: string }) => i.rawName.includes('KEFIR'));
      expect(kefir.quantity).toBe('1');
      expect(kefir.homeChanges).toEqual([{ amount: '1', homeItem: expect.objectContaining({ name: 'Kefir' }) }]);
    });

    it('takes the counts back when the receipt is deleted', async () => {
      const list = await api().get('/api/v1/receipts').set(homeAuth()).expect(200);
      await api().delete(`/api/v1/receipts/${list.body[0].id}`).set(homeAuth()).expect(204);
      expect(await counts()).toEqual({ Kefir: 1, Labneh: 1 });
      const home = await api().get('/api/v1/home-items').set(homeAuth()).expect(200);
      expect(home.body.find((h: { name: string }) => h.name === 'Kefir').lastMatchAdded).toBeNull();
    });

    it('counts a receipt once when the same photo is sent twice as long-receipt parts', async () => {
      const before = await counts();
      const calls = ocr.calls.length;
      ocr.respond = () => ({ status: 200, body: { ...cityGross, issuedAt: daysAgo(12) } });
      const photo = jpeg();
      const scanned = await read(
        api()
          .post('/api/v1/receipts')
          .set(homeAuth())
          .attach('files', photo, { filename: 'a.jpg', contentType: 'image/jpeg' })
          .attach('files', photo, { filename: 'b.jpg', contentType: 'image/jpeg' }),
        user,
      );
      expect(ocr.calls.length - calls).toBe(1);
      expect(scanned.body.items).toHaveLength(cityGross.items.length);
      await api().post(`/api/v1/receipts/${scanned.body.id}/confirm`).set(homeAuth()).expect(200);
      expect(await counts()).toEqual({ Kefir: before.Kefir + 1, Labneh: before.Labneh + 1 });
      await api().delete(`/api/v1/receipts/${scanned.body.id}`).set(homeAuth()).expect(204);
      expect(await counts()).toEqual(before);
    });

    it('keeps receipt barcodes and reads the date from a photo of the pack', async () => {
      ocr.respond = (call) =>
        call.path === '/v1/labels/parse'
          ? { status: 200, body: { expiresOn: '2027-03-15', barcode: '8690565007679', dates: [] } }
          : { status: 200, body: { ...cityGross, issuedAt: daysAgo(3) } };
      const scanned = await read(
        api()
          .post('/api/v1/receipts')
          .set(homeAuth())
          .attach('files', jpeg(), { filename: 'r.jpg', contentType: 'image/jpeg' }),
        user,
      );
      await api().post(`/api/v1/receipts/${scanned.body.id}/confirm`).set(homeAuth()).expect(200);

      const shelf = await api().get('/api/v1/items').set(homeAuth()).expect(200);
      const labneh = shelf.body.find((i: { barcode: string | null }) => i.barcode === '8690565007679');
      expect(labneh).toMatchObject({ name: 'Labneh 400 g', packDate: false });

      const labelled = await api()
        .post(`/api/v1/items/${labneh.id}/label`)
        .set(homeAuth())
        .attach('file', jpeg(), { filename: 'pack.jpg', contentType: 'image/jpeg' })
        .expect(200);
      expect(labelled.body.label).toEqual({
        expiresOn: '2027-03-15', barcode: '8690565007679', barcodeMatches: true, error: null, text: null,
      });
      expect(labelled.body.item).toMatchObject({ packDate: true });
      expect(labelled.body.item.expiresAt.slice(0, 10)).toBe('2027-03-15');

      // No date on the photo: nothing changes and the app is told why.
      ocr.respond = () => ({ status: 200, body: { expiresOn: null, error: 'No expiry date found', text: 'P1NAR LA8NE' } });
      const kefir = shelf.body.find((i: { name: string }) => i.name.startsWith('Kefir'));
      const none = await api()
        .post(`/api/v1/items/${kefir.id}/label`)
        .set(homeAuth())
        .attach('file', jpeg(), { filename: 'pack.jpg', contentType: 'image/jpeg' })
        .expect(200);
      expect(none.body.label).toMatchObject({ expiresOn: null, error: 'NO_DATE', text: 'P1NAR LA8NE' });
      expect(none.body.item.packDate).toBe(false);
      await api().delete(`/api/v1/receipts/${scanned.body.id}`).set(homeAuth()).expect(204);
    });

    it('never goes below 0 when the count was already lowered by hand', async () => {
      const id = await saveReceipt();
      const home = await api().get('/api/v1/home-items').set(homeAuth()).expect(200);
      const kefir = home.body.find((h: { name: string }) => h.name === 'Kefir');
      await api().patch(`/api/v1/home-items/${kefir.id}`).set(homeAuth()).send({ count: 0 }).expect(200);
      await api().delete(`/api/v1/receipts/${id}`).set(homeAuth()).expect(204);
      expect(await counts()).toEqual({ Kefir: 0, Labneh: 1 });
    });

    it('also takes back counts from receipts saved before changes were recorded', async () => {
      await api().patch('/api/v1/home-items/' + (await api().get('/api/v1/home-items').set(homeAuth())).body.find((h: { name: string }) => h.name === 'Kefir').id).set(homeAuth()).send({ count: 1 }).expect(200);
      const id = await saveReceipt();
      expect(await counts()).toEqual({ Kefir: 2, Labneh: 2 });
      // Make it look like a receipt saved by the previous version.
      const prisma = app.get(PrismaService);
      await prisma.homeItemChange.deleteMany({ where: { receiptId: id } });
      await prisma.receipt.update({ where: { id }, data: { homeCountsRecorded: false } });
      await api().delete(`/api/v1/receipts/${id}`).set(homeAuth()).expect(204);
      expect(await counts()).toEqual({ Kefir: 1, Labneh: 1 });
    });
  });

  describe('a shared household', () => {
    let ali: string;
    let ayse: string;
    let shared: string;
    // A fixed time: both photos of one receipt read the same minute.
    const printed = { ...cityGross, issuedAt: '2026-11-20T12:34:00+03:00' };
    const homeItems = async (t: string) =>
      Object.fromEntries(
        (await api().get('/api/v1/home-items').set(auth(t)).expect(200)).body.map(
          (h: { name: string; count: number }) => [h.name, h.count],
        ),
      );
    /** The live-updates socket, as the app opens it, with what it was sent. */
    const live = async (t?: string) => {
      const server = app.getHttpServer() as unknown as Server;
      if (!server.listening) await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const { port } = server.address() as AddressInfo;
      const socket = new WebSocket(`ws://127.0.0.1:${port}/api/v1/events`, t ? ['raf', t] : ['raf']);
      const messages: { type: string; tags?: string[] }[] = [];
      socket.on('message', (data: Buffer) => messages.push(JSON.parse(data.toString('utf8'))));
      await new Promise((opened, failed) => {
        socket.once('open', opened);
        socket.once('unexpected-response', (_req, res) => failed(new Error(`HTTP ${res.statusCode}`)));
        socket.once('error', failed);
      });
      const until = async (seen: () => boolean) => {
        for (let i = 0; i < 100 && !seen(); i++) await new Promise((done) => setTimeout(done, 20));
        return seen();
      };
      return { socket, messages, until };
    };
    const inviteCode = async (t: string) =>
      (await api().post('/api/v1/household/invite').set(auth(t)).expect(200)).body.invite.code as string;

    beforeAll(async () => {
      ali = await register('ali@example.com');
      ayse = await register('ayse@example.com');
      await api().post('/api/v1/home-items').set(auth(ali)).send({ name: 'Yogurt', count: 1 }).expect(201);
      await api().post('/api/v1/home-items').set(auth(ayse)).send({ name: 'Yogurt', count: 2 }).expect(201);
      await api().post('/api/v1/home-items').set(auth(ayse)).send({ name: 'Rice', count: 1 }).expect(201);
      await api().post('/api/v1/lists').set(auth(ayse)).send({ name: 'Ayşe market' }).expect(201);
      await api()
        .post('/api/v1/recipes')
        .set(auth(ayse))
        .send({ name: 'Sütlaç', ingredients: [{ name: 'Rice' }, { name: 'Milk' }] })
        .expect(201);
    });

    it('lets someone join with an invite code and brings their data along', async () => {
      const code = await inviteCode(ali);
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      // Typed by hand: lower case, no dash.
      const joined = await api()
        .post('/api/v1/household/join')
        .set(auth(ayse))
        .send({ code: code.replace('-', '').toLowerCase() })
        .expect(200);
      expect(joined.body.members.map((m: { fullName: string }) => m.fullName)).toEqual(['ali', 'ayse']);
      // At-home counts of the same product are added together.
      expect(await homeItems(ali)).toEqual({ Yogurt: 3, Rice: 1 });
      const lists = await api().get('/api/v1/lists').set(auth(ali)).expect(200);
      expect(lists.body.lists.map((l: { name: string }) => l.name)).toContain('Ayşe market');
      const recipes = await api().get('/api/v1/recipes').set(auth(ali)).expect(200);
      expect(recipes.body).toEqual([expect.objectContaining({ name: 'Sütlaç', addedBy: expect.objectContaining({ fullName: 'ayse' }) })]);
      // One code, one person.
      await api().post('/api/v1/household/join').set(auth(await register('cem@example.com'))).send({ code }).expect(400);
    });

    it('shares receipts and at-home counts both ways', async () => {
      ocr.respond = () => ({ status: 200, body: printed });
      const scanned = await read(scan(1, ali), ali);
      shared = scanned.body.id;
      expect(scanned.body.scannedBy).toMatchObject({ fullName: 'ali' });
      expect(scanned.body.duplicateOf).toBeNull();
      // Ayşe sees and saves the receipt Ali scanned; the same photo is the same receipt for her.
      await api().get(`/api/v1/receipts/${scanned.body.id}`).set(auth(ayse)).expect(200);
      await api().post(`/api/v1/receipts/${scanned.body.id}/confirm`).set(auth(ayse)).expect(200);

      const yogurt = (await api().get('/api/v1/home-items').set(auth(ayse))).body.find(
        (h: { name: string }) => h.name === 'Yogurt',
      );
      await api().patch(`/api/v1/home-items/${yogurt.id}`).set(auth(ayse)).send({ count: 1 }).expect(200);
      expect((await homeItems(ali)).Yogurt).toBe(1);
    });

    it('warns when someone in the household already scanned the same receipt', async () => {
      // Ayşe photographs the paper receipt Ali already scanned: another photo, the same receipt.
      ocr.respond = () => ({ status: 200, body: printed });
      const again = await read(scan(1, ayse), ayse);
      expect(again.body.duplicateOf).toMatchObject({ id: shared, status: 'CONFIRMED', scannedBy: { fullName: 'ali' } });
      // A corrected total makes it another purchase.
      const fixed = await api()
        .patch(`/api/v1/receipts/${again.body.id}`)
        .set(auth(ayse))
        .send({ totalAmount: 1.5 })
        .expect(200);
      expect(fixed.body.duplicateOf).toBeNull();
      await api().delete(`/api/v1/receipts/${again.body.id}`).set(auth(ayse)).expect(204);

      // Another purchase that day with the same total, at another time, is not one.
      ocr.respond = () => ({ status: 200, body: { ...printed, issuedAt: '2026-11-20T18:05:00+03:00' } });
      const later = await read(scan(1, ayse), ayse);
      expect(later.body.duplicateOf).toBeNull();
      await api().delete(`/api/v1/receipts/${later.body.id}`).set(auth(ayse)).expect(204);
    });

    it('tells the others live what to fetch again', async () => {
      await expect(live()).rejects.toThrow('HTTP 401');
      const alis = await live(ali);
      const rice = (await api().get('/api/v1/home-items').set(auth(ayse))).body.find(
        (h: { name: string }) => h.name === 'Rice',
      );
      await api().patch(`/api/v1/home-items/${rice.id}`).set(auth(ayse)).send({ count: 3 }).expect(200);
      expect(await alis.until(() => alis.messages.some((m) => m.type === 'changed' && m.tags?.includes('HomeItem')))).toBe(true);
      alis.socket.close();
    });

    it('needs whoever shares a household to leave it before joining another', async () => {
      const other = await register('deniz2@example.com');
      await api()
        .post('/api/v1/household/join')
        .set(auth(ayse))
        .send({ code: await inviteCode(other) })
        .expect(409)
        .expect((res) => expect(res.body.code).toBe('LEAVE_FIRST'));
    });

    it('keeps what was shared with the household when someone leaves', async () => {
      const ayses = await live(ayse);
      const closed = new Promise<number>((done) => ayses.socket.once('close', done));
      const left = await api().post('/api/v1/household/leave').set(auth(ayse)).expect(200);
      // Her app reconnects to her new household.
      expect(await closed).toBe(4001);
      expect(left.body.members).toHaveLength(1);
      expect(await homeItems(ayse)).toEqual({});
      expect(await homeItems(ali)).toMatchObject({ Yogurt: 1, Rice: 3 });
      await api().post('/api/v1/household/leave').set(auth(ayse)).expect(409);
    });
  });
});
