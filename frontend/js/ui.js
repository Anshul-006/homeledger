/**
 * Reusable UI shell, formatters, accessible modals, toasts, skeletons, and empty states.
 */

import { api } from './api.js';
import {
  getActiveHousehold,
  getCurrencySymbol,
  getCurrentUser,
  getHouseholds,
  logout,
  setActiveHouseholdId,
} from './auth.js';

const NAV_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html', icon: 'layout-dashboard' },
  { key: 'inventory', label: 'Inventory Vault', href: 'inventory.html', icon: 'package' },
  { key: 'rooms', label: 'Rooms & Categories', href: 'settings.html?tab=rooms', icon: 'door-open' },
  { key: 'shopping', label: 'Shopping List', href: 'shopping-lists.html', icon: 'shopping-cart' },
  { key: 'expenses', label: 'Purchases & Splits', href: 'expenses.html', icon: 'receipt' },
  { key: 'budgets', label: 'Monthly Budgets', href: 'budgets.html', icon: 'wallet' },
  { key: 'analytics', label: 'Reports & Analytics', href: 'reports.html', icon: 'bar-chart-3' },
  { key: 'settings', label: 'Household & Settings', href: 'settings.html', icon: 'settings' },
];

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatCurrency(amount, symbolOverride = null) {
  const symbol = symbolOverride || getCurrencySymbol();
  const num = Number(amount || 0);
  const safeNum = Number.isFinite(num) ? num : 0;
  const locale = symbol === '₹' ? 'en-IN' : symbol === '€' ? 'en-IE' : 'en-US';
  const absFormatted = Math.abs(safeNum).toLocaleString(locale, {
    minimumFractionDigits: Math.abs(safeNum % 1) > 0.001 ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return safeNum < 0 ? `-${symbol}${absFormatted}` : `${symbol}${absFormatted}`;
}

export function formatNumber(value, maxDecimals = 2) {
  const num = Number(value || 0);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  });
}

export function formatDate(dateStr) {
  if (!dateStr) return '—';
  const parsed = new Date(dateStr.includes('T') ? dateStr : `${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return String(dateStr);
  return parsed.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatRelativeDays(days) {
  if (days === null || days === undefined) return '';
  if (days < 0) return `${Math.abs(days)}d ago`;
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return `In ${days}d`;
}

export function refreshIcons() {
  if (typeof window !== 'undefined' && window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }
}

/* --- Slide-in Toast Notifications --- */
function ensureToastContainer() {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }
  return container;
}

export function showToast(message, type = 'info', duration = 3800) {
  const container = ensureToastContainer();
  const toast = document.createElement('div');
  const normalizedType = ['success', 'warning', 'error', 'info'].includes(type) ? type : 'info';
  toast.className = `toast toast-${normalizedType}`;

  const iconMap = {
    success: 'check-circle-2',
    warning: 'alert-triangle',
    error: 'alert-circle',
    info: 'info',
  };
  const colorMap = {
    success: 'var(--success)',
    warning: 'var(--warning)',
    error: 'var(--danger)',
    info: 'var(--primary)',
  };

  toast.innerHTML = `
    <span class="toast-icon" style="color:${colorMap[normalizedType]}">
      <i data-lucide="${iconMap[normalizedType]}" style="width:18px;height:18px"></i>
    </span>
    <span class="toast-message">${escapeHtml(message)}</span>
    <button type="button" class="toast-close" aria-label="Dismiss notification">
      <i data-lucide="x" style="width:15px;height:15px"></i>
    </button>
  `;

  const removeToast = () => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(16px)';
    toast.style.transition = 'all 160ms ease';
    setTimeout(() => toast.remove(), 170);
  };

  toast.querySelector('.toast-close').addEventListener('click', removeToast);
  container.appendChild(toast);
  refreshIcons();

  if (duration > 0) {
    setTimeout(removeToast, duration);
  }
}

/* --- Accessible Modal Manager --- */
let activeModalOnClose = null;
let previousFocusedElement = null;

function ensureModalRoot() {
  let backdrop = document.getElementById('app-modal-backdrop');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.id = 'app-modal-backdrop';
    backdrop.className = 'modal-backdrop hidden';
    backdrop.innerHTML = `
      <div class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="app-modal-title">
        <div class="modal-header">
          <h3 class="modal-title" id="app-modal-title"></h3>
          <button type="button" class="btn btn-ghost btn-icon" id="app-modal-close-btn" aria-label="Close dialog">
            <i data-lucide="x"></i>
          </button>
        </div>
        <div class="modal-body" id="app-modal-body"></div>
        <div class="modal-footer hidden" id="app-modal-footer"></div>
      </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        closeModal();
      }
    });
    backdrop.querySelector('#app-modal-close-btn').addEventListener('click', closeModal);
  }
  return backdrop;
}

export function openModal({
  title,
  bodyHtml,
  footerHtml = '',
  size = 'md',
  onOpen = null,
  onClose = null,
}) {
  previousFocusedElement = document.activeElement;
  const backdrop = ensureModalRoot();
  const dialog = backdrop.querySelector('.modal-dialog');
  const titleEl = backdrop.querySelector('#app-modal-title');
  const bodyEl = backdrop.querySelector('#app-modal-body');
  const footerEl = backdrop.querySelector('#app-modal-footer');

  dialog.className = `modal-dialog ${size === 'lg' ? 'lg' : size === 'sm' ? 'sm' : ''}`.trim();
  titleEl.textContent = title;
  bodyEl.innerHTML = bodyHtml;

  if (footerHtml) {
    footerEl.innerHTML = footerHtml;
    footerEl.classList.remove('hidden');
  } else {
    footerEl.innerHTML = '';
    footerEl.classList.add('hidden');
  }

  activeModalOnClose = onClose;
  backdrop.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  refreshIcons();

  const firstInput = bodyEl.querySelector('input, select, textarea, button');
  if (firstInput) {
    setTimeout(() => firstInput.focus(), 20);
  }

  if (typeof onOpen === 'function') {
    onOpen({ backdrop, dialog, bodyEl, footerEl });
  }
}

export function closeModal() {
  const backdrop = document.getElementById('app-modal-backdrop');
  if (!backdrop || backdrop.classList.contains('hidden')) return;

  backdrop.classList.add('hidden');
  document.body.style.overflow = '';

  if (typeof activeModalOnClose === 'function') {
    activeModalOnClose();
  }
  activeModalOnClose = null;

  if (previousFocusedElement && typeof previousFocusedElement.focus === 'function') {
    previousFocusedElement.focus();
  }
}

/* --- Skeleton & Empty States --- */
export function renderSkeletonCards(count = 4) {
  return Array.from({ length: count })
    .map(
      () => `
      <div class="kpi-card">
        <div class="skeleton skeleton-line short"></div>
        <div class="skeleton skeleton-line lg"></div>
        <div class="skeleton skeleton-line" style="width:70%;margin-bottom:0"></div>
      </div>`
    )
    .join('');
}

export function renderSkeletonTable(rows = 5) {
  return `
    <div class="card">
      <div class="card-body">
        ${Array.from({ length: rows })
          .map(
            () => `<div class="skeleton skeleton-line" style="height:18px;margin-bottom:14px"></div>`
          )
          .join('')}
      </div>
    </div>
  `;
}

export function renderEmptyState({
  icon = 'inbox',
  title = 'Nothing here yet',
  description = 'Get started by adding your first item.',
  ctaLabel = '',
  ctaId = '',
}) {
  return `
    <div class="empty-state">
      <div class="empty-state-illustration">
        <i data-lucide="${escapeHtml(icon)}" style="width:28px;height:28px"></i>
      </div>
      <div class="empty-state-title">${escapeHtml(title)}</div>
      <p class="empty-state-desc">${escapeHtml(description)}</p>
      ${
        ctaLabel
          ? `<button type="button" class="btn btn-primary" ${ctaId ? `id="${escapeHtml(ctaId)}"` : ''}>
               <i data-lucide="plus"></i>
               <span>${escapeHtml(ctaLabel)}</span>
             </button>`
          : ''
      }
    </div>
  `;
}

/* --- Notifications Popover Loader --- */
export async function loadHeaderNotifications() {
  const badge = document.getElementById('notif-unread-badge');
  const listEl = document.getElementById('notif-popover-list');
  if (!badge || !listEl) return;

  try {
    const notifications = await api.get('/api/v1/notifications');
    const unread = notifications.filter((n) => !n.is_read);

    if (unread.length > 0) {
      badge.textContent = unread.length > 99 ? '99+' : String(unread.length);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    if (!notifications.length) {
      listEl.innerHTML = `
        <div style="padding:28px 16px;text-align:center;color:var(--text-muted);font-size:13px">
          You're all caught up — no active alerts.
        </div>`;
      return;
    }

    listEl.innerHTML = notifications
      .slice(0, 15)
      .map(
        (n) => `
        <div class="notif-item ${n.is_read ? '' : 'unread'}" data-notif-id="${n.id}">
          <div style="margin-top:2px;color:${
            n.notification_type.includes('EXCEEDED') || n.notification_type.includes('OUT_OF_STOCK') || n.notification_type === 'EXPIRED'
              ? 'var(--danger)'
              : 'var(--warning)'
          }">
            <i data-lucide="bell-ring" style="width:16px;height:16px"></i>
          </div>
          <div style="min-width:0;flex:1">
            <div class="notif-item-title">${escapeHtml(n.title)}</div>
            <div class="notif-item-msg">${escapeHtml(n.message)}</div>
          </div>
        </div>`
      )
      .join('');

    listEl.querySelectorAll('.notif-item.unread').forEach((el) => {
      el.addEventListener('click', async () => {
        const id = el.getAttribute('data-notif-id');
        try {
          await api.patch(`/api/v1/notifications/${id}/read`);
          await loadHeaderNotifications();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    refreshIcons();
  } catch {
    // Silent fallback if header notifications fail transiently
  }
}

/* --- Responsive Application Shell --- */
export function initAppShell(options = {}) {
  const {
    activeNav = 'dashboard',
    searchPlaceholder = 'Search items, brands, barcodes...',
    onSearch = null,
    onHouseholdChange = null,
    onQuickAddPurchase = null,
    onDemoSeeded = null,
  } = options;

  const user = getCurrentUser() || { full_name: 'Member', email: '' };
  const households = getHouseholds();
  const activeHousehold = getActiveHousehold();
  const initials = (user.full_name || 'HL')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  const pageMain = document.getElementById('page-content');
  const existingMainHtml = pageMain ? pageMain.innerHTML : '';

  const shellRoot = document.getElementById('app-shell');
  if (!shellRoot) return;

  shellRoot.className = 'app-shell';
  shellRoot.innerHTML = `
    <div class="sidebar-backdrop" id="sidebar-backdrop"></div>

    <aside class="sidebar" id="app-sidebar" aria-label="Primary navigation">
      <div class="sidebar-brand">
        <a href="dashboard.html" class="brand-lockup">
          <span class="brand-mark" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 10.5L12 3l9 7.5"></path>
              <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"></path>
              <path d="M9 21v-7h6v7"></path>
            </svg>
          </span>
          <div>
            <div class="brand-title">HomeLedger</div>
            <div class="brand-subtitle">Smart Home &amp; Budget</div>
          </div>
        </a>
        <button type="button" class="btn btn-ghost btn-icon sidebar-close-btn" id="sidebar-close-btn" aria-label="Close navigation">
          <i data-lucide="x"></i>
        </button>
      </div>

      <div class="sidebar-household">
        <label class="household-label" for="household-switcher">Active Household</label>
        <select id="household-switcher" class="household-select">
          ${households
            .map(
              (h) => `
              <option value="${h.id}" ${activeHousehold && Number(h.id) === Number(activeHousehold.id) ? 'selected' : ''}>
                ${escapeHtml(h.name)} (${escapeHtml(h.currency_symbol)})
              </option>`
            )
            .join('')}
        </select>
      </div>

      <nav class="sidebar-nav">
        <div class="nav-section-label">Workspace</div>
        ${NAV_ITEMS.map(
          (item) => `
          <a href="${item.href}" class="nav-link ${activeNav === item.key ? 'active' : ''}">
            <i data-lucide="${item.icon}"></i>
            <span>${escapeHtml(item.label)}</span>
          </a>`
        ).join('')}
      </nav>

      <div class="sidebar-footer">
        <button type="button" class="btn btn-soft demo-seed-btn" id="seed-demo-btn">
          <i data-lucide="sparkles"></i>
          <span>Load Demo Data</span>
        </button>

        <div class="user-card">
          <div class="user-card-info">
            <span class="user-avatar">${escapeHtml(initials || 'HL')}</span>
            <div class="user-meta">
              <div class="user-name">${escapeHtml(user.full_name)}</div>
              <div class="user-role">${escapeHtml(activeHousehold?.role || 'MEMBER')}</div>
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-icon" id="logout-btn" title="Sign out" aria-label="Sign out">
            <i data-lucide="log-out"></i>
          </button>
        </div>
      </div>
    </aside>

    <div class="main-wrapper">
      <header class="top-header">
        <div class="header-left">
          <button type="button" class="btn btn-secondary btn-icon menu-toggle-btn" id="menu-toggle-btn" aria-label="Open navigation">
            <i data-lucide="menu"></i>
          </button>

          <div class="header-search">
            <i data-lucide="search" class="header-search-icon"></i>
            <input
              type="search"
              id="global-search-input"
              class="header-search-input"
              placeholder="${escapeHtml(searchPlaceholder)}"
              autocomplete="off"
            />
            <span class="search-kbd">/</span>
          </div>
        </div>

        <div class="header-actions">
          <button type="button" class="btn btn-primary header-purchase-btn" id="header-add-purchase-btn">
            <i data-lucide="plus"></i>
            <span class="header-purchase-label">Record Purchase</span>
          </button>

          <div class="notif-wrapper">
            <button type="button" class="notif-bell-btn" id="notif-bell-btn" aria-label="Notifications" aria-expanded="false">
              <i data-lucide="bell" style="width:18px;height:18px"></i>
              <span class="notif-badge hidden" id="notif-unread-badge">0</span>
            </button>

            <div class="notif-popover hidden" id="notif-popover" role="region" aria-label="Household Alerts">
              <div class="notif-popover-header">
                <strong style="font-size:13.5px">Alerts &amp; Reminders</strong>
                <button type="button" class="btn btn-ghost btn-sm" id="notif-read-all-btn">Mark all read</button>
              </div>
              <div class="notif-popover-list" id="notif-popover-list"></div>
            </div>
          </div>
        </div>
      </header>

      <main class="page-content" id="page-content">
        ${existingMainHtml}
      </main>
    </div>

    <nav class="mobile-bottom-nav" aria-label="Mobile quick navigation">
      <a href="dashboard.html" class="bottom-nav-item ${activeNav === 'dashboard' ? 'active' : ''}">
        <i data-lucide="layout-dashboard"></i>
        <span>Dashboard</span>
      </a>
      <a href="inventory.html" class="bottom-nav-item ${activeNav === 'inventory' ? 'active' : ''}">
        <i data-lucide="package"></i>
        <span>Inventory</span>
      </a>
      <button type="button" class="bottom-nav-item bottom-nav-add" id="mobile-add-btn" aria-label="Record Purchase">
        <span class="bottom-nav-add-pill">
          <i data-lucide="plus" style="width:18px;height:18px"></i>
        </span>
        <span class="bottom-nav-add-label">Add</span>
      </button>
      <a href="shopping-lists.html" class="bottom-nav-item ${activeNav === 'shopping' ? 'active' : ''}">
        <i data-lucide="shopping-cart"></i>
        <span>Shopping</span>
      </a>
      <a href="budgets.html" class="bottom-nav-item ${activeNav === 'budgets' ? 'active' : ''}">
        <i data-lucide="wallet"></i>
        <span>Budget</span>
      </a>
    </nav>
  `;

  // Wire Sidebar Drawer (Tablet / Mobile)
  const sidebar = document.getElementById('app-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const closeDrawer = () => {
    sidebar.classList.remove('open');
    backdrop.classList.remove('open');
  };
  document.getElementById('menu-toggle-btn').addEventListener('click', () => {
    sidebar.classList.add('open');
    backdrop.classList.add('open');
  });
  document.getElementById('sidebar-close-btn').addEventListener('click', closeDrawer);
  backdrop.addEventListener('click', closeDrawer);

  // Wire Household Switcher
  const switcher = document.getElementById('household-switcher');
  if (switcher) {
    switcher.addEventListener('change', () => {
      setActiveHouseholdId(switcher.value);
      if (typeof onHouseholdChange === 'function') {
        onHouseholdChange(Number(switcher.value));
      } else {
        window.location.reload();
      }
    });
  }

  // Wire Logout
  document.getElementById('logout-btn').addEventListener('click', logout);

  // Wire Quick Search
  const searchInput = document.getElementById('global-search-input');
  searchInput.addEventListener('input', (e) => {
    if (typeof onSearch === 'function') {
      onSearch(e.target.value);
    }
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && typeof onSearch !== 'function') {
      const q = encodeURIComponent(searchInput.value.trim());
      window.location.href = q ? `inventory.html?search=${q}` : 'inventory.html';
    }
  });

  // Wire + Record Purchase CTA (Header & Mobile)
  const triggerAddPurchase = () => {
    if (typeof onQuickAddPurchase === 'function') {
      onQuickAddPurchase();
    } else {
      window.location.href = 'expenses.html?action=new-purchase';
    }
  };
  document.getElementById('header-add-purchase-btn').addEventListener('click', triggerAddPurchase);
  document.getElementById('mobile-add-btn').addEventListener('click', triggerAddPurchase);

  // Wire Notification Popover
  const bellBtn = document.getElementById('notif-bell-btn');
  const popover = document.getElementById('notif-popover');
  bellBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = popover.classList.toggle('hidden');
    bellBtn.setAttribute('aria-expanded', String(!isHidden));
    if (!isHidden) {
      loadHeaderNotifications();
    }
  });
  document.getElementById('notif-read-all-btn').addEventListener('click', async () => {
    try {
      await api.post('/api/v1/notifications/read-all');
      await loadHeaderNotifications();
      showToast('All alerts marked as read', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.addEventListener('click', (e) => {
    if (!popover.classList.contains('hidden') && !popover.contains(e.target) && e.target !== bellBtn) {
      popover.classList.add('hidden');
      bellBtn.setAttribute('aria-expanded', 'false');
    }
  });

  // Wire Demo Data Seeder
  const demoBtn = document.getElementById('seed-demo-btn');
  demoBtn.addEventListener('click', async () => {
    demoBtn.disabled = true;
    const labelSpan = demoBtn.querySelector('span');
    const prevText = labelSpan.textContent;
    labelSpan.textContent = 'Seeding...';
    try {
      const res = await api.post('/api/v1/households/seed-demo');
      showToast(
        res.items_created > 0
          ? `Loaded ${res.items_created} demo items, budgets & trends!`
          : 'Demo dataset is already loaded for this household.',
        'success'
      );
      if (typeof onDemoSeeded === 'function') {
        onDemoSeeded(res);
      } else {
        setTimeout(() => window.location.reload(), 550);
      }
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      demoBtn.disabled = false;
      labelSpan.textContent = prevText;
    }
  });

  // Global keyboard shortcuts ('/' for search, 'Escape' for modal/popover/drawer)
  document.addEventListener('keydown', (e) => {
    if (
      e.key === '/' &&
      document.activeElement &&
      !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
    ) {
      e.preventDefault();
      searchInput.focus();
    } else if (e.key === 'Escape') {
      closeModal();
      popover.classList.add('hidden');
      closeDrawer();
    }
  });

  refreshIcons();
  loadHeaderNotifications();
}
