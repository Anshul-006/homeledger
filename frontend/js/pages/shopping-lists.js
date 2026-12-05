/**
 * Smart Shopping Lists page controller: Low-Stock Auto-Import, Live Budget Meter & 1-Click Checkout.
 */

import { api } from '../api.js';
import { getCurrencySymbol, getCurrentUser, requireAuth } from '../auth.js';
import {
  closeModal,
  escapeHtml,
  formatCurrency,
  initAppShell,
  loadHeaderNotifications,
  openModal,
  refreshIcons,
  renderEmptyState,
  renderSkeletonCards,
  renderSkeletonTable,
  showToast,
} from '../ui.js';

let listsCache = [];
let activeListId = null;
let inventoryCache = [];
let categoriesCache = [];
let membersCache = [];

function getActiveList() {
  if (!listsCache.length) return null;
  return listsCache.find((l) => Number(l.id) === Number(activeListId)) || listsCache[0];
}

function renderLoading() {
  const container = document.getElementById('page-content');
  if (!container) return;
  container.innerHTML = `
    <div class="kpi-grid">${renderSkeletonCards(3)}</div>
    ${renderSkeletonTable(5)}
  `;
}

function openNewListModal() {
  openModal({
    title: 'Create Shopping List',
    size: 'sm',
    bodyHtml: `
      <form id="new-list-form" novalidate>
        <div class="form-group">
          <label class="form-label" for="nl-name">List Name *</label>
          <input type="text" id="nl-name" class="form-control" required placeholder="e.g. Weekend Grocery Run" />
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="nl-cancel-btn">Cancel</button>
      <button type="submit" form="new-list-form" class="btn btn-primary" id="nl-submit-btn">Create List</button>
    `,
    onOpen: () => {
      document.getElementById('nl-cancel-btn').addEventListener('click', closeModal);
      document.getElementById('new-list-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('nl-name').value.trim();
        if (!name) {
          showToast('List name is required.', 'warning');
          return;
        }
        const btn = document.getElementById('nl-submit-btn');
        btn.disabled = true;
        try {
          const created = await api.post('/api/v1/shopping-lists', { name });
          activeListId = created.id;
          closeModal();
          showToast(`Created "${created.name}"`, 'success');
          await loadShoppingPage();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    },
  });
}

function openAddItemModal(list) {
  const cur = getCurrencySymbol();
  const units = ['pcs', 'kg', 'g', 'L', 'ml'];

  openModal({
    title: `Add Item to ${list.name}`,
    bodyHtml: `
      <form id="sl-add-item-form" novalidate>
        <div class="form-grid">
          <div class="form-group full">
            <label class="form-label" for="sli-inv">Link Inventory Item (optional)</label>
            <select id="sli-inv" class="form-select">
              <option value="">+ Custom / Ad-hoc Item</option>
              ${inventoryCache
                .map(
                  (i) =>
                    `<option value="${i.id}">${escapeHtml(i.name)} (${escapeHtml(i.room_name || 'General')})</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="form-group full">
            <label class="form-label" for="sli-name">Item Name *</label>
            <input type="text" id="sli-name" class="form-control" required placeholder="e.g. Basmati Rice" />
          </div>
          <div class="form-group">
            <label class="form-label" for="sli-cat">Category</label>
            <select id="sli-cat" class="form-select">
              <option value="">General</option>
              ${categoriesCache
                .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="sli-unit">Unit</label>
            <select id="sli-unit" class="form-select">
              ${units.map((u) => `<option value="${u}">${u}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="sli-qty">Quantity *</label>
            <input type="number" id="sli-qty" class="form-control tabular-nums" step="any" min="0.001" value="1" required />
          </div>
          <div class="form-group">
            <label class="form-label" for="sli-price">Est. Unit Price (${escapeHtml(cur)})</label>
            <input type="number" id="sli-price" class="form-control tabular-nums" step="0.01" min="0" value="0" required />
          </div>
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="sli-cancel-btn">Cancel</button>
      <button type="submit" form="sl-add-item-form" class="btn btn-primary" id="sli-submit-btn">Add to List</button>
    `,
    onOpen: () => {
      const invSel = document.getElementById('sli-inv');
      const nameInp = document.getElementById('sli-name');
      const catSel = document.getElementById('sli-cat');
      const unitSel = document.getElementById('sli-unit');
      const priceInp = document.getElementById('sli-price');

      invSel.addEventListener('change', () => {
        const inv = inventoryCache.find((i) => String(i.id) === invSel.value);
        if (inv) {
          nameInp.value = inv.name;
          catSel.value = inv.category_id ? String(inv.category_id) : '';
          unitSel.value = inv.unit || 'pcs';
          if (inv.last_purchase_price !== null) {
            priceInp.value = Number(inv.last_purchase_price);
          }
        }
      });

      document.getElementById('sli-cancel-btn').addEventListener('click', closeModal);
      document.getElementById('sl-add-item-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = nameInp.value.trim();
        const qty = Number(document.getElementById('sli-qty').value || 0);
        const price = Number(priceInp.value || 0);
        if (!name || qty <= 0 || price < 0) {
          showToast('Enter a valid item name, quantity > 0, and non-negative price.', 'warning');
          return;
        }
        const btn = document.getElementById('sli-submit-btn');
        btn.disabled = true;
        try {
          await api.post(`/api/v1/shopping-lists/${list.id}/items`, {
            inventory_item_id: invSel.value ? Number(invSel.value) : null,
            category_id: catSel.value ? Number(catSel.value) : null,
            name,
            quantity: qty,
            unit: unitSel.value,
            estimated_unit_price: price,
          });
          closeModal();
          showToast(`Added "${name}" to ${list.name}`, 'success');
          await loadShoppingPage();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    },
  });
}

function openCheckoutModal(list) {
  const cur = getCurrencySymbol();
  const me = getCurrentUser();
  const paymentMethods = ['UPI', 'CARD', 'CASH', 'NET_BANKING', 'OTHER'];

  openModal({
    title: 'Checkout & Restock Checked Items',
    bodyHtml: `
      <div style="padding:12px 14px;border-radius:var(--radius-sm);background:var(--primary-soft);border:1px solid var(--primary-border);margin-bottom:16px">
        <div style="font-size:13px;color:var(--primary);font-weight:600">
          Converting <strong>${list.checked_count}</strong> checked item(s) into a formal Purchase
        </div>
        <div class="tabular-nums" style="font-family:var(--font-heading);font-size:22px;font-weight:800;color:var(--primary);margin-top:4px">
          ${formatCurrency(list.checked_estimated_total, cur)}
        </div>
        <div style="font-size:12px;color:var(--text-secondary);margin-top:2px">
          Linked inventory items will automatically increment stock and deduct from this month's budget.
        </div>
      </div>

      <form id="sl-checkout-form" novalidate>
        <div class="form-grid">
          <div class="form-group full">
            <label class="form-label" for="sc-store">Store / Merchant *</label>
            <input type="text" id="sc-store" class="form-control" required value="Grocery & Essentials Run" />
          </div>
          <div class="form-group">
            <label class="form-label" for="sc-method">Payment Method</label>
            <select id="sc-method" class="form-select">
              ${paymentMethods.map((m) => `<option value="${m}">${m.replace('_', ' ')}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="sc-paid-by">Paid By</label>
            <select id="sc-paid-by" class="form-select">
              ${membersCache
                .map(
                  (m) =>
                    `<option value="${m.user_id}" ${me && Number(m.user_id) === Number(me.id) ? 'selected' : ''}>${escapeHtml(m.full_name)}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="sc-cancel-btn">Cancel</button>
      <button type="submit" form="sl-checkout-form" class="btn btn-primary" id="sc-confirm-btn">
        Confirm Checkout &amp; Restock
      </button>
    `,
    onOpen: () => {
      document.getElementById('sc-cancel-btn').addEventListener('click', closeModal);
      document.getElementById('sl-checkout-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const storeName = document.getElementById('sc-store').value.trim();
        if (!storeName) {
          showToast('Store name is required.', 'warning');
          return;
        }
        const btn = document.getElementById('sc-confirm-btn');
        btn.disabled = true;
        btn.textContent = 'Processing Checkout...';

        try {
          const res = await api.post(`/api/v1/shopping-lists/${list.id}/checkout`, {
            store_name: storeName,
            payment_method: document.getElementById('sc-method').value,
            paid_by_user_id: Number(document.getElementById('sc-paid-by').value),
          });
          closeModal();
          showToast(
            `Checked out ${formatCurrency(res.purchase.total_amount, cur)} — inventory restocked & budget updated!`,
            'success',
            4500
          );
          await Promise.all([loadShoppingPage(), loadHeaderNotifications()]);
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
          btn.textContent = 'Confirm Checkout & Restock';
        }
      });
    },
  });
}

function renderShoppingView() {
  const container = document.getElementById('page-content');
  const cur = getCurrencySymbol();
  const activeList = getActiveList();

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Smart Shopping Lists</h1>
        <p class="page-subtitle">Import low-stock items, preview cart impact on remaining budget, and checkout in 1 click.</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-secondary" id="sl-new-list-btn">
          <i data-lucide="folder-plus"></i>
          <span>New List</span>
        </button>
        ${
          activeList
            ? `<button type="button" class="btn btn-soft" id="sl-import-low-btn">
                 <i data-lucide="sparkles"></i>
                 <span>Auto-Import Low-Stock Items</span>
               </button>
               <button type="button" class="btn btn-primary" id="sl-add-item-btn">
                 <i data-lucide="plus"></i>
                 <span>Add Item</span>
               </button>`
            : ''
        }
      </div>
    </div>

    ${
      !activeList
        ? renderEmptyState({
            icon: 'shopping-cart',
            title: 'No shopping lists yet',
            description: 'Create your first shopping list and auto-import low-stock items from your inventory.',
            ctaLabel: 'Create First Shopping List',
            ctaId: 'sl-empty-new-btn',
          })
        : `
          <!-- List Selector Tabs -->
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:18px">
            ${listsCache
              .map(
                (l) => `
                <button
                  type="button"
                  class="btn ${Number(l.id) === Number(activeList.id) ? 'btn-primary' : 'btn-secondary'} btn-sm sl-tab-btn"
                  data-list-id="${l.id}"
                >
                  <span>${escapeHtml(l.name)}</span>
                  <span class="badge ${Number(l.id) === Number(activeList.id) ? 'badge-primary' : 'badge-neutral'} tabular-nums" style="margin-left:2px">
                    ${l.item_count}
                  </span>
                </button>`
              )
              .join('')}
          </div>

          <!-- Live Sticky Cart vs. Remaining Budget Meter -->
          <section
            class="card"
            style="position:sticky;top:76px;z-index:20;margin-bottom:20px;border-color:${activeList.within_budget ? 'var(--primary-border)' : 'var(--danger)'}"
            aria-label="Live Cart vs Remaining Budget Meter"
          >
            <div class="card-body" style="padding:16px 20px">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:12px">
                <div style="display:flex;gap:24px;flex-wrap:wrap">
                  <div>
                    <div style="font-size:11.5px;font-weight:600;color:var(--text-secondary);text-transform:uppercase">Estimated List Total</div>
                    <div class="tabular-nums" style="font-family:var(--font-heading);font-size:20px;font-weight:800">
                      ${formatCurrency(activeList.estimated_total, cur)}
                    </div>
                  </div>
                  <div>
                    <div style="font-size:11.5px;font-weight:600;color:var(--text-secondary);text-transform:uppercase">Checked Cart (${activeList.checked_count})</div>
                    <div class="tabular-nums" style="font-family:var(--font-heading);font-size:20px;font-weight:800;color:var(--primary)">
                      ${formatCurrency(activeList.checked_estimated_total, cur)}
                    </div>
                  </div>
                  <div>
                    <div style="font-size:11.5px;font-weight:600;color:var(--text-secondary);text-transform:uppercase">Remaining Monthly Budget</div>
                    <div class="tabular-nums" style="font-family:var(--font-heading);font-size:20px;font-weight:800">
                      ${activeList.has_budget ? formatCurrency(activeList.remaining_budget, cur) : 'No Budget Set'}
                    </div>
                  </div>
                </div>

                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
                  ${
                    activeList.has_budget
                      ? activeList.within_budget
                        ? `<span class="badge badge-success tabular-nums">Fits Budget (${formatCurrency(activeList.budget_delta, cur)} buffer)</span>`
                        : `<span class="badge badge-danger tabular-nums">Over Budget by ${formatCurrency(Math.abs(Number(activeList.budget_delta)), cur)}</span>`
                      : ''
                  }
                  <button
                    type="button"
                    class="btn btn-primary"
                    id="sl-checkout-btn"
                    ${activeList.checked_count === 0 ? 'disabled' : ''}
                  >
                    <i data-lucide="check-check"></i>
                    <span>Checkout &amp; Restock Checked (${activeList.checked_count})</span>
                  </button>
                </div>
              </div>

              ${
                activeList.has_budget && Number(activeList.remaining_budget) > 0
                  ? (() => {
                      const pct = Math.min(
                        100,
                        Math.round(
                          (Number(activeList.estimated_total) / Number(activeList.remaining_budget)) * 100
                        )
                      );
                      const cls =
                        !activeList.within_budget ? 'danger' : pct >= 80 ? 'warning' : 'success';
                      return `
                        <div class="progress-track">
                          <div class="progress-fill ${cls}" style="width:${pct}%"></div>
                        </div>`;
                    })()
                  : ''
              }
            </div>
          </section>

          <!-- Shopping List Items -->
          <section class="card">
            ${
              activeList.items.length === 0
                ? `<div class="card-body">
                     ${renderEmptyState({
                       icon: 'list-checks',
                       title: 'This list is empty',
                       description: 'Use "Auto-Import Low-Stock Items" to pull items running low in your pantry or add items manually.',
                       ctaLabel: 'Auto-Import Low-Stock Items',
                       ctaId: 'sl-empty-import-btn',
                     })}
                   </div>`
                : `<div class="table-wrap">
                     <table class="data-table mobile-stack-table">
                       <thead>
                         <tr>
                           <th style="width:44px">Buy</th>
                           <th>Item</th>
                           <th style="width:130px">Quantity</th>
                           <th style="width:140px">Est. Unit Price (${escapeHtml(cur)})</th>
                           <th class="text-right">Est. Line Total</th>
                           <th class="text-right" style="width:70px">Remove</th>
                         </tr>
                       </thead>
                       <tbody>
                         ${activeList.items
                           .map(
                             (item) => `
                           <tr style="${item.is_purchased ? 'background-color:var(--primary-soft);' : ''}">
                             <td data-label="Purchased">
                               <input
                                 type="checkbox"
                                 class="sl-check-toggle"
                                 data-item-id="${item.id}"
                                 ${item.is_purchased ? 'checked' : ''}
                                 style="width:18px;height:18px;accent-color:var(--primary);cursor:pointer"
                               />
                             </td>
                             <td data-label="Item">
                               <div style="font-weight:600;${item.is_purchased ? 'text-decoration:line-through;color:var(--text-secondary)' : ''}">
                                 ${escapeHtml(item.name)}
                               </div>
                               <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:3px">
                                 ${item.category_name ? `<span class="badge badge-neutral">${escapeHtml(item.category_name)}</span>` : ''}
                                 ${item.inventory_item_id ? `<span class="badge badge-primary">Auto-Restock Linked</span>` : ''}
                               </div>
                             </td>
                             <td data-label="Quantity">
                               <div style="display:flex;align-items:center;gap:6px">
                                 <input
                                   type="number"
                                   class="form-control tabular-nums sl-qty-input"
                                   data-item-id="${item.id}"
                                   step="any"
                                   min="0.001"
                                   value="${Number(item.quantity)}"
                                   style="height:34px;width:82px"
                                 />
                                 <span style="font-size:12.5px;color:var(--text-secondary)">${escapeHtml(item.unit)}</span>
                               </div>
                             </td>
                             <td data-label="Est. Price">
                               <input
                                 type="number"
                                 class="form-control tabular-nums sl-price-input"
                                 data-item-id="${item.id}"
                                 step="0.01"
                                 min="0"
                                 value="${Number(item.estimated_unit_price)}"
                                 style="height:34px;width:110px"
                               />
                             </td>
                             <td data-label="Line Total" class="text-right tabular-nums" style="font-weight:700">
                               ${formatCurrency(item.estimated_line_total, cur)}
                             </td>
                             <td data-label="Remove" class="text-right">
                               <button type="button" class="btn btn-ghost btn-icon sl-del-item" data-item-id="${item.id}" style="color:var(--danger)" aria-label="Remove item">
                                 <i data-lucide="trash-2"></i>
                               </button>
                             </td>
                           </tr>`
                           )
                           .join('')}
                       </tbody>
                     </table>
                   </div>`
            }
          </section>
        `
    }
  `;

  document.getElementById('sl-new-list-btn').addEventListener('click', openNewListModal);
  document.getElementById('sl-empty-new-btn')?.addEventListener('click', openNewListModal);

  if (activeList) {
    document.querySelectorAll('.sl-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeListId = Number(btn.getAttribute('data-list-id'));
        renderShoppingView();
      });
    });

    const runImportLowStock = async (btn) => {
      if (btn) btn.disabled = true;
      try {
        const res = await api.post(`/api/v1/shopping-lists/${activeList.id}/import-low-stock`);
        showToast(
          res.added_count > 0
            ? `Imported ${res.added_count} low-stock item(s) (${res.skipped_count} already listed)`
            : 'All low-stock items are already on this list!',
          res.added_count > 0 ? 'success' : 'info'
        );
        await loadShoppingPage();
      } catch (err) {
        showToast(err.message, 'error');
        if (btn) btn.disabled = false;
      }
    };

    const impBtn = document.getElementById('sl-import-low-btn');
    impBtn?.addEventListener('click', () => runImportLowStock(impBtn));
    const emptyImpBtn = document.getElementById('sl-empty-import-btn');
    emptyImpBtn?.addEventListener('click', () => runImportLowStock(emptyImpBtn));

    document.getElementById('sl-add-item-btn')?.addEventListener('click', () => openAddItemModal(activeList));
    document.getElementById('sl-checkout-btn')?.addEventListener('click', () => openCheckoutModal(activeList));

    // Toggle purchased checkbox
    document.querySelectorAll('.sl-check-toggle').forEach((chk) => {
      chk.addEventListener('change', async () => {
        const itemId = Number(chk.getAttribute('data-item-id'));
        try {
          await api.patch(`/api/v1/shopping-lists/${activeList.id}/items/${itemId}`, {
            is_purchased: chk.checked,
          });
          await loadShoppingPage();
        } catch (err) {
          showToast(err.message, 'error');
          chk.checked = !chk.checked;
        }
      });
    });

    // Inline quantity edit
    document.querySelectorAll('.sl-qty-input').forEach((inp) => {
      inp.addEventListener('change', async () => {
        const itemId = Number(inp.getAttribute('data-item-id'));
        const qty = Number(inp.value || 0);
        if (qty <= 0) {
          showToast('Quantity must be greater than 0.', 'warning');
          await loadShoppingPage();
          return;
        }
        try {
          await api.patch(`/api/v1/shopping-lists/${activeList.id}/items/${itemId}`, {
            quantity: qty,
          });
          await loadShoppingPage();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    // Inline estimated price edit
    document.querySelectorAll('.sl-price-input').forEach((inp) => {
      inp.addEventListener('change', async () => {
        const itemId = Number(inp.getAttribute('data-item-id'));
        const price = Number(inp.value || 0);
        if (price < 0) {
          showToast('Price cannot be negative.', 'warning');
          await loadShoppingPage();
          return;
        }
        try {
          await api.patch(`/api/v1/shopping-lists/${activeList.id}/items/${itemId}`, {
            estimated_unit_price: price,
          });
          await loadShoppingPage();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    // Delete item
    document.querySelectorAll('.sl-del-item').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const itemId = Number(btn.getAttribute('data-item-id'));
        try {
          await api.delete(`/api/v1/shopping-lists/${activeList.id}/items/${itemId}`);
          showToast('Item removed from list', 'info', 2000);
          await loadShoppingPage();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  refreshIcons();
}

async function loadShoppingPage() {
  if (!listsCache.length) {
    renderLoading();
  }
  try {
    const [lists, inv, cats, members] = await Promise.all([
      api.get('/api/v1/shopping-lists'),
      api.get('/api/v1/inventory'),
      api.get('/api/v1/categories'),
      api.get('/api/v1/households/members'),
    ]);
    listsCache = lists;
    inventoryCache = inv;
    categoriesCache = cats;
    membersCache = members;
    if (!activeListId && lists.length) {
      activeListId = (lists.find((l) => l.is_active) || lists[0]).id;
    }
    renderShoppingView();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

if (requireAuth()) {
  initAppShell({
    activeNav: 'shopping',
    onHouseholdChange: () => {
      activeListId = null;
      listsCache = [];
      loadShoppingPage();
    },
    onDemoSeeded: () => {
      activeListId = null;
      listsCache = [];
      loadShoppingPage();
    },
  });
  loadShoppingPage();
}
