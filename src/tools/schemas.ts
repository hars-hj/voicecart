import { z } from 'zod';

const nonEmptyStr = z.string().trim().min(1);
const coerceNumber = z.union([z.number(), z.string().trim().min(1)]).transform((v, ctx) => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Expected a valid number, got '${v}'` });
    return z.NEVER;
  }
  return n;
});

const SearchFilterFields = {
  filter_by_price: z.boolean().optional().default(false),
  max_price: coerceNumber.optional(),
  in_stock_only: z.boolean().optional(),
  diet: z.enum(['any', 'veg', 'non_veg']).optional().default('any'),
  brand: z.string().trim().optional(),
  sort_by: z.enum(['relevance', 'price_asc', 'price_desc', 'unit_price_asc']).optional().default('relevance')
};

const SearchProductsSchema = z
  .object({
    query: z.string().trim().min(1, 'query must be a non-empty search string'),
    ...SearchFilterFields
  })
  .passthrough();

const RecommendComplementarySchema = z
  .object({
    product_id: nonEmptyStr,
    limit: coerceNumber.optional()
  })
  .passthrough();

const CompareProductsSchema = z
  .object({
    product_ids: z
      .array(nonEmptyStr)
      .min(2, 'compare_products requires 2 to 3 product_ids')
      .max(3, 'compare_products accepts at most 3 product_ids')
  })
  .passthrough();

const CartUnitSchema = z.enum(['pack', 'piece', 'kg', 'g', 'l', 'ml']).optional().default('pack');

const AddToCartSchema = z
  .object({
    product_id: nonEmptyStr,
    quantity: coerceNumber.refine((n) => n > 0, { message: 'quantity must be greater than 0' }),
    unit: CartUnitSchema,
    confirm_over_budget: z.boolean().optional().default(false)
  })
  .passthrough();

const BatchSearchItemSchema = z
  .object({
    query: z.string().trim().min(1, 'query must be a non-empty search string'),
    ...SearchFilterFields
  })
  .passthrough();

const BatchSearchProductsSchema = z
  .object({
    items: z
      .array(BatchSearchItemSchema)
      .min(1, 'items must contain at least 1 search query')
      .max(6, 'items can contain at most 6 search queries')
  })
  .passthrough();

const BatchAddToCartItemSchema = z
  .object({
    product_id: nonEmptyStr,
    quantity: coerceNumber.refine((n) => n > 0, { message: 'quantity must be greater than 0' }),
    unit: CartUnitSchema
  })
  .passthrough();

const BatchAddToCartSchema = z
  .object({
    items: z
      .array(BatchAddToCartItemSchema)
      .min(1, 'items must contain at least 1 item')
      .max(6, 'items can contain at most 6 items'),
    confirm_over_budget: z.boolean().optional().default(false)
  })
  .passthrough();

const UpdateQuantitySchema = z
  .object({
    product_id: nonEmptyStr,
    quantity: coerceNumber.refine((n) => n > 0, {
      message: 'quantity must be greater than 0; use remove_from_cart to delete an item'
    }),
    unit: CartUnitSchema
  })
  .passthrough();

const RemoveFromCartSchema = z
  .object({
    product_id: nonEmptyStr
  })
  .passthrough();

const ReplaceCartItemSchema = z
  .object({
    old_product_id: nonEmptyStr,
    new_product_id: nonEmptyStr,
    quantity: coerceNumber.refine((n) => n > 0, { message: 'quantity must be greater than 0' }),
    unit: CartUnitSchema,
    confirm_over_budget: z.boolean().optional().default(false)
  })
  .passthrough();

const GetProductDetailsSchema = z
  .object({
    product_id: nonEmptyStr
  })
  .passthrough();

const ClearCartSchema = z
  .object({
    confirm: z.boolean().optional().default(false)
  })
  .passthrough();

const EmptyArgsSchema = z.object({}).passthrough();

const SetBudgetSchema = z
  .object({
    amount_inr: coerceNumber.refine((n) => n > 0, {
      message: 'amount_inr must be a number greater than 0'
    })
  })
  .passthrough();

export const PREFERENCE_KEYS = [
  'diet',
  'brand_preference',
  'avoided_ingredients',
  'default_pack_size'
] as const;

const PreferenceKeySchema = z.enum(PREFERENCE_KEYS);

const SavePreferenceSchema = z
  .object({
    key: PreferenceKeySchema,
    value: z.union([z.string(), z.array(z.string())])
  })
  .passthrough()
  .superRefine((data, ctx) => {
    if (data.key === 'diet') {
      if (data.value !== 'veg' && data.value !== 'non_veg') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['value'],
          message: "For key 'diet', value must be 'veg' or 'non_veg'."
        });
      }
      return;
    }

    if (data.key === 'default_pack_size') {
      if (typeof data.value !== 'string' || !data.value.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['value'],
          message: "For key 'default_pack_size', value must be a non-empty string."
        });
      }
      return;
    }

    if (data.key === 'brand_preference' || data.key === 'avoided_ingredients') {
      const items = Array.isArray(data.value)
        ? data.value.map((v) => v.trim()).filter(Boolean)
        : typeof data.value === 'string'
          ? data.value
              .split(',')
              .map((v) => v.trim())
              .filter(Boolean)
          : [];
      if (items.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['value'],
          message: `For key '${data.key}', value must be a non-empty string or array of strings.`
        });
      }
    }
  });

const ClearBudgetSchema = EmptyArgsSchema;

const RemovePreferenceSchema = z
  .object({
    key: PreferenceKeySchema
  })
  .passthrough();

const ClearInstructionsSchema = EmptyArgsSchema;

const PlaceOrderSchema = z
  .object({
    confirmation_id: nonEmptyStr
  })
  .passthrough();

const SaveInstructionSchema = z
  .object({
    text: nonEmptyStr
  })
  .passthrough();

const GetOrderHistorySchema = z
  .object({
    limit: coerceNumber
      .refine((n) => Number.isInteger(n) && n >= 1 && n <= 10, {
        message: 'limit must be an integer between 1 and 10'
      })
      .optional()
      .default(5)
  })
  .passthrough();

export const TOOL_ARG_SCHEMAS: Record<string, z.ZodTypeAny> = {
  search_products: SearchProductsSchema,
  batch_search_products: BatchSearchProductsSchema,
  get_product_details: GetProductDetailsSchema,
  recommend_complementary: RecommendComplementarySchema,
  compare_products: CompareProductsSchema,
  add_to_cart: AddToCartSchema,
  batch_add_to_cart: BatchAddToCartSchema,
  update_quantity: UpdateQuantitySchema,
  remove_from_cart: RemoveFromCartSchema,
  clear_cart: ClearCartSchema,
  replace_cart_item: ReplaceCartItemSchema,
  view_cart: EmptyArgsSchema,
  set_budget: SetBudgetSchema,
  clear_budget: ClearBudgetSchema,
  save_preference: SavePreferenceSchema,
  remove_preference: RemovePreferenceSchema,
  save_instruction: SaveInstructionSchema,
  clear_instructions: ClearInstructionsSchema,
  request_order_confirmation: EmptyArgsSchema,
  place_order: PlaceOrderSchema,
  get_order_history: GetOrderHistorySchema
};

export interface NormalizedAlias {
  from: string;
  to: string;
}

export interface SanitizedSentinel {
  field: string;
  value: unknown;
}

export type ToolValidationResult =
  | {
      ok: true;
      args: Record<string, any>;
      normalizedAliases?: NormalizedAlias[];
      sanitizedSentinels?: SanitizedSentinel[];
    }
  | {
      ok: false;
      error_code: 'INVALID_PARAMETER';
      suggested_next_action: 'ASK_CLARIFICATION';
      message: string;
      details: Record<string, any>;
      issues?: string[];
    };

const SEARCH_ALIAS_MAP: Record<string, string> = {
  brand_preference: 'brand'
};

const SEARCH_STRING_FILTER_FIELDS = ['brand', 'diet', 'sort_by'] as const;

function sanitizeSearchItemSentinels(
  toolName: string,
  obj: Record<string, any>
): { args: Record<string, any>; sanitizedSentinels: SanitizedSentinel[] } {
  const out: Record<string, any> = { ...obj };
  const sanitizedSentinels: SanitizedSentinel[] = [];

  if (out.filter_by_price !== true && out.max_price !== undefined) {
    const raw = out.max_price;
    console.warn(`[ToolSchema] Stripped un-gated max_price=${JSON.stringify(raw)} (filter_by_price !== true) for read-only tool '${toolName}'.`);
    sanitizedSentinels.push({ field: 'max_price', value: raw });
    delete out.max_price;
  }

  for (const field of SEARCH_STRING_FILTER_FIELDS) {
    if (out[field] !== undefined) {
      const val = out[field];
      if (val === null || (typeof val === 'string' && val.trim() === '')) {
        console.warn(`[ToolSchema] Stripped empty sentinel ${field}=${JSON.stringify(val)} for read-only tool '${toolName}'.`);
        sanitizedSentinels.push({ field, value: val });
        delete out[field];
      }
    }
  }

  return { args: out, sanitizedSentinels };
}

/**
 * Pre-validation sentinel sanitization strictly for read-only search tools.
 * Never runs on mutating tools so <= 0 / empty values still fail closed.
 */
export function sanitizeSearchSentinels(
  toolName: string,
  args: Record<string, any>
): { sanitizedArgs: Record<string, any>; sanitizedSentinels: SanitizedSentinel[] } {
  if (toolName === 'search_products') {
    const res = sanitizeSearchItemSentinels(toolName, args);
    return { sanitizedArgs: res.args, sanitizedSentinels: res.sanitizedSentinels };
  }

  if (toolName === 'batch_search_products' && Array.isArray(args.items)) {
    const allSentinels: SanitizedSentinel[] = [];
    const items = args.items.map((item) => {
      if (item && typeof item === 'object') {
        const res = sanitizeSearchItemSentinels(toolName, item);
        allSentinels.push(...res.sanitizedSentinels);
        return res.args;
      }
      return item;
    });
    return {
      sanitizedArgs: { ...args, items },
      sanitizedSentinels: allSentinels
    };
  }

  return { sanitizedArgs: args, sanitizedSentinels: [] };
}

const TOOL_ALIAS_MAPS: Record<string, Record<string, string>> = {
  search_products: SEARCH_ALIAS_MAP,
  recommend_complementary: {
    id: 'product_id'
  },
  replace_cart_item: {
    replace_product_id: 'old_product_id',
    old_id: 'old_product_id',
    product_id: 'new_product_id',
    new_id: 'new_product_id'
  },
  set_budget: {
    budget_inr: 'amount_inr',
    budget: 'amount_inr'
  }
};

function remapObjectAliases(
  toolName: string,
  obj: Record<string, any>,
  aliasMap: Record<string, string>
): { args: Record<string, any>; normalizedAliases: NormalizedAlias[] } {
  const out: Record<string, any> = { ...obj };
  const normalizedAliases: NormalizedAlias[] = [];
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (out[alias] !== undefined) {
      console.warn(`[ToolSchema] Normalized alias '${alias}' -> '${canonical}' for tool '${toolName}'.`);
      normalizedAliases.push({ from: alias, to: canonical });
      if (out[canonical] === undefined) {
        out[canonical] = out[alias];
      }
      delete out[alias];
    }
  }
  return { args: out, normalizedAliases };
}

/**
 * Pre-validation middleware normalization: remaps legacy parameter aliases
 * to canonical names, logs a warning, and returns normalizedAliases metadata.
 */
export function normalizeToolAliases(
  toolName: string,
  rawArgs: Record<string, any> | undefined
): { normalizedArgs: Record<string, any>; normalizedAliases: NormalizedAlias[] } {
  if (!rawArgs || typeof rawArgs !== 'object') {
    return { normalizedArgs: {}, normalizedAliases: [] };
  }

  if (toolName === 'batch_search_products' && Array.isArray(rawArgs.items)) {
    const allAliases: NormalizedAlias[] = [];
    const items = rawArgs.items.map((item) => {
      if (item && typeof item === 'object') {
        const res = remapObjectAliases(toolName, item, SEARCH_ALIAS_MAP);
        allAliases.push(...res.normalizedAliases);
        return res.args;
      }
      return item;
    });
    return {
      normalizedArgs: { ...rawArgs, items },
      normalizedAliases: allAliases
    };
  }

  const aliasMap = TOOL_ALIAS_MAPS[toolName];
  if (!aliasMap) {
    return { normalizedArgs: rawArgs, normalizedAliases: [] };
  }

  const res = remapObjectAliases(toolName, rawArgs, aliasMap);
  return { normalizedArgs: res.args, normalizedAliases: res.normalizedAliases };
}

export function validateToolArgs(
  toolName: string,
  rawArgs: Record<string, any> | undefined
): ToolValidationResult {
  if (rawArgs && typeof rawArgs === 'object' && rawArgs.__parse_error) {
    return {
      ok: false,
      error_code: 'INVALID_PARAMETER',
      suggested_next_action: 'ASK_CLARIFICATION',
      message: `Malformed JSON arguments for '${toolName}': ${rawArgs.__parse_error}. Re-send valid JSON matching the tool schema.`,
      details: { tool: toolName, reason: 'malformed_json' }
    };
  }

  const schema = TOOL_ARG_SCHEMAS[toolName];
  if (!schema) {
    return {
      ok: false,
      error_code: 'INVALID_PARAMETER',
      suggested_next_action: 'ASK_CLARIFICATION',
      message: `Unknown tool '${toolName}'.`,
      details: { tool: toolName, reason: 'unknown_tool' }
    };
  }

  const { normalizedArgs, normalizedAliases } = normalizeToolAliases(toolName, rawArgs);
  const { sanitizedArgs, sanitizedSentinels } = sanitizeSearchSentinels(toolName, normalizedArgs);
  const parsed = schema.safeParse(sanitizedArgs);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((iss) => {
      const pathStr = iss.path.length > 0 ? `${iss.path.join('.')}: ` : '';
      return `${pathStr}${iss.message}`;
    });
    return {
      ok: false,
      error_code: 'INVALID_PARAMETER',
      suggested_next_action: 'ASK_CLARIFICATION',
      message: `Invalid arguments for '${toolName}': ${issues.join('; ')}`,
      details: { tool: toolName, issues },
      issues
    };
  }

  const parsedData = parsed.data as Record<string, any>;

  // Enforce max_price > 0 when filter_by_price === true on search tools
  if (toolName === 'search_products') {
    if (
      parsedData.filter_by_price === true &&
      (typeof parsedData.max_price !== 'number' || !Number.isFinite(parsedData.max_price) || parsedData.max_price <= 0)
    ) {
      const issues = ['max_price: max_price must be a number greater than 0 when filter_by_price is true'];
      return {
        ok: false,
        error_code: 'INVALID_PARAMETER',
        suggested_next_action: 'ASK_CLARIFICATION',
        message: `Invalid arguments for '${toolName}': ${issues.join('; ')}`,
        details: { tool: toolName, issues },
        issues
      };
    }
  } else if (toolName === 'batch_search_products' && Array.isArray(parsedData.items)) {
    const issues: string[] = [];
    parsedData.items.forEach((item: any, idx: number) => {
      if (
        item?.filter_by_price === true &&
        (typeof item.max_price !== 'number' || !Number.isFinite(item.max_price) || item.max_price <= 0)
      ) {
        issues.push(`items.${idx}.max_price: max_price must be a number greater than 0 when filter_by_price is true`);
      }
    });
    if (issues.length > 0) {
      return {
        ok: false,
        error_code: 'INVALID_PARAMETER',
        suggested_next_action: 'ASK_CLARIFICATION',
        message: `Invalid arguments for '${toolName}': ${issues.join('; ')}`,
        details: { tool: toolName, issues },
        issues
      };
    }
  }

  return {
    ok: true,
    args: parsedData,
    ...(normalizedAliases.length > 0 ? { normalizedAliases } : {}),
    ...(sanitizedSentinels.length > 0 ? { sanitizedSentinels } : {})
  };
}
