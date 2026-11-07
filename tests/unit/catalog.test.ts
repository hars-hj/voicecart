import { describe, it, expect } from 'vitest';
import path from 'path';
import fs from 'fs';
import { Catalog, defaultCatalog } from '../../src/tools/catalog';
import { CatalogProduct } from '../../src/types';

const EVAL_CATALOG_PATH = path.resolve(__dirname, '../../eval/data/catalog.json');

describe('Catalog & Search unit tests', () => {
  it('verifies catalog integrity against authoritative eval base', () => {
    const rawEval: CatalogProduct[] = JSON.parse(
      fs.readFileSync(EVAL_CATALOG_PATH, 'utf-8')
    );
    const prodCount = defaultCatalog.getAll().length;
    expect(prodCount).toBe(120);

    // Verify P001-P029 match eval/data/catalog.json exactly
    for (const pEval of rawEval) {
      const pApp = defaultCatalog.getById(pEval.id);
      expect(pApp).toBeDefined();
      if (!pApp) continue;

      expect(pApp.name).toBe(pEval.name);
      expect(pApp.name_te).toBe(pEval.name_te);
      expect(pApp.brand).toBe(pEval.brand);
      expect(pApp.pack).toBe(pEval.pack);
      expect(pApp.price_inr).toBe(pEval.price_inr);
      expect(pApp.in_stock).toBe(pEval.in_stock);
      expect(pApp.rating).toBe(pEval.rating);
      expect(pApp.diet).toBe(pEval.diet);
      expect(pApp.fractional).toBe(pEval.fractional);
      expect(pApp.aliases).toEqual(pEval.aliases);
      expect(pApp.aliases_te).toEqual(pEval.aliases_te);
    }

    // Zero organic attributes or tags anywhere
    const allProducts = defaultCatalog.getAll();
    for (const p of allProducts) {
      const serialized = JSON.stringify(p).toLowerCase();
      expect(serialized.includes('organic')).toBe(false);
    }

    // At least 10 out of stock items
    const oos = allProducts.filter((p) => !p.in_stock);
    expect(oos.length).toBeGreaterThanOrEqual(10);

    // Every OOS item has at least one in-stock sibling in the same subcategory
    for (const oosItem of oos) {
      const inStockSibling = allProducts.find(
        (p) =>
          p.id !== oosItem.id &&
          p.in_stock &&
          p.subcategory === oosItem.subcategory
      );
      expect(inStockSibling).toBeDefined();
    }

    // Fractional items are only loose produce/grains
    const fractionalIds = allProducts
      .filter((p) => p.fractional)
      .map((p) => p.id);
    expect(fractionalIds.sort()).toEqual(['P018', 'P025', 'P026', 'P059'].sort());
  });

  it('derives unit rates accurately', () => {
    // Sona Masoori 5 kg at 320 -> 64/kg
    const p1 = defaultCatalog.getById('P001')!;
    const rate1 = defaultCatalog.deriveUnitRate(p1);
    expect(rate1).not.toBeNull();
    expect(rate1?.rate_per_unit).toBe(64.0);
    expect(rate1?.unit).toBe('kg');

    // Sunrise 5 kg at 295 -> 59/kg
    const p3 = defaultCatalog.getById('P003')!;
    const rate3 = defaultCatalog.deriveUnitRate(p3);
    expect(rate3).not.toBeNull();
    expect(rate3?.rate_per_unit).toBe(59.0);

    // Sunflower oil 1 L at 140 -> 140/litre
    const p9 = defaultCatalog.getById('P009')!;
    const rate9 = defaultCatalog.deriveUnitRate(p9);
    expect(rate9?.rate_per_unit).toBe(140.0);
    expect(rate9?.unit).toBe('litre');

    // Toned milk 500 ml at 27 -> 54/litre
    const p13 = defaultCatalog.getById('P013')!;
    const rate13 = defaultCatalog.deriveUnitRate(p13);
    expect(rate13?.rate_per_unit).toBe(54.0);
    expect(rate13?.unit).toBe('litre');

    // Loose jaggery 110 per kg -> 110/kg
    const p18 = defaultCatalog.getById('P018')!;
    const rate18 = defaultCatalog.deriveUnitRate(p18);
    expect(rate18?.rate_per_unit).toBe(110.0);
    expect(rate18?.unit).toBe('kg');

    // Eggs 1 piece -> 7/piece
    const p27 = defaultCatalog.getById('P027')!;
    const rate27 = defaultCatalog.deriveUnitRate(p27);
    expect(rate27?.rate_per_unit).toBe(7.0);
    expect(rate27?.unit).toBe('piece');
  });

  it('executes Telugu search queries and inflection matching', () => {
    // కందిపప్పు returns P005 first
    const resToor = defaultCatalog.search('కందిపప్పు');
    expect(resToor.products.length).toBeGreaterThan(0);
    expect(resToor.products[0].id).toBe('P005');

    // కందిపప్పే (inflected) returns P005 first
    const resInflected = defaultCatalog.search('కందిపప్పే');
    expect(resInflected.products.length).toBeGreaterThan(0);
    expect(resInflected.products[0].id).toBe('P005');

    // కంది పప్పు (with space) returns P005 first
    const resSpaced = defaultCatalog.search('కంది పప్పు');
    expect(resSpaced.products.length).toBeGreaterThan(0);
    expect(resSpaced.products[0].id).toBe('P005');

    // తూర్ దాల్ returns P005 first
    const resToorAlias = defaultCatalog.search('తూర్ దాల్');
    expect(resToorAlias.products.length).toBeGreaterThan(0);
    expect(resToorAlias.products[0].id).toBe('P005');

    // రైస్ returns relevant rice products
    const resRice = defaultCatalog.search('రైస్');
    const riceIds = new Set(resRice.products.map((p) => p.id));
    expect(['P001', 'P002', 'P003', 'P004'].some((id) => riceIds.has(id))).toBe(true);

    // సన్ఫ్లవర్ ఆయిల్ returns P009 and P010
    const resOil = defaultCatalog.search('సన్ఫ్లవర్ ఆయిల్');
    const oilIds = resOil.products.slice(0, 2).map((p) => p.id);
    expect(oilIds).toContain('P009');
    expect(oilIds).toContain('P010');

    // పల్లీ నూనె returns P011
    const resPalli = defaultCatalog.search('పల్లీ నూనె');
    expect(resPalli.products.length).toBeGreaterThan(0);
    expect(resPalli.products[0].id).toBe('P011');

    // ఎగ్స్ returns P027
    const resEggs = defaultCatalog.search('ఎగ్స్');
    expect(resEggs.products.length).toBeGreaterThan(0);
    expect(resEggs.products[0].id).toBe('P027');
  });

  it('handles search ranking bounds and English search', () => {
    // Exact match outranks fuzzy match
    const resExact = defaultCatalog.search('కందిపప్పు', { limit: 5 });
    expect(resExact.products[0].id).toBe('P005');

    // Generic alias does not dominate specific exact match
    const resMoong = defaultCatalog.search('పెసరపప్పు', { limit: 5 });
    expect(resMoong.products[0].id).toBe('P006');

    // At most 5 products returned
    const resLimit = defaultCatalog.search('oil', { limit: 5 });
    expect(resLimit.products.length).toBeLessThanOrEqual(5);

    // English search cases continue to pass
    const resEn = defaultCatalog.search('Basmati Rice');
    expect(resEn.products.length).toBeGreaterThan(0);
    expect(resEn.products[0].id).toBe('P004');
  });

  it('supports tag-based and category-based searches', () => {
    const resSpicy = defaultCatalog.search('spicy snack');
    expect(resSpicy.products.length).toBeGreaterThan(0);
    const spicyIds = resSpicy.products.map((p) => p.id);
    expect(spicyIds.some((id) => ['P047', 'P049', 'P051'].includes(id))).toBe(true);

    const resBreakfast = defaultCatalog.search('breakfast', { category: 'groceries' });
    expect(resBreakfast.products.length).toBeGreaterThan(0);
  });

  it('enforces out-of-stock visibility and suggested alternatives', () => {
    // P008 is Chana Dal (out of stock)
    // When searching with in_stock_only: true, exact match for OOS item MUST still be returned
    const resOos = defaultCatalog.search('Chana Dal', { in_stock_only: true });
    expect(resOos.products.length).toBeGreaterThan(0);
    expect(resOos.products[0].id).toBe('P008');
    expect(resOos.products[0].in_stock).toBe(false);

    // Must have requested_item_unavailable set
    expect(resOos.requested_item_unavailable).toBeDefined();
    expect(resOos.requested_item_unavailable?.id).toBe('P008');

    // Must have suggested_alternatives of same subcategory (dal)
    expect(resOos.suggested_alternatives).toBeDefined();
    expect(resOos.suggested_alternatives?.length).toBeGreaterThan(0);
    for (const alt of resOos.suggested_alternatives || []) {
      expect(alt.in_stock).toBe(true);
      expect(alt.subcategory).toBe('dal');
    }

    // Nearest price ordering for alternatives:
    // P008 price is 70.
    // In-stock dals: P034 Rajma (75, diff 5), P006 Moong Dal (80, diff 10), etc.
    // Nearest should be P034!
    if (resOos.suggested_alternatives && resOos.suggested_alternatives.length >= 2) {
      expect(resOos.suggested_alternatives[0].id).toBe('P034');
      // And verify ordering by price difference ascending
      const diff0 = Math.abs(resOos.suggested_alternatives[0].price_inr - 70);
      const diff1 = Math.abs(resOos.suggested_alternatives[1].price_inr - 70);
      expect(diff0).toBeLessThanOrEqual(diff1);
    }
  });
});
