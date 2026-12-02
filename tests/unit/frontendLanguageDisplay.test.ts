import { describe, it, expect, beforeEach } from 'vitest';

// Simple mock DOM environment for UIController
class MockElement {
  public tagName: string;
  public className: string = '';
  private _textContent: string = '';
  private _innerHTML: string = '';
  public style: Record<string, string> = {};
  public title: string = '';
  public disabled: boolean = false;
  public children: MockElement[] = [];

  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(val: string) {
    this._innerHTML = val;
    if (val === '') {
      this.children = [];
    }
  }

  get textContent(): string {
    return this._textContent;
  }
  set textContent(val: string) {
    this._textContent = val;
    this.children = [];
  }
  public classList = {
    add: (cls: string) => {
      const parts = this.className.split(' ').filter(Boolean);
      if (!parts.includes(cls)) parts.push(cls);
      this.className = parts.join(' ');
    },
    remove: (cls: string) => {
      this.className = this.className.split(' ').filter((c) => c !== cls).join(' ');
    },
    contains: (cls: string) => this.className.split(' ').includes(cls)
  };
  private listeners: Record<string, Function[]> = {};

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  addEventListener(ev: string, fn: Function) {
    if (!this.listeners[ev]) this.listeners[ev] = [];
    this.listeners[ev].push(fn);
  }

  appendChild(child: MockElement) {
    this.children.push(child);
    return child;
  }

  querySelectorAll(selector: string): MockElement[] {
    const results: MockElement[] = [];
    const match = (el: MockElement) => {
      if (selector.startsWith('.') && el.classList.contains(selector.slice(1))) {
        results.push(el);
      } else if (el.tagName.toLowerCase() === selector.toLowerCase()) {
        results.push(el);
      }
      for (const c of el.children) match(c);
    };
    for (const c of this.children) match(c);
    return results;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] || null;
  }
}

describe('Frontend Cart Lines & Product Card Language Display (static/js/ui.js)', () => {
  let elementsMap: Map<string, MockElement>;
  let UIControllerClass: any;

  beforeEach(async () => {
    elementsMap = new Map();
    const ids = [
      'service-status', 'status-text', 'voice-state-indicator', 'voice-state-text',
      'setup-view', 'main-app-view', 'btn-start', 'sound-prompt', 'btn-enable-sound',
      'transcript-list', 'cart-lines', 'cart-empty', 'cart-total-value',
      'budget-section', 'budget-spent', 'budget-cap', 'budget-remaining', 'budget-progress-fill',
      'pending-order-card', 'pending-order-total', 'btn-confirm-order',
      'products-section', 'products-container', 'text-input', 'btn-send-text', 'btn-tap-to-talk',
      'btn-new-conversation', 'btn-clear-data'
    ];

    for (const id of ids) {
      elementsMap.set(id, new MockElement('div'));
    }

    // Set up global document
    (globalThis as any).document = {
      getElementById: (id: string) => elementsMap.get(id) || null,
      createElement: (tag: string) => new MockElement(tag)
    };

    const mod = await import('../../static/js/ui.js');
    UIControllerClass = mod.UIController;
  });

  const sampleCartLines = [
    {
      product_id: 'P001',
      name: 'Sona Masoori Rice 5 kg',
      qty: 2,
      line_total: 640
    },
    {
      product_id: 'P017',
      name: 'Sugar 1 kg',
      qty: 1,
      line_total: 48
    }
  ];

  const sampleProducts = [
    {
      id: 'P001',
      name: 'Sona Masoori Rice 5 kg',
      brand: 'Annapurna',
      pack: '5 kg bag',
      price_inr: 320,
      in_stock: true,
      category: 'groceries'
    }
  ];

  it('renders cart line with English name', () => {
    const ui = new UIControllerClass();
    ui.updateCart(sampleCartLines, 688);

    const cartContainer = elementsMap.get('cart-lines')!;
    expect(cartContainer.children.length).toBe(2);

    // Line 1: Sona Masoori Rice
    const line1 = cartContainer.children[0];
    const nameEl1 = line1.children.find((c: MockElement) => c.classList.contains('item-name'));
    expect(nameEl1).toBeDefined();
    expect(nameEl1!.textContent).toBe('Sona Masoori Rice 5 kg');
    expect(nameEl1!.children.length).toBe(0);
    expect(/[\u0C00-\u0C7F]/.test(nameEl1!.textContent)).toBe(false);

    // Line 2: Sugar
    const line2 = cartContainer.children[1];
    const nameEl2 = line2.children.find((c: MockElement) => c.classList.contains('item-name'));
    expect(nameEl2!.textContent).toBe('Sugar 1 kg');
    expect(/[\u0C00-\u0C7F]/.test(nameEl2!.textContent)).toBe(false);
  });

  it('renders product card with English name', () => {
    const ui = new UIControllerClass();
    ui.renderProductCards(sampleProducts);

    const prodContainer = elementsMap.get('products-container')!;
    expect(prodContainer.children.length).toBe(1);
    const card = prodContainer.children[0];

    expect(card.innerHTML).toContain('Sona Masoori Rice 5 kg');
    expect(card.innerHTML).not.toContain('product-title-secondary');
    expect(/[\u0C00-\u0C7F]/.test(card.innerHTML)).toBe(false);
  });
});
