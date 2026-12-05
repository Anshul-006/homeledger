/**
 * Inventory Vault page controller: Filters, Steppers, Dynamic Add/Edit Modal, Image Upload & History Modal.
 */

import { api, resolveAssetUrl } from '../api.js';
import { getCurrencySymbol, requireAuth } from '../auth.js';
import {
  closeModal,
  escapeHtml,
  formatCurrency,
  formatDate,
  formatNumber,
  formatRelativeDays,
  initAppShell,
  loadHeaderNotifications,
  openModal,
  refreshIcons,
  renderEmptyState,
  renderSkeletonTable,
  showToast,
} from '../ui.js';

let roomsCache = [];
let categoriesCache = [];
let itemsCache = [];
let searchDebounceTimer = null;

const filterState = {
  search: '',
  room_id: '',
  category_id: '',
  stock_status: '',
  expiry_status: '',
  sort: 'name:asc',
};

function readInitialQueryFilters() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('search')) filterState.search = params.get('search');
  if (params.get('room_id')) filterState.room_id = params.get('room_id');
  if (params.get('category_id')) filterState.category_id = params.get('category_id');
  if (params.get('stock_status')) filterState.stock_status = params.get('stock_status');
  if (params.get('expiry_status')) filterState.expiry_status = params.get('expiry_status');
}

function stockBadgeHtml(item) {
  if (item.stock_status === 'out_of_stock') {
    return `<span class="badge badge-danger"><span class="badge-dot"></span>Out of Stock</span>`;
  }
  if (item.stock_status === 'low_stock') {
    return `<span class="badge badge-warning"><span class="badge-dot"></span>Low Stock</span>`;
  }
  return `<span class="badge badge-success"><span class="badge-dot"></span>In Stock</span>`;
}

function lifecycleBadgeHtml(item) {
  const badges = [];
  if (item.expiry_status === 'expired') {
    badges.push(`<span class="badge badge-danger">Expired ${escapeHtml(formatRelativeDays(item.days_until_expiry))}</span>`);
  } else if (item.expiry_status === 'expiring_soon') {
    badges.push(`<span class="badge badge-warning">Expires ${escapeHtml(formatRelativeDays(item.days_until_expiry))}</span>`);
  } else if (item.expiry_date) {
    badges.push(`<span class="badge badge-neutral">Exp ${escapeHtml(formatDate(item.expiry_date))}</span>`);
  }

  if (item.warranty_status === 'expiring_soon') {
    badges.push(`<span class="badge badge-accent">Warranty ${escapeHtml(formatRelativeDays(item.days_until_warranty_end))}</span>`);
  } else if (item.warranty_status === 'active') {
    badges.push(`<span class="badge badge-primary">Warranty ${escapeHtml(formatDate(item.warranty_end_date))}</span>`);
  } else if (item.warranty_status === 'expired') {
    badges.push(`<span class="badge badge-neutral">Warranty Ended</span>`);
  }

  return badges.length ? badges.join(' ') : `<span style="color:var(--text-muted)">—</span>`;
}

function thumbHtml(item) {
  if (item.image_url) {
    return `<span class="item-thumb"><img src="${escapeHtml(resolveAssetUrl(item.image_url))}" alt="${escapeHtml(item.name)}" /></span>`;
  }
  return `<span class="item-thumb"><i data-lucide="package" style="width:18px;height:18px"></i></span>`;
}

function stepperHtml(item) {
  const qty = Number(item.current_quantity || 0);
  return `
    <div class="stepper-control" data-item-id="${item.id}">
      <button type="button" class="stepper-btn stepper-dec" title="Consume 1 ${escapeHtml(item.unit)}" ${qty <= 0 ? 'disabled' : ''}>−</button>
      <span class="stepper-val">${formatNumber(qty)} ${escapeHtml(item.unit)}</span>
      <button type="button" class="stepper-btn stepper-inc" title="Add 1 ${escapeHtml(item.unit)}">+</button>
    </div>
  `;
}

function renderInventoryShell() {
  const container = document.getElementById('page-content');
  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Inventory Vault</h1>
        <p class="page-subtitle">Track household stock, rooms, warranties, and expiry countdowns.</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-primary" id="add-item-btn">
          <i data-lucide="plus"></i>
          <span>Add Inventory Item</span>
        </button>
      </div>
    </div>

    <!-- Top Control & Filter Bar -->
    <section class="filter-bar" aria-label="Inventory filters">
      <div style="flex:1;min-width:210px;position:relative">
        <i data-lucide="search" style="position:absolute;left:11px;top:50%;transform:translateY(-50%);width:15px;height:15px;color:var(--text-muted);pointer-events:none"></i>
        <input
          type="search"
          id="inv-search-input"
          class="form-control"
          style="padding-left:34px"
          placeholder="Search name, brand, or barcode..."
          value="${escapeHtml(filterState.search)}"
        />
      </div>

      <select id="inv-room-filter" class="form-select" style="width:auto;min-width:140px">
        <option value="">All Rooms</option>
        ${roomsCache
          .map(
            (r) =>
              `<option value="${r.id}" ${String(filterState.room_id) === String(r.id) ? 'selected' : ''}>${escapeHtml(r.name)}</option>`
          )
          .join('')}
      </select>

      <select id="inv-cat-filter" class="form-select" style="width:auto;min-width:155px">
        <option value="">All Categories</option>
        ${categoriesCache
          .map(
            (c) =>
              `<option value="${c.id}" ${String(filterState.category_id) === String(c.id) ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
          )
          .join('')}
      </select>

      <select id="inv-stock-filter" class="form-select" style="width:auto;min-width:135px">
        <option value="">All Stock</option>
        <option value="in_stock" ${filterState.stock_status === 'in_stock' ? 'selected' : ''}>In Stock</option>
        <option value="low_stock" ${filterState.stock_status === 'low_stock' ? 'selected' : ''}>Low Stock</option>
        <option value="out_of_stock" ${filterState.stock_status === 'out_of_stock' ? 'selected' : ''}>Out of Stock</option>
      </select>

      <select id="inv-expiry-filter" class="form-select" style="width:auto;min-width:140px">
        <option value="">All Expiries</option>
        <option value="expiring_soon" ${filterState.expiry_status === 'expiring_soon' ? 'selected' : ''}>Expiring Soon</option>
        <option value="expired" ${filterState.expiry_status === 'expired' ? 'selected' : ''}>Expired</option>
      </select>

      <select id="inv-sort-select" class="form-select" style="width:auto;min-width:165px">
        <option value="name:asc" ${filterState.sort === 'name:asc' ? 'selected' : ''}>Sort: Name (A–Z)</option>
        <option value="quantity:asc" ${filterState.sort === 'quantity:asc' ? 'selected' : ''}>Sort: Qty (Low → High)</option>
        <option value="quantity:desc" ${filterState.sort === 'quantity:desc' ? 'selected' : ''}>Sort: Qty (High → Low)</option>
        <option value="price:desc" ${filterState.sort === 'price:desc' ? 'selected' : ''}>Sort: Price (High → Low)</option>
        <option value="expiry_date:asc" ${filterState.sort === 'expiry_date:asc' ? 'selected' : ''}>Sort: Expiry (Soonest)</option>
      </select>
    </section>

    <div id="inventory-list-region">${renderSkeletonTable(6)}</div>
  `;

  document.getElementById('add-item-btn').addEventListener('click', () => openItemModal(null));

  const searchInput = document.getElementById('inv-search-input');
  searchInput.addEventListener('input', (e) => {
    filterState.search = e.target.value;
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(fetchAndRenderItems, 200);
  });

  const bindFilter = (id, key) => {
    document.getElementById(id).addEventListener('change', (e) => {
      filterState[key] = e.target.value;
      fetchAndRenderItems();
    });
  };
  bindFilter('inv-room-filter', 'room_id');
  bindFilter('inv-cat-filter', 'category_id');
  bindFilter('inv-stock-filter', 'stock_status');
  bindFilter('inv-expiry-filter', 'expiry_status');
  bindFilter('inv-sort-select', 'sort');

  refreshIcons();
}

function renderItemsList() {
  const region = document.getElementById('inventory-list-region');
  if (!region) return;
  const cur = getCurrencySymbol();

  if (!itemsCache.length) {
    const hasFilters = Boolean(
      filterState.search ||
        filterState.room_id ||
        filterState.category_id ||
        filterState.stock_status ||
        filterState.expiry_status
    );
    region.innerHTML = renderEmptyState({
      icon: 'package-open',
      title: hasFilters ? 'No matching items found' : 'Your inventory vault is empty',
      description: hasFilters
        ? 'Try clearing or adjusting your search and filter selections.'
        : 'Add pantry staples, medicines, or home electronics to track stock, expiry dates, and warranties.',
      ctaLabel: hasFilters ? 'Reset Filters' : 'Add First Item',
      ctaId: 'inv-empty-cta-btn',
    });
    document.getElementById('inv-empty-cta-btn')?.addEventListener('click', () => {
      if (hasFilters) {
        Object.assign(filterState, {
          search: '',
          room_id: '',
          category_id: '',
          stock_status: '',
          expiry_status: '',
        });
        renderInventoryShell();
        fetchAndRenderItems();
      } else {
        openItemModal(null);
      }
    });
    refreshIcons();
    return;
  }

  region.innerHTML = `
    <!-- Desktop Responsive Table -->
    <div class="card desktop-only-table">
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Room &amp; Category</th>
              <th>Quantity</th>
              <th>Status</th>
              <th>Last Price</th>
              <th>Expiry / Warranty</th>
              <th class="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${itemsCache
              .map(
                (item) => `
              <tr>
                <td>
                  <div style="display:flex;align-items:center;gap:12px">
                    ${thumbHtml(item)}
                    <div style="min-width:0">
                      <button type="button" class="btn-ghost item-detail-trigger" data-id="${item.id}" style="border:none;background:none;padding:0;font-weight:700;font-size:13.5px;color:var(--text-main);cursor:pointer;text-align:left">
                        ${escapeHtml(item.name)}
                      </button>
                      <div style="font-size:12px;color:var(--text-secondary)">
                        ${escapeHtml(item.brand || 'Generic')}${item.barcode ? ` • <span class="tabular-nums">${escapeHtml(item.barcode)}</span>` : ''}
                      </div>
                    </div>
                  </div>
                </td>
                <td>
                  <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start">
                    <span class="badge badge-neutral">${escapeHtml(item.room_name || 'Unassigned')}</span>
                    ${
                      item.category_name
                        ? `<span class="badge badge-primary" style="background:var(--bg-subtle);color:var(--text-secondary)">
                             <span class="badge-dot" style="color:${escapeHtml(item.category_color || '#0F766E')}"></span>
                             ${escapeHtml(item.category_name)}
                           </span>`
                        : ''
                    }
                  </div>
                </td>
                <td>${stepperHtml(item)}</td>
                <td>${stockBadgeHtml(item)}</td>
                <td class="tabular-nums" style="font-weight:600">
                  ${item.last_purchase_price !== null ? formatCurrency(item.last_purchase_price, cur) : '—'}
                </td>
                <td>
                  <div style="display:flex;flex-wrap:wrap;gap:4px">${lifecycleBadgeHtml(item)}</div>
                </td>
                <td class="text-right">
                  <div style="display:inline-flex;gap:4px">
                    <button type="button" class="btn btn-ghost btn-icon item-detail-trigger" data-id="${item.id}" title="History & Details" aria-label="Details">
                      <i data-lucide="history"></i>
                    </button>
                    <button type="button" class="btn btn-ghost btn-icon item-edit-trigger" data-id="${item.id}" title="Edit item" aria-label="Edit">
                      <i data-lucide="pencil"></i>
                    </button>
                    <button type="button" class="btn btn-ghost btn-icon item-delete-trigger" data-id="${item.id}" title="Delete item" aria-label="Delete" style="color:var(--danger)">
                      <i data-lucide="trash-2"></i>
                    </button>
                  </div>
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <!-- Mobile Rich Item Cards -->
    <div class="mobile-only-cards">
      ${itemsCache
        .map(
          (item) => `
        <article class="mobile-item-card">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
            <div style="display:flex;align-items:center;gap:10px;min-width:0">
              ${thumbHtml(item)}
              <div style="min-width:0">
                <div style="font-weight:700;font-size:14.5px">${escapeHtml(item.name)}</div>
                <div style="font-size:12px;color:var(--text-secondary)">${escapeHtml(item.brand || 'Generic')}</div>
              </div>
            </div>
            ${stockBadgeHtml(item)}
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:6px">
            <span class="badge badge-neutral">${escapeHtml(item.room_name || 'Unassigned')}</span>
            ${item.category_name ? `<span class="badge badge-primary">${escapeHtml(item.category_name)}</span>` : ''}
            ${lifecycleBadgeHtml(item)}
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:4px;border-top:1px solid var(--border-light)">
            ${stepperHtml(item)}
            <div class="tabular-nums" style="font-weight:700;font-size:14px">
              ${item.last_purchase_price !== null ? formatCurrency(item.last_purchase_price, cur) : '—'}
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:6px">
            <button type="button" class="btn btn-secondary btn-sm item-detail-trigger" data-id="${item.id}">
              <i data-lucide="history"></i><span>History</span>
            </button>
            <button type="button" class="btn btn-secondary btn-sm item-edit-trigger" data-id="${item.id}">
              <i data-lucide="pencil"></i><span>Edit</span>
            </button>
            <button type="button" class="btn btn-ghost btn-sm item-delete-trigger" data-id="${item.id}" style="color:var(--danger)">
              <i data-lucide="trash-2"></i>
            </button>
          </div>
        </article>`
        )
        .join('')}
    </div>
  `;

  wireItemRowActions();
  refreshIcons();
}

function wireItemRowActions() {
  document.querySelectorAll('.stepper-control').forEach((ctrl) => {
    const id = Number(ctrl.getAttribute('data-item-id'));
    const item = itemsCache.find((i) => i.id === id);
    if (!item) return;

    const decBtn = ctrl.querySelector('.stepper-dec');
    const incBtn = ctrl.querySelector('.stepper-inc');

    decBtn.addEventListener('click', async () => {
      const curQty = Number(item.current_quantity || 0);
      if (curQty <= 0) return;
      const deductQty = curQty < 1 ? curQty : 1;
      decBtn.disabled = true;
      incBtn.disabled = true;
      try {
        await api.patch(`/api/v1/inventory/${id}/stock`, {
          transaction_type: 'CONSUMED_OUT',
          quantity: deductQty,
          notes: 'Quick consume from Inventory Vault',
        });
        await Promise.all([fetchAndRenderItems(), loadHeaderNotifications()]);
        showToast(`Updated ${item.name} stock`, 'success', 2000);
      } catch (err) {
        showToast(err.message, 'error');
        decBtn.disabled = false;
        incBtn.disabled = false;
      }
    });

    incBtn.addEventListener('click', async () => {
      decBtn.disabled = true;
      incBtn.disabled = true;
      try {
        await api.patch(`/api/v1/inventory/${id}/stock`, {
          transaction_type: 'ADJUSTMENT',
          quantity_delta: 1,
          notes: 'Quick increment from Inventory Vault',
        });
        await Promise.all([fetchAndRenderItems(), loadHeaderNotifications()]);
        showToast(`Added +1 ${item.unit} to ${item.name}`, 'success', 2000);
      } catch (err) {
        showToast(err.message, 'error');
        decBtn.disabled = false;
        incBtn.disabled = false;
      }
    });
  });

  document.querySelectorAll('.item-detail-trigger').forEach((btn) => {
    btn.addEventListener('click', () => openDetailsModal(Number(btn.getAttribute('data-id'))));
  });

  document.querySelectorAll('.item-edit-trigger').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.getAttribute('data-id'));
      const item = itemsCache.find((i) => i.id === id);
      if (item) openItemModal(item);
    });
  });

  document.querySelectorAll('.item-delete-trigger').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.getAttribute('data-id'));
      const item = itemsCache.find((i) => i.id === id);
      if (item) confirmDeleteItem(item);
    });
  });
}

async function fetchAndRenderItems() {
  const params = new URLSearchParams();
  if (filterState.search.trim()) params.set('search', filterState.search.trim());
  if (filterState.room_id) params.set('room_id', filterState.room_id);
  if (filterState.category_id) params.set('category_id', filterState.category_id);
  if (filterState.stock_status) params.set('stock_status', filterState.stock_status);
  if (filterState.expiry_status) params.set('expiry_status', filterState.expiry_status);

  const [sortBy, sortOrder] = filterState.sort.split(':');
  params.set('sort_by', sortBy || 'name');
  params.set('sort_order', sortOrder || 'asc');

  try {
    itemsCache = await api.get(`/api/v1/inventory?${params.toString()}`);
    renderItemsList();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openItemModal(existingItem = null) {
  const isEdit = Boolean(existingItem);
  const selectedCat = categoriesCache.find(
    (c) => String(c.id) === String(existingItem?.category_id || '')
  );
  const defaultPerishable = existingItem
    ? Boolean(existingItem.expiry_date || selectedCat?.is_perishable)
    : Boolean(categoriesCache[0]?.is_perishable);
  const defaultDurable = existingItem
    ? Boolean(
        existingItem.warranty_end_date ||
          existingItem.serial_number ||
          (selectedCat && /electronics|appliance/i.test(selectedCat.name))
      )
    : false;

  const units = ['pcs', 'kg', 'g', 'L', 'ml'];
  const conditions = ['NEW', 'GOOD', 'FAIR', 'POOR', 'NEEDS_REPAIR'];

  openModal({
    title: isEdit ? `Edit: ${existingItem.name}` : 'Add Inventory Item',
    size: 'lg',
    bodyHtml: `
      <form id="item-modal-form" novalidate>
        <div class="form-grid">
          <div class="form-group full">
            <label class="form-label" for="im-name">Item Name *</label>
            <input type="text" id="im-name" class="form-control" required placeholder="e.g. Amul Taaza Milk or LG Smart TV" value="${escapeHtml(existingItem?.name || '')}" />
          </div>

          <div class="form-group">
            <label class="form-label" for="im-room">Room</label>
            <select id="im-room" class="form-select">
              <option value="">Unassigned</option>
              ${roomsCache
                .map(
                  (r) =>
                    `<option value="${r.id}" ${Number(existingItem?.room_id) === r.id ? 'selected' : ''}>${escapeHtml(r.name)}</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="form-group">
            <label class="form-label" for="im-category">Category</label>
            <select id="im-category" class="form-select">
              <option value="">General</option>
              ${categoriesCache
                .map(
                  (c) =>
                    `<option value="${c.id}" ${Number(existingItem?.category_id) === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="form-group">
            <label class="form-label" for="im-qty">Current Quantity *</label>
            <input type="number" id="im-qty" class="form-control tabular-nums" step="any" min="0" required value="${existingItem ? Number(existingItem.current_quantity) : 1}" />
          </div>

          <div class="form-group">
            <label class="form-label" for="im-unit">Unit</label>
            <select id="im-unit" class="form-select">
              ${units
                .map(
                  (u) =>
                    `<option value="${u}" ${(existingItem?.unit || 'pcs') === u ? 'selected' : ''}>${u}</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="form-group">
            <label class="form-label" for="im-threshold">Minimum Threshold Alert</label>
            <input type="number" id="im-threshold" class="form-control tabular-nums" step="any" min="0" value="${existingItem ? Number(existingItem.min_threshold) : 1}" />
          </div>

          <div class="form-group">
            <label class="form-label" for="im-price">Last Purchase Price (${escapeHtml(getCurrencySymbol())})</label>
            <input type="number" id="im-price" class="form-control tabular-nums" step="0.01" min="0" placeholder="0.00" value="${existingItem?.last_purchase_price ?? ''}" />
          </div>

          <div class="form-group">
            <label class="form-label" for="im-brand">Brand</label>
            <input type="text" id="im-brand" class="form-control" placeholder="e.g. Amul, Philips, Dyson" value="${escapeHtml(existingItem?.brand || '')}" />
          </div>

          <div class="form-group">
            <label class="form-label" for="im-barcode">Barcode / SKU</label>
            <input type="text" id="im-barcode" class="form-control tabular-nums" placeholder="e.g. 8901262010016" value="${escapeHtml(existingItem?.barcode || '')}" />
          </div>
        </div>

        <!-- Smart Section Toggles -->
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:16px">
          <label style="display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer">
            <input type="checkbox" id="im-toggle-perishable" ${defaultPerishable ? 'checked' : ''} />
            <span>Perishable / Track Expiry Date</span>
          </label>
          <label style="display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer">
            <input type="checkbox" id="im-toggle-durable" ${defaultDurable ? 'checked' : ''} />
            <span>Durable Asset / Warranty &amp; Serial</span>
          </label>
        </div>

        <div class="section-panel ${defaultPerishable ? '' : 'hidden'}" id="im-perishable-panel" style="${defaultPerishable ? '' : 'display:none'}">
          <div class="form-grid">
            <div class="form-group full">
              <label class="form-label" for="im-expiry">Expiry Date</label>
              <input type="date" id="im-expiry" class="form-control" value="${escapeHtml(existingItem?.expiry_date || '')}" />
            </div>
          </div>
        </div>

        <div class="section-panel ${defaultDurable ? '' : 'hidden'}" id="im-durable-panel" style="${defaultDurable ? '' : 'display:none'}">
          <div class="form-grid">
            <div class="form-group">
              <label class="form-label" for="im-serial">Serial Number</label>
              <input type="text" id="im-serial" class="form-control" value="${escapeHtml(existingItem?.serial_number || '')}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="im-warranty">Warranty End Date</label>
              <input type="date" id="im-warranty" class="form-control" value="${escapeHtml(existingItem?.warranty_end_date || '')}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="im-value">Estimated Current Value (${escapeHtml(getCurrencySymbol())})</label>
              <input type="number" id="im-value" class="form-control tabular-nums" step="0.01" min="0" value="${existingItem?.estimated_current_value ?? ''}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="im-condition">Condition</label>
              <select id="im-condition" class="form-select">
                ${conditions
                  .map(
                    (cond) =>
                      `<option value="${cond}" ${(existingItem?.condition || 'GOOD') === cond ? 'selected' : ''}>${cond}</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>
        </div>

        <div class="section-panel">
          <div class="form-group">
            <label class="form-label" for="im-image">Item Photo (JPG, PNG, WEBP • max 5MB)</label>
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
              <div class="item-thumb" id="im-image-preview" style="width:52px;height:52px">
                ${
                  existingItem?.image_url
                    ? `<img src="${escapeHtml(resolveAssetUrl(existingItem.image_url))}" alt="Preview" />`
                    : `<i data-lucide="image" style="width:20px;height:20px"></i>`
                }
              </div>
              <input type="file" id="im-image" accept="image/jpeg,image/png,image/webp" class="form-control" style="flex:1;height:auto;padding:7px 10px" />
            </div>
          </div>
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="im-cancel-btn">Cancel</button>
      <button type="submit" form="item-modal-form" class="btn btn-primary" id="im-save-btn">
        ${isEdit ? 'Save Changes' : 'Create Item'}
      </button>
    `,
    onOpen: () => {
      const catSelect = document.getElementById('im-category');
      const perCheck = document.getElementById('im-toggle-perishable');
      const durCheck = document.getElementById('im-toggle-durable');
      const perPanel = document.getElementById('im-perishable-panel');
      const durPanel = document.getElementById('im-durable-panel');

      const syncPanels = () => {
        perPanel.style.display = perCheck.checked ? 'block' : 'none';
        durPanel.style.display = durCheck.checked ? 'block' : 'none';
      };

      perCheck.addEventListener('change', syncPanels);
      durCheck.addEventListener('change', syncPanels);

      catSelect.addEventListener('change', () => {
        const cat = categoriesCache.find((c) => String(c.id) === catSelect.value);
        if (cat) {
          if (cat.is_perishable) perCheck.checked = true;
          if (/electronics|appliance/i.test(cat.name)) durCheck.checked = true;
          syncPanels();
        }
      });

      const fileInput = document.getElementById('im-image');
      fileInput.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const preview = document.getElementById('im-image-preview');
        const reader = new FileReader();
        reader.onload = (ev) => {
          preview.innerHTML = `<img src="${ev.target.result}" alt="Preview" />`;
        };
        reader.readAsDataURL(file);
      });

      document.getElementById('im-cancel-btn').addEventListener('click', closeModal);

      document.getElementById('item-modal-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const saveBtn = document.getElementById('im-save-btn');
        const name = document.getElementById('im-name').value.trim();
        if (!name) {
          showToast('Item name is required', 'warning');
          return;
        }

        const priceVal = document.getElementById('im-price').value;
        const valVal = document.getElementById('im-value').value;
        const payload = {
          name,
          room_id: document.getElementById('im-room').value
            ? Number(document.getElementById('im-room').value)
            : null,
          category_id: document.getElementById('im-category').value
            ? Number(document.getElementById('im-category').value)
            : null,
          current_quantity: Number(document.getElementById('im-qty').value || 0),
          unit: document.getElementById('im-unit').value,
          min_threshold: Number(document.getElementById('im-threshold').value || 0),
          last_purchase_price: priceVal !== '' ? Number(priceVal) : null,
          brand: document.getElementById('im-brand').value.trim() || null,
          barcode: document.getElementById('im-barcode').value.trim() || null,
          expiry_date: perCheck.checked
            ? document.getElementById('im-expiry').value || null
            : null,
          serial_number: durCheck.checked
            ? document.getElementById('im-serial').value.trim() || null
            : null,
          warranty_end_date: durCheck.checked
            ? document.getElementById('im-warranty').value || null
            : null,
          estimated_current_value:
            durCheck.checked && valVal !== '' ? Number(valVal) : existingItem?.estimated_current_value ?? null,
          condition: durCheck.checked
            ? document.getElementById('im-condition').value
            : existingItem?.condition || 'GOOD',
        };

        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
        try {
          const saved = isEdit
            ? await api.put(`/api/v1/inventory/${existingItem.id}`, payload)
            : await api.post('/api/v1/inventory', payload);

          const file = fileInput.files?.[0];
          if (file) {
            const fd = new FormData();
            fd.append('file', file);
            await api.upload(`/api/v1/inventory/${saved.id}/image`, fd);
          }

          closeModal();
          showToast(isEdit ? `Updated ${saved.name}` : `Added ${saved.name} to vault`, 'success');
          await Promise.all([fetchAndRenderItems(), loadHeaderNotifications()]);
        } catch (err) {
          showToast(err.message, 'error');
          saveBtn.disabled = false;
          saveBtn.textContent = isEdit ? 'Save Changes' : 'Create Item';
        }
      });
    },
  });
}

async function openDetailsModal(itemId) {
  openModal({
    title: 'Item History & Valuation',
    size: 'lg',
    bodyHtml: `<div style="padding:12px 0">${renderSkeletonTable(4)}</div>`,
  });

  try {
    const detail = await api.get(`/api/v1/inventory/${itemId}`);
    const cur = getCurrencySymbol();

    const bodyEl = document.getElementById('app-modal-body');
    const titleEl = document.getElementById('app-modal-title');
    if (!bodyEl || !titleEl) return;

    titleEl.textContent = detail.name;
    bodyEl.innerHTML = `
      <div style="display:flex;align-items:center;gap:14px;margin-bottom:18px;flex-wrap:wrap">
        <div class="item-thumb" style="width:60px;height:60px">
          ${
            detail.image_url
              ? `<img src="${escapeHtml(resolveAssetUrl(detail.image_url))}" alt="${escapeHtml(detail.name)}" />`
              : `<i data-lucide="package" style="width:24px;height:24px"></i>`
          }
        </div>
        <div style="flex:1;min-width:180px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
            ${stockBadgeHtml(detail)}
            <span class="badge badge-neutral">${escapeHtml(detail.room_name || 'Unassigned')}</span>
            ${detail.category_name ? `<span class="badge badge-primary">${escapeHtml(detail.category_name)}</span>` : ''}
          </div>
          <div style="font-size:13px;color:var(--text-secondary)">
            Brand: <strong>${escapeHtml(detail.brand || '—')}</strong> •
            Barcode: <span class="tabular-nums">${escapeHtml(detail.barcode || '—')}</span> •
            Condition: <strong>${escapeHtml(detail.condition)}</strong>
          </div>
          <div style="font-size:13px;color:var(--text-secondary);margin-top:3px">
            Serial: <span class="tabular-nums">${escapeHtml(detail.serial_number || '—')}</span> •
            Current Value: <strong class="tabular-nums">${detail.estimated_current_value !== null ? formatCurrency(detail.estimated_current_value, cur) : '—'}</strong>
          </div>
        </div>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:18px">
        ${lifecycleBadgeHtml(detail)}
      </div>

      <!-- Price Inflation History -->
      <h4 style="font-size:14px;margin-bottom:10px">Price Inflation Timeline</h4>
      ${
        detail.price_history.length === 0
          ? `<p style="font-size:13px;color:var(--text-muted);margin-bottom:18px">No price snapshots recorded yet.</p>`
          : `<div class="card" style="margin-bottom:18px">
               <table class="data-table">
                 <thead>
                   <tr>
                     <th>Date</th>
                     <th>Source</th>
                     <th class="text-right">Unit Price</th>
                     <th class="text-right">Change</th>
                   </tr>
                 </thead>
                 <tbody>
                   ${detail.price_history
                     .map((pt, idx) => {
                       const prev = idx > 0 ? Number(detail.price_history[idx - 1].unit_price) : null;
                       const curr = Number(pt.unit_price);
                       let diffHtml = '<span style="color:var(--text-muted)">Baseline</span>';
                       if (prev !== null && prev > 0) {
                         const pct = (((curr - prev) / prev) * 100).toFixed(1);
                         if (curr > prev) {
                           diffHtml = `<span class="badge badge-danger tabular-nums">+${pct}%</span>`;
                         } else if (curr < prev) {
                           diffHtml = `<span class="badge badge-success tabular-nums">${pct}%</span>`;
                         } else {
                           diffHtml = `<span class="badge badge-neutral">0%</span>`;
                         }
                       }
                       return `
                         <tr>
                           <td>${formatDate(pt.date)}</td>
                           <td><span class="badge badge-neutral">${escapeHtml(pt.transaction_type)}</span></td>
                           <td class="text-right tabular-nums" style="font-weight:700">${formatCurrency(curr, cur)}</td>
                           <td class="text-right">${diffHtml}</td>
                         </tr>`;
                     })
                     .join('')}
                 </tbody>
               </table>
             </div>`
      }

      <!-- Stock Movement History -->
      <h4 style="font-size:14px;margin-bottom:10px">Stock Movement Log</h4>
      ${
        detail.transactions.length === 0
          ? `<p style="font-size:13px;color:var(--text-muted)">No stock transactions recorded.</p>`
          : `<div class="card">
               <table class="data-table">
                 <thead>
                   <tr>
                     <th>Date</th>
                     <th>Type</th>
                     <th class="text-right">Delta</th>
                     <th class="text-right">Balance</th>
                     <th>Notes</th>
                   </tr>
                 </thead>
                 <tbody>
                   ${detail.transactions
                     .map((tx) => {
                       const d = Number(tx.quantity_delta);
                       const sign = d > 0 ? '+' : '';
                       return `
                         <tr>
                           <td>${formatDate(tx.created_at)}</td>
                           <td><span class="badge badge-neutral">${escapeHtml(tx.transaction_type)}</span></td>
                           <td class="text-right tabular-nums" style="font-weight:700;color:${d >= 0 ? 'var(--success-text)' : 'var(--danger)'}">
                             ${sign}${formatNumber(d)}
                           </td>
                           <td class="text-right tabular-nums">${formatNumber(tx.quantity_after)} ${escapeHtml(detail.unit)}</td>
                           <td style="color:var(--text-secondary);font-size:12.5px">${escapeHtml(tx.notes || '—')}</td>
                         </tr>`;
                     })
                     .join('')}
                 </tbody>
               </table>
             </div>`
      }
    `;
    refreshIcons();
  } catch (err) {
    closeModal();
    showToast(err.message, 'error');
  }
}

function confirmDeleteItem(item) {
  openModal({
    title: 'Archive Inventory Item',
    size: 'sm',
    bodyHtml: `
      <p style="color:var(--text-secondary);line-height:1.6">
        Remove <strong>${escapeHtml(item.name)}</strong> from your active inventory vault?
        Historical purchase and expense records will be preserved.
      </p>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="del-cancel-btn">Cancel</button>
      <button type="button" class="btn btn-danger" id="del-confirm-btn">Delete Item</button>
    `,
    onOpen: () => {
      document.getElementById('del-cancel-btn').addEventListener('click', closeModal);
      document.getElementById('del-confirm-btn').addEventListener('click', async () => {
        try {
          await api.delete(`/api/v1/inventory/${item.id}`);
          closeModal();
          showToast(`${item.name} removed from active inventory`, 'success');
          await Promise.all([fetchAndRenderItems(), loadHeaderNotifications()]);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    },
  });
}

async function initInventoryPage() {
  try {
    const [rooms, categories] = await Promise.all([
      api.get('/api/v1/rooms'),
      api.get('/api/v1/categories'),
    ]);
    roomsCache = rooms;
    categoriesCache = categories;
    renderInventoryShell();
    await fetchAndRenderItems();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

if (requireAuth()) {
  readInitialQueryFilters();
  initAppShell({
    activeNav: 'inventory',
    onSearch: (query) => {
      filterState.search = query;
      const localSearch = document.getElementById('inv-search-input');
      if (localSearch) localSearch.value = query;
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(fetchAndRenderItems, 200);
    },
    onHouseholdChange: initInventoryPage,
    onDemoSeeded: initInventoryPage,
  });
  initInventoryPage();
}
