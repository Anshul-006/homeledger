/**
 * Dashboard page controller: KPIs, Category Spending Donut Chart, Alert Panels & Recent Feed.
 */

import { api } from '../api.js';
import { getActiveHousehold, getCurrentUser, requireAuth } from '../auth.js';
import {
  escapeHtml,
  formatCurrency,
  formatDate,
  formatNumber,
  formatRelativeDays,
  initAppShell,
  loadHeaderNotifications,
  refreshIcons,
  renderEmptyState,
  renderSkeletonCards,
  renderSkeletonTable,
  showToast,
} from '../ui.js';

let categoryDonutChart = null;
let cachedShoppingListId = null;

function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function renderLoadingSkeleton() {
  const container = document.getElementById('page-content');
  if (!container) return;
  container.innerHTML = `
    <div class="skeleton" style="height:88px;margin-bottom:24px;border-radius:var(--radius-md)"></div>
    <div class="kpi-grid">${renderSkeletonCards(4)}</div>
    <div class="grid-2">${renderSkeletonTable(4)}${renderSkeletonTable(4)}</div>
  `;
}

async function getOrCreateActiveListId() {
  if (cachedShoppingListId) return cachedShoppingListId;
  const lists = await api.get('/api/v1/shopping-lists');
  if (Array.isArray(lists) && lists.length > 0) {
    const active = lists.find((l) => l.is_active) || lists[0];
    cachedShoppingListId = active.id;
    return cachedShoppingListId;
  }
  const created = await api.post('/api/v1/shopping-lists', { name: 'Main Shopping List' });
  cachedShoppingListId = created.id;
  return cachedShoppingListId;
}

function renderCategoryDonutChart(categorySpending, currencySymbol) {
  const canvas = document.getElementById('dashboard-category-chart');
  const legendEl = document.getElementById('dashboard-category-legend');
  if (!canvas || !legendEl) return;

  if (categoryDonutChart) {
    categoryDonutChart.destroy();
    categoryDonutChart = null;
  }

  const nonZero = categorySpending.filter((c) => Number(c.spent) > 0);
  if (!nonZero.length) {
    canvas.parentElement.innerHTML = renderEmptyState({
      icon: 'pie-chart',
      title: 'No spending recorded this month',
      description: 'Log a purchase or expense to visualize your category breakdown.',
    });
    legendEl.innerHTML = '';
    refreshIcons();
    return;
  }

  const labels = nonZero.map((c) => c.category_name);
  const values = nonZero.map((c) => Number(c.spent));
  const colors = nonZero.map((c) => c.color_hex || '#0F766E');

  if (window.Chart) {
    categoryDonutChart = new window.Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: {
        labels,
        datasets: [
          {
            data: values,
            backgroundColor: colors,
            borderColor: '#FFFFFF',
            borderWidth: 2,
            hoverOffset: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '68%',
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => ` ${ctx.label}: ${formatCurrency(ctx.raw, currencySymbol)}`,
            },
          },
        },
      },
    });
  }

  legendEl.innerHTML = nonZero
    .map(
      (c) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 0;font-size:13px">
        <span style="display:inline-flex;align-items:center;gap:8px;min-width:0">
          <span style="width:10px;height:10px;border-radius:3px;background:${escapeHtml(c.color_hex)};flex-shrink:0"></span>
          <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(c.category_name)}</span>
        </span>
        <span class="tabular-nums" style="font-weight:600;white-space:nowrap">
          ${formatCurrency(c.spent, currencySymbol)}
          <span style="color:var(--text-muted);font-weight:500">(${Number(c.percentage).toFixed(0)}%)</span>
        </span>
      </div>`
    )
    .join('');
}

async function handleSeedDemo(btn) {
  btn.disabled = true;
  const label = btn.querySelector('span');
  const prev = label.textContent;
  label.textContent = 'Loading Demo...';
  try {
    const res = await api.post('/api/v1/households/seed-demo');
    showToast(
      res.items_created > 0
        ? `Loaded ${res.items_created} demo items, ₹25,000 budget & 6-month trends!`
        : 'Sample household data is already loaded.',
      'success'
    );
    cachedShoppingListId = null;
    await loadDashboard();
    await loadHeaderNotifications();
  } catch (err) {
    showToast(err.message, 'error');
    btn.disabled = false;
    label.textContent = prev;
  }
}

async function loadDashboard() {
  renderLoadingSkeleton();

  const user = getCurrentUser();
  const household = getActiveHousehold();
  const firstName = (user?.full_name || 'there').split(/\s+/)[0];
  const monthLabel = new Date().toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });

  try {
    const [dash, analytics] = await Promise.all([
      api.get('/api/v1/reports/dashboard'),
      api.get('/api/v1/reports/analytics'),
    ]);

    const cur = dash.currency_symbol || household?.currency_symbol || '₹';
    const utilPct = Math.min(100, Math.max(0, Number(dash.utilization_pct || 0)));
    const utilClass =
      dash.budget_status === 'EXCEEDED'
        ? 'danger'
        : dash.budget_status === 'WARNING'
          ? 'warning'
          : 'success';
    const statusBadgeClass =
      dash.budget_status === 'EXCEEDED'
        ? 'badge-danger'
        : dash.budget_status === 'WARNING'
          ? 'badge-warning'
          : 'badge-success';

    const container = document.getElementById('page-content');
    const isWorkspaceEmpty = Number(dash.total_items) === 0 && Number(dash.monthly_spent) === 0;

    // Combine expiring soon and warranty expiring into one clean sorted list
    const expiryAndWarranty = [
      ...dash.expiring_soon_items.map((item) => ({
        kind: 'expiry',
        id: item.id,
        name: item.name,
        room_name: item.room_name,
        days: item.days_until_expiry,
        status: item.expiry_status,
        date: item.expiry_date,
      })),
      ...dash.warranty_expiring_items.map((item) => ({
        kind: 'warranty',
        id: item.id,
        name: item.name,
        room_name: item.room_name,
        days: item.days_until_warranty_end,
        status: item.warranty_status,
        date: item.warranty_end_date,
      })),
    ].sort((a, b) => (a.days ?? 999) - (b.days ?? 999));

    container.innerHTML = `
      <!-- Welcome Banner -->
      <section class="welcome-banner">
        <div>
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap">
            <span class="badge badge-primary">${escapeHtml(monthLabel)}</span>
            <span class="badge badge-neutral">${escapeHtml(household?.name || 'My Household')}</span>
          </div>
          <h1 class="page-title">${escapeHtml(getGreeting())}, ${escapeHtml(firstName)}</h1>
          <p class="page-subtitle">
            ${
              isWorkspaceEmpty
                ? 'Your workspace is fresh. Load realistic Indian household data in 1 click or add your first item.'
                : `Tracking ${dash.total_items} items and ${formatCurrency(dash.monthly_spent, cur)} spent this month.`
            }
          </p>
        </div>

        <div class="page-actions">
          ${
            isWorkspaceEmpty
              ? `<button type="button" class="btn btn-soft" id="dash-seed-demo-btn">
                   <i data-lucide="sparkles"></i>
                   <span>Load Sample Household Data</span>
                 </button>`
              : `<button type="button" class="btn btn-secondary" id="dash-seed-demo-btn">
                   <i data-lucide="sparkles"></i>
                   <span>Load Sample Household Data</span>
                 </button>`
          }
          <a href="expenses.html?action=new-purchase" class="btn btn-primary">
            <i data-lucide="plus"></i>
            <span>Record Purchase</span>
          </a>
        </div>
      </section>

      <!-- 4 KPI Summary Cards -->
      <section class="kpi-grid" aria-label="Household summary metrics">
        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Total Inventory Value</span>
            <span class="kpi-icon-wrap"><i data-lucide="package" style="width:18px;height:18px"></i></span>
          </div>
          <div class="kpi-value">${formatCurrency(dash.total_inventory_value, cur)}</div>
          <div class="kpi-meta">
            <span>${dash.total_items} active items</span>
            <a href="inventory.html" style="color:var(--primary);font-weight:600">View Vault →</a>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Monthly Budget</span>
            <span class="kpi-icon-wrap indigo"><i data-lucide="wallet" style="width:18px;height:18px"></i></span>
          </div>
          <div class="kpi-value">${formatCurrency(dash.monthly_budget, cur)}</div>
          <div class="kpi-meta">
            <span>Planned limit</span>
            <a href="budgets.html" style="color:var(--primary);font-weight:600">Configure →</a>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Spent This Month</span>
            <span class="kpi-icon-wrap amber"><i data-lucide="receipt" style="width:18px;height:18px"></i></span>
          </div>
          <div class="kpi-value">${formatCurrency(dash.monthly_spent, cur)}</div>
          <div class="kpi-meta">
            <span class="badge ${statusBadgeClass}">${escapeHtml(dash.budget_status)}</span>
            <span class="tabular-nums">${Number(dash.utilization_pct).toFixed(1)}% used</span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-label">Remaining Budget</span>
            <span class="kpi-icon-wrap ${dash.budget_status === 'EXCEEDED' ? 'rose' : ''}">
              <i data-lucide="piggy-bank" style="width:18px;height:18px"></i>
            </span>
          </div>
          <div class="kpi-value" style="color:${Number(dash.remaining_budget) < 0 ? 'var(--danger)' : 'var(--text-main)'}">
            ${formatCurrency(dash.remaining_budget, cur)}
          </div>
          <div>
            <div class="progress-track">
              <div class="progress-fill ${utilClass}" style="width:${utilPct}%"></div>
            </div>
            <div class="kpi-meta" style="margin-top:6px">
              <span>Budget utilization</span>
              <span class="tabular-nums" style="font-weight:600">${Number(dash.utilization_pct).toFixed(0)}%</span>
            </div>
          </div>
        </div>
      </section>

      <!-- Donut Chart + Actionable Alert Panels -->
      <section class="grid-2" style="margin-bottom:24px">
        <!-- Category Spending Donut -->
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Category Spending</h2>
              <div class="card-subtitle">Monthly breakdown across household categories</div>
            </div>
            <a href="reports.html" class="btn btn-ghost btn-sm">Full Analytics →</a>
          </div>
          <div class="card-body">
            <div class="chart-canvas-wrap">
              <canvas id="dashboard-category-chart"></canvas>
            </div>
            <div id="dashboard-category-legend" style="margin-top:16px"></div>
          </div>
        </div>

        <!-- Actionable Alert Panels -->
        <div style="display:flex;flex-direction:column;gap:20px">
          <!-- Low & Out-of-Stock Items -->
          <div class="card">
            <div class="card-header">
              <div>
                <h2 class="card-title">Low &amp; Out-of-Stock Items</h2>
                <div class="card-subtitle">Items at or below minimum threshold</div>
              </div>
              <span class="badge ${dash.low_stock_items.length ? 'badge-warning' : 'badge-success'}">
                ${dash.low_stock_items.length} alert(s)
              </span>
            </div>
            <div>
              ${
                dash.low_stock_items.length === 0
                  ? `<div style="padding:22px 16px;text-align:center;color:var(--text-secondary);font-size:13.5px">
                       All stocked items are above minimum thresholds.
                     </div>`
                  : dash.low_stock_items
                      .slice(0, 5)
                      .map((item) => {
                        const isOut = item.stock_status === 'out_of_stock';
                        return `
                        <div class="alert-list-row">
                          <div style="min-width:0">
                            <div style="font-weight:600;font-size:13.5px">${escapeHtml(item.name)}</div>
                            <div style="font-size:12px;color:var(--text-secondary)" class="tabular-nums">
                              ${escapeHtml(item.room_name || 'Unassigned')} •
                              <span style="color:${isOut ? 'var(--danger)' : 'var(--warning-text)'};font-weight:600">
                                ${formatNumber(item.current_quantity)} / ${formatNumber(item.min_threshold)} ${escapeHtml(item.unit)}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            class="btn btn-soft btn-sm add-to-list-btn"
                            data-item-id="${item.id}"
                            data-item-name="${escapeHtml(item.name)}"
                            data-item-unit="${escapeHtml(item.unit)}"
                            data-item-qty="${item.current_quantity}"
                            data-item-min="${item.min_threshold}"
                            data-item-price="${item.last_purchase_price || 0}"
                            data-item-cat="${item.category_id || ''}"
                          >
                            <i data-lucide="shopping-cart" style="width:14px;height:14px"></i>
                            <span>+ Add to List</span>
                          </button>
                        </div>`;
                      })
                      .join('')
              }
            </div>
          </div>

          <!-- Expiring Soon & Warranties -->
          <div class="card">
            <div class="card-header">
              <div>
                <h2 class="card-title">Expiring Soon &amp; Warranties</h2>
                <div class="card-subtitle">Perishables and appliance coverage countdowns</div>
              </div>
              <a href="inventory.html?expiry_status=expiring_soon" class="btn btn-ghost btn-sm">Inspect →</a>
            </div>
            <div>
              ${
                expiryAndWarranty.length === 0
                  ? `<div style="padding:22px 16px;text-align:center;color:var(--text-secondary);font-size:13.5px">
                       No upcoming expiries or warranty renewals.
                     </div>`
                  : expiryAndWarranty
                      .slice(0, 5)
                      .map((entry) => {
                        const isExpired = entry.days !== null && entry.days < 0;
                        const badgeCls =
                          entry.kind === 'warranty'
                            ? 'badge-accent'
                            : isExpired
                              ? 'badge-danger'
                              : 'badge-warning';
                        const badgeText =
                          entry.kind === 'warranty'
                            ? `Warranty ${formatRelativeDays(entry.days)}`
                            : isExpired
                              ? `Expired ${formatRelativeDays(entry.days)}`
                              : `Expires ${formatRelativeDays(entry.days)}`;
                        return `
                        <div class="alert-list-row">
                          <div style="min-width:0">
                            <div style="font-weight:600;font-size:13.5px">${escapeHtml(entry.name)}</div>
                            <div style="font-size:12px;color:var(--text-secondary)">
                              ${escapeHtml(entry.room_name || 'Household')} • ${formatDate(entry.date)}
                            </div>
                          </div>
                          <span class="badge ${badgeCls} tabular-nums">${escapeHtml(badgeText)}</span>
                        </div>`;
                      })
                      .join('')
              }
            </div>
          </div>
        </div>
      </section>

      <!-- Recent Purchases & Expenses Feed -->
      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Recent Purchases &amp; Expenses</h2>
            <div class="card-subtitle">Latest household receipts and recurring bills</div>
          </div>
          <a href="expenses.html" class="btn btn-secondary btn-sm">View All Ledger</a>
        </div>
        ${
          dash.recent_expenses.length === 0
            ? `<div class="card-body">
                 ${renderEmptyState({
                   icon: 'receipt',
                   title: 'No expenses logged yet',
                   description: 'Record a store receipt or recurring utility bill to start tracking monthly burn rate.',
                   ctaLabel: 'Record First Purchase',
                   ctaId: 'empty-record-purchase-btn',
                 })}
               </div>`
            : `<div class="table-wrap">
                 <table class="data-table mobile-stack-table">
                   <thead>
                     <tr>
                       <th>Merchant / Description</th>
                       <th>Category</th>
                       <th>Paid By</th>
                       <th>Date</th>
                       <th class="text-right">Amount</th>
                     </tr>
                   </thead>
                   <tbody>
                     ${dash.recent_expenses
                       .map(
                         (exp) => `
                         <tr>
                           <td data-label="Description">
                             <div style="font-weight:600">${escapeHtml(exp.store_name || exp.title)}</div>
                             ${
                               exp.store_name && exp.store_name !== exp.title
                                 ? `<div style="font-size:12px;color:var(--text-secondary)">${escapeHtml(exp.title)}</div>`
                                 : ''
                             }
                           </td>
                           <td data-label="Category">
                             ${
                               exp.category_name
                                 ? `<span class="badge badge-neutral">
                                      <span class="badge-dot" style="color:${escapeHtml(exp.category_color || '#0F766E')}"></span>
                                      ${escapeHtml(exp.category_name)}
                                    </span>`
                                 : '<span class="badge badge-neutral">General</span>'
                             }
                           </td>
                           <td data-label="Paid By">
                             <span class="badge badge-primary">${escapeHtml(exp.paid_by_name || 'Member')}</span>
                           </td>
                           <td data-label="Date" style="color:var(--text-secondary)">${formatDate(exp.expense_date)}</td>
                           <td data-label="Amount" class="text-right tabular-nums" style="font-weight:700">
                             ${formatCurrency(exp.amount, cur)}
                           </td>
                         </tr>`
                       )
                       .join('')}
                   </tbody>
                 </table>
               </div>`
        }
      </section>
    `;

    // Render Category Donut Chart
    renderCategoryDonutChart(analytics.category_spending || [], cur);

    // Wire Demo Seeder button
    const seedBtn = document.getElementById('dash-seed-demo-btn');
    if (seedBtn) {
      seedBtn.addEventListener('click', () => handleSeedDemo(seedBtn));
    }

    const emptyPurchaseBtn = document.getElementById('empty-record-purchase-btn');
    if (emptyPurchaseBtn) {
      emptyPurchaseBtn.addEventListener('click', () => {
        window.location.href = 'expenses.html?action=new-purchase';
      });
    }

    // Wire 1-click + Add to List buttons
    document.querySelectorAll('.add-to-list-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const itemId = Number(btn.getAttribute('data-item-id'));
        const itemName = btn.getAttribute('data-item-name');
        const unit = btn.getAttribute('data-item-unit') || 'pcs';
        const curQty = Number(btn.getAttribute('data-item-qty') || 0);
        const minQty = Number(btn.getAttribute('data-item-min') || 1);
        const price = Number(btn.getAttribute('data-item-price') || 0);
        const catIdRaw = btn.getAttribute('data-item-cat');
        const desiredQty = Math.max(1, minQty * 2 - curQty);

        try {
          const listId = await getOrCreateActiveListId();
          await api.post(`/api/v1/shopping-lists/${listId}/items`, {
            inventory_item_id: itemId,
            category_id: catIdRaw ? Number(catIdRaw) : null,
            name: itemName,
            quantity: desiredQty,
            unit,
            estimated_unit_price: price,
          });
          btn.innerHTML = `<i data-lucide="check" style="width:14px;height:14px"></i><span>Added</span>`;
          btn.classList.remove('btn-soft');
          btn.classList.add('btn-secondary');
          showToast(`Added ${itemName} (${desiredQty} ${unit}) to shopping list`, 'success');
          refreshIcons();
        } catch (err) {
          btn.disabled = false;
          showToast(err.message, 'error');
        }
      });
    });

    refreshIcons();
  } catch (err) {
    const container = document.getElementById('page-content');
    container.innerHTML = renderEmptyState({
      icon: 'alert-triangle',
      title: 'Could not load dashboard',
      description: err.message,
      ctaLabel: 'Retry',
      ctaId: 'dash-retry-btn',
    });
    document.getElementById('dash-retry-btn')?.addEventListener('click', loadDashboard);
    refreshIcons();
  }
}

if (requireAuth()) {
  initAppShell({
    activeNav: 'dashboard',
    onHouseholdChange: () => {
      cachedShoppingListId = null;
      loadDashboard();
    },
    onDemoSeeded: () => {
      cachedShoppingListId = null;
      loadDashboard();
    },
  });
  loadDashboard();
}
