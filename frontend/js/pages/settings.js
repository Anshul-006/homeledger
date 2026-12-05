/**
 * Household & Settings page controller: Rooms, Categories, Members, and User Profile & Currency.
 */

import { api } from '../api.js';
import {
  getActiveHousehold,
  getCurrencySymbol,
  refreshProfile,
  requireAuth,
} from '../auth.js';
import {
  closeModal,
  escapeHtml,
  formatCurrency,
  formatDate,
  initAppShell,
  openModal,
  refreshIcons,
  renderEmptyState,
  renderSkeletonTable,
  showToast,
} from '../ui.js';

let activeTab = 'rooms'; // 'rooms' | 'categories' | 'members' | 'profile'
let roomsCache = [];
let categoriesCache = [];
let membersCache = [];
let profileCache = null;

function readInitialTab() {
  const params = new URLSearchParams(window.location.search);
  const t = params.get('tab');
  if (['rooms', 'categories', 'members', 'profile'].includes(t)) {
    activeTab = t;
  }
}

function openRoomModal(existing = null) {
  const isEdit = Boolean(existing);
  openModal({
    title: isEdit ? `Edit Room: ${existing.name}` : 'Add Household Room',
    size: 'sm',
    bodyHtml: `
      <form id="room-modal-form" novalidate>
        <div class="form-group" style="margin-bottom:14px">
          <label class="form-label" for="rm-name">Room Name *</label>
          <input type="text" id="rm-name" class="form-control" required placeholder="e.g. Guest Room, Garage, Pantry" value="${escapeHtml(existing?.name || '')}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="rm-desc">Description</label>
          <input type="text" id="rm-desc" class="form-control" placeholder="What is stored here?" value="${escapeHtml(existing?.description || '')}" />
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="rm-cancel-btn">Cancel</button>
      <button type="submit" form="room-modal-form" class="btn btn-primary" id="rm-save-btn">
        ${isEdit ? 'Save Room' : 'Create Room'}
      </button>
    `,
    onOpen: () => {
      document.getElementById('rm-cancel-btn').addEventListener('click', closeModal);
      document.getElementById('room-modal-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('rm-name').value.trim();
        if (!name) {
          showToast('Room name is required.', 'warning');
          return;
        }
        const btn = document.getElementById('rm-save-btn');
        btn.disabled = true;
        const payload = {
          name,
          description: document.getElementById('rm-desc').value.trim() || null,
        };
        try {
          if (isEdit) {
            await api.put(`/api/v1/rooms/${existing.id}`, payload);
            showToast(`Updated room "${name}"`, 'success');
          } else {
            await api.post('/api/v1/rooms', payload);
            showToast(`Created room "${name}"`, 'success');
          }
          closeModal();
          await loadSettingsPage();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    },
  });
}

function confirmDeleteRoom(room) {
  openModal({
    title: 'Delete Room',
    size: 'sm',
    bodyHtml: `
      <p style="color:var(--text-secondary);line-height:1.6">
        Delete <strong>${escapeHtml(room.name)}</strong>? Items currently assigned to this room will remain in your inventory as Unassigned.
      </p>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="drm-cancel">Cancel</button>
      <button type="button" class="btn btn-danger" id="drm-confirm">Delete Room</button>
    `,
    onOpen: () => {
      document.getElementById('drm-cancel').addEventListener('click', closeModal);
      document.getElementById('drm-confirm').addEventListener('click', async () => {
        try {
          await api.delete(`/api/v1/rooms/${room.id}`);
          closeModal();
          showToast(`Deleted room "${room.name}"`, 'success');
          await loadSettingsPage();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    },
  });
}

function openCategoryModal(existing = null) {
  const isEdit = Boolean(existing);
  openModal({
    title: isEdit ? `Edit Category: ${existing.name}` : 'Add Category',
    size: 'sm',
    bodyHtml: `
      <form id="cat-modal-form" novalidate>
        <div class="form-group" style="margin-bottom:14px">
          <label class="form-label" for="cm-name">Category Name *</label>
          <input type="text" id="cm-name" class="form-control" required placeholder="e.g. Pet Supplies, Baby Care" value="${escapeHtml(existing?.name || '')}" />
        </div>

        <div class="form-grid" style="margin-bottom:14px">
          <div class="form-group">
            <label class="form-label" for="cm-color">Badge Color</label>
            <input type="color" id="cm-color" class="form-control" style="padding:4px;height:40px;cursor:pointer" value="${escapeHtml(existing?.color_hex || '#0F766E')}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="cm-alert-days">Expiry Alert Window (days)</label>
            <input type="number" id="cm-alert-days" class="form-control tabular-nums" min="0" max="365" value="${existing ? existing.default_expiry_alert_days : 7}" />
          </div>
        </div>

        <label style="display:inline-flex;align-items:center;gap:8px;font-size:13.5px;font-weight:600;cursor:pointer">
          <input type="checkbox" id="cm-perishable" ${existing?.is_perishable ? 'checked' : ''} />
          <span>Perishable items (auto-enable expiry tracking)</span>
        </label>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="cm-cancel-btn">Cancel</button>
      <button type="submit" form="cat-modal-form" class="btn btn-primary" id="cm-save-btn">
        ${isEdit ? 'Save Category' : 'Create Category'}
      </button>
    `,
    onOpen: () => {
      document.getElementById('cm-cancel-btn').addEventListener('click', closeModal);
      document.getElementById('cat-modal-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('cm-name').value.trim();
        if (!name) {
          showToast('Category name is required.', 'warning');
          return;
        }
        const btn = document.getElementById('cm-save-btn');
        btn.disabled = true;
        const payload = {
          name,
          color_hex: document.getElementById('cm-color').value || '#0F766E',
          default_expiry_alert_days: Number(document.getElementById('cm-alert-days').value || 7),
          is_perishable: document.getElementById('cm-perishable').checked,
        };
        try {
          if (isEdit) {
            await api.put(`/api/v1/categories/${existing.id}`, payload);
            showToast(`Updated category "${name}"`, 'success');
          } else {
            await api.post('/api/v1/categories', payload);
            showToast(`Created category "${name}"`, 'success');
          }
          closeModal();
          await loadSettingsPage();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    },
  });
}

function confirmDeleteCategory(cat) {
  openModal({
    title: 'Delete Category',
    size: 'sm',
    bodyHtml: `
      <p style="color:var(--text-secondary);line-height:1.6">
        Delete <strong>${escapeHtml(cat.name)}</strong>? Existing items and expenses will remain intact without this category tag.
      </p>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" id="dcat-cancel">Cancel</button>
      <button type="button" class="btn btn-danger" id="dcat-confirm">Delete Category</button>
    `,
    onOpen: () => {
      document.getElementById('dcat-cancel').addEventListener('click', closeModal);
      document.getElementById('dcat-confirm').addEventListener('click', async () => {
        try {
          await api.delete(`/api/v1/categories/${cat.id}`);
          closeModal();
          showToast(`Deleted category "${cat.name}"`, 'success');
          await loadSettingsPage();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    },
  });
}

function renderTabBody() {
  const body = document.getElementById('settings-tab-body');
  if (!body) return;
  const cur = getCurrencySymbol();
  const activeHousehold = getActiveHousehold();

  if (activeTab === 'rooms') {
    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Household Rooms</h2>
            <div class="card-subtitle">Organize inventory locations and track asset valuation per room</div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="add-room-btn">
            <i data-lucide="plus"></i><span>Add Room</span>
          </button>
        </div>
        ${
          roomsCache.length === 0
            ? `<div class="card-body">${renderEmptyState({
                icon: 'door-open',
                title: 'No rooms defined',
                description: 'Add rooms like Kitchen, Living Room, or Pantry to organize your inventory.',
                ctaLabel: 'Add First Room',
                ctaId: 'empty-add-room-btn',
              })}</div>`
            : `<div class="table-wrap">
                 <table class="data-table mobile-stack-table">
                   <thead>
                     <tr>
                       <th>Room Name</th>
                       <th>Description</th>
                       <th class="text-right">Active Items</th>
                       <th class="text-right">Asset Value</th>
                       <th class="text-right">Actions</th>
                     </tr>
                   </thead>
                   <tbody>
                     ${roomsCache
                       .map(
                         (r) => `
                       <tr>
                         <td data-label="Room Name" style="font-weight:700">
                           <a href="inventory.html?room_id=${r.id}" style="color:var(--primary)">${escapeHtml(r.name)}</a>
                         </td>
                         <td data-label="Description" style="color:var(--text-secondary)">${escapeHtml(r.description || '—')}</td>
                         <td data-label="Items" class="text-right tabular-nums">${r.item_count}</td>
                         <td data-label="Value" class="text-right tabular-nums" style="font-weight:700">
                           ${formatCurrency(r.total_asset_value, cur)}
                         </td>
                         <td data-label="Actions" class="text-right">
                           <div style="display:inline-flex;gap:4px">
                             <button type="button" class="btn btn-ghost btn-icon edit-room-btn" data-id="${r.id}" aria-label="Edit room">
                               <i data-lucide="pencil"></i>
                             </button>
                             <button type="button" class="btn btn-ghost btn-icon del-room-btn" data-id="${r.id}" style="color:var(--danger)" aria-label="Delete room">
                               <i data-lucide="trash-2"></i>
                             </button>
                           </div>
                         </td>
                       </tr>`
                       )
                       .join('')}
                   </tbody>
                 </table>
               </div>`
        }
      </div>
    `;

    document.getElementById('add-room-btn')?.addEventListener('click', () => openRoomModal(null));
    document.getElementById('empty-add-room-btn')?.addEventListener('click', () => openRoomModal(null));
    document.querySelectorAll('.edit-room-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const room = roomsCache.find((r) => r.id === Number(btn.getAttribute('data-id')));
        if (room) openRoomModal(room);
      });
    });
    document.querySelectorAll('.del-room-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const room = roomsCache.find((r) => r.id === Number(btn.getAttribute('data-id')));
        if (room) confirmDeleteRoom(room);
      });
    });
  } else if (activeTab === 'categories') {
    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Inventory &amp; Expense Categories</h2>
            <div class="card-subtitle">Configure colors, perishability flags, and expiry alert windows</div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="add-cat-btn">
            <i data-lucide="plus"></i><span>Add Category</span>
          </button>
        </div>
        ${
          categoriesCache.length === 0
            ? `<div class="card-body">${renderEmptyState({
                icon: 'tags',
                title: 'No categories defined',
                description: 'Create categories to track monthly budget allocations and expiry windows.',
                ctaLabel: 'Add Category',
                ctaId: 'empty-add-cat-btn',
              })}</div>`
            : `<div class="table-wrap">
                 <table class="data-table mobile-stack-table">
                   <thead>
                     <tr>
                       <th>Category</th>
                       <th>Perishable</th>
                       <th class="text-right">Alert Window</th>
                       <th class="text-right">Items</th>
                       <th class="text-right">This Month Spend</th>
                       <th class="text-right">Actions</th>
                     </tr>
                   </thead>
                   <tbody>
                     ${categoriesCache
                       .map(
                         (c) => `
                       <tr>
                         <td data-label="Category">
                           <div style="display:inline-flex;align-items:center;gap:8px;font-weight:700">
                             <span style="width:12px;height:12px;border-radius:4px;background:${escapeHtml(c.color_hex)}"></span>
                             <span>${escapeHtml(c.name)}</span>
                           </div>
                         </td>
                         <td data-label="Perishable">
                           ${
                             c.is_perishable
                               ? '<span class="badge badge-warning">Perishable</span>'
                               : '<span class="badge badge-neutral">Non-perishable</span>'
                           }
                         </td>
                         <td data-label="Alert Window" class="text-right tabular-nums">${c.default_expiry_alert_days} days</td>
                         <td data-label="Items" class="text-right tabular-nums">${c.item_count}</td>
                         <td data-label="Month Spend" class="text-right tabular-nums" style="font-weight:700">
                           ${formatCurrency(c.monthly_spend, cur)}
                         </td>
                         <td data-label="Actions" class="text-right">
                           <div style="display:inline-flex;gap:4px">
                             <button type="button" class="btn btn-ghost btn-icon edit-cat-btn" data-id="${c.id}" aria-label="Edit category">
                               <i data-lucide="pencil"></i>
                             </button>
                             <button type="button" class="btn btn-ghost btn-icon del-cat-btn" data-id="${c.id}" style="color:var(--danger)" aria-label="Delete category">
                               <i data-lucide="trash-2"></i>
                             </button>
                           </div>
                         </td>
                       </tr>`
                       )
                       .join('')}
                   </tbody>
                 </table>
               </div>`
        }
      </div>
    `;

    document.getElementById('add-cat-btn')?.addEventListener('click', () => openCategoryModal(null));
    document.getElementById('empty-add-cat-btn')?.addEventListener('click', () => openCategoryModal(null));
    document.querySelectorAll('.edit-cat-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = categoriesCache.find((c) => c.id === Number(btn.getAttribute('data-id')));
        if (cat) openCategoryModal(cat);
      });
    });
    document.querySelectorAll('.del-cat-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = categoriesCache.find((c) => c.id === Number(btn.getAttribute('data-id')));
        if (cat) confirmDeleteCategory(cat);
      });
    });
  } else if (activeTab === 'members') {
    const isOwner = activeHousehold?.role === 'OWNER';
    body.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Household Members</h2>
              <div class="card-subtitle">
                ${escapeHtml(activeHousehold?.name || 'Household')} • Invite Code:
                <strong class="tabular-nums">${escapeHtml(activeHousehold?.invite_code || '—')}</strong>
              </div>
            </div>
            <span class="badge badge-primary tabular-nums">${membersCache.length} member(s)</span>
          </div>
          <div>
            ${membersCache
              .map(
                (m) => `
              <div class="alert-list-row">
                <div>
                  <div style="font-weight:700;font-size:14px">${escapeHtml(m.full_name)}</div>
                  <div style="font-size:12.5px;color:var(--text-secondary)">
                    ${escapeHtml(m.email)} • Joined ${formatDate(m.joined_at)}
                  </div>
                </div>
                <span class="badge ${m.role === 'OWNER' ? 'badge-primary' : 'badge-neutral'}">${escapeHtml(m.role)}</span>
              </div>`
              )
              .join('')}
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Invite Family or Roommate</h2>
              <div class="card-subtitle">Add an existing registered HomeLedger user to share inventory &amp; split expenses</div>
            </div>
          </div>
          <div class="card-body">
            ${
              !isOwner
                ? `<div class="badge badge-neutral" style="padding:12px;border-radius:var(--radius-sm);white-space:normal">
                     Only a household <strong>OWNER</strong> can invite new members.
                   </div>`
                : `<form id="invite-member-form" novalidate>
                     <div class="form-group" style="margin-bottom:14px">
                       <label class="form-label" for="inv-email">Registered Member Email *</label>
                       <input type="email" id="inv-email" class="form-control" required placeholder="roommate@example.com" />
                     </div>
                     <div class="form-group" style="margin-bottom:18px">
                       <label class="form-label" for="inv-role">Role</label>
                       <select id="inv-role" class="form-select">
                         <option value="MEMBER">MEMBER (Track items &amp; log purchases)</option>
                         <option value="OWNER">OWNER (Full admin &amp; member invites)</option>
                       </select>
                     </div>
                     <button type="submit" class="btn btn-primary" id="inv-submit-btn">
                       <i data-lucide="user-plus"></i>
                       <span>Add Member to Household</span>
                     </button>
                   </form>`
            }
          </div>
        </div>
      </div>
    `;

    const invForm = document.getElementById('invite-member-form');
    if (invForm) {
      invForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('inv-email').value.trim();
        const role = document.getElementById('inv-role').value;
        if (!email) {
          showToast('Please enter an email address.', 'warning');
          return;
        }
        const btn = document.getElementById('inv-submit-btn');
        btn.disabled = true;
        try {
          await api.post(`/api/v1/households/${activeHousehold.id}/members`, { email, role });
          showToast(`Added ${email} to ${activeHousehold.name}!`, 'success');
          await loadSettingsPage();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    }
  } else if (activeTab === 'profile') {
    const currencies = [
      { symbol: '₹', label: '₹ — Indian Rupee (INR)' },
      { symbol: '$', label: '$ — US Dollar (USD)' },
      { symbol: '€', label: '€ — Euro (EUR)' },
    ];
    const currentSym = profileCache?.active_household?.currency_symbol || cur;

    body.innerHTML = `
      <div class="card" style="max-width:620px">
        <div class="card-header">
          <div>
            <h2 class="card-title">User Profile &amp; Currency Preference</h2>
            <div class="card-subtitle">Update your display name and household currency formatting</div>
          </div>
        </div>
        <div class="card-body">
          <form id="profile-update-form" novalidate>
            <div class="form-group" style="margin-bottom:14px">
              <label class="form-label" for="pf-email">Email Address</label>
              <input type="email" id="pf-email" class="form-control" disabled value="${escapeHtml(profileCache?.email || '')}" style="background:var(--bg-subtle)" />
            </div>
            <div class="form-group" style="margin-bottom:14px">
              <label class="form-label" for="pf-name">Full Name *</label>
              <input type="text" id="pf-name" class="form-control" required value="${escapeHtml(profileCache?.full_name || '')}" />
            </div>
            <div class="form-group" style="margin-bottom:18px">
              <label class="form-label" for="pf-currency">Household Currency Symbol</label>
              <select id="pf-currency" class="form-select">
                ${currencies
                  .map(
                    (c) =>
                      `<option value="${c.symbol}" ${currentSym === c.symbol ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <button type="submit" class="btn btn-primary" id="pf-save-btn">
              <i data-lucide="save"></i>
              <span>Save Profile &amp; Preferences</span>
            </button>
          </form>
        </div>
      </div>
    `;

    document.getElementById('profile-update-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fullName = document.getElementById('pf-name').value.trim();
      const currencySymbol = document.getElementById('pf-currency').value;
      if (!fullName) {
        showToast('Full name cannot be blank.', 'warning');
        return;
      }
      const btn = document.getElementById('pf-save-btn');
      btn.disabled = true;
      try {
        await api.put('/api/v1/users/me', {
          full_name: fullName,
          currency_symbol: currencySymbol,
        });
        await refreshProfile();
        showToast('Profile & currency updated!', 'success');
        setTimeout(() => window.location.reload(), 400);
      } catch (err) {
        showToast(err.message, 'error');
        btn.disabled = false;
      }
    });
  }

  refreshIcons();
}

function renderSettingsShell() {
  const container = document.getElementById('page-content');
  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Household &amp; Settings</h1>
        <p class="page-subtitle">Manage rooms, categories, household members, and currency preferences.</p>
      </div>
    </div>

    <div style="margin-bottom:20px;overflow-x:auto">
      <div class="segmented-control" role="tablist">
        <button type="button" class="segmented-btn ${activeTab === 'rooms' ? 'active' : ''}" data-set-tab="rooms">
          Rooms
        </button>
        <button type="button" class="segmented-btn ${activeTab === 'categories' ? 'active' : ''}" data-set-tab="categories">
          Categories
        </button>
        <button type="button" class="segmented-btn ${activeTab === 'members' ? 'active' : ''}" data-set-tab="members">
          Family &amp; Roommates
        </button>
        <button type="button" class="segmented-btn ${activeTab === 'profile' ? 'active' : ''}" data-set-tab="profile">
          Profile &amp; Currency
        </button>
      </div>
    </div>

    <div id="settings-tab-body">${renderSkeletonTable(4)}</div>
  `;

  document.querySelectorAll('[data-set-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.getAttribute('data-set-tab');
      document.querySelectorAll('[data-set-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderTabBody();
    });
  });
}

async function loadSettingsPage() {
  renderSettingsShell();
  try {
    const [rooms, cats, members, profile] = await Promise.all([
      api.get('/api/v1/rooms'),
      api.get('/api/v1/categories'),
      api.get('/api/v1/households/members'),
      api.get('/api/v1/users/me'),
    ]);
    roomsCache = rooms;
    categoriesCache = cats;
    membersCache = members;
    profileCache = profile;
    renderTabBody();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

if (requireAuth()) {
  readInitialTab();
  initAppShell({
    activeNav: activeTab === 'rooms' || activeTab === 'categories' ? 'rooms' : 'settings',
    onHouseholdChange: loadSettingsPage,
    onDemoSeeded: loadSettingsPage,
  });
  loadSettingsPage();
}
