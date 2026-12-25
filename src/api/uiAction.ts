import crypto from 'crypto';
import { z } from 'zod';
import { Catalog } from '../tools/catalog';
import { ToolResult } from '../types';

export const UI_ACTION_NAMES = [
  'add_to_cart',
  'batch_add_to_cart',
  'update_quantity',
  'remove_from_cart',
  'clear_cart',
  'set_budget',
  'clear_budget',
  'save_preference',
  'remove_preference',
  'save_instruction',
  'clear_instructions',
  'request_order_confirmation',
  'place_order'
] as const;

export type UiActionName = (typeof UI_ACTION_NAMES)[number];

const CartUnitSchema = z.enum(['pack', 'piece', 'kg', 'g', 'l', 'ml']).optional().default('pack');
const PreferenceKeySchema = z.enum([
  'diet',
  'brand_preference',
  'avoided_ingredients',
  'default_pack_size'
]);

const BaseEnvelopeSchema = z.object({
  type: z.literal('ui_action'),
  action_id: z.string().trim().min(1).optional(),
  session_id: z.string().trim().nullable().optional(),
  action: z.enum(UI_ACTION_NAMES),
  state: z.record(z.any()).optional(),
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string() }).passthrough()).optional()
});

const ActionArgsSchemas: Record<UiActionName, z.ZodTypeAny> = {
  add_to_cart: z.object({
    product_id: z.string().trim().min(1, 'product_id is required'),
    quantity: z.number().finite().positive('quantity must be greater than 0').optional().default(1),
    unit: CartUnitSchema,
    confirm_over_budget: z.boolean().optional().default(false)
  }),
  batch_add_to_cart: z.object({
    items: z
      .array(
        z.object({
          product_id: z.string().trim().min(1, 'product_id is required'),
          quantity: z.number().finite().positive('quantity must be greater than 0'),
          unit: CartUnitSchema
        })
      )
      .min(1, 'items must contain at least 1 item')
      .max(20, 'items can contain at most 20 items'),
    confirm_over_budget: z.boolean().optional().default(false)
  }),
  update_quantity: z.object({
    product_id: z.string().trim().min(1, 'product_id is required'),
    quantity: z.number().finite().positive('quantity must be greater than 0'),
    unit: CartUnitSchema
  }),
  remove_from_cart: z.object({
    product_id: z.string().trim().min(1, 'product_id is required')
  }),
  clear_cart: z.object({
    confirm: z.boolean().optional().default(false)
  }),
  set_budget: z.object({
    amount_inr: z.number().finite().positive('amount_inr must be greater than 0')
  }),
  clear_budget: z.object({}),
  save_preference: z.object({
    key: PreferenceKeySchema,
    value: z.union([z.string(), z.array(z.string())])
  }),
  remove_preference: z.object({
    key: PreferenceKeySchema
  }),
  save_instruction: z.object({
    text: z.string().trim().min(1, 'Instruction text is required')
  }),
  clear_instructions: z.object({}),
  request_order_confirmation: z.object({}),
  place_order: z.object({
    confirmation_id: z.string().trim().min(1, 'confirmation_id is required')
  })
};

export interface ParsedUiAction {
  actionId: string;
  action: UiActionName;
  toolArgs: Record<string, any>;
  state?: Record<string, any>;
  messages?: Array<{ role: 'user' | 'assistant'; text: string }>;
}

export type ParseUiActionResult =
  | { ok: true; value: ParsedUiAction }
  | { ok: false; actionId: string; action: string; message: string };

export function parseUiAction(raw: any): ParseUiActionResult {
  const fallbackId =
    typeof raw?.action_id === 'string' && raw.action_id.trim()
      ? raw.action_id.trim()
      : `ui_${crypto.randomUUID()}`;
  const fallbackAction = typeof raw?.action === 'string' ? raw.action : 'unknown';

  const envParsed = BaseEnvelopeSchema.safeParse(raw);
  if (!envParsed.success) {
    return {
      ok: false,
      actionId: fallbackId,
      action: fallbackAction,
      message: envParsed.error.issues.map((i) => i.message).join('; ') || 'Invalid ui_action payload.'
    };
  }

  const { action, action_id, state, messages } = envParsed.data;
  const actionId = action_id || fallbackId;
  const argsParsed = ActionArgsSchemas[action].safeParse(raw);
  if (!argsParsed.success) {
    return {
      ok: false,
      actionId,
      action,
      message:
        argsParsed.error.issues
          .map((i) => `${i.path.join('.') || 'args'}: ${i.message}`)
          .join('; ') || `Invalid arguments for ${action}.`
    };
  }

  return {
    ok: true,
    value: {
      actionId,
      action,
      toolArgs: argsParsed.data as Record<string, any>,
      state,
      messages: messages?.map((m) => ({ role: m.role, text: m.text }))
    }
  };
}

function formatInrPlain(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return Number.isInteger(rounded) ? `₹${rounded}` : `₹${rounded.toFixed(2)}`;
}

export function buildUiActionSummary(
  action: UiActionName,
  args: Record<string, any>,
  result: ToolResult,
  catalog: Catalog,
  cartTotal: number
): { summary: string; contextNote: string } {
  const data = result.data || {};
  const prod =
    typeof args.product_id === 'string' ? catalog.getById(args.product_id) : undefined;
  const productName = prod?.name || String(args.product_id || 'item');
  const unit = args.unit || (prod?.fractional ? 'kg' : 'pack');

  switch (action) {
    case 'add_to_cart': {
      const qty = args.quantity ?? 1;
      const summary = `Added ${qty} ${unit} of ${productName}.`;
      return {
        summary,
        contextNote: `[User updated cart via UI: added ${qty} ${unit} of ${productName}. Cart total is now ${formatInrPlain(cartTotal)}.]`
      };
    }
    case 'batch_add_to_cart': {
      const processed: any[] = Array.isArray(data.items_processed) ? data.items_processed : [];
      const added = processed.filter((it) => it?.status === 'OK');
      const skipped = processed.filter((it) => it?.status !== 'OK');
      const addedNames = added
        .map((it) => String(it?.data?.name || it?.data?.product_id || 'item'))
        .join(', ');
      const skippedNames = skipped
        .map((it) => {
          const name = String(it?.details?.name || it?.details?.product_id || 'item');
          const reason =
            it?.error_code === 'OUT_OF_STOCK'
              ? 'out of stock'
              : it?.error_code === 'OVER_BUDGET'
                ? 'over budget'
                : it?.error_code === 'PACKAGING_MISMATCH'
                  ? 'pack size mismatch'
                  : 'unavailable';
          return `${name} (${reason})`;
        })
        .join(', ');

      const summaryParts: string[] = [];
      if (added.length > 0) {
        summaryParts.push(
          skipped.length > 0
            ? `Added ${added.length} of ${processed.length} items.`
            : `Added ${added.length} ${added.length === 1 ? 'item' : 'items'} to cart.`
        );
      }
      if (skipped.length > 0) {
        summaryParts.push(`Skipped: ${skippedNames}.`);
      }

      const noteParts = [
        `added ${added.length} item(s)${addedNames ? ` (${addedNames})` : ''}`
      ];
      if (skipped.length > 0) {
        noteParts.push(`skipped ${skippedNames}`);
      }

      return {
        summary: summaryParts.join(' ') || `Processed ${processed.length} items.`,
        contextNote: `[User updated cart via UI: ${noteParts.join('; ')}. Cart total is now ${formatInrPlain(cartTotal)}.]`
      };
    }
    case 'update_quantity': {
      const qty = args.quantity;
      const summary = `Updated ${productName} to ${qty}.`;
      return {
        summary,
        contextNote: `[User updated cart via UI: set ${productName} to ${qty} ${unit}. Cart total is now ${formatInrPlain(cartTotal)}.]`
      };
    }
    case 'remove_from_cart': {
      const summary = `Removed ${productName}.`;
      return {
        summary,
        contextNote: `[User updated cart via UI: removed ${productName}. Cart total is now ${formatInrPlain(cartTotal)}.]`
      };
    }
    case 'clear_cart': {
      const summary = 'Cart cleared.';
      return {
        summary,
        contextNote: '[User updated cart via UI: cleared the cart. Cart total is now ₹0.]'
      };
    }
    case 'set_budget': {
      const amount = Number(data.budget_inr ?? args.amount_inr);
      const summary = `Budget set to ${formatInrPlain(amount)}.`;
      return {
        summary,
        contextNote: `[User updated budget via UI: set budget to ${formatInrPlain(amount)}.]`
      };
    }
    case 'clear_budget': {
      return {
        summary: 'Budget cleared.',
        contextNote: '[User updated budget via UI: cleared the budget.]'
      };
    }
    case 'save_preference': {
      const val = Array.isArray(args.value) ? args.value.join(', ') : String(args.value);
      const summary = `Saved preference ${args.key}.`;
      return {
        summary,
        contextNote: `[User updated preferences via UI: set ${args.key} to ${val}.]`
      };
    }
    case 'remove_preference': {
      const summary = `Removed preference ${args.key}.`;
      return {
        summary,
        contextNote: `[User updated preferences via UI: removed ${args.key}.]`
      };
    }
    case 'save_instruction': {
      const text = String(args.text || '').trim();
      return {
        summary: 'Saved standing instruction.',
        contextNote: `[User updated instructions via UI: added "${text}".]`
      };
    }
    case 'clear_instructions': {
      return {
        summary: 'Cleared standing instructions.',
        contextNote: '[User updated instructions via UI: cleared all standing instructions.]'
      };
    }
    case 'request_order_confirmation': {
      const pending = data.pending_order;
      const lockedTotal = typeof pending?.cart_total === 'number' ? pending.cart_total : cartTotal;
      const confId = pending?.confirmation_id || '';
      return {
        summary: `Ready to confirm order for ${formatInrPlain(lockedTotal)}.`,
        contextNote: `[User requested checkout via UI: locked total ${formatInrPlain(lockedTotal)}${confId ? ` (${confId})` : ''}. Waiting for confirmation.]`
      };
    }
    case 'place_order': {
      const orderEvent = data.order_event ?? result.order_event;
      const orderId = orderEvent?.order_id || orderEvent?.id || 'confirmed';
      const total = Number(data.order_total_inr ?? orderEvent?.total ?? 0);
      return {
        summary: `Order placed! Total ${formatInrPlain(total)}.`,
        contextNote: `[User placed order via UI: Order ${orderId}, total ${formatInrPlain(total)}.]`
      };
    }
  }
}
