/**
 * Auth controller for login.html and register.html.
 */

import { isAuthenticated, loginUser, registerUser } from '../auth.js';
import { refreshIcons, showToast } from '../ui.js';

if (isAuthenticated()) {
  window.location.href = 'dashboard.html';
}

refreshIcons();

// Password visibility toggles
document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const targetId = btn.getAttribute('data-toggle-password');
    const input = document.getElementById(targetId);
    if (!input) return;
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    btn.setAttribute('aria-label', isPassword ? 'Hide password' : 'Show password');
    btn.innerHTML = `<i data-lucide="${isPassword ? 'eye-off' : 'eye'}" style="width:17px;height:17px"></i>`;
    refreshIcons();
  });
});

function setFieldError(id, msg) {
  const el = document.getElementById(id);
  if (el) el.textContent = msg || '';
}

function setBannerError(msg) {
  const el = document.getElementById('auth-form-error');
  if (!el) return;
  if (msg) {
    el.textContent = msg;
    el.style.display = 'block';
  } else {
    el.textContent = '';
    el.style.display = 'none';
  }
}

function setSubmitting(button, isLoading, loadingLabel, idleLabel) {
  button.disabled = isLoading;
  if (isLoading) {
    button.innerHTML = `
      <i data-lucide="loader-2" class="spin" style="width:17px;height:17px"></i>
      <span>${loadingLabel}</span>
    `;
    refreshIcons();
  } else {
    button.innerHTML = `<span>${idleLabel}</span>`;
  }
}

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const loginForm = document.getElementById('login-form');
if (loginForm) {
  const submitBtn = document.getElementById('auth-submit-btn');

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setBannerError('');
    setFieldError('err-login-email', '');
    setFieldError('err-login-password', '');

    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;

    let valid = true;
    if (!emailRegex.test(email)) {
      setFieldError('err-login-email', 'Please enter a valid email address.');
      valid = false;
    }
    if (!password) {
      setFieldError('err-login-password', 'Please enter your password.');
      valid = false;
    }
    if (!valid) return;

    setSubmitting(submitBtn, true, 'Signing in...', 'Sign In');
    try {
      await loginUser(email, password);
      showToast('Welcome back to HomeLedger!', 'success');
      window.location.href = 'dashboard.html';
    } catch (err) {
      setBannerError(err.message || 'Unable to sign in. Please check your credentials.');
      setSubmitting(submitBtn, false, '', 'Sign In');
    }
  });
}

const registerForm = document.getElementById('register-form');
if (registerForm) {
  const submitBtn = document.getElementById('auth-submit-btn');

  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setBannerError('');
    setFieldError('err-reg-full-name', '');
    setFieldError('err-reg-household-name', '');
    setFieldError('err-reg-email', '');
    setFieldError('err-reg-password', '');

    const fullName = document.getElementById('reg-full-name').value.trim();
    const householdName = document.getElementById('reg-household-name').value.trim();
    const email = document.getElementById('reg-email').value.trim();
    const password = document.getElementById('reg-password').value;

    let valid = true;
    if (!fullName) {
      setFieldError('err-reg-full-name', 'Please enter your full name.');
      valid = false;
    }
    if (!householdName) {
      setFieldError('err-reg-household-name', 'Please enter a name for your household.');
      valid = false;
    }
    if (!emailRegex.test(email)) {
      setFieldError('err-reg-email', 'Please enter a valid email address.');
      valid = false;
    }
    if (password.length < 6) {
      setFieldError('err-reg-password', 'Password must be at least 6 characters.');
      valid = false;
    }
    if (!valid) return;

    setSubmitting(submitBtn, true, 'Creating workspace...', 'Create Household & Continue');
    try {
      await registerUser({
        full_name: fullName,
        household_name: householdName,
        email,
        password,
      });
      showToast('Household workspace created!', 'success');
      window.location.href = 'dashboard.html';
    } catch (err) {
      setBannerError(err.message || 'Registration failed. Please try again.');
      setSubmitting(submitBtn, false, '', 'Create Household & Continue');
    }
  });
}
