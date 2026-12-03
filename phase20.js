/*
 * Attendify Phase 20 — premium onboarding, isolated demo mode and policy UI.
 *
 * Loaded after app.js/features.js. All state mutations go through the public
 * AttendifyApp bridge so the app remains the single source of truth.
 */
(function () {
  'use strict';

  const Core = window.AttendifyPhase20Core;
  const C = window.AttendifyCalc;
  if (!Core || !C) {
    console.warn('[Attendify] Phase 20 helpers are unavailable.');
    return;
  }

  const $ = (id) => document.getElementById(id);

  function app() {
    return window.AttendifyApp || null;
  }

  function state() {
    const bridge = app();
    return bridge && typeof bridge.getState === 'function' ? bridge.getState() : null;
  }

  function toast(message, type, timeout) {
    if (typeof window.showToast === 'function') window.showToast(message, type, timeout);
  }

  function hideWelcome() {
    const screen = $('welcomeScreen');
    if (screen) screen.hidden = true;
  }

  function showWelcome() {
    const screen = $('welcomeScreen');
    if (!screen) return;
    const bridge = app();
    if (bridge && typeof bridge.isDemoMode === 'function' && bridge.isDemoMode()) return;
    if (bridge && typeof bridge.closeAuthGate === 'function') bridge.closeAuthGate();
    screen.hidden = false;
    const first = screen.querySelector('[data-welcome-primary]');
    if (first) setTimeout(() => first.focus(), 80);
  }

  function shouldBlockFirstRun() {
    const st = state();
    try {
      return Core.shouldShowWelcome(st, window.localStorage);
    } catch (err) {
      return false;
    }
  }

  function startOnboarding() {
    try { Core.markWelcomeSeen(window.localStorage); } catch (err) { /* ignore */ }
    hideWelcome();
    const bridge = app();
    if (!bridge) return;
    const st = state() || {};
    if (!st.accountEmail && st.authChoice !== 'guest' && typeof bridge.openAuthGate === 'function') {
      bridge.openAuthGate();
    } else if (typeof bridge.openSetupModal === 'function') {
      bridge.openSetupModal();
    }
  }

  function enterDemo() {
    const bridge = app();
    if (!bridge) return;
    try { Core.markWelcomeSeen(window.localStorage); } catch (err) { /* ignore */ }
    const demo = Core.createDemoState(C, C.todayISO());
    Core.setActiveDemoState(demo);
    Core.saveDemoState(demo, window.localStorage);
    hideWelcome();
    bridge.replaceState(demo);
    if (typeof bridge.switchTab === 'function') bridge.switchTab('dashboard');
    updateDemoBanner();
    toast('Demo mode is on. Real attendance is untouched and sync is disabled.', 'info', 6000);
  }

  function exitDemo() {
    const bridge = app();
    if (!bridge) return;
    Core.removeDemoState(window.localStorage);
    bridge.reloadRealState();
    updateDemoBanner();
    if (typeof bridge.switchTab === 'function') bridge.switchTab('dashboard');
    toast('Demo ended. Your real attendance is back.', 'success', 3200);
    const st = state();
    if (st && Core.shouldShowWelcome(st, window.localStorage)) showWelcome();
  }

  function updateDemoBanner() {
    const banner = $('demoBanner');
    if (!banner) return;
    const active = Core.isDemoActive();
    banner.hidden = !active;
    banner.classList.toggle('is-active', active);
    const text = $('demoBannerText');
    if (text) text.textContent = Core.demoBannerText();
  }

  // ---------------------------------------------------------------
  // Attendance policy UI (settings)
  // ---------------------------------------------------------------
  function policy() {
    const st = state();
    return C.sanitizeAttendancePolicy(st && st.attendancePolicy);
  }

  function setSelect(id, value) {
    const el = $(id);
    if (el) el.value = value;
  }

  function renderPolicyUI() {
    const p = policy();
    setSelect('policyMedical', p.medical);
    setSelect('policyOD', p.od);
    setSelect('policyExcused', p.excused);
    const duration = $('policyDuration');
    if (duration) duration.checked = Boolean(p.durationWeighting);
    Object.keys(p.categoryUnits).forEach((key) => {
      const el = $('policyUnits_' + key);
      if (el) el.value = String(p.categoryUnits[key]);
    });
    const st = state();
    const count = st && Array.isArray(st.subjects) ? st.subjects.length : 0;
    const summary = $('policySummary');
    if (summary) {
      summary.textContent = count
        ? `${count} subject${count === 1 ? '' : 's'} keep their recorded contributions. Changes apply to future marks only.`
        : 'Changes apply to future marks only. Existing records never change retroactively.';
    }
  }

  function applyPolicyChange() {
    const st = state();
    const bridge = app();
    if (!st || !bridge) return;
    const base = C.sanitizeAttendancePolicy(st.attendancePolicy);
    const read = (id, fallback) => {
      const el = $(id);
      return el && ['excluded', 'present', 'absent'].includes(el.value) ? el.value : fallback;
    };
    const categoryUnits = {};
    Object.keys(base.categoryUnits).forEach((key) => {
      const el = $('policyUnits_' + key);
      categoryUnits[key] = C.clampUnits(el && el.value, base.categoryUnits[key]);
    });
    st.attendancePolicy = C.sanitizeAttendancePolicy({
      version: base.version,
      medical: read('policyMedical', base.medical),
      od: read('policyOD', base.od),
      excused: read('policyExcused', base.excused),
      durationWeighting: Boolean($('policyDuration') && $('policyDuration').checked),
      categoryUnits
    });
    bridge.saveState();
    renderPolicyUI();
    toast('Attendance policy saved. Existing contributions were not recalculated.', 'success', 3600);
  }

  function resetPolicyDefaults() {
    const st = state();
    const bridge = app();
    if (!st || !bridge) return;
    st.attendancePolicy = C.sanitizeAttendancePolicy({});
    bridge.saveState();
    renderPolicyUI();
    toast('Policy reset to excluded medical/OD/leave and 1 unit per class.', 'info', 3200);
  }

  function render() {
    updateDemoBanner();
    renderPolicyUI();
    const screen = $('welcomeScreen');
    if (screen && shouldBlockFirstRun()) {
      screen.hidden = false;
    }
  }

  function onTab(tab) {
    if (tab === 'settings') renderPolicyUI();
    if (tab === 'dashboard' || tab === 'calendar') updateDemoBanner();
  }

  // ---------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------
  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-action]');
    if (!el) return;
    switch (el.getAttribute('data-action')) {
      case 'p20StartOnboarding': startOnboarding(); break;
      case 'p20EnterDemo': enterDemo(); break;
      case 'p20ExitDemo': exitDemo(); break;
      case 'p20ShowWelcome': showWelcome(); break;
      case 'p20ApplyPolicy': applyPolicyChange(); break;
      case 'p20ResetPolicy': resetPolicyDefaults(); break;
      default: break;
    }
  });

  document.addEventListener('change', (event) => {
    const el = event.target;
    if (!el) return;
    if (['policyMedical', 'policyOD', 'policyExcused', 'policyDuration'].includes(el.id) ||
        /^policyUnits_/.test(el.id)) {
      applyPolicyChange();
    }
  });

  window.AttendifyPhase20 = {
    shouldBlockFirstRun,
    showWelcome,
    hideWelcome,
    startOnboarding,
    enterDemo,
    exitDemo,
    render,
    onTab,
    renderPolicyUI,
    isDemoActive: () => Core.isDemoActive(),
    _core: Core
  };

  document.addEventListener('DOMContentLoaded', () => {
    updateDemoBanner();
    renderPolicyUI();
    const screen = $('welcomeScreen');
    if (screen && shouldBlockFirstRun()) screen.hidden = false;
  });
})();
