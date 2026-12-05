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

const SearchProductsSchema = z
  .object({
    query: z.string().trim().min(1, 'query must be a non-empty search string'),
    max_price: coerceNumber.optional(),
    in_stock_only: z.boolean().optional(),
    diet: z.enum(['veg', 'non_veg']).optional(),
    category: z.string().trim().optional(),
    department: z.enum(['grocery', 'personal_care', 'household', 'electronics', 'gifts']).optional(),
    dept: z.enum(['grocery', 'personal_care', 'household', 'electronics', 'gifts']).optional(),
    product_type: z.string().trim().optional(),
    type: z.string().trim().optional(),
    intended_use: z.string().trim().optional(),
    use: z.string().trim().optional(),
    brand_preference: z.string().trim().optional(),
    brand: z.string().trim().optional()
  })
  .passthrough();

const RecommendComplementarySchema = z
  .object({
    product_id: nonEmptyStr.optional(),
    id: nonEmptyStr.optional(),
    limit: coerceNumber.optional()
  })
  .passthrough()
  .refine((d) => Boolean(d.product_id || d.id), {
    message: 'product_id is required'
  });

const CompareProductsSchema = z
  .object({
    product_ids: z
      .array(nonEmptyStr)
      .min(2, 'compare_products requires 2 to 3 product_ids')
      .max(3, 'compare_products accepts at most 3 product_ids')
  })
  .passthrough();

const AddToCartSchema = z
  .object({
    product_id: nonEmptyStr,
    quantity: coerceNumber.refine((n) => n > 0, { message: 'quantity must be greater than 0' }),
    confirm_over_budget: z.boolean().optional()
  })
  .passthrough();

const BatchSearchItemSchema = z
  .object({
    query: z.string().trim().min(1, 'query must be a non-empty search string'),
    max_price: coerceNumber.optional(),
    in_stock_only: z.boolean().optional(),
    diet: z.enum(['veg', 'non_veg']).optional(),
    category: z.string().trim().optional(),
    department: z.enum(['grocery', 'personal_care', 'household', 'electronics', 'gifts']).optional(),
    dept: z.enum(['grocery', 'personal_care', 'household', 'electronics', 'gifts']).optional(),
    product_type: z.string().trim().optional(),
    type: z.string().trim().optional(),
    intended_use: z.string().trim().optional(),
    use: z.string().trim().optional(),
    brand_preference: z.string().trim().optional(),
    brand: z.string().trim().optional()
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
    quantity: coerceNumber.refine((n) => n > 0, { message: 'quantity must be greater than 0' })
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
    quantity: coerceNumber.refine((n) => n >= 0, { message: 'quantity cannot be negative' })
  })
  .passthrough();

const RemoveFromCartSchema = z
  .object({
    product_id: nonEmptyStr
  })
  .passthrough();

const ReplaceCartItemSchema = z
  .object({
    old_product_id: nonEmptyStr.optional(),
    replace_product_id: nonEmptyStr.optional(),
    old_id: nonEmptyStr.optional(),
    new_product_id: nonEmptyStr.optional(),
    product_id: nonEmptyStr.optional(),
    new_id: nonEmptyStr.optional(),
    quantity: coerceNumber.refine((n) => n > 0, { message: 'quantity must be greater than 0' }),
    confirm_over_budget: z.boolean().optional()
  })
  .passthrough()
  .refine((d) => Boolean(d.old_product_id || d.replace_product_id || d.old_id), {
    message: 'old_product_id is required'
  })
  .refine((d) => Boolean(d.new_product_id || d.product_id || d.new_id), {
    message: 'new_product_id is required'
  });

const EmptyArgsSchema = z.object({}).passthrough();

const SetBudgetSchema = z
  .object({
    amount_inr: coerceNumber.optional(),
    budget_inr: coerceNumber.optional(),
    budget: coerceNumber.optional()
  })
  .passthrough()
  .refine(
    (d) => {
      const val = d.amount_inr ?? d.budget_inr ?? d.budget;
      return val !== undefined && val > 0;
    },
    { message: 'amount_inr must be a number greater than 0' }
  );

const SavePreferenceSchema = z
  .object({
    key: nonEmptyStr,
    value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])
  })
  .passthrough();

const SaveInstructionSchema = z
  .object({
    text: nonEmptyStr
  })
  .passthrough();

export const TOOL_ARG_SCHEMAS: Record<string, z.ZodTypeAny> = {
  search_products: SearchProductsSchema,
  batch_search_products: BatchSearchProductsSchema,
  recommend_complementary: RecommendComplementarySchema,
  compare_products: CompareProductsSchema,
  add_to_cart: AddToCartSchema,
  batch_add_to_cart: BatchAddToCartSchema,
  update_quantity: UpdateQuantitySchema,
  remove_from_cart: RemoveFromCartSchema,
  replace_cart_item: ReplaceCartItemSchema,
  view_cart: EmptyArgsSchema,
  set_budget: SetBudgetSchema,
  save_preference: SavePreferenceSchema,
  save_instruction: SaveInstructionSchema,
  request_order_confirmation: EmptyArgsSchema,
  place_order: EmptyArgsSchema
};

export type ToolValidationResult =
  | { ok: true; args: Record<string, any> }
  | {
      ok: false;
      error_code: 'invalid_tool_json' | 'invalid_tool_args' | 'unknown_tool';
      message: string;
      issues?: string[];
    };

export function validateToolArgs(
  toolName: string,
  rawArgs: Record<string, any> | undefined
): ToolValidationResult {
  if (rawArgs && typeof rawArgs === 'object' && rawArgs.__parse_error) {
    return {
      ok: false,
      error_code: 'invalid_tool_json',
      message: `Malformed JSON arguments for '${toolName}': ${rawArgs.__parse_error}. Re-send valid JSON matching the tool schema.`
    };
  }

  const schema = TOOL_ARG_SCHEMAS[toolName];
  if (!schema) {
    return {
      ok: false,
      error_code: 'unknown_tool',
      message: `Unknown tool '${toolName}'.`
    };
  }

  const parsed = schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((iss) => {
      const pathStr = iss.path.length > 0 ? `${iss.path.join('.')}: ` : '';
      return `${pathStr}${iss.message}`;
    });
    return {
      ok: false,
      error_code: 'invalid_tool_args',
      message: `Invalid arguments for '${toolName}': ${issues.join('; ')}`,
      issues
    };
  }

  return { ok: true, args: parsed.data as Record<string, any> };
}
