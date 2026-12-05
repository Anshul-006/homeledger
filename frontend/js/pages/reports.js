/**
 * Visual Analytics Reports page controller: 3 Chart.js charts, Price Hike Table & CSV Export.
 */

import { api } from '../api.js';
import { getCurrencySymbol, requireAuth } from '../auth.js';
import {
  escapeHtml,
  formatCurrency,
  formatDate,
  initAppShell,
  refreshIcons,
  renderEmptyState,
  renderSkeletonCards,
  renderSkeletonTable,
  showToast,
} from '../ui.js';

const now = new Date();
const reportState = {
  year: now.getFullYear(),
  month: now.getMonth() + 1,
  data: null,
};

let trendChart = null;
let categoryChart = null;
let roomChart = null;

function destroyCharts() {
  [trendChart, categoryChart, roomChart].forEach((c) => {
    if (c && typeof c.destroy === 'function') c.destroy();
  });
  trendChart = null;
  categoryChart = null;
  roomChart = null;
}

function csvEscape(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function exportAnalyticsCsv() {
  if (!reportState.data) {
    showToast('Report data is not loaded yet.', 'warning');
    return;
  }
  const d = reportState.data;
  const rows = [];

  rows.push(['HomeLedger Analytics Report', `${d.year}-${String(d.month).padStart(2, '0')}`]);
  rows.push([]);

  rows.push(['--- 6-Month Planned vs Actual Trend ---']);
  rows.push(['Month', 'Planned Budget', 'Actual Spent']);
  for (const pt of d.monthly_trend || []) {
    rows.push([pt.label, pt.planned_budget, pt.actual_spent]);
  }
  rows.push([]);

  rows.push(['--- Category-Wise Spending ---']);
  rows.push(['Category', 'Allocated', 'Spent', 'Share %']);
  for (const c of d.category_spending || []) {
    rows.push([c.category_name, c.allocated, c.spent, c.percentage]);
  }
  rows.push([]);

  rows.push(['--- Room-Wise Asset Valuation ---']);
  rows.push(['Room', 'Active Items', 'Total Asset Value']);
  for (const r of d.room_valuation || []) {
    rows.push([r.room_name, r.item_count, r.total_value]);
  }
  rows.push([]);

  rows.push(['--- Price Hike Alerts ---']);
  rows.push(['Item', 'Unit', 'Previous Price', 'Latest Price', 'Increase', 'Increase %', 'Recorded At']);
  for (const h of d.top_price_hikes || []) {
    rows.push([
      h.item_name,
      h.unit,
      h.previous_price,
      h.latest_price,
      h.price_increase,
      h.pct_increase,
      h.last_recorded_at,
    ]);
  }

  const csvContent = rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `homeledger-report-${d.year}-${String(d.month).padStart(2, '0')}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast('Exported CSV analytics report!', 'success');
}

function renderCharts(data, cur) {
  if (!window.Chart) return;
  destroyCharts();

  // 1. 6-Month Planned vs Actual Spending Trend (Grouped Bar + Line Overlay)
  const trendCanvas = document.getElementById('rep-trend-chart');
  if (trendCanvas && data.monthly_trend?.length) {
    trendChart = new window.Chart(trendCanvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: data.monthly_trend.map((m) => m.label),
        datasets: [
          {
            label: 'Planned Budget',
            data: data.monthly_trend.map((m) => Number(m.planned_budget)),
            backgroundColor: '#CBD5E1',
            borderRadius: 6,
            barPercentage: 0.72,
          },
          {
            label: 'Actual Spent',
            data: data.monthly_trend.map((m) => Number(m.actual_spent)),
            backgroundColor: '#0F766E',
            borderRadius: 6,
            barPercentage: 0.72,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'top', align: 'end' },
          tooltip: {
            callbacks: {
              label: (ctx) => ` ${ctx.dataset.label}: ${formatCurrency(ctx.raw, cur)}`,
            },
          },
        },
        scales: {
          y: {
            beginAtZero: true,
            grid: { color: '#F1F5F9' },
            ticks: {
              callback: (v) => formatCurrency(v, cur),
            },
          },
          x: {
            grid: { display: false },
          },
        },
      },
    });
  }

  // 2. Category-Wise Expense Distribution Donut
  const catCanvas = document.getElementById('rep-category-chart');
  const catLegend = document.getElementById('rep-category-legend');
  const nonZeroCats = (data.category_spending || []).filter((c) => Number(c.spent) > 0);
  if (catCanvas && catLegend) {
    if (!nonZeroCats.length) {
      catCanvas.parentElement.innerHTML = renderEmptyState({
        icon: 'pie-chart',
        title: 'No spending in selected month',
        description: 'Select another month or record purchases to view category breakdown.',
      });
      catLegend.innerHTML = '';
    } else {
      categoryChart = new window.Chart(catCanvas.getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: nonZeroCats.map((c) => c.category_name),
          datasets: [
            {
              data: nonZeroCats.map((c) => Number(c.spent)),
              backgroundColor: nonZeroCats.map((c) => c.color_hex || '#0F766E'),
              borderColor: '#FFFFFF',
              borderWidth: 2,
              hoverOffset: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '66%',
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (ctx) => ` ${ctx.label}: ${formatCurrency(ctx.raw, cur)}`,
              },
            },
          },
        },
      });

      catLegend.innerHTML = nonZeroCats
        .map(
          (c) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 0;font-size:13px">
            <span style="display:inline-flex;align-items:center;gap:8px;min-width:0">
              <span style="width:10px;height:10px;border-radius:3px;background:${escapeHtml(c.color_hex)};flex-shrink:0"></span>
              <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(c.category_name)}</span>
            </span>
            <span class="tabular-nums" style="font-weight:600">
              ${formatCurrency(c.spent, cur)} <span style="color:var(--text-muted)">(${Number(c.percentage).toFixed(0)}%)</span>
            </span>
          </div>`
        )
        .join('');
    }
  }

  // 3. Room-Wise Household Asset Valuation (Horizontal Bar Chart)
  const roomCanvas = document.getElementById('rep-room-chart');
  const rooms = data.room_valuation || [];
  if (roomCanvas) {
    if (!rooms.length) {
      roomCanvas.parentElement.innerHTML = renderEmptyState({
        icon: 'door-open',
        title: 'No room valuations yet',
        description: 'Add inventory items with purchase prices or estimated values to see room breakdown.',
      });
    } else {
      roomChart = new window.Chart(roomCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: rooms.map((r) => `${r.room_name} (${r.item_count})`),
          datasets: [
            {
              label: 'Asset Valuation',
              data: rooms.map((r) => Number(r.total_value)),
              backgroundColor: '#4F46E5',
              borderRadius: 6,
              barThickness: 22,
            },
          ],
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (ctx) => ` Valuation: ${formatCurrency(ctx.raw, cur)}`,
              },
            },
          },
          scales: {
            x: {
              beginAtZero: true,
              grid: { color: '#F1F5F9' },
              ticks: {
                callback: (v) => formatCurrency(v, cur),
              },
            },
            y: {
              grid: { display: false },
            },
          },
        },
      });
    }
  }
}

function renderLoading() {
  const container = document.getElementById('page-content');
  if (!container) return;
  container.innerHTML = `
    <div class="kpi-grid">${renderSkeletonCards(3)}</div>
    ${renderSkeletonTable(5)}
  `;
}

async function loadReportsPage() {
  renderLoading();
  const cur = getCurrencySymbol();
  const monthVal = `${reportState.year}-${String(reportState.month).padStart(2, '0')}`;

  try {
    const data = await api.get(
      `/api/v1/reports/analytics?year=${reportState.year}&month=${reportState.month}`
    );
    reportState.data = data;

    const total6MoActual = (data.monthly_trend || []).reduce(
      (sum, m) => sum + Number(m.actual_spent || 0),
      0
    );
    const totalVault = (data.room_valuation || []).reduce(
      (sum, r) => sum + Number(r.total_value || 0),
      0
    );

    const container = document.getElementById('page-content');
    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Analytics &amp; Financial Reports</h1>
          <p class="page-subtitle">6-month planned vs. actual spend, category distribution, asset valuation, and price inflation alerts.</p>
        </div>
        <div class="page-actions">
          <input
            type="month"
            id="rep-month-picker"
            class="form-control tabular-nums"
            style="width:165px;height:38px"
            value="${monthVal}"
          />
          <button type="button" class="btn btn-primary" id="rep-export-csv-btn">
            <i data-lucide="download"></i>
            <span>Export CSV Report</span>
          </button>
        </div>
      </div>

      <!-- Summary Strip -->
      <section class="kpi-grid" style="grid-template-columns:repeat(3,minmax(0,1fr))">
        <div class="kpi-card">
          <span class="kpi-label">6-Month Cumulative Spend</span>
          <div class="kpi-value">${formatCurrency(total6MoActual, cur)}</div>
          <span style="font-size:12.5px;color:var(--text-secondary)">Trailing 6 months</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Total Room Asset Valuation</span>
          <div class="kpi-value">${formatCurrency(totalVault, cur)}</div>
          <span style="font-size:12.5px;color:var(--text-secondary)">Across ${(data.room_valuation || []).length} rooms</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Price Hike Alerts</span>
          <div class="kpi-value" style="color:${(data.top_price_hikes || []).length ? 'var(--danger)' : 'var(--text-main)'}">
            ${(data.top_price_hikes || []).length}
          </div>
          <span style="font-size:12.5px;color:var(--text-secondary)">Items costing more than last purchase</span>
        </div>
      </section>

      <!-- Chart 1: 6-Month Planned vs Actual Trend -->
      <section class="card" style="margin-bottom:24px">
        <div class="card-header">
          <div>
            <h2 class="card-title">6-Month Planned vs. Actual Spending Trend</h2>
            <div class="card-subtitle">Monthly household budget caps compared against actual recorded spending</div>
          </div>
        </div>
        <div class="card-body">
          <div class="chart-canvas-wrap" style="height:280px">
            <canvas id="rep-trend-chart"></canvas>
          </div>
        </div>
      </section>

      <!-- Chart 2 & 3: Category Donut & Room Valuation Horizontal Bar -->
      <section class="grid-2" style="margin-bottom:24px">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Category-Wise Expense Distribution</h2>
              <div class="card-subtitle">Breakdown for ${escapeHtml(monthVal)}</div>
            </div>
          </div>
          <div class="card-body">
            <div class="chart-canvas-wrap" style="height:230px">
              <canvas id="rep-category-chart"></canvas>
            </div>
            <div id="rep-category-legend" style="margin-top:14px"></div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Room-Wise Asset Valuation</h2>
              <div class="card-subtitle">Estimated value of tracked appliances &amp; stock per room</div>
            </div>
          </div>
          <div class="card-body">
            <div class="chart-canvas-wrap" style="height:290px">
              <canvas id="rep-room-chart"></canvas>
            </div>
          </div>
        </div>
      </section>

      <!-- Price Hike Alert Table -->
      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Price Hike Alert Table</h2>
            <div class="card-subtitle">Items whose latest unit price increased compared to their previous purchase snapshot</div>
          </div>
          <span class="badge ${(data.top_price_hikes || []).length ? 'badge-danger' : 'badge-success'}">
            ${(data.top_price_hikes || []).length} tracked hike(s)
          </span>
        </div>
        ${
          !(data.top_price_hikes || []).length
            ? `<div class="card-body">
                 ${renderEmptyState({
                   icon: 'trending-up',
                   title: 'No price hikes detected yet',
                   description: 'When an item is purchased multiple times at a higher unit price, inflation alerts appear here automatically.',
                 })}
               </div>`
            : `<div class="table-wrap">
                 <table class="data-table mobile-stack-table">
                   <thead>
                     <tr>
                       <th>Item</th>
                       <th class="text-right">Previous Price</th>
                       <th class="text-right">Latest Price</th>
                       <th class="text-right">Increase</th>
                       <th class="text-right">Hike %</th>
                       <th class="text-right">Last Recorded</th>
                     </tr>
                   </thead>
                   <tbody>
                     ${data.top_price_hikes
                       .map(
                         (h) => `
                       <tr>
                         <td data-label="Item">
                           <a href="inventory.html?search=${encodeURIComponent(h.item_name)}" style="font-weight:700;color:var(--primary)">
                             ${escapeHtml(h.item_name)}
                           </a>
                           <span style="font-size:12px;color:var(--text-muted)"> / ${escapeHtml(h.unit)}</span>
                         </td>
                         <td data-label="Previous Price" class="text-right tabular-nums">${formatCurrency(h.previous_price, cur)}</td>
                         <td data-label="Latest Price" class="text-right tabular-nums" style="font-weight:700">${formatCurrency(h.latest_price, cur)}</td>
                         <td data-label="Increase" class="text-right tabular-nums" style="color:var(--danger);font-weight:600">
                           +${formatCurrency(h.price_increase, cur)}
                         </td>
                         <td data-label="Hike %" class="text-right">
                           <span class="badge badge-danger tabular-nums">+${Number(h.pct_increase).toFixed(1)}%</span>
                         </td>
                         <td data-label="Last Recorded" class="text-right" style="color:var(--text-secondary)">
                           ${formatDate(h.last_recorded_at)}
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

    document.getElementById('rep-month-picker').addEventListener('change', (e) => {
      const [y, m] = e.target.value.split('-').map(Number);
      if (y && m) {
        reportState.year = y;
        reportState.month = m;
        loadReportsPage();
      }
    });
    document.getElementById('rep-export-csv-btn').addEventListener('click', exportAnalyticsCsv);

    renderCharts(data, cur);
    refreshIcons();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

if (requireAuth()) {
  initAppShell({
    activeNav: 'analytics',
    onHouseholdChange: loadReportsPage,
    onDemoSeeded: loadReportsPage,
  });
  loadReportsPage();
}
