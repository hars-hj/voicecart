// static/js/ui.js
// DOM rendering for Transcript, Cart, Product Cards, Budget Bar, and Status (Section 5.7)

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class UIController {
  constructor() {
    this.currentLanguage = 'en';
    this._lastCartArgs = null;
    this._lastProducts = null;
    this._lastProductsKind = 'search';

    // Top & Status
    this.statusBadge = document.getElementById('service-status');
    this.statusText = document.getElementById('status-text');
    this.voiceStateIndicator = document.getElementById('voice-state-indicator');
    this.voiceStateText = document.getElementById('voice-state-text');

    // Setup / Active Screens
    this.setupView = document.getElementById('setup-view');
    this.mainAppView = document.getElementById('main-app-view');
    this.btnStart = document.getElementById('btn-start');
    this.soundPrompt = document.getElementById('sound-prompt');
    this.btnEnableSound = document.getElementById('btn-enable-sound');

    // Transcript
    this.transcriptList = document.getElementById('transcript-list');

    // Cart & Budget
    this.cartLinesContainer = document.getElementById('cart-lines');
    this.cartEmptyState = document.getElementById('cart-empty');
    this.cartTotalEl = document.getElementById('cart-total-value');
    this.budgetSection = document.getElementById('budget-section');
    this.budgetSpentEl = document.getElementById('budget-spent');
    this.budgetCapEl = document.getElementById('budget-cap');
    this.budgetRemainingEl = document.getElementById('budget-remaining');
    this.budgetProgressFill = document.getElementById('budget-progress-fill');

    // Pending Order View
    this.pendingOrderCard = document.getElementById('pending-order-card');
    this.pendingOrderTotal = document.getElementById('pending-order-total');
    this.btnConfirmOrder = document.getElementById('btn-confirm-order');

    // Products Area
    this.productsSection = document.getElementById('products-section');
    this.productsContainer = document.getElementById('products-container');
    this.productsSectionTitle = document.getElementById('products-section-title') || this.productsSection?.querySelector('.section-title span');

    // Text & Mic Inputs
    this.textInput = document.getElementById('text-input');
    this.btnSendText = document.getElementById('btn-send-text');
    this.btnTapToTalk = document.getElementById('btn-tap-to-talk');

    // Action Controls
    this.btnNewConversation = document.getElementById('btn-new-conversation');
    this.btnClearData = document.getElementById('btn-clear-data');

    // Event hooks
    this.onSendText = null;
    this.onTapToTalkStart = null;
    this.onTapToTalkEnd = null;
    this.onAddProduct = null;
    this.onConfirmOrder = null;
    this.onNewConversation = null;
    this.onClearData = null;

    this._bindEvents();
  }

  _bindEvents() {
    if (this.btnSendText && this.textInput) {
      const submit = () => {
        const val = this.textInput.value.trim();
        if (val && typeof this.onSendText === 'function') {
          console.log(`[Browser:UI] ⌨ Text input submitted: "${val}"`);
          this.textInput.value = '';
          this.onSendText(val);
        }
      };
      this.btnSendText.addEventListener('click', submit);
      this.textInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submit();
        }
      });
    }

    if (this.btnTapToTalk) {
      // Touch and mouse hold support with double-trigger protection
      let isPressed = false;
      const startTap = (e) => {
        if (e.cancelable) e.preventDefault();
        if (isPressed) return;
        isPressed = true;
        console.log('[Browser:UI] 🔴 Tap-to-Talk pressed down');
        this.btnTapToTalk.classList.add('active');
        if (typeof this.onTapToTalkStart === 'function') {
          this.onTapToTalkStart();
        }
      };
      const stopTap = (e) => {
        if (e.cancelable) e.preventDefault();
        if (!isPressed) return;
        isPressed = false;
        console.log('[Browser:UI] ⚪ Tap-to-Talk released');
        this.btnTapToTalk.classList.remove('active');
        if (typeof this.onTapToTalkEnd === 'function') {
          this.onTapToTalkEnd();
        }
      };

      this.btnTapToTalk.addEventListener('mousedown', startTap);
      this.btnTapToTalk.addEventListener('mouseup', stopTap);
      this.btnTapToTalk.addEventListener('mouseleave', stopTap);
      this.btnTapToTalk.addEventListener('touchstart', startTap, { passive: false });
      this.btnTapToTalk.addEventListener('touchend', stopTap, { passive: false });
      this.btnTapToTalk.addEventListener('touchcancel', stopTap, { passive: false });
    }

    if (this.btnConfirmOrder) {
      this.btnConfirmOrder.addEventListener('click', () => {
        if (typeof this.onConfirmOrder === 'function') {
          this.onConfirmOrder();
        }
      });
    }

    if (this.btnNewConversation) {
      this.btnNewConversation.addEventListener('click', () => {
        if (confirm('Start a new shopping conversation? Your cart will be cleared.')) {
          if (typeof this.onNewConversation === 'function') {
            this.onNewConversation();
          }
        }
      });
    }

    if (this.btnClearData) {
      this.btnClearData.addEventListener('click', () => {
        if (confirm('Clear all your saved data, past orders, and preferences?')) {
          if (typeof this.onClearData === 'function') {
            this.onClearData();
          }
        }
      });
    }

    if (this.btnEnableSound && this.soundPrompt) {
      this.btnEnableSound.addEventListener('click', () => {
        this.soundPrompt.classList.add('hidden');
      });
    }
  }

  setLanguage(lang) {
    if (lang === 'en' || lang === 'te' || lang === 'mixed') {
      const changed = this.currentLanguage !== lang;
      this.currentLanguage = lang;
      if (changed) {
        if (this._lastCartArgs) {
          this.updateCart(
            this._lastCartArgs[0],
            this._lastCartArgs[1],
            this._lastCartArgs[2],
            this._lastCartArgs[3],
            lang
          );
        }
        if (this._lastProducts) {
          this.renderProductCards(this._lastProducts, lang, this._lastProductsKind || 'search');
        }
      }
    }
  }

  showAppView() {
    if (this.setupView) this.setupView.classList.add('hidden');
    if (this.mainAppView) this.mainAppView.classList.remove('hidden');
  }

  setServiceStatus(status, text) {
    if (this.statusBadge) {
      this.statusBadge.className = `status-badge ${status}`;
    }
    if (this.statusText) {
      this.statusText.textContent = text;
    }
  }

  /**
   * Sets voice activity status: 'listening' | 'thinking' | 'speaking' | 'idle'
   */
  setVoiceState(state) {
    if (!this.voiceStateIndicator || !this.voiceStateText) return;

    this.voiceStateIndicator.className = `voice-indicator ${state}`;
    switch (state) {
      case 'listening':
        this.voiceStateText.textContent = 'Listening... (Speak anytime)';
        break;
      case 'thinking':
        this.voiceStateText.textContent = 'Processing request...';
        break;
      case 'speaking':
        this.voiceStateText.textContent = 'Assistant speaking...';
        break;
      case 'idle':
      default:
        this.voiceStateText.textContent = 'Ready';
        break;
    }
  }

  showSoundPrompt() {
    if (this.soundPrompt) {
      this.soundPrompt.classList.remove('hidden');
    }
  }

  hideSoundPrompt() {
    if (this.soundPrompt) {
      this.soundPrompt.classList.add('hidden');
    }
  }

  /**
   * Appends a message to the transcript.
   * @param {'user' | 'assistant'} role
   * @param {string} text
   * @param {boolean} [animate=true]
   */
  addTranscriptMessage(role, text, animate = true) {
    if (!this.transcriptList || !text) return;

    const li = document.createElement('li');
    li.className = `message-item ${role}`;
    if (animate) li.classList.add('slide-in');

    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';
    bubble.textContent = text;

    const time = document.createElement('span');
    time.className = 'message-time';
    time.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    li.appendChild(bubble);
    li.appendChild(time);
    this.transcriptList.appendChild(li);

    // Scroll to bottom
    this.transcriptList.scrollTop = this.transcriptList.scrollHeight;
  }

  /**
   * Clears the transcript list.
   */
  clearTranscript() {
    if (this.transcriptList) {
      this.transcriptList.innerHTML = '';
    }
  }

  /**
   * Renders the cart lines, totals, and budget progress.
   */
  updateCart(cartLines = [], cartTotal = 0, budget = null, remainingBudget = null, language = this.currentLanguage) {
    this._lastCartArgs = [cartLines, cartTotal, budget, remainingBudget, language];
    if (!this.cartLinesContainer || !this.cartTotalEl) return;

    this.cartLinesContainer.innerHTML = '';

    if (!cartLines || cartLines.length === 0) {
      if (this.cartEmptyState) this.cartEmptyState.classList.remove('hidden');
      this.cartTotalEl.textContent = '₹0.00';
    } else {
      if (this.cartEmptyState) this.cartEmptyState.classList.add('hidden');
      this.cartTotalEl.textContent = `₹${Number(cartTotal).toFixed(2)}`;

      const isEn = language === 'en';

      for (const line of cartLines) {
        const itemEl = document.createElement('div');
        itemEl.className = 'cart-line-item';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'item-name';

        if (isEn) {
          // "en": show the English name only. A cart line must never be Telugu-only in an English conversation.
          nameSpan.textContent = line.name || line.product_id || line.id || '';
        } else {
          // "te" or "mixed": show the Telugu name first, with the English name in smaller text.
          const teName = line.name_te;
          const enName = line.name;

          if (teName && enName && teName !== enName) {
            nameSpan.textContent = '';
            const teSpan = document.createElement('span');
            teSpan.className = 'item-name-primary';
            teSpan.textContent = teName;
            nameSpan.appendChild(teSpan);

            const enSmall = document.createElement('small');
            enSmall.className = 'item-name-secondary';
            enSmall.textContent = enName;
            nameSpan.appendChild(enSmall);
          } else {
            nameSpan.textContent = teName || enName || line.product_id || line.id || '';
          }
        }

        const qtySpan = document.createElement('span');
        qtySpan.className = 'item-qty';
        qtySpan.textContent = `x ${line.qty}`;

        const priceSpan = document.createElement('span');
        priceSpan.className = 'item-price';
        priceSpan.textContent = `₹${Number(line.line_total).toFixed(2)}`;

        itemEl.appendChild(nameSpan);
        itemEl.appendChild(qtySpan);
        itemEl.appendChild(priceSpan);
        this.cartLinesContainer.appendChild(itemEl);
      }
    }

    // Budget display
    if (budget !== null && budget !== undefined && Number(budget) > 0) {
      if (this.budgetSection) this.budgetSection.classList.remove('hidden');
      if (this.budgetCapEl) this.budgetCapEl.textContent = `₹${Number(budget).toFixed(2)}`;
      if (this.budgetSpentEl) this.budgetSpentEl.textContent = `₹${Number(cartTotal).toFixed(2)}`;

      const rem = remainingBudget !== null && remainingBudget !== undefined
        ? Number(remainingBudget)
        : Number(budget) - Number(cartTotal);
      if (this.budgetRemainingEl) {
        this.budgetRemainingEl.textContent = `₹${rem.toFixed(2)}`;
        this.budgetRemainingEl.className = rem < 0 ? 'budget-val over' : 'budget-val';
      }

      const percent = Math.min(100, Math.max(0, (cartTotal / budget) * 100));
      if (this.budgetProgressFill) {
        this.budgetProgressFill.style.width = `${percent}%`;
        this.budgetProgressFill.className = percent > 90 ? 'progress-fill warning' : 'progress-fill';
      }
    } else {
      if (this.budgetSection) this.budgetSection.classList.add('hidden');
    }
  }

  /**
   * Renders the pending order confirmation banner if active.
   */
  setPendingOrder(pendingOrder) {
    if (!this.pendingOrderCard || !this.pendingOrderTotal) return;

    if (pendingOrder && pendingOrder.total !== undefined) {
      this.pendingOrderCard.classList.remove('hidden');
      this.pendingOrderTotal.textContent = `₹${Number(pendingOrder.total).toFixed(2)}`;
    } else {
      this.pendingOrderCard.classList.add('hidden');
    }
  }

  /**
   * Renders product cards from a products SSE event.
   */
  renderProductCards(items = [], language = this.currentLanguage, kind = 'search') {
    this._lastProducts = items;
    this._lastProductsKind = kind;
    if (!this.productsSection || !this.productsContainer) return;

    if (!items || items.length === 0 || kind === 'clear') {
      this._lastProducts = [];
      this.productsSection.classList.add('hidden');
      this.productsContainer.innerHTML = '';
      return;
    }

    this.productsSection.classList.remove('hidden');
    this.productsContainer.innerHTML = '';

    const isEn = language === 'en';
    if (this.productsSectionTitle) {
      if (kind === 'complementary') {
        this.productsSectionTitle.textContent = isEn ? 'Suggested Items' : 'తరచుగా కలిపి కొనేవి (Suggestions)';
      } else {
        this.productsSectionTitle.textContent = isEn ? 'Available Options' : 'అందుబాటులో ఉన్న వస్తువులు (Available Options)';
      }
    }

    const categoryIcons = {
      'groceries': '🌾',
      'personal_care': '🧴',
      'household': '🧹',
      'electronics': '🔌',
      'gifts': '🎁'
    };

    for (const item of items) {
      const card = document.createElement('div');
      card.className = `product-card ${item.in_stock ? '' : 'out-of-stock'}`;

      const icon = categoryIcons[item.category] || '📦';

      let titleHtml = '';
      if (isEn) {
        // "en": show the English name only.
        const enName = item.name || item.id || '';
        titleHtml = `<h4 class="product-title" title="${escapeHtml(enName)}">${escapeHtml(enName)}</h4>`;
      } else {
        // "te" or "mixed": show the Telugu name first, with the English name in smaller text.
        const teName = item.name_te;
        const enName = item.name;

        if (teName && enName && teName !== enName) {
          titleHtml = `
            <h4 class="product-title" title="${escapeHtml(enName)}">
              <span class="product-title-primary">${escapeHtml(teName)}</span>
              <small class="product-title-secondary">${escapeHtml(enName)}</small>
            </h4>
          `;
        } else {
          const displayTitle = teName || enName || item.id || '';
          titleHtml = `<h4 class="product-title" title="${escapeHtml(enName || displayTitle)}">${escapeHtml(displayTitle)}</h4>`;
        }
      }

      card.innerHTML = `
        <div class="card-header">
          <span class="card-icon">${icon}</span>
          <span class="stock-badge ${item.in_stock ? 'in-stock' : 'oos'}">
            ${item.in_stock ? 'In Stock' : 'Out of Stock'}
          </span>
        </div>
        <div class="card-body">
          ${titleHtml}
          <div class="product-meta">
            <span class="product-brand">${escapeHtml(item.brand || '')}</span>
            <span class="product-pack">${escapeHtml(item.pack || '')}</span>
          </div>
          <div class="product-pricing">
            <span class="product-price">₹${item.price_inr}</span>
            ${item.rating ? `<span class="product-rating">★ ${item.rating}</span>` : ''}
          </div>
        </div>
      `;

      const cardFooter = document.createElement('div');
      cardFooter.className = 'card-footer';

      const btnAdd = document.createElement('button');
      btnAdd.className = 'btn btn-add-product';
      btnAdd.disabled = !item.in_stock;
      btnAdd.textContent = item.in_stock ? 'Add to Cart' : 'Unavailable';

      btnAdd.addEventListener('click', () => {
        if (typeof this.onAddProduct === 'function') {
          this.onAddProduct(item);
        }
      });

      cardFooter.appendChild(btnAdd);
      card.appendChild(cardFooter);
      this.productsContainer.appendChild(card);
    }
  }
}
