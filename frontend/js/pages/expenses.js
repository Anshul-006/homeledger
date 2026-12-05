/**
 * Purchases, Direct/Recurring Bills, and Member Split Summary page controller.
 */

import { api } from '../api.js';
import { getCurrencySymbol, getCurrentUser, requireAuth } from '../auth.js';
import {
  closeModal,
  escapeHtml,
  formatCurrency,
  formatDate,
  initAppShell,
  loadHeaderNotifications,
  openModal,
  refreshIcons,
  renderEmptyState,
  renderSkeletonCards,
  renderSkeletonTable,
  showToast,
} from '../ui.js';

let categoriesCache = [];
let inventoryCache = [];
let membersCache = [];

const now = new Date();
const viewState = {
  activeTab: 'all', // 'all' | 'bills' | 'split'
  year: String(now.getFullYear()),
  month: String(now.getMonth() + 1),
  category_id: '',
  paid_by_user_id: '',
};

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function readInitialParams() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('category_id')) viewState.category_id = params.get('category_id');
  if (params.get('year')) viewState.year = params.get('year');
  if (params.get('month')) viewState.month = params.get('month');
  return params.get('action');
}

function openPurchaseModal() {
  const cur = getCurrencySymbol();
  const me = getCurrentUser();
  const units = ['pcs', 'kg', 'g', 'L', 'ml'];
  const paymentMethods = ['UPI', 'CARD', 'CASH', 'NET_BANKING', 'OTHER'];

  let lineCounter = 0;

  const buildLineRowHtml = (rowIdx) => `
    <div class="purchase-line-row" data-row-idx="${rowIdx}" style="border:1px solid var(--border-light);border-radius:var(--radius-sm);padding:12px;background:var(--bg-canvas);margin-bottom:10px">
      <div class="form-grid" style="gap:10px">
        <div class="form-group">
          <label class="form-label">Link Existing Inventory Item</label>
          <select class="form-select pl-inv-select">
            <option value="">+ New / Ad-hoc Item</option>
            ${inventoryCache
              .map(
                (i) =>
                  `<option value="${i.id}">${escapeHtml(i.name)} (${escapeHtml(i.room_name || 'General')})</option>`
              )
              .join('')}
          </select>
        </div>

        <div class="form-group">
          <label class="form-label">Item Name *</label>
          <input type="text" class="form-control pl-name" required placeholder="e.g. Amul Taaza Milk" />
        </div>

        <div class="form-group">
          <label class="form-label">Category</label>
          <select class="form-select pl-cat">
            <option value="">General</option>
            ${categoriesCache
              .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
              .join('')}
          </select>
        </div>

        <div style="display:grid;grid-template-columns:1fr 90px 1fr;gap:8px">
          <div class="form-group">
            <label class="form-label">Qty *</label>
            <input type="number" class="form-control tabular-nums pl-qty" step="any" min="0.001" value="1" required />
          </div>
          <div class="form-group">
            <label class="form-label">Unit</label>
            <select class="form-select pl-unit">
              ${units.map((u) => `<option value="${u}">${u}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Unit Price (${escapeHtml(cur)})</label>
            <input type="number" class="form-control tabular-nums pl-price" step="0.01" min="0" value="0" required />
          </div>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;padding-top:8px;border-top:1px dashed var(--border-light)">
        <span style="font-size:12.5px;color:var(--text-secondary)">
          Line Total: <strong class="tabular-nums pl-line-total">${formatCurrency(0, cur)}</strong>
        </span>
        <button type="button" class="btn btn-ghost btn-sm pl-remove-btn" style="color:var(--danger)">
          <i data-lucide="trash-2"></i><span>Remove</span>
        </button>
      </div>
    </div>
  `;

  openModal({
    title: 'Record Purchase Receipt',
    size: 'lg',
    bodyHtml: `
      <form id="purchase-receipt-form" novalidate>
        <div class="form-grid" style="margin-bottom:16px">
          <div class="form-group">
            <label class="form-label" for="pr-store">Store / Merchant *</label>
            <input type="text" id="pr-store" class="form-control" required placeholder="e.g. DMart Ready, Blinkit, BigBasket" />
          </div>
          <div class="form-group">
            <label class="form-label" for="pr-date">Purchase Date *</label>
            <input type="date" id="pr-date" class="form-control" required value="${todayIso()}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="pr-method">Payment Method</label>
            <select id="pr-method" class="form-select">
              ${paymentMethods.map((m) => `<option value="${m}">${m.replace('_', ' ')}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="pr-paid-by">Paid By</label>
            <select id="pr-paid-by" class="form-select">
              ${membersCache
                .map(
                  (m) =>
                    `<option value="${m.user_id}" ${me && Number(m.user_id) === Number(me.id) ? 'selected' : ''}>${escapeHtml(m.full_name)} (${escapeHtml(m.role)})</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="form-group full">
            <label class="form-label" for="pr-notes">Notes (optional)</label>
            <input type="text" id="pr-notes" class="form-control" placeholder="e.g. Weekend grocery restock" />
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
          <h4 style="font-size:14px">Receipt Line Items</h4>
          <button type="button" class="btn btn-soft btn-sm" id="pr-add-line-btn">
            <i data-lucide="plus"></i><span>Add Line Item</span>
          </button>
        </div>

        <div id="pr-lines-container"></div>

        <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;background:var(--primary-soft);border:1px solid var(--primary-border);border-radius:var(--radius-sm);margin-top:8px">
          <span style="font-weight:700;color:var(--primary)">Receipt Grand Total</span>
          <span class="tabular-nums" id="pr-grand-total" style="font-family:var(--font-heading);font-size:20px;font-weight:800;color:var(--primary)">
            ${formatCurrency(0, cur)}
          </span>
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="pr-cancel-btn">Cancel</button>
      <button type="submit" form="purchase-receipt-form" class="btn btn-primary" id="pr-submit-btn">
        Save Purchase &amp; Sync Stock
      </button>
    `,
    onOpen: () => {
      const linesContainer = document.getElementById('pr-lines-container');
      const grandTotalEl = document.getElementById('pr-grand-total');

      const recalculateTotals = () => {
        let grand = 0;
        linesContainer.querySelectorAll('.purchase-line-row').forEach((row) => {
          const qty = Number(row.querySelector('.pl-qty').value || 0);
          const price = Number(row.querySelector('.pl-price').value || 0);
          const lineTotal = Math.max(0, qty * price);
          grand += lineTotal;
          row.querySelector('.pl-line-total').textContent = formatCurrency(lineTotal, cur);
        });
        grandTotalEl.textContent = formatCurrency(grand, cur);
      };

      const addLineRow = () => {
        const idx = ++lineCounter;
        const wrapper = document.createElement('div');
        wrapper.innerHTML = buildLineRowHtml(idx).trim();
        const rowEl = wrapper.firstElementChild;
        linesContainer.appendChild(rowEl);

        const invSelect = rowEl.querySelector('.pl-inv-select');
        const nameInput = rowEl.querySelector('.pl-name');
        const catSelect = rowEl.querySelector('.pl-cat');
        const unitSelect = rowEl.querySelector('.pl-unit');
        const priceInput = rowEl.querySelector('.pl-price');
        const qtyInput = rowEl.querySelector('.pl-qty');

        invSelect.addEventListener('change', () => {
          const inv = inventoryCache.find((i) => String(i.id) === invSelect.value);
          if (inv) {
            nameInput.value = inv.name;
            catSelect.value = inv.category_id ? String(inv.category_id) : '';
            unitSelect.value = inv.unit || 'pcs';
            if (inv.last_purchase_price !== null) {
              priceInput.value = Number(inv.last_purchase_price);
            }
            recalculateTotals();
          }
        });

        qtyInput.addEventListener('input', recalculateTotals);
        priceInput.addEventListener('input', recalculateTotals);

        rowEl.querySelector('.pl-remove-btn').addEventListener('click', () => {
          if (linesContainer.querySelectorAll('.purchase-line-row').length <= 1) {
            showToast('A receipt must contain at least 1 line item.', 'warning');
            return;
          }
          rowEl.remove();
          recalculateTotals();
        });

        refreshIcons();
        recalculateTotals();
      };

      addLineRow();
      document.getElementById('pr-add-line-btn').addEventListener('click', addLineRow);
      document.getElementById('pr-cancel-btn').addEventListener('click', closeModal);

      document.getElementById('purchase-receipt-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const storeName = document.getElementById('pr-store').value.trim();
        if (!storeName) {
          showToast('Store / Merchant name is required.', 'warning');
          return;
        }

        const items = [];
        let invalidRow = false;
        linesContainer.querySelectorAll('.purchase-line-row').forEach((row) => {
          const invIdRaw = row.querySelector('.pl-inv-select').value;
          const catIdRaw = row.querySelector('.pl-cat').value;
          const itemName = row.querySelector('.pl-name').value.trim();
          const qty = Number(row.querySelector('.pl-qty').value || 0);
          const unit = row.querySelector('.pl-unit').value;
          const unitPrice = Number(row.querySelector('.pl-price').value || 0);
          if (!itemName || qty <= 0 || unitPrice < 0) {
            invalidRow = true;
          }
          items.push({
            inventory_item_id: invIdRaw ? Number(invIdRaw) : null,
            category_id: catIdRaw ? Number(catIdRaw) : null,
            item_name: itemName,
            quantity: qty,
            unit,
            unit_price: unitPrice,
          });
        });

        if (invalidRow || !items.length) {
          showToast('Ensure every line item has a valid name, quantity > 0, and non-negative price.', 'warning');
          return;
        }

        const submitBtn = document.getElementById('pr-submit-btn');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Recording...';

        try {
          const purchase = await api.post('/api/v1/purchases', {
            store_name: storeName,
            purchase_date: document.getElementById('pr-date').value || todayIso(),
            payment_method: document.getElementById('pr-method').value,
            paid_by_user_id: Number(document.getElementById('pr-paid-by').value),
            notes: document.getElementById('pr-notes').value.trim() || null,
            items,
          });

          const restockedCount = purchase.items.filter((i) => i.inventory_item_id).length;
          closeModal();
          showToast(
            `Purchase saved (${formatCurrency(purchase.total_amount, cur)} deducted from budget • ${restockedCount} inventory item(s) restocked)`,
            'success',
            4800
          );
          await Promise.all([refreshCatalogCaches(), loadTabContent(), loadHeaderNotifications()]);
        } catch (err) {
          showToast(err.message, 'error');
          submitBtn.disabled = false;
          submitBtn.textContent = 'Save Purchase & Sync Stock';
        }
      });
    },
  });
}

function openBillModal() {
  const cur = getCurrencySymbol();
  const me = getCurrentUser();
  const paymentMethods = ['UPI', 'CARD', 'CASH', 'NET_BANKING', 'OTHER'];

  openModal({
    title: 'Log Direct / Recurring Bill',
    bodyHtml: `
      <form id="bill-form" novalidate>
        <div class="form-grid">
          <div class="form-group full">
            <label class="form-label" for="bf-title">Bill / Expense Title *</label>
            <input type="text" id="bf-title" class="form-control" required placeholder="e.g. BESCOM Electricity or Airtel Fiber" />
          </div>
          <div class="form-group">
            <label class="form-label" for="bf-amount">Amount (${escapeHtml(cur)}) *</label>
            <input type="number" id="bf-amount" class="form-control tabular-nums" step="0.01" min="0.01" required placeholder="0.00" />
          </div>
          <div class="form-group">
            <label class="form-label" for="bf-category">Category</label>
            <select id="bf-category" class="form-select">
              <option value="">General</option>
              ${categoriesCache
                .map(
                  (c) =>
                    `<option value="${c.id}" ${/utilit/i.test(c.name) ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="bf-date">Expense Date *</label>
            <input type="date" id="bf-date" class="form-control" required value="${todayIso()}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="bf-method">Payment Method</label>
            <select id="bf-method" class="form-select">
              ${paymentMethods.map((m) => `<option value="${m}">${m.replace('_', ' ')}</option>`).join('')}
            </select>
          </div>
          <div class="form-group full">
            <label class="form-label" for="bf-paid-by">Paid By</label>
            <select id="bf-paid-by" class="form-select">
              ${membersCache
                .map(
                  (m) =>
                    `<option value="${m.user_id}" ${me && Number(m.user_id) === Number(me.id) ? 'selected' : ''}>${escapeHtml(m.full_name)}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="form-group full">
            <label style="display:inline-flex;align-items:center;gap:8px;font-size:13.5px;font-weight:600;cursor:pointer">
              <input type="checkbox" id="bf-recurring" checked />
              <span>Mark as recurring monthly bill</span>
            </label>
          </div>
          <div class="form-group full">
            <label class="form-label" for="bf-notes">Notes</label>
            <input type="text" id="bf-notes" class="form-control" placeholder="Optional reference or invoice number" />
          </div>
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="bf-cancel-btn">Cancel</button>
      <button type="submit" form="bill-form" class="btn btn-primary" id="bf-submit-btn">Save Expense</button>
    `,
    onOpen: () => {
      document.getElementById('bf-cancel-btn').addEventListener('click', closeModal);
      document.getElementById('bill-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = document.getElementById('bf-title').value.trim();
        const amount = Number(document.getElementById('bf-amount').value || 0);
        if (!title || amount <= 0) {
          showToast('Please enter a bill title and amount greater than 0.', 'warning');
          return;
        }
        const btn = document.getElementById('bf-submit-btn');
        btn.disabled = true;
        btn.textContent = 'Saving...';

        try {
          await api.post('/api/v1/expenses', {
            title,
            amount,
            category_id: document.getElementById('bf-category').value
              ? Number(document.getElementById('bf-category').value)
              : null,
            expense_date: document.getElementById('bf-date').value || todayIso(),
            payment_method: document.getElementById('bf-method').value,
            paid_by_user_id: Number(document.getElementById('bf-paid-by').value),
            is_recurring: document.getElementById('bf-recurring').checked,
            notes: document.getElementById('bf-notes').value.trim() || null,
          });
          closeModal();
          showToast(`Logged expense "${title}" (${formatCurrency(amount, cur)})`, 'success');
          await Promise.all([loadTabContent(), loadHeaderNotifications()]);
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
          btn.textContent = 'Save Expense';
        }
      });
    },
  });
}

function renderExpensesShell() {
  const container = document.getElementById('page-content');
  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Purchases &amp; Expense Splits</h1>
        <p class="page-subtitle">Closed-loop store receipts, recurring bills, and shared household settlements.</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-secondary" id="exp-log-bill-btn">
          <i data-lucide="file-text"></i>
          <span>Log Bill</span>
        </button>
        <button type="button" class="btn btn-primary" id="exp-record-purchase-btn">
          <i data-lucide="plus"></i>
          <span>Record Purchase</span>
        </button>
      </div>
    </div>

    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px">
      <div class="segmented-control" role="tablist">
        <button type="button" class="segmented-btn ${viewState.activeTab === 'all' ? 'active' : ''}" data-exp-tab="all">
          All Transactions
        </button>
        <button type="button" class="segmented-btn ${viewState.activeTab === 'bills' ? 'active' : ''}" data-exp-tab="bills">
          Direct / Recurring Bills
        </button>
        <button type="button" class="segmented-btn ${viewState.activeTab === 'split' ? 'active' : ''}" data-exp-tab="split">
          Member Expense Split
        </button>
      </div>
    </div>

    <section class="filter-bar" aria-label="Transaction filters">
      <select id="exp-month-filter" class="form-select" style="width:auto;min-width:140px">
        <option value="">All Months</option>
        ${monthNames
          .map(
            (name, idx) =>
              `<option value="${idx + 1}" ${String(viewState.month) === String(idx + 1) ? 'selected' : ''}>${name}</option>`
          )
          .join('')}
      </select>

      <select id="exp-year-filter" class="form-select" style="width:auto;min-width:110px">
        <option value="">All Years</option>
        ${[now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1]
          .map(
            (y) =>
              `<option value="${y}" ${String(viewState.year) === String(y) ? 'selected' : ''}>${y}</option>`
          )
          .join('')}
      </select>

      <select id="exp-cat-filter" class="form-select" style="width:auto;min-width:160px">
        <option value="">All Categories</option>
        ${categoriesCache
          .map(
            (c) =>
              `<option value="${c.id}" ${String(viewState.category_id) === String(c.id) ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
          )
          .join('')}
      </select>

      <select id="exp-payer-filter" class="form-select" style="width:auto;min-width:155px">
        <option value="">All Members</option>
        ${membersCache
          .map(
            (m) =>
              `<option value="${m.user_id}" ${String(viewState.paid_by_user_id) === String(m.user_id) ? 'selected' : ''}>${escapeHtml(m.full_name)}</option>`
          )
          .join('')}
      </select>
    </section>

    <div id="expenses-tab-body">${renderSkeletonTable(5)}</div>
  `;

  document.getElementById('exp-record-purchase-btn').addEventListener('click', openPurchaseModal);
  document.getElementById('exp-log-bill-btn').addEventListener('click', openBillModal);

  document.querySelectorAll('[data-exp-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      viewState.activeTab = btn.getAttribute('data-exp-tab');
      document.querySelectorAll('[data-exp-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      loadTabContent();
    });
  });

  const bindFilter = (id, key) => {
    document.getElementById(id).addEventListener('change', (e) => {
      viewState[key] = e.target.value;
      loadTabContent();
    });
  };
  bindFilter('exp-month-filter', 'month');
  bindFilter('exp-year-filter', 'year');
  bindFilter('exp-cat-filter', 'category_id');
  bindFilter('exp-payer-filter', 'paid_by_user_id');

  refreshIcons();
}

async function loadTabContent() {
  const body = document.getElementById('expenses-tab-body');
  if (!body) return;
  const cur = getCurrencySymbol();

  if (viewState.activeTab === 'split') {
    body.innerHTML = `<div class="kpi-grid">${renderSkeletonCards(3)}</div>`;
    const params = new URLSearchParams();
    if (viewState.year) params.set('year', viewState.year);
    if (viewState.month) params.set('month', viewState.month);

    try {
      const split = await api.get(`/api/v1/expenses/split-summary?${params.toString()}`);
      body.innerHTML = `
        <div class="kpi-grid" style="grid-template-columns:repeat(3,minmax(0,1fr))">
          <div class="kpi-card">
            <span class="kpi-label">Shared Household Spend</span>
            <div class="kpi-value">${formatCurrency(split.total_spend, cur)}</div>
            <span style="font-size:12.5px;color:var(--text-secondary)">Across ${split.member_count} member(s)</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">Equal Share Per Member</span>
            <div class="kpi-value">${formatCurrency(split.per_person_share, cur)}</div>
            <span style="font-size:12.5px;color:var(--text-secondary)">Fair 50/50 split baseline</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">Pending Transfers</span>
            <div class="kpi-value">${split.settlements.length}</div>
            <span style="font-size:12.5px;color:var(--text-secondary)">Minimal settlement actions</span>
          </div>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Member Contributions</h3>
            </div>
            <div>
              ${split.members
                .map((m) => {
                  const net = Number(m.net_balance);
                  const badgeCls =
                    net > 0.01 ? 'badge-success' : net < -0.01 ? 'badge-warning' : 'badge-neutral';
                  const netLabel =
                    net > 0.01
                      ? `+${formatCurrency(net, cur)} owed to you`
                      : net < -0.01
                        ? `Owes ${formatCurrency(Math.abs(net), cur)}`
                        : 'Settled';
                  return `
                  <div class="alert-list-row">
                    <div>
                      <div style="font-weight:700;font-size:14px">${escapeHtml(m.full_name)}</div>
                      <div style="font-size:12.5px;color:var(--text-secondary)" class="tabular-nums">
                        Paid ${formatCurrency(m.total_paid, cur)} • Share ${formatCurrency(m.equal_share, cur)}
                      </div>
                    </div>
                    <span class="badge ${badgeCls} tabular-nums">${escapeHtml(netLabel)}</span>
                  </div>`;
                })
                .join('')}
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Suggested Settlements</h3>
            </div>
            <div class="card-body">
              ${
                split.settlements.length === 0
                  ? renderEmptyState({
                      icon: 'check-circle-2',
                      title: 'All settled up!',
                      description: 'No pending balances between household members for this period.',
                    })
                  : split.settlements
                      .map(
                        (s) => `
                        <div class="alert-list-row" style="border:1px solid var(--border-light);border-radius:var(--radius-sm);margin-bottom:8px">
                          <div style="font-size:13.5px">
                            <strong>${escapeHtml(s.from_user_name)}</strong>
                            <span style="color:var(--text-muted)"> → pays → </span>
                            <strong>${escapeHtml(s.to_user_name)}</strong>
                          </div>
                          <span class="badge badge-primary tabular-nums" style="font-size:13px">${formatCurrency(s.amount, cur)}</span>
                        </div>`
                      )
                      .join('')
              }
            </div>
          </div>
        </div>
      `;
      refreshIcons();
    } catch (err) {
      showToast(err.message, 'error');
    }
    return;
  }

  // All Transactions or Direct/Recurring Bills
  body.innerHTML = renderSkeletonTable(5);
  const params = new URLSearchParams();
  if (viewState.year) params.set('year', viewState.year);
  if (viewState.month) params.set('month', viewState.month);
  if (viewState.category_id) params.set('category_id', viewState.category_id);
  if (viewState.paid_by_user_id) params.set('paid_by_user_id', viewState.paid_by_user_id);
  if (viewState.activeTab === 'bills') params.set('is_recurring', 'true');

  try {
    const expenses = await api.get(`/api/v1/expenses?${params.toString()}`);
    if (!expenses.length) {
      body.innerHTML = renderEmptyState({
        icon: 'receipt',
        title: viewState.activeTab === 'bills' ? 'No recurring bills found' : 'No expenses match your filters',
        description:
          viewState.activeTab === 'bills'
            ? 'Log electricity, rent, internet, or subscription bills to track fixed monthly commitments.'
            : 'Record a store purchase receipt or adjust your month/category filters.',
        ctaLabel: viewState.activeTab === 'bills' ? 'Log Recurring Bill' : 'Record Purchase',
        ctaId: 'exp-empty-cta',
      });
      document.getElementById('exp-empty-cta')?.addEventListener('click', () => {
        if (viewState.activeTab === 'bills') openBillModal();
        else openPurchaseModal();
      });
      refreshIcons();
      return;
    }

    const totalSum = expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);

    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <span style="font-size:13.5px;color:var(--text-secondary)">
            Showing <strong>${expenses.length}</strong> entry(s)
          </span>
          <span class="tabular-nums" style="font-weight:700;font-size:15px">
            Total: ${formatCurrency(totalSum, cur)}
          </span>
        </div>
        <div class="table-wrap">
          <table class="data-table mobile-stack-table">
            <thead>
              <tr>
                <th>Title / Store</th>
                <th>Category</th>
                <th>Paid By</th>
                <th>Method</th>
                <th>Date</th>
                <th class="text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              ${expenses
                .map(
                  (e) => `
                <tr>
                  <td data-label="Title">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                      <span style="font-weight:600">${escapeHtml(e.title)}</span>
                      ${e.is_recurring ? '<span class="badge badge-accent">Recurring</span>' : ''}
                      ${e.purchase_id ? '<span class="badge badge-primary">Receipt Sync</span>' : ''}
                    </div>
                    ${e.notes ? `<div style="font-size:12px;color:var(--text-muted)">${escapeHtml(e.notes)}</div>` : ''}
                  </td>
                  <td data-label="Category">
                    ${
                      e.category_name
                        ? `<span class="badge badge-neutral">
                             <span class="badge-dot" style="color:${escapeHtml(e.category_color || '#0F766E')}"></span>
                             ${escapeHtml(e.category_name)}
                           </span>`
                        : '<span class="badge badge-neutral">General</span>'
                    }
                  </td>
                  <td data-label="Paid By">
                    <span class="badge badge-primary">${escapeHtml(e.paid_by_name || 'Member')}</span>
                  </td>
                  <td data-label="Method" style="color:var(--text-secondary);font-size:12.5px">
                    ${escapeHtml((e.payment_method || '').replace('_', ' '))}
                  </td>
                  <td data-label="Date" style="color:var(--text-secondary)">${formatDate(e.expense_date)}</td>
                  <td data-label="Amount" class="text-right tabular-nums" style="font-weight:700">
                    ${formatCurrency(e.amount, cur)}
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
    refreshIcons();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function refreshCatalogCaches() {
  const [cats, inv, members] = await Promise.all([
    api.get('/api/v1/categories'),
    api.get('/api/v1/inventory'),
    api.get('/api/v1/households/members'),
  ]);
  categoriesCache = cats;
  inventoryCache = inv;
  membersCache = members;
}

async function initExpensesPage() {
  const initialAction = readInitialParams();
  try {
    await refreshCatalogCaches();
    renderExpensesShell();
    await loadTabContent();
    if (initialAction === 'new-purchase') {
      openPurchaseModal();
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

if (requireAuth()) {
  initAppShell({
    activeNav: 'expenses',
    onQuickAddPurchase: openPurchaseModal,
    onHouseholdChange: initExpensesPage,
    onDemoSeeded: initExpensesPage,
  });
  initExpensesPage();
}
