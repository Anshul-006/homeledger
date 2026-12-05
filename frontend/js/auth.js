/**
 * Authentication, JWT session storage, and active household management.
 */

import { api } from './api.js';

const TOKEN_KEY = 'hl_token';
const USER_KEY = 'hl_user';
const HOUSEHOLDS_KEY = 'hl_households';
const ACTIVE_HOUSEHOLD_KEY = 'hl_household_id';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function isAuthenticated() {
  return Boolean(getToken());
}

export function getCurrentUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function getHouseholds() {
  try {
    const raw = localStorage.getItem(HOUSEHOLDS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function getActiveHouseholdId() {
  const raw = localStorage.getItem(ACTIVE_HOUSEHOLD_KEY);
  return raw ? Number(raw) : null;
}

export function getActiveHousehold() {
  const households = getHouseholds();
  if (!households.length) return null;
  const activeId = getActiveHouseholdId();
  return households.find((h) => Number(h.id) === Number(activeId)) || households[0];
}

export function getCurrencySymbol() {
  const hh = getActiveHousehold();
  return (hh && hh.currency_symbol) || '₹';
}

export function saveAuthSession(authResponse) {
  if (authResponse.access_token) {
    localStorage.setItem(TOKEN_KEY, authResponse.access_token);
  }
  if (authResponse.user) {
    localStorage.setItem(USER_KEY, JSON.stringify(authResponse.user));
  }
  const households = Array.isArray(authResponse.households)
    ? authResponse.households
    : authResponse.household
      ? [authResponse.household]
      : [];
  localStorage.setItem(HOUSEHOLDS_KEY, JSON.stringify(households));

  const currentId = getActiveHouseholdId();
  const stillMember = households.some((h) => Number(h.id) === Number(currentId));
  if (!stillMember) {
    const primary = authResponse.household || households[0];
    if (primary) {
      localStorage.setItem(ACTIVE_HOUSEHOLD_KEY, String(primary.id));
    }
  }
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(HOUSEHOLDS_KEY);
  localStorage.removeItem(ACTIVE_HOUSEHOLD_KEY);
}

export async function loginUser(email, password) {
  const data = await api.post(
    '/api/v1/auth/login',
    { email, password },
    { auth: false, skipAuthRedirect: true }
  );
  saveAuthSession(data);
  return data;
}

export async function registerUser({ full_name, email, password, household_name }) {
  const data = await api.post(
    '/api/v1/auth/register',
    { full_name, email, password, household_name },
    { auth: false, skipAuthRedirect: true }
  );
  saveAuthSession(data);
  return data;
}

export async function refreshProfile() {
  const profile = await api.get('/api/v1/users/me');
  localStorage.setItem(
    USER_KEY,
    JSON.stringify({
      id: profile.id,
      email: profile.email,
      full_name: profile.full_name,
      avatar_url: profile.avatar_url,
      is_active: profile.is_active,
      created_at: profile.created_at,
    })
  );
  if (Array.isArray(profile.households)) {
    localStorage.setItem(HOUSEHOLDS_KEY, JSON.stringify(profile.households));
  }
  if (profile.active_household) {
    localStorage.setItem(ACTIVE_HOUSEHOLD_KEY, String(profile.active_household.id));
  }
  return profile;
}

export function setActiveHouseholdId(householdId) {
  localStorage.setItem(ACTIVE_HOUSEHOLD_KEY, String(householdId));
}

export function requireAuth() {
  if (!isAuthenticated()) {
    window.location.href = 'login.html';
    return false;
  }
  return true;
}

export function logout() {
  clearSession();
  window.location.href = 'login.html';
}
