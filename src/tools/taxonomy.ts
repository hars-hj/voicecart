import { CatalogProduct, ProductTaxonomy, ShoppingIntent } from '../types';
import { normalizeText } from '../util/text';

export const VALID_SEARCH_CATEGORIES = [
  'groceries',
  'grocery',
  'staples',
  'grains',
  'pulses',
  'cooking_oils',
  'dairy',
  'sweeteners',
  'flours',
  'spices',
  'produce',
  'dairy_eggs',
  'beverages',
  'bakery',
  'snacks',
  'breakfast',
  'bath_soap',
  'hair_care',
  'oral_care',
  'laundry',
  'dishwash',
  'household_cleaning',
  'pest_control',
  'tissues',
  'accessories',
  'power',
  'audio',
  'wearables',
  'computing',
  'gifts',
  'pantry_extras'
] as const;

export const VALID_PRODUCT_TYPES = [
  'rice',
  'dal',
  'edible_oil',
  'dairy_milk',
  'dairy_product',
  'sweetener',
  'staple',
  'flour',
  'spices',
  'fresh_produce',
  'eggs',
  'tea',
  'bread',
  'snack',
  'cereal',
  'body_soap',
  'hair_shampoo',
  'hair_oil',
  'hair_care',
  'oral_care',
  'laundry_detergent',
  'detergent_bar',
  'dishwash',
  'surface_cleaner',
  'toilet_cleaner',
  'pest_control',
  'tissue',
  'cable',
  'charger',
  'power_bank',
  'audio',
  'wearable',
  'phone_accessory',
  'computing',
  'gift_set',
  'pantry_extra',
  'drink_mix'
] as const;

export const VALID_INTENDED_USES = [
  'food_consumption',
  'cooking_ingredient',
  'beverage',
  'body_cleansing',
  'hair_cleaning',
  'hair_care',
  'oral_hygiene',
  'laundry_cleaning',
  'dish_cleaning',
  'household_cleaning',
  'personal_care',
  'electronics',
  'gifting'
] as const;

/**
 * Subcategory to default taxonomy mapping.
 */
const SUBCATEGORY_DEFAULT_TAXONOMY: Record<string, Omit<ProductTaxonomy, 'subcategory'>> = {
  // Groceries
  rice: { department: 'grocery', category: 'grains', product_type: 'rice', intended_use: 'food_consumption' },
  dal: { department: 'grocery', category: 'pulses', product_type: 'dal', intended_use: 'food_consumption' },
  oils: { department: 'grocery', category: 'cooking_oils', product_type: 'edible_oil', intended_use: 'cooking_ingredient' },
  dairy: { department: 'grocery', category: 'dairy', product_type: 'dairy_product', intended_use: 'food_consumption' },
  sweeteners: { department: 'grocery', category: 'sweeteners', product_type: 'sweetener', intended_use: 'food_consumption' },
  staples: { department: 'grocery', category: 'staples', product_type: 'staple', intended_use: 'cooking_ingredient' },
  flours: { department: 'grocery', category: 'flours', product_type: 'flour', intended_use: 'cooking_ingredient' },
  spices: { department: 'grocery', category: 'spices', product_type: 'spices', intended_use: 'cooking_ingredient' },
  produce: { department: 'grocery', category: 'produce', product_type: 'fresh_produce', intended_use: 'food_consumption' },
  dairy_eggs: { department: 'grocery', category: 'dairy_eggs', product_type: 'eggs', intended_use: 'food_consumption' },
  beverages: { department: 'grocery', category: 'beverages', product_type: 'tea', intended_use: 'beverage' },
  bakery: { department: 'grocery', category: 'bakery', product_type: 'bread', intended_use: 'food_consumption' },
  snacks: { department: 'grocery', category: 'snacks', product_type: 'snack', intended_use: 'food_consumption' },
  breakfast: { department: 'grocery', category: 'breakfast', product_type: 'cereal', intended_use: 'food_consumption' },

  // Personal Care
  bath_soap: { department: 'personal_care', category: 'bath_soap', product_type: 'body_soap', intended_use: 'body_cleansing' },
  hair_care: { department: 'personal_care', category: 'hair_care', product_type: 'hair_care', intended_use: 'hair_care' },
  oral_care: { department: 'personal_care', category: 'oral_care', product_type: 'oral_care', intended_use: 'oral_hygiene' },

  // Household
  laundry: { department: 'household', category: 'laundry', product_type: 'laundry_detergent', intended_use: 'laundry_cleaning' },
  dishwash: { department: 'household', category: 'dishwash', product_type: 'dishwash', intended_use: 'dish_cleaning' },
  household_cleaning: { department: 'household', category: 'household_cleaning', product_type: 'surface_cleaner', intended_use: 'household_cleaning' },
  pest_control: { department: 'household', category: 'pest_control', product_type: 'pest_control', intended_use: 'household_cleaning' },
  tissues: { department: 'household', category: 'tissues', product_type: 'tissue', intended_use: 'personal_care' },

  // Electronics
  cables: { department: 'electronics', category: 'accessories', product_type: 'cable', intended_use: 'electronics' },
  chargers: { department: 'electronics', category: 'accessories', product_type: 'charger', intended_use: 'electronics' },
  power_banks: { department: 'electronics', category: 'power', product_type: 'power_bank', intended_use: 'electronics' },
  audio: { department: 'electronics', category: 'audio', product_type: 'audio', intended_use: 'electronics' },
  wearables: { department: 'electronics', category: 'wearables', product_type: 'wearable', intended_use: 'electronics' },
  phone_accessories: { department: 'electronics', category: 'accessories', product_type: 'phone_accessory', intended_use: 'electronics' },
  computing: { department: 'electronics', category: 'computing', product_type: 'computing', intended_use: 'electronics' },

  // Gifts
  gifts: { department: 'gifts', category: 'gifts', product_type: 'gift_set', intended_use: 'gifting' },
  pantry_extras: { department: 'gifts', category: 'pantry_extras', product_type: 'pantry_extra', intended_use: 'food_consumption' }
};

/**
 * Granular product-specific taxonomy overrides.
 */
export const PRODUCT_TAXONOMY_OVERRIDES: Record<string, Partial<ProductTaxonomy>> = {
  // Drinking Milk vs Milk Shampoo distinction
  P013: { department: 'grocery', category: 'dairy', subcategory: 'milk', product_type: 'dairy_milk', intended_use: 'food_consumption' },
  P014: { department: 'grocery', category: 'dairy', subcategory: 'milk', product_type: 'dairy_milk', intended_use: 'food_consumption' },
  P065: { department: 'personal_care', category: 'hair_care', subcategory: 'shampoo', product_type: 'hair_shampoo', intended_use: 'hair_cleaning' },
  P066: { department: 'personal_care', category: 'hair_care', subcategory: 'shampoo', product_type: 'hair_shampoo', intended_use: 'hair_cleaning' },
  P067: { department: 'personal_care', category: 'hair_care', subcategory: 'hair_oil', product_type: 'hair_oil', intended_use: 'hair_care' },

  // Cooking Oil vs Household Cleaners
  P009: { department: 'grocery', category: 'cooking_oils', subcategory: 'edible_oil', product_type: 'edible_oil', intended_use: 'cooking_ingredient' },
  P010: { department: 'grocery', category: 'cooking_oils', subcategory: 'edible_oil', product_type: 'edible_oil', intended_use: 'cooking_ingredient' },
  P011: { department: 'grocery', category: 'cooking_oils', subcategory: 'edible_oil', product_type: 'edible_oil', intended_use: 'cooking_ingredient' },
  P012: { department: 'grocery', category: 'cooking_oils', subcategory: 'edible_oil', product_type: 'edible_oil', intended_use: 'cooking_ingredient' },
  P040: { department: 'grocery', category: 'cooking_oils', subcategory: 'edible_oil', product_type: 'edible_oil', intended_use: 'cooking_ingredient' },
  P041: { department: 'grocery', category: 'cooking_oils', subcategory: 'edible_oil', product_type: 'edible_oil', intended_use: 'cooking_ingredient' },
  P082: { department: 'household', category: 'household_cleaning', subcategory: 'toilet_cleaner', product_type: 'toilet_cleaner', intended_use: 'household_cleaning' },

  // Soaps vs Detergent Bars
  P061: { department: 'personal_care', category: 'bath_soap', subcategory: 'soap_bar', product_type: 'body_soap', intended_use: 'body_cleansing' },
  P062: { department: 'personal_care', category: 'bath_soap', subcategory: 'soap_bar', product_type: 'body_soap', intended_use: 'body_cleansing' },
  P064: { department: 'personal_care', category: 'bath_soap', subcategory: 'soap_bar', product_type: 'body_soap', intended_use: 'body_cleansing' },
  P076: { department: 'household', category: 'laundry', subcategory: 'laundry_bar', product_type: 'detergent_bar', intended_use: 'laundry_cleaning' },

  // Bread & Beverages
  P029: { department: 'grocery', category: 'bakery', subcategory: 'bread', product_type: 'bread', intended_use: 'food_consumption' },
  P028: { department: 'grocery', category: 'beverages', subcategory: 'tea', product_type: 'tea', intended_use: 'beverage' },
  P115: { department: 'gifts', category: 'pantry_extras', subcategory: 'drink_mix', product_type: 'drink_mix', intended_use: 'beverage' }
};

/**
 * Returns full taxonomy for a given catalog product.
 */
export function getProductTaxonomy(product: CatalogProduct): ProductTaxonomy {
  const subcat = (product.subcategory || '').toLowerCase().trim();
  const def = SUBCATEGORY_DEFAULT_TAXONOMY[subcat] || {
    department: (product.category === 'personal_care' ? 'personal_care' : (product.category === 'household' ? 'household' : (product.category === 'electronics' ? 'electronics' : (product.category === 'gifts' ? 'gifts' : 'grocery')))),
    category: product.category || 'general',
    product_type: subcat || 'general',
    intended_use: product.category === 'personal_care' ? 'personal_care' : 'food_consumption'
  };

  const override = PRODUCT_TAXONOMY_OVERRIDES[product.id] || {};

  return {
    department: override.department || def.department,
    category: override.category || def.category,
    subcategory: override.subcategory || subcat || 'general',
    product_type: override.product_type || def.product_type,
    intended_use: override.intended_use || def.intended_use
  };
}

/**
 * Extracts structured shopping intent from customer query text.
 */
export function extractShoppingIntent(
  rawQuery: string,
  explicitOptions: Partial<ShoppingIntent> = {}
): ShoppingIntent {
  const norm = normalizeText(rawQuery || '');
  const tokens = norm.split(/\s+/).filter(Boolean);

  let department = explicitOptions.department;
  let category = explicitOptions.category;
  let product_type = explicitOptions.product_type;
  let intended_use = explicitOptions.intended_use;
  let is_ambiguous = false;
  let clarification_prompt: string | undefined;

  // 1. Check for Shampoo / Hair Care cues first
  const hasShampoo = tokens.some((t) => ['shampoo', 'hairwash', 'dandruff'].includes(t)) || norm.includes('shampoo');
  const hasHair = tokens.some((t) => ['hair'].includes(t)) || norm.includes('hair');

  // 2. Check for Milk cues
  const hasMilk = tokens.some((t) => ['milk'].includes(t)) || norm.includes('milk');

  // 3. Check for Oil cues
  const hasOil = tokens.some((t) => ['oil'].includes(t)) || norm.includes('oil');

  // 4. Check for Soap / Detergent cues
  const hasSoap = tokens.some((t) => ['soap'].includes(t)) || norm.includes('soap');
  const hasDetergent = tokens.some((t) => ['detergent', 'surf', 'bar'].includes(t)) || norm.includes('detergent');

  // 5. Bread cues
  const hasBread = tokens.some((t) => ['bread'].includes(t)) || norm.includes('bread');

  // Classification rules:
  if (hasShampoo) {
    department = 'personal_care';
    category = 'hair_care';
    product_type = 'hair_shampoo';
    intended_use = 'hair_cleaning';
  } else if (hasMilk) {
    if (norm.includes('coconut milk') && !norm.includes('drink') && !norm.includes('cooking') && explicitOptions.is_ambiguous) {
      is_ambiguous = true;
      clarification_prompt = 'Did you mean coconut milk shampoo for hair care, or cooking coconut milk?';
    } else {
      department = 'grocery';
      category = 'dairy';
      product_type = 'dairy_milk';
      intended_use = 'food_consumption';
    }
  } else if (hasBread) {
    department = 'grocery';
    category = 'bakery';
    product_type = 'bread';
    intended_use = 'food_consumption';
  } else if (hasOil) {
    if (hasHair) {
      department = 'personal_care';
      category = 'hair_care';
      product_type = 'hair_oil';
      intended_use = 'hair_care';
    } else if (norm.includes('toilet') || norm.includes('cleaner')) {
      department = 'household';
      category = 'household_cleaning';
      product_type = 'toilet_cleaner';
      intended_use = 'household_cleaning';
    } else {
      department = 'grocery';
      category = 'cooking_oils';
      product_type = 'edible_oil';
      intended_use = 'cooking_ingredient';
    }
  } else if (hasSoap) {
    if (hasDetergent) {
      department = 'household';
      category = 'laundry';
      product_type = 'detergent_bar';
      intended_use = 'laundry_cleaning';
    } else {
      department = 'personal_care';
      category = 'bath_soap';
      product_type = 'body_soap';
      intended_use = 'body_cleansing';
    }
  }

  return {
    raw_query: rawQuery,
    normalized_query: norm,
    department: explicitOptions.department || department,
    category: explicitOptions.category || category,
    product_type: explicitOptions.product_type || product_type,
    intended_use: explicitOptions.intended_use || intended_use,
    brand_preference: explicitOptions.brand_preference,
    diet: explicitOptions.diet,
    max_price: explicitOptions.max_price,
    is_ambiguous,
    clarification_prompt
  };
}

/**
 * Validates whether a candidate product matches the target shopping intent.
 * Used as a hard guard to reject cross-category recommendations.
 */
export function validateRecommendation(
  product: CatalogProduct,
  intent: ShoppingIntent
): { allowed: boolean; reason?: string } {
  const tax = product.taxonomy || getProductTaxonomy(product);

  // 1. Hard Intended-Use Check
  if (intent.intended_use && tax.intended_use !== intent.intended_use) {
    return {
      allowed: false,
      reason: `Intended use mismatch: product '${product.name}' is '${tax.intended_use}', but requested '${intent.intended_use}'.`
    };
  }

  // 2. Hard Department Check
  if (intent.department && tax.department !== intent.department) {
    return {
      allowed: false,
      reason: `Department mismatch: product '${product.name}' is in '${tax.department}', but requested '${intent.department}'.`
    };
  }

  // 3. Hard Category Check (if specified)
  if (intent.category && !isCategoryCompatible(intent.category, product.category, tax.category)) {
    return {
      allowed: false,
      reason: `Category mismatch: product '${product.name}' is '${tax.category}', but requested '${intent.category}'.`
    };
  }

  // 4. Hard Product Type Check (if specified)
  if (intent.product_type && tax.product_type !== intent.product_type) {
    return {
      allowed: false,
      reason: `Product type mismatch: product '${product.name}' is '${tax.product_type}', but requested '${intent.product_type}'.`
    };
  }

  // 5. Diet compatibility
  if (intent.diet === 'veg' && product.diet === 'non_veg') {
    return {
      allowed: false,
      reason: `Dietary restriction: product '${product.name}' is non-vegetarian.`
    };
  }

  return { allowed: true };
}

/**
 * Cross-category complementary pairing associations.
 */
export const COMPLEMENTARY_PAIRS: Record<string, string[]> = {
  dairy_milk: ['tea', 'bread', 'drink_mix', 'cereal'],
  bread: ['dairy_product', 'eggs'],
  edible_oil: ['dal', 'rice', 'flour', 'spices'],
  tea: ['dairy_milk', 'sweetener'],
  hair_shampoo: ['hair_oil', 'body_soap'],
  body_soap: ['hair_shampoo', 'oral_care']
};

/**
 * Evaluates whether a requested category is compatible with a product's declared or taxonomy category.
 * Accommodates broader umbrella terms (e.g., 'staples' includes grains, pulses, flours, staples).
 */
export function isCategoryCompatible(targetCat?: string, productCat?: string, taxCat?: string): boolean {
  if (!targetCat) return true;
  const target = targetCat.toLowerCase().trim();
  const prod = (productCat || '').toLowerCase().trim();
  const tax = (taxCat || '').toLowerCase().trim();

  if (target === prod || target === tax) return true;

  if (target === 'groceries' || target === 'grocery') {
    return prod === 'groceries' || (tax !== 'personal_care' && tax !== 'household' && tax !== 'electronics' && tax !== 'gifts');
  }

  if (target === 'staples') {
    const stapleCats = ['grains', 'pulses', 'flours', 'staples', 'spices', 'cooking_oils', 'sweeteners'];
    return stapleCats.includes(prod) || stapleCats.includes(tax);
  }

  return false;
}
