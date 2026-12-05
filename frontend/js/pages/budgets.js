/**
 * Monthly & Category Budgets page controller.
 */

import { api } from '../api.js';
import { getCurrencySymbol, requireAuth } from '../auth.js';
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

const now = new Date();
const budgetState = {
  year: now.getFullYear(),
  month: now.getMonth() + 1,
  summary: null,
};

function getBarColorClass(pct) {
  const num = Number(pct || 0);
  if (num >= 100) return 'danger';
  if (num >= 80) return 'warning';
  return 'success';
}

function getStatusBadgeHtml(pct, hasAllocation = true) {
  if (!hasAllocation) {
    return `<span class="badge badge-neutral">Unallocated</span>`;
  }
  const num = Number(pct || 0);
  if (num >= 100) {
    return `<span class="badge badge-danger"><span class="badge-dot"></span>Over Budget</span>`;
  }
  if (num >= 80) {
    return `<span class="badge badge-warning"><span class="badge-dot"></span>Near Limit</span>`;
  }
  return `<span class="badge badge-success"><span class="badge-dot"></span>On Track</span>`;
}

function formatMonthValue(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function shiftMonth(delta) {
  const total = budgetState.year * 12 + (budgetState.month - 1) + delta;
  budgetState.year = Math.floor(total / 12);
  budgetState.month = (total % 12) + 1;
  loadBudgetPage();
}

function renderLoading() {
  const container = document.getElementById('page-content');
  if (!container) return;
  container.innerHTML = `
    <div class="kpi-grid">${renderSkeletonCards(4)}</div>
    ${renderSkeletonTable(4)}
  `;
}

function openEditBudgetModal(summary) {
  const cur = getCurrencySymbol();
  const categories = summary.categories || [];
  const monthLabel = new Date(budgetState.year, budgetState.month - 1, 1).toLocaleDateString(
    'en-IN',
    { month: 'long', year: 'numeric' }
  );

  openModal({
    title: `Edit Budget — ${monthLabel}`,
    size: 'lg',
    bodyHtml: `
      <form id="budget-edit-form" novalidate>
        <div class="form-grid" style="margin-bottom:16px">
          <div class="form-group">
            <label class="form-label" for="be-total-limit">Overall Monthly Cap (${escapeHtml(cur)}) *</label>
            <input
              type="number"
              id="be-total-limit"
              class="form-control tabular-nums"
              step="0.01"
              min="0"
              required
              value="${Number(summary.total_limit || 0)}"
            />
          </div>
          <div class="form-group">
            <label class="form-label" for="be-notes">Budget Notes</label>
            <input
              type="text"
              id="be-notes"
              class="form-control"
              placeholder="e.g. Festival month or strict savings goal"
              value="${escapeHtml(summary.notes || '')}"
            />
          </div>
        </div>

        <div class="divider"></div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap">
          <div>
            <h4 style="font-size:14px">Category Allocations</h4>
            <p style="font-size:12px;color:var(--text-secondary)">Assign spending limits per category for early 80% warnings.</p>
          </div>
          <span class="badge badge-primary tabular-nums" id="be-alloc-sum-pill">Allocated: ${formatCurrency(0, cur)}</span>
        </div>

        <div style="display:flex;flex-direction:column;gap:10px">
          ${categories
            .map(
              (c) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border:1px solid var(--border-light);border-radius:var(--radius-sm);background:var(--bg-canvas)">
                <div style="display:flex;align-items:center;gap:8px;min-width:0">
                  <span style="width:10px;height:10px;border-radius:3px;background:${escapeHtml(c.color_hex)};flex-shrink:0"></span>
                  <div>
                    <div style="font-weight:600;font-size:13.5px">${escapeHtml(c.category_name)}</div>
                    <div style="font-size:11.5px;color:var(--text-muted)" class="tabular-nums">
                      Spent this month: ${formatCurrency(c.spent, cur)}
                    </div>
                  </div>
                </div>
                <div style="width:160px;flex-shrink:0">
                  <input
                    type="number"
                    class="form-control tabular-nums be-cat-input"
                    data-category-id="${c.category_id}"
                    step="0.01"
                    min="0"
                    value="${Number(c.allocated || 0)}"
                  />
                </div>
              </div>`
            )
            .join('')}
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="be-cancel-btn">Cancel</button>
      <button type="submit" form="budget-edit-form" class="btn btn-primary" id="be-save-btn">Save Budget</button>
    `,
    onOpen: () => {
      const catInputs = Array.from(document.querySelectorAll('.be-cat-input'));
      const sumPill = document.getElementById('be-alloc-sum-pill');
      const totalInput = document.getElementById('be-total-limit');

      const updateAllocSum = () => {
        const allocSum = catInputs.reduce((acc, inp) => acc + Number(inp.value || 0), 0);
        const cap = Number(totalInput.value || 0);
        sumPill.textContent = `Allocated: ${formatCurrency(allocSum, cur)} / ${formatCurrency(cap, cur)}`;
        if (cap > 0 && allocSum > cap) {
          sumPill.className = 'badge badge-warning tabular-nums';
        } else {
          sumPill.className = 'badge badge-primary tabular-nums';
        }
      };
      catInputs.forEach((inp) => inp.addEventListener('input', updateAllocSum));
      totalInput.addEventListener('input', updateAllocSum);
      updateAllocSum();

      document.getElementById('be-cancel-btn').addEventListener('click', closeModal);

      document.getElementById('budget-edit-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const saveBtn = document.getElementById('be-save-btn');
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';

        const payload = {
          year: budgetState.year,
          month: budgetState.month,
          total_limit: Number(totalInput.value || 0),
          notes: document.getElementById('be-notes').value.trim() || null,
          category_allocations: catInputs.map((inp) => ({
            category_id: Number(inp.getAttribute('data-category-id')),
            allocated_amount: Number(inp.value || 0),
          })),
        };

        try {
          await api.post('/api/v1/budgets', payload);
          closeModal();
          showToast('Monthly budget updated successfully!', 'success');
          await Promise.all([loadBudgetPage(), loadHeaderNotifications()]);
        } catch (err) {
          showToast(err.message, 'error');
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Budget';
        }
      });
    },
  });
}

async function loadBudgetPage() {
  renderLoading();
  const cur = getCurrencySymbol();

  try {
    const summary = await api.get(
      `/api/v1/budgets/current?year=${budgetState.year}&month=${budgetState.month}`
    );
    budgetState.summary = summary;

    const monthLabel = new Date(budgetState.year, budgetState.month - 1, 1).toLocaleDateString(
      'en-IN',
      { month: 'long', year: 'numeric' }
    );
    const utilPct = Number(summary.utilization_pct || 0);
    const barClass = getBarColorClass(utilPct);
    const clampedPct = Math.min(100, Math.max(0, utilPct));

    const limitNum = Number(summary.total_limit || 0);
    const projectedNum = Number(summary.projected_month_end_spend || 0);
    const showProjectionWarning = summary.has_budget && limitNum > 0 && projectedNum > limitNum;

    const container = document.getElementById('page-content');
    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Monthly Budgets</h1>
          <p class="page-subtitle">Control household spending caps, burn rate, and category allocations.</p>
        </div>
        <div class="page-actions">
          <div style="display:inline-flex;align-items:center;gap:6px">
            <button type="button" class="btn btn-secondary btn-icon" id="budget-prev-month" title="Previous month" aria-label="Previous month">
              <i data-lucide="chevron-left"></i>
            </button>
            <input
              type="month"
              id="budget-month-picker"
              class="form-control tabular-nums"
              style="width:165px;height:38px"
              value="${formatMonthValue(budgetState.year, budgetState.month)}"
            />
            <button type="button" class="btn btn-secondary btn-icon" id="budget-next-month" title="Next month" aria-label="Next month">
              <i data-lucide="chevron-right"></i>
            </button>
          </div>
          <button type="button" class="btn btn-primary" id="edit-budget-btn">
            <i data-lucide="sliders-horizontal"></i>
            <span>Edit Monthly &amp; Category Budgets</span>
          </button>
        </div>
      </div>

      <!-- Overall Monthly Budget Card -->
      <section class="card" style="margin-bottom:24px">
        <div class="card-header">
          <div>
            <h2 class="card-title">${escapeHtml(monthLabel)} — Overall Budget</h2>
            <div class="card-subtitle">
              ${escapeHtml(summary.notes || (summary.has_budget ? 'Active monthly budget cap' : 'No monthly cap configured yet for this period'))}
            </div>
          </div>
          ${getStatusBadgeHtml(utilPct, summary.has_budget && limitNum > 0)}
        </div>

        <div class="card-body">
          ${
            !summary.has_budget
              ? renderEmptyState({
                  icon: 'wallet',
                  title: `No budget set for ${monthLabel}`,
                  description: `You have spent ${formatCurrency(summary.total_spent, cur)} this month. Set a monthly cap and category allocations to unlock burn-rate alerts.`,
                  ctaLabel: 'Set Monthly Budget',
                  ctaId: 'empty-set-budget-btn',
                })
              : `
                <div class="kpi-grid" style="margin-bottom:18px">
                  <div class="kpi-card" style="box-shadow:none;background:var(--bg-canvas)">
                    <span class="kpi-label">Monthly Limit</span>
                    <div class="kpi-value">${formatCurrency(summary.total_limit, cur)}</div>
                    <span style="font-size:12px;color:var(--text-muted)">Planned household cap</span>
                  </div>
                  <div class="kpi-card" style="box-shadow:none;background:var(--bg-canvas)">
                    <span class="kpi-label">Spent So Far</span>
                    <div class="kpi-value">${formatCurrency(summary.total_spent, cur)}</div>
                    <span class="tabular-nums" style="font-size:12px;color:var(--text-secondary)">${utilPct.toFixed(1)}% utilized</span>
                  </div>
                  <div class="kpi-card" style="box-shadow:none;background:var(--bg-canvas)">
                    <span class="kpi-label">Remaining Budget</span>
                    <div class="kpi-value" style="color:${Number(summary.remaining_budget) < 0 ? 'var(--danger)' : 'var(--text-main)'}">
                      ${formatCurrency(summary.remaining_budget, cur)}
                    </div>
                    <span style="font-size:12px;color:var(--text-muted)">Available to spend</span>
                  </div>
                  <div class="kpi-card" style="box-shadow:none;background:var(--bg-canvas)">
                    <span class="kpi-label">Daily Burn Rate</span>
                    <div class="kpi-value">${formatCurrency(summary.daily_burn_rate, cur)}</div>
                    <span class="tabular-nums" style="font-size:12px;color:var(--text-secondary)">
                      Projected: ${formatCurrency(summary.projected_month_end_spend, cur)}
                    </span>
                  </div>
                </div>

                <div class="progress-track lg" style="margin-bottom:8px">
                  <div class="progress-fill ${barClass}" style="width:${clampedPct}%"></div>
                </div>
                <div style="display:flex;justify-content:space-between;font-size:12.5px;color:var(--text-secondary)" class="tabular-nums">
                  <span>${formatCurrency(summary.total_spent, cur)} spent</span>
                  <span>${formatCurrency(summary.total_limit, cur)} limit</span>
                </div>

                ${
                  showProjectionWarning
                    ? `<div class="badge badge-warning" style="display:flex;width:100%;padding:12px 14px;border-radius:var(--radius-sm);margin-top:16px;white-space:normal;justify-content:flex-start;gap:10px">
                         <i data-lucide="trending-up" style="width:18px;height:18px;flex-shrink:0"></i>
                         <span>
                           <strong>Projected Month-End Overrun:</strong> At your current burn rate of
                           <strong class="tabular-nums">${formatCurrency(summary.daily_burn_rate, cur)}/day</strong>,
                           projected spending is <strong class="tabular-nums">${formatCurrency(summary.projected_month_end_spend, cur)}</strong>
                           (${formatCurrency(projectedNum - limitNum, cur)} above limit).
                         </span>
                       </div>`
                    : ''
                }
              `
          }
        </div>
      </section>

      <!-- Category-by-Category Budget Cards -->
      <section>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
          <h2 style="font-size:18px;font-weight:700">Category Allocations</h2>
          <span style="font-size:13px;color:var(--text-secondary)">${summary.categories.length} categories</span>
        </div>

        <div class="grid-3">
          ${summary.categories
            .map((cat) => {
              const alloc = Number(cat.allocated || 0);
              const spent = Number(cat.spent || 0);
              const pct = Number(cat.utilization_pct || 0);
              const catBarClass = getBarColorClass(pct);
              const clamp = Math.min(100, Math.max(0, pct));
              return `
              <article class="card">
                <div class="card-body">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px">
                    <div style="display:flex;align-items:center;gap:8px;min-width:0">
                      <span style="width:12px;height:12px;border-radius:4px;background:${escapeHtml(cat.color_hex)};flex-shrink:0"></span>
                      <h3 style="font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(cat.category_name)}</h3>
                    </div>
                    ${getStatusBadgeHtml(pct, alloc > 0)}
                  </div>

                  <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px">
                    <span class="tabular-nums" style="font-family:var(--font-heading);font-size:20px;font-weight:800">
                      ${formatCurrency(spent, cur)}
                    </span>
                    <span class="tabular-nums" style="font-size:12.5px;color:var(--text-secondary)">
                      of ${formatCurrency(alloc, cur)}
                    </span>
                  </div>

                  <div class="progress-track" style="margin-bottom:10px">
                    <div class="progress-fill ${alloc > 0 ? catBarClass : 'success'}" style="width:${alloc > 0 ? clamp : 0}%"></div>
                  </div>

                  <div style="display:flex;align-items:center;justify-content:space-between;font-size:12.5px">
                    <span class="tabular-nums" style="color:${Number(cat.remaining) < 0 && alloc > 0 ? 'var(--danger)' : 'var(--text-secondary)'};font-weight:600">
                      ${
                        alloc > 0
                          ? Number(cat.remaining) >= 0
                            ? `${formatCurrency(cat.remaining, cur)} left`
                            : `${formatCurrency(Math.abs(Number(cat.remaining)), cur)} over`
                          : 'No cap set'
                      }
                    </span>
                    <a href="expenses.html?category_id=${cat.category_id}&year=${budgetState.year}&month=${budgetState.month}" style="color:var(--primary);font-weight:600">
                      Expenses →
                    </a>
                  </div>
                </div>
              </article>`;
            })
            .join('')}
        </div>
      </section>
    `;

    document.getElementById('budget-prev-month').addEventListener('click', () => shiftMonth(-1));
    document.getElementById('budget-next-month').addEventListener('click', () => shiftMonth(1));
    document.getElementById('budget-month-picker').addEventListener('change', (e) => {
      const [y, m] = e.target.value.split('-').map(Number);
      if (y && m) {
        budgetState.year = y;
        budgetState.month = m;
        loadBudgetPage();
      }
    });
    document.getElementById('edit-budget-btn').addEventListener('click', () => openEditBudgetModal(summary));
    document.getElementById('empty-set-budget-btn')?.addEventListener('click', () => openEditBudgetModal(summary));

    refreshIcons();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

if (requireAuth()) {
  initAppShell({
    activeNav: 'budgets',
    onHouseholdChange: loadBudgetPage,
    onDemoSeeded: loadBudgetPage,
  });
  loadBudgetPage();
}
