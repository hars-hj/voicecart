import { describe, it, expect } from 'vitest';
import { defaultCatalog } from '../../src/tools/catalog';
import { extractShoppingIntent, validateRecommendation } from '../../src/tools/taxonomy';
import { executeTool } from '../../src/tools/registry';
import { ShoppingState } from '../../src/types';

describe('Category-Aware Product Discovery & Recommendations (tests/unit/taxonomyDiscovery.test.ts)', () => {
  const catalog = defaultCatalog;

  describe('extractShoppingIntent', () => {
    it('resolves "milk" to grocery dairy intent', () => {
      const intent = extractShoppingIntent('milk');
      expect(intent.department).toBe('grocery');
      expect(intent.category).toBe('dairy');
      expect(intent.product_type).toBe('dairy_milk');
      expect(intent.intended_use).toBe('food_consumption');
    });

    it('resolves "shampoo" to personal care hair care intent', () => {
      const intent = extractShoppingIntent('shampoo');
      expect(intent.department).toBe('personal_care');
      expect(intent.category).toBe('hair_care');
      expect(intent.product_type).toBe('hair_shampoo');
      expect(intent.intended_use).toBe('hair_cleaning');
    });

    it('resolves "coconut milk shampoo" to shampoo rather than drinking milk', () => {
      const intent = extractShoppingIntent('coconut milk shampoo');
      expect(intent.department).toBe('personal_care');
      expect(intent.product_type).toBe('hair_shampoo');
      expect(intent.intended_use).toBe('hair_cleaning');
    });

    it('resolves Telugu "పాలు" to grocery dairy intent', () => {
      const intent = extractShoppingIntent('పాలు');
      expect(intent.department).toBe('grocery');
      expect(intent.product_type).toBe('dairy_milk');
      expect(intent.intended_use).toBe('food_consumption');
    });
  });

  describe('8-Stage Hard Filter Search Pipeline', () => {
    it('Test 1: Searching for "milk" returns dairy milk and strictly excludes Coconut Milk Shampoo', () => {
      const res = catalog.search('milk');
      const ids = res.products.map((p) => p.id);

      // Must include drinking milk
      expect(ids).toContain('P013'); // Toned Milk 500 ml
      expect(ids).toContain('P014'); // Full Cream Milk 1 L

      // MUST NOT include Coconut Milk Shampoo
      expect(ids).not.toContain('P065');
      // All returned items must have food_consumption intended use
      for (const p of res.products) {
        expect(p.taxonomy?.intended_use).toBe('food_consumption');
      }
    });

    it('Test 2: Searching for "shampoo" returns shampoo products and excludes drinking milk', () => {
      const res = catalog.search('shampoo');
      const ids = res.products.map((p) => p.id);

      expect(ids).toContain('P065'); // Coconut Milk Shampoo
      expect(ids).toContain('P066'); // Anti-Dandruff Shampoo
      expect(ids).not.toContain('P013');
      expect(ids).not.toContain('P014');
    });

    it('Test 3: Searching for "coconut milk for drinking" excludes shampoo', () => {
      const res = catalog.search('coconut milk for drinking');
      const ids = res.products.map((p) => p.id);
      expect(ids).not.toContain('P065');
    });

    it('Test 4: Searching for "coconut milk shampoo" returns shampoo', () => {
      const res = catalog.search('coconut milk shampoo');
      const ids = res.products.map((p) => p.id);
      expect(ids).toContain('P065');
    });

    it('Test 5: Searching for "bread" returns bakery bread and excludes unrelated items', () => {
      const res = catalog.search('bread');
      const ids = res.products.map((p) => p.id);
      expect(ids).toContain('P029'); // Brown Bread
      for (const p of res.products) {
        expect(p.taxonomy?.department).toBe('grocery');
      }
    });

    it('Test 6: Cross-category "oil" disambiguation (cooking oil vs hair oil vs toilet cleaner)', () => {
      // Default grocery oil search
      const cookingRes = catalog.search('sunflower oil');
      const cookingIds = cookingRes.products.map((p) => p.id);
      expect(cookingIds).toContain('P009');
      expect(cookingIds).not.toContain('P067'); // Hair oil excluded
      expect(cookingIds).not.toContain('P082'); // Toilet cleaner excluded

      // Hair oil search
      const hairOilRes = catalog.search('hair oil');
      const hairOilIds = hairOilRes.products.map((p) => p.id);
      expect(hairOilIds).toContain('P067');
      expect(hairOilIds).not.toContain('P009');

      // Toilet cleaner search
      const cleanerRes = catalog.search('toilet cleaner');
      const cleanerIds = cleanerRes.products.map((p) => p.id);
      expect(cleanerIds).toContain('P082');
      expect(cleanerIds).not.toContain('P009');
    });

    it('Test 7: Cross-category "soap" disambiguation (bath soap vs laundry detergent bar)', () => {
      const soapRes = catalog.search('soap');
      const soapIds = soapRes.products.map((p) => p.id);
      expect(soapIds).toContain('P061'); // Sandalwood Soap
      expect(soapIds).not.toContain('P076'); // Detergent bar excluded

      const detergentRes = catalog.search('detergent bar');
      const detIds = detergentRes.products.map((p) => p.id);
      expect(detIds).toContain('P076');
      expect(detIds).not.toContain('P061');
    });

    it('Test 8: Telugu search for "పాలు" returns milk and excludes shampoo', () => {
      const res = catalog.search('పాలు');
      const ids = res.products.map((p) => p.id);
      expect(ids).toContain('P013');
      expect(ids).toContain('P014');
      expect(ids).not.toContain('P065');
    });

    it('Test 9: Telugu search for "కొబ్బరి షాంపూ" returns Coconut Milk Shampoo', () => {
      const res = catalog.search('కొబ్బరి షాంపూ');
      const ids = res.products.map((p) => p.id);
      expect(ids).toContain('P065');
      expect(ids).not.toContain('P013');
    });

    it('Test 10: Brand preference boost ranks preferred brand higher', () => {
      const resNoPref = catalog.search('rice');
      // sunrise rice vs annapurna rice
      const resPref = catalog.search('rice', { brand_preference: 'Sunrise' });
      expect(resPref.products[0].brand).toBe('Sunrise');
    });
  });

  describe('Complementary Recommendations vs Fulfillment Options', () => {
    it('Test 11: Complementary recommendations for drinking milk suggest tea/bread, NEVER shampoo', () => {
      const complementary = catalog.getComplementary('P013'); // Toned Milk
      const ids = complementary.map((p) => p.id);

      // Should suggest breakfast / beverage pairings (e.g. tea powder P028 or bread P029)
      expect(ids.some((id) => id === 'P028' || id === 'P029' || id === 'P115')).toBe(true);

      // CRITICAL: NEVER shampoo
      expect(ids).not.toContain('P065');
      expect(ids).not.toContain('P066');
    });

    it('Test 12: Complementary recommendations for shampoo suggest hair oil/soap, NEVER food', () => {
      const complementary = catalog.getComplementary('P065'); // Coconut Milk Shampoo
      const ids = complementary.map((p) => p.id);

      // Should suggest hair oil P067 or soap
      expect(ids).toContain('P067');

      // CRITICAL: NEVER drinking milk
      expect(ids).not.toContain('P013');
      expect(ids).not.toContain('P014');
    });

    it('Test 13: recommend_complementary tool executes cleanly via registry', () => {
      const state: ShoppingState = {
        cart: { P013: 1 },
        budget: null,
        preferences: {},
        instructions: [],
        last_shown: [],
        pending_order: null,
        order_placed: false,
        order_total: null,
        turn_index: 1,
        guard_hits: 0,
        last_user_language: 'en'
      };

      const res = executeTool(
        state,
        'recommend_complementary',
        { product_id: 'P013', limit: 2 },
        catalog
      );

      expect(res.status).toBe('success');
      expect(res.recommendations.length).toBeGreaterThan(0);
      expect(res.recommendations.some((r: any) => r.id === 'P065')).toBe(false);
      expect(state.last_shown.length).toBeGreaterThan(0);
    });

    it('Test 14: Broad category "staples" successfully matches rice and pulses without zeroing out', () => {
      const res = catalog.search('Sona Masoori Rice', { category: 'staples' });
      expect(res.matches_count).toBeGreaterThan(0);
      expect(res.products.some((p) => p.id === 'P001')).toBe(true);
    });

    it('Test 15: Pure stop-word and cart summary queries return 0 product matches without substring collisions', () => {
      const cartQueries = [
        'what is my cart total',
        'what is my total',
        'cart total',
        'view cart',
        'show cart',
        'my cart',
        'how much is in my cart',
        'how much is my bill',
        'bill total',
        'cart',
        'total',
        'నా కార్ట్ మొత్తం ఎంత',
        'బిల్లు ఎంత'
      ];
      for (const q of cartQueries) {
        const res = catalog.search(q);
        expect(res.matches_count).toBe(0);
        expect(res.products).toHaveLength(0);
      }
    });

    it('Test 16: Stop-word prefixed product queries cleanly filter stop words and return target products', () => {
      const milkRes = catalog.search('do you have milk');
      expect(milkRes.matches_count).toBeGreaterThan(0);
      expect(milkRes.products.every((p) => p.subcategory === 'dairy' || p.taxonomy?.subcategory === 'milk')).toBe(true);
      expect(milkRes.products.some((p) => p.id === 'P065')).toBe(false);

      const breadRes = catalog.search('show me bread');
      expect(breadRes.matches_count).toBeGreaterThan(0);
      expect(breadRes.products.some((p) => p.id === 'P029')).toBe(true);
    });

    it('Test 17: Short token word-boundary matching prevents false substring hits', () => {
      // "oil" should match edible and hair oils, but NOT "Boiled Rice"
      const oilRes = catalog.search('oil');
      expect(oilRes.matches_count).toBeGreaterThan(0);
      for (const p of oilRes.products) {
        expect(p.name.toLowerCase()).not.toContain('boiled');
      }
    });
  });
});
