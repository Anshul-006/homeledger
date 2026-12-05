/**
 * Centralized Fetch API client with JWT, X-Household-ID, and error normalization.
 */

export class ApiError extends Error {
  constructor(message, status, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export function getApiBaseUrl() {
  if (typeof window !== 'undefined') {
    if (window.HOMELEDGER_API_BASE) {
      return window.HOMELEDGER_API_BASE.replace(/\/$/, '');
    }
    const stored = localStorage.getItem('hl_api_base');
    if (stored) {
      return stored.replace(/\/$/, '');
    }
    const { protocol, hostname, port } = window.location;
    if (protocol.startsWith('http')) {
      const localDevStaticPorts = new Set(['5500', '5501', '5173', '3000', '4200', '8080']);
      const isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1';
      if (isLocalHost && localDevStaticPorts.has(port)) {
        return `${protocol}//${hostname}:8000`;
      }
      return '';
    }
  }
  return 'http://127.0.0.1:8000';
}

export function resolveAssetUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//i.test(path) || path.startsWith('data:')) {
    return path;
  }
  const base = getApiBaseUrl();
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalized}`;
}

function extractErrorMessage(data, fallbackStatus) {
  if (!data) {
    return `Request failed (${fallbackStatus})`;
  }
  if (typeof data.detail === 'string') {
    return data.detail;
  }
  if (Array.isArray(data.detail) && data.detail.length > 0) {
    return data.detail
      .map((err) => {
        const loc = Array.isArray(err.loc) ? err.loc.slice(1).join('.') : '';
        return loc ? `${loc}: ${err.msg}` : err.msg;
      })
      .join(' • ');
  }
  if (typeof data.message === 'string') {
    return data.message;
  }
  return `Request failed (${fallbackStatus})`;
}

export async function apiRequest(endpoint, options = {}) {
  const {
    method = 'GET',
    body = undefined,
    headers: customHeaders = {},
    auth = true,
    skipAuthRedirect = false,
  } = options;

  const baseUrl = getApiBaseUrl();
  const url = endpoint.startsWith('http')
    ? endpoint
    : `${baseUrl}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;

  const headers = { ...customHeaders };

  if (auth) {
    const token = localStorage.getItem('hl_token');
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const householdId = localStorage.getItem('hl_household_id');
    if (householdId) {
      headers['X-Household-ID'] = householdId;
    }
  }

  let fetchBody = body;
  if (body !== undefined && body !== null && !(body instanceof FormData)) {
    if (typeof body === 'object') {
      fetchBody = JSON.stringify(body);
    }
    if (!headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
  }

  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: fetchBody,
    });
  } catch (networkErr) {
    throw new ApiError(
      'Unable to reach the HomeLedger server. Verify the backend is running.',
      0,
      null
    );
  }

  const contentType = response.headers.get('content-type') || '';
  let data = null;
  if (response.status !== 204) {
    if (contentType.includes('application/json')) {
      data = await response.json().catch(() => null);
    } else {
      const text = await response.text().catch(() => '');
      data = text ? { detail: text } : null;
    }
  }

  if (!response.ok) {
    if (response.status === 401 && !skipAuthRedirect && typeof window !== 'undefined') {
      localStorage.removeItem('hl_token');
      localStorage.removeItem('hl_user');
      localStorage.removeItem('hl_households');
      localStorage.removeItem('hl_household_id');
      const path = window.location.pathname;
      const onPublicAuthPage =
        path.endsWith('index.html') ||
        path.endsWith('login.html') ||
        path.endsWith('register.html') ||
        path === '/' ||
        path.endsWith('/');
      if (!onPublicAuthPage) {
        window.location.href = 'login.html';
      }
    }
    throw new ApiError(extractErrorMessage(data, response.status), response.status, data);
  }

  return data;
}

export const api = {
  get: (endpoint, options = {}) => apiRequest(endpoint, { ...options, method: 'GET' }),
  post: (endpoint, body, options = {}) => apiRequest(endpoint, { ...options, method: 'POST', body }),
  put: (endpoint, body, options = {}) => apiRequest(endpoint, { ...options, method: 'PUT', body }),
  patch: (endpoint, body, options = {}) => apiRequest(endpoint, { ...options, method: 'PATCH', body }),
  delete: (endpoint, options = {}) => apiRequest(endpoint, { ...options, method: 'DELETE' }),
  upload: (endpoint, formData, options = {}) =>
    apiRequest(endpoint, { ...options, method: 'POST', body: formData }),
};
