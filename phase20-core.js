/*
 * Attendify Phase 20 — pure onboarding / demo helpers.
 *
 * No DOM. Safe to require from Node tests and to load as a classic script
 * before app.js. Demo state lives in a separate storage key and in memory;
 * it is never merged into the real attendance state.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AttendifyPhase20Core = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '20.0.0';
  const SCHEMA_VERSION = 20;
  const DEMO_STORAGE_KEY = 'attendify_demo_state_v1';
  const WELCOME_STORAGE_KEY = 'attendify_welcome_v20';
  const DEMO_SYNC_CODE = 'ATN-DEMO-0001';
  const DEMO_AUTH_KEY = 'demo-only-local-key-0000000000';

  let activeDemoState = null;

  function clone(value) {
    return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
  }

  function isDemoActive() {
    return activeDemoState !== null;
  }

  function getActiveDemoState() {
    return activeDemoState ? clone(activeDemoState) : null;
  }

  function setActiveDemoState(state) {
    activeDemoState = state ? clone(state) : null;
    return getActiveDemoState();
  }

  function clearActiveDemoState() {
    activeDemoState = null;
  }

  function safeStorage(storage) {
    if (storage && typeof storage.getItem === 'function') return storage;
    try {
      if (typeof localStorage !== 'undefined') return localStorage;
    } catch (err) { /* private mode */ }
    return null;
  }

  function saveDemoState(state, storage) {
    const target = safeStorage(storage);
    if (target) {
      try { target.setItem(DEMO_STORAGE_KEY, JSON.stringify(state)); } catch (err) { /* quota/private */ }
    }
    activeDemoState = state ? clone(state) : null;
  }

  function loadDemoState(storage) {
    const target = safeStorage(storage);
    if (!target) return null;
    try {
      const raw = target.getItem(DEMO_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  function removeDemoState(storage) {
    const target = safeStorage(storage);
    if (target) {
      try { target.removeItem(DEMO_STORAGE_KEY); } catch (err) { /* ignore */ }
    }
    activeDemoState = null;
  }

  function isWelcomeSeen(storage) {
    const target = safeStorage(storage);
    if (!target) return false;
    try { return target.getItem(WELCOME_STORAGE_KEY) === '1'; } catch (err) { return false; }
  }

  function markWelcomeSeen(storage) {
    const target = safeStorage(storage);
    if (!target) return false;
    try { target.setItem(WELCOME_STORAGE_KEY, '1'); return true; } catch (err) { return false; }
  }

  /**
   * The welcome screen is only for a genuinely fresh install. Existing users
   * (including guests with empty 0/0 subjects) keep the old setup flow.
   */
  function shouldShowWelcome(state, storage) {
    if (isDemoActive()) return false;
    const st = state && typeof state === 'object' ? state : {};
    if (st.onboardingVersion && Number(st.onboardingVersion) >= 1) return false;
    if (st.isSetupCompleted) return false;
    if (Array.isArray(st.subjects) && st.subjects.length > 0) return false;
    return !isWelcomeSeen(storage);
  }

  function onboardingStep(state, demoActive) {
    if (demoActive) return 'demo';
    const st = state && typeof state === 'object' ? state : {};
    if (st.isSetupCompleted && Array.isArray(st.subjects) && st.subjects.length > 0) return 'ready';
    if (st.isSetupCompleted) return 'setup';
    if (st.authChoice === 'guest' || st.accountEmail) return 'setup';
    return 'welcome';
  }

  function demoBannerText() {
    return 'Demo mode — explore freely. Your real attendance is untouched and nothing is synced.';
  }

  /**
   * Realistic, clearly-labelled demo data. Aggregates and history are built
   * from the same dates so the analytics surfaces tell a coherent story.
   */
  function createDemoState(calc, nowIso) {
    const C = calc || {};
    const iso = C.isValidISODate && C.isValidISODate(nowIso)
      ? nowIso
      : (C.todayISO ? C.todayISO() : new Date().toISOString().slice(0, 10));
    const addDays = (value, days) => (C.addDaysISO ? C.addDaysISO(value, days) : value);

    const subjects = [
      { id: 'demo_math', name: 'Discrete Mathematics', category: 'theory', attended: 27, total: 32, target: 75, unitWeight: 2 },
      { id: 'demo_dsa', name: 'Data Structures', category: 'theory', attended: 24, total: 30, target: 75, unitWeight: 2 },
      { id: 'demo_os', name: 'Operating Systems', category: 'theory', attended: 18, total: 26, target: 80, unitWeight: 2 },
      { id: 'demo_db', name: 'Database Systems', category: 'lab', attended: 14, total: 16, target: 75, unitWeight: 1.5 },
      { id: 'demo_cn', name: 'Computer Networks Lab', category: 'lab', attended: 9, total: 12, target: 75, unitWeight: 1 },
      { id: 'demo_ai', name: 'Artificial Intelligence', category: 'elective', attended: 12, total: 14, target: 75, unitWeight: 1 }
    ];

    const pattern = [
      ['demo_math', 'present'], ['demo_dsa', 'present'], ['demo_os', 'absent'],
      ['demo_db', 'present'], ['demo_cn', 'present'], ['demo_ai', 'present'],
      ['demo_math', 'present'], ['demo_dsa', 'absent'], ['demo_os', 'present'],
      ['demo_db', 'present'], ['demo_cn', 'absent'], ['demo_ai', 'present'],
      ['demo_math', 'present'], ['demo_dsa', 'present'], ['demo_os', 'present'],
      ['demo_db', 'present'], ['demo_cn', 'present'], ['demo_ai', 'medical'],
      ['demo_math', 'present'], ['demo_dsa', 'present'], ['demo_os', 'absent'],
      ['demo_db', 'present'], ['demo_cn', 'present'], ['demo_ai', 'present'],
      ['demo_math', 'present'], ['demo_dsa', 'present'], ['demo_os', 'present'],
      ['demo_db', 'present'], ['demo_cn', 'od'], ['demo_ai', 'excused'],
      ['demo_math', 'present'], ['demo_dsa', 'present'], ['demo_os', 'present']
    ];

    const history = [];
    const calendar = {};
    pattern.forEach((pair, index) => {
      const date = addDays(iso, -(index + 1));
      const subId = pair[0];
      const status = pair[1];
      const units = (subjects.find((s) => s.id === subId) || {}).unitWeight || 1;
      const contribution = C.contributionFor
        ? C.contributionFor(status, units, { medical: 'excluded', od: 'present', excused: 'absent' })
        : { credited: status === 'present' ? units : 0, counted: status === 'present' || status === 'absent' ? units : 0 };
      history.unshift({
        id: 'demo_hist_' + (index + 1),
        subId,
        date,
        status,
        units,
        creditedUnits: contribution.credited,
        countedUnits: contribution.counted,
        timestamp: Date.now() - (index + 1) * 3600000
      });
      if (!calendar[date]) calendar[date] = { isHoliday: false, entries: {}, entryMeta: {} };
      calendar[date].entries[subId] = status;
      calendar[date].entryMeta[subId] = {
        units,
        creditedUnits: contribution.credited,
        countedUnits: contribution.counted
      };
    });

    // A visible holiday and a cancelled class exercise the full status set.
    const holidayDate = addDays(iso, -4);
    if (calendar[holidayDate]) calendar[holidayDate].isHoliday = true;
    const cancelledDate = addDays(iso, -7);
    if (!calendar[cancelledDate]) calendar[cancelledDate] = { isHoliday: false, entries: {}, entryMeta: {} };
    calendar[cancelledDate].entries.demo_cn = 'cancelled';
    calendar[cancelledDate].entryMeta.demo_cn = { units: 1, creditedUnits: 0, countedUnits: 0 };

    const timetable = [
      { id: 'demo_tt_1', subjectId: 'demo_math', day: 1, start: '09:00', end: '10:00', room: 'LH-201', faculty: 'Dr. Rao', classType: 'theory', recurrence: 'weekly' },
      { id: 'demo_tt_2', subjectId: 'demo_dsa', day: 1, start: '10:15', end: '11:15', room: 'LH-201', faculty: 'Prof. Iyer', classType: 'theory', recurrence: 'weekly' },
      { id: 'demo_tt_3', subjectId: 'demo_os', day: 3, start: '11:00', end: '12:00', room: 'LH-104', faculty: 'Dr. Menon', classType: 'theory', recurrence: 'weekly' },
      { id: 'demo_tt_4', subjectId: 'demo_db', day: 4, start: '14:00', end: '16:00', room: 'DB Lab', faculty: 'Prof. Shah', classType: 'lab', recurrence: 'weekly' },
      { id: 'demo_tt_5', subjectId: 'demo_cn', day: 5, start: '09:00', end: '11:00', room: 'Network Lab', faculty: 'Dr. Bose', classType: 'lab', recurrence: 'weekly' },
      { id: 'demo_tt_6', subjectId: 'demo_ai', day: 5, start: '11:15', end: '12:15', room: 'LH-302', faculty: 'Dr. Khan', classType: 'theory', recurrence: 'weekly' }
    ];

    return {
      schemaVersion: SCHEMA_VERSION,
      isSetupCompleted: true,
      onboardingVersion: 1,
      onboardingCompletedAt: new Date().toISOString(),
      studentName: 'Demo Student',
      syncCode: DEMO_SYNC_CODE,
      syncAuthKey: DEMO_AUTH_KEY,
      accountEmail: '',
      authChoice: 'guest',
      cloudSyncEnabled: false,
      lastSyncedAt: null,
      dataRevision: 1,
      subjects,
      calendar,
      history,
      timetable,
      attendancePolicy: {
        version: 1,
        medical: 'excluded',
        od: 'present',
        excused: 'absent',
        cancelled: 'excluded',
        durationWeighting: false,
        categoryUnits: { theory: 1, lab: 1, tutorial: 1, other: 1, elective: 1 }
      },
      globalTarget: 75,
      notifPrefs: {
        enabled: true,
        categories: { belowTarget: true, danger: true, classReminder: true, weekly: true, milestones: true, system: true },
        quietHoursEnabled: false,
        quietStart: '22:00',
        quietEnd: '07:00',
        reminderLeadMinutes: 30,
        maxHistory: 80
      },
      notifications: [{
        id: 'demo_note_1',
        key: 'demo:welcome',
        category: 'system',
        title: 'Demo mode is on',
        body: 'This is sample data stored separately. Exit demo to return to your real attendance.',
        subjectId: '',
        timestamp: Date.now(),
        read: false
      }],
      simScenarios: [],
      localUpdatedAt: Date.now(),
      activeTheme: 'graphite',
      themeMode: 'dark',
      privacyMode: false,
      activeCategory: 'all',
      activeTab: 'dashboard',
      scheduleMode: 'calendar'
    };
  }

  return {
    VERSION,
    SCHEMA_VERSION,
    DEMO_STORAGE_KEY,
    WELCOME_STORAGE_KEY,
    DEMO_SYNC_CODE,
    DEMO_AUTH_KEY,
    isDemoActive,
    getActiveDemoState,
    setActiveDemoState,
    clearActiveDemoState,
    saveDemoState,
    loadDemoState,
    removeDemoState,
    isWelcomeSeen,
    markWelcomeSeen,
    shouldShowWelcome,
    onboardingStep,
    demoBannerText,
    createDemoState
  };
});
