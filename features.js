/*
 * Attendify feature layer.
 *
 * Loaded after app.js so it can reuse the app's state, toast and rendering
 * helpers. Everything added here reads from the same single source of truth
 * (appState in localStorage['attendify_state_v6']) — no demo or mock numbers.
 *
 * Sections:
 *   1. helpers
 *   2. dashboard insights
 *   3. analytics
 *   4. timetable
 *   5. simulator scenario comparison
 *   6. calendar filtering + daily summary
 *   7. notifications
 *   8. sync queue / conflict resolution
 *   9. backup export + JSON/CSV import
 */
(function () {
  'use strict';

  const C = window.AttendifyCalc;
  if (!C) {
    console.warn('[Attendify] calc.js did not load; advanced features are disabled.');
    return;
  }

  const $ = (id) => document.getElementById(id);
  const esc = (value) => C.escapeHtml(value === null || value === undefined ? '' : value);
  const liveState = () => (typeof appState !== 'undefined' ? appState : null);

  function toast(message, type, timeout) {
    if (typeof showToast === 'function') showToast(message, type || 'info', timeout || 4200);
    else console.log('[Attendify]', message);
  }

  function persist(sync) {
    if (typeof saveStateOnly !== 'function') return;
    if (sync && typeof saveState === 'function') saveState();
    else saveStateOnly();
  }

  function target() {
    const state = liveState();
    return C.clampTarget(state && state.globalTarget, 75);
  }

  function riskClass(risk) {
    return risk === 'danger' ? 'risk-danger' : risk === 'watch' ? 'risk-watch' : risk === 'safe' ? 'risk-safe' : 'risk-none';
  }

  function riskLabel(risk) {
    if (risk === 'danger') return 'Below target';
    if (risk === 'watch') return 'Near target';
    if (risk === 'safe') return 'On track';
    return 'No classes yet';
  }

  function dateLabel(iso) {
    const d = C.parseISODate(iso);
    if (!d) return iso || '—';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  // ===============================================================
  // 2. Dashboard insights
  // ===============================================================
  function renderDashboard() {
    const state = liveState();
    if (!state) return;
    const agg = C.aggregate(state.subjects, target());

    setText('miniSubjects', agg.subjects);
    setText('miniSafeBunks', agg.hasData ? agg.safeBunks : '—');
    setText('miniNeeded', agg.hasData ? (agg.classesNeeded === null ? '—' : agg.classesNeeded) : '—');
    setText('miniRisk', agg.atRisk);

    renderRiskList(agg);
    renderBelowTarget(agg);
    renderRecentActivity();
    renderUpcoming();
  }

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = String(value);
  }

  function renderRiskList(agg) {
    const host = $('dashRiskList');
    const pill = $('riskCountPill');
    if (!host) return;
    if (pill) {
      pill.textContent = agg.nearTarget
        ? `${agg.atRisk} below · ${agg.nearTarget} near`
        : String(agg.atRisk);
      pill.className = 'criteria-pill ' + (agg.atRisk ? 'pill-short' : agg.nearTarget ? 'pill-neutral' : 'pill-safe');
    }
    if (!agg.subjects) {
      host.innerHTML = '<p class="empty-inline">Add subjects to see attendance risk.</p>';
      return;
    }
    const risky = agg.rows
      .filter((row) => row.hasData && (row.risk === 'danger' || row.risk === 'watch'))
      .sort((a, b) => a.pctNum - b.pctNum);

    if (!risky.length) {
      const noData = agg.rows.every((row) => !row.hasData);
      host.innerHTML = `
        <div class="insight-empty">
          <strong>${noData ? 'No risk data yet' : 'No subjects at risk'}</strong>
          <p class="empty-inline">${noData
            ? 'Mark your first class as Present or Absent to unlock risk alerts.'
            : 'Every tracked subject is comfortably above your target.'}</p>
        </div>`;
      return;
    }

    host.innerHTML = risky.map((row) => `
      <div class="risk-row">
        <span class="risk-dot ${riskClass(row.risk)}" aria-hidden="true"></span>
        <div class="risk-copy">
          <span class="risk-name">${esc(row.name)}</span>
          <span class="risk-meta">${row.isShort
            ? `Attend ${row.classesNeeded === null ? '—' : row.classesNeeded} in a row to reach ${row.target}%`
            : `Only ${Math.max(0, Math.round(row.pctNum - row.target))} points above target`}</span>
        </div>
        <span class="risk-pct ${riskClass(row.risk)}">${row.percentage}%</span>
      </div>
    `).join('');
  }

  function renderBelowTarget(agg) {
    const host = $('dashBelowList');
    if (!host) return;
    setText('dashTargetLabel', `${agg.target}%`);
    if (!agg.subjects) {
      host.innerHTML = `
        <div class="insight-empty">
          <strong>No subjects yet</strong>
          <p class="empty-inline">Add your courses below to monitor target progress.</p>
        </div>`;
      return;
    }
    const short = agg.rows.filter((row) => row.isShort).sort((a, b) => a.pctNum - b.pctNum);
    if (!short.length) {
      host.innerHTML = `
        <div class="insight-empty">
          <strong>All subjects on track</strong>
          <p class="empty-inline">Nothing is below ${agg.target}% right now. Keep logging classes to stay safe.</p>
        </div>`;
      return;
    }
    host.innerHTML = short.map((row) => `
      <div class="below-row">
        <div class="below-copy">
          <span class="risk-name">${esc(row.name)}</span>
          <span class="risk-meta">${row.attended}/${row.total} attended · short by ${row.shortagePct}%</span>
        </div>
        <span class="below-badge">+${row.classesNeeded === null ? '∞' : row.classesNeeded} classes</span>
      </div>
    `).join('');
  }

  function renderRecentActivity() {
    const host = $('dashRecentList');
    const state = liveState();
    if (!host || !state) return;
    const rows = C.recentActivity(state, 6);
    if (!rows.length) {
      host.innerHTML = `
        <div class="insight-empty">
          <strong>No activity logged yet</strong>
          <p class="empty-inline">Mark a class as present or absent from Subjects or Calendar to see your latest logs here.</p>
        </div>`;
      return;
    }
    host.innerHTML = rows.map((row) => `
      <div class="recent-row">
        <span class="recent-badge ${row.status === 'present' ? 'is-present' : 'is-absent'}" aria-hidden="true">${row.status === 'present' ? '✓' : '✕'}</span>
        <div class="recent-copy">
          <span class="risk-name">${esc(row.subject)}</span>
          <span class="risk-meta">${esc(dateLabel(row.date))} · ${esc(row.label)}</span>
        </div>
      </div>
    `).join('');
  }

  function renderUpcoming() {
    const host = $('dashUpcomingList');
    const state = liveState();
    if (!host || !state) return;
    if (!Array.isArray(state.timetable) || state.timetable.length === 0) {
      host.innerHTML = `
        <div class="insight-empty">
          <strong>No upcoming classes scheduled</strong>
          <p class="empty-inline">Add your weekly schedule so your next lectures and labs appear here automatically.</p>
          <button type="button" class="btn-quiet btn-inline" data-action="switchTab" data-tab="timetable">Set up timetable</button>
        </div>`;
      return;
    }
    const view = C.upcomingClasses(state.timetable, new Date());
    const rows = view.upcoming.slice(0, 6);
    if (!rows.length) {
      host.innerHTML = `
        <div class="insight-empty">
          <strong>All caught up for now</strong>
          <p class="empty-inline">No remaining active classes are scheduled for this week.</p>
          <button type="button" class="btn-quiet btn-inline" data-action="switchTab" data-tab="timetable">View timetable</button>
        </div>`;
      return;
    }
    host.innerHTML = rows.map((entry) => `
      <div class="upcoming-row">
        <div class="upcoming-time">
          <span>${esc(C.formatTime12(entry.start))}</span>
          <span class="risk-meta">${esc(entry.dayLabel)}</span>
        </div>
        <div class="recent-copy">
          <span class="risk-name">${esc(entry.subjectName)}</span>
          <span class="risk-meta">${esc([entry.room, entry.faculty].filter(Boolean).join(' · ') || 'No room set')}</span>
        </div>
        ${entry.isNow ? '<span class="criteria-pill pill-safe">Now</span>' : ''}
      </div>
    `).join('');
  }

  // ===============================================================
  // 3. Analytics
  // ===============================================================
  let anaPreset = 'week';
  let anaCustom = { from: '', to: '' };
  let anaLastReport = null;

  function renderAnalytics() {
    const state = liveState();
    if (!state) return;
    const host = $('anaContent');
    const empty = $('anaEmpty');
    const weekly = C.attendanceBuckets(state, { mode: 'week', count: 8 });
    const monthly = C.attendanceBuckets(state, { mode: 'month', count: 6 });
    const agg = C.aggregate(state.subjects, target());
    const ledgerTotal = C.ledgerSummary(state).total;
    const hasAnyData = agg.conducted > 0 || ledgerTotal > 0;

    if (host) host.hidden = !hasAnyData;
    if (empty) empty.style.display = hasAnyData ? 'none' : 'flex';
    if (!hasAnyData) return;

    const trend = C.trend(weekly, 4);
    const trendWindowText = trend.direction === 'unknown'
      ? 'Insufficient history'
      : trend.window === 1
        ? '1-week comparison'
        : `${trend.window}-week windows`;

    const kpis = $('anaKpis');
    if (kpis) {
      const riskSub = agg.nearTarget
        ? `Below ${agg.target}% · ${agg.nearTarget} near target`
        : `Strictly below ${agg.target}%`;
      kpis.innerHTML = [
        {
          label: 'Overall attendance',
          value: agg.hasData ? `${agg.percentage}%` : '—',
          tone: agg.hasData && agg.isShort ? 'danger' : agg.hasData ? 'success' : 'neutral',
          subtitle: `${C.round1(agg.attended)} of ${C.round1(agg.conducted)} units`
        },
        {
          label: 'Classes attended',
          value: `${C.round1(agg.attended)}/${C.round1(agg.conducted)}`,
          tone: 'neutral',
          subtitle: `${C.round1(agg.missed)} missed · target ${agg.target}%`
        },
        {
          label: trend.direction === 'unknown'
            ? 'Weekly trend'
            : (trend.window === 1 ? '1-week trend' : `${trend.window}-week trend`),
          value: trend.direction === 'unknown'
            ? '—'
            : `${trend.delta > 0 ? '+' : ''}${C.round1(trend.delta)} pp`,
          tone: trend.direction === 'down' ? 'danger' : trend.direction === 'up' ? 'success' : 'neutral',
          subtitle: trend.direction === 'unknown'
            ? 'Needs 2+ active weeks'
            : `${C.round1(trend.current)}% vs ${C.round1(trend.previous)}% prior`
        },
        {
          label: 'Subjects at risk',
          value: String(agg.atRisk),
          tone: agg.atRisk ? 'danger' : agg.nearTarget ? 'warning' : 'success',
          subtitle: riskSub
        }
      ].map((k) => `
        <div class="mini-stat">
          <span class="mini-stat-val tone-${k.tone}">${esc(k.value)}</span>
          <span class="mini-stat-lbl">${esc(k.label)}</span>
          <span class="mini-stat-sub">${esc(k.subtitle)}</span>
        </div>
      `).join('');
    }

    const weeklyHost = $('anaWeeklyChart');
    if (weeklyHost) {
      const activeWeeks = weekly.filter((b) => b.total > 0).length;
      weeklyHost.innerHTML = barChart(weekly, agg.target, { minVisible: 4, kind: 'week' });
      setText('anaWeeklyNote', activeWeeks ? `${activeWeeks} active week${activeWeeks === 1 ? '' : 's'}` : 'No dated logs yet');
    }
    const monthlyHost = $('anaMonthlyChart');
    if (monthlyHost) {
      const activeMonths = monthly.filter((b) => b.total > 0).length;
      monthlyHost.innerHTML = barChart(monthly, agg.target, { minVisible: 3, kind: 'month' });
      setText('anaMonthlyNote', activeMonths ? `${activeMonths} active month${activeMonths === 1 ? '' : 's'}` : 'No dated logs yet');
    }

    const compareHost = $('anaSubjectBars');
    if (compareHost) {
      const rows = C.subjectComparison(state.subjects, target());
      compareHost.innerHTML = rows.length ? rows.map((row) => `
        <div class="subject-bar-row">
          <div class="subject-bar-head">
            <span class="risk-name">${esc(row.name)}</span>
            <span class="subject-bar-val ${riskClass(row.risk)}">${row.percentage}%</span>
          </div>
          <div class="bar-track wide" role="img" aria-label="${esc(row.name)}: ${row.percentage}% (${row.attended} of ${row.total} classes)">
            <span class="bar-target" style="left:${row.target}%"></span>
            <span class="bar-fill ${riskClass(row.risk)}" style="width:${Math.min(100, Math.max(0, row.pctNum))}%"></span>
          </div>
          <div class="subject-bar-meta">
            <span>${row.attended}/${row.total} attended · target ${row.target}%</span>
            <span>${row.isShort ? `Need ${row.classesNeeded === null ? '—' : row.classesNeeded} more` : `${row.safeBunks} safe bunks`}</span>
          </div>
        </div>
      `).join('') : '<p class="empty-inline">Log a few classes to compare subjects.</p>';
    }

    setText('anaTrendWindowMeta', trendWindowText);
    const trendHost = $('anaTrend');
    if (trendHost) {
      if (trend.direction === 'unknown') {
        trendHost.innerHTML = `
          <div class="insight-empty">
            <strong>Insufficient weekly history</strong>
            <p class="empty-inline">Log classes across at least 2 separate weeks to compare attendance trends accurately.</p>
          </div>`;
      } else {
        const word = trend.direction === 'up' ? 'improving' : trend.direction === 'down' ? 'declining' : 'steady';
        const periodLabel = trend.window === 1 ? '1 week' : `${trend.window} weeks`;
        const smallSample = trend.recentTotal < 3 || trend.previousTotal < 3
          ? ' Small sample size — trend may shift as more classes are logged.'
          : '';
        trendHost.innerHTML = `
          <div class="trend-block ${trend.direction === 'down' ? 'is-down' : trend.direction === 'up' ? 'is-up' : ''}">
            <span class="trend-arrow" aria-hidden="true">${trend.direction === 'up' ? '↑' : trend.direction === 'down' ? '↓' : '→'}</span>
            <div>
              <strong>Attendance is ${word} (${trend.delta > 0 ? '+' : ''}${C.round1(trend.delta)} pp)</strong>
              <p>Last ${periodLabel} (${C.round1(trend.current)}%, ${trend.recentTotal} classes) vs prior ${periodLabel} (${C.round1(trend.previous)}%, ${trend.previousTotal} classes).${smallSample}</p>
            </div>
          </div>`;
      }
    }

    const riskHost = $('anaAtRisk');
    if (riskHost) {
      const tracked = agg.rows.filter((row) => row.hasData).sort((a, b) => a.pctNum - b.pctNum);
      const below = tracked.filter((row) => row.isShort);
      const near = tracked.filter((row) => !row.isShort && row.risk === 'watch');
      const onTrack = tracked.filter((row) => !row.isShort && row.risk === 'safe');
      const tierBadge = (row) => row.isShort
        ? '<span class="risk-tier-pill is-danger">Below target</span>'
        : row.risk === 'watch'
          ? '<span class="risk-tier-pill is-watch">Near target</span>'
          : '<span class="risk-tier-pill is-safe">On track</span>';

      riskHost.innerHTML = `
        <h4 class="insight-subhead">Risk breakdown</h4>
        <div class="risk-summary-pills">
          <span class="risk-summary-chip is-danger">Below target: <strong>${below.length}</strong></span>
          <span class="risk-summary-chip is-watch">Near target: <strong>${near.length}</strong></span>
          <span class="risk-summary-chip is-safe">On track: <strong>${onTrack.length}</strong></span>
        </div>
        ${tracked.length ? tracked.map((row) => `
          <div class="risk-row">
            <span class="risk-dot ${riskClass(row.risk)}" aria-hidden="true"></span>
            <div class="risk-copy">
              <span class="risk-name">${esc(row.name)}</span>
              <span class="risk-meta">${row.attended}/${row.total} attended · target ${row.target}%</span>
            </div>
            ${tierBadge(row)}
            <span class="risk-pct ${riskClass(row.risk)}">${row.percentage}%</span>
          </div>`).join('') : '<p class="empty-inline">Mark classes to evaluate subject standing.</p>'}
      `;
    }

    const semester = $('anaSemester');
    if (semester) {
      const rows = agg.rows.filter((r) => r.hasData);
      const best = rows.slice().sort((a, b) => b.pctNum - a.pctNum)[0];
      const worst = rows.slice().sort((a, b) => a.pctNum - b.pctNum)[0];
      semester.innerHTML = `
        <div class="semester-grid">
          <div><span class="mini-stat-lbl">Semester attendance</span><strong>${agg.hasData ? agg.percentage + '%' : '—'}</strong></div>
          <div><span class="mini-stat-lbl">Classes attended / held</span><strong>${agg.attended} / ${agg.conducted}</strong></div>
          <div><span class="mini-stat-lbl">Classes missed</span><strong>${agg.missed}</strong></div>
          <div><span class="mini-stat-lbl">Safe bunks remaining</span><strong>${agg.hasData ? agg.safeBunks : '—'}</strong></div>
          <div><span class="mini-stat-lbl">Best subject</span><strong>${best ? `${esc(best.name)} · ${best.percentage}%` : '—'}</strong></div>
          <div><span class="mini-stat-lbl">Weakest subject</span><strong>${worst ? `${esc(worst.name)} · ${worst.percentage}%` : '—'}</strong></div>
        </div>`;
    }

    renderRangeReport(state);
  }

  function currentReportWindow() {
    return C.reportWindow(anaPreset, new Date(), anaCustom);
  }

  function setAnalyticsRange(preset) {
    anaPreset = preset === 'custom' ? 'custom' : preset;
    renderAnalytics();
  }

  function applyCustomAnalyticsRange() {
    const from = ($('anaFrom') || {}).value || '';
    const to = ($('anaTo') || {}).value || '';
    if (!C.isValidISODate(from) || !C.isValidISODate(to)) {
      toast('Choose both a valid start and end date.', 'error');
      return;
    }
    anaCustom = { from, to };
    anaPreset = 'custom';
    renderAnalytics();
    toast(`Showing ${from} to ${to}.`, 'info', 3000);
  }

  function renderRangeReport(state) {
    const win = currentReportWindow();
    const report = C.rangeReport(state, win.from, win.to, target());
    anaLastReport = { window: win, report };

    setText('anaRangeLabel', `${win.label} · ${win.from} to ${win.to}`);
    document.querySelectorAll('[data-action="anaRange"]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-range') === anaPreset);
    });
    const custom = $('anaCustomRange');
    if (custom) custom.hidden = anaPreset !== 'custom';
    const fromInput = $('anaFrom');
    const toInput = $('anaTo');
    if (fromInput && !fromInput.value) fromInput.value = win.from;
    if (toInput && !toInput.value) toInput.value = win.to;
    const msg = $('anaRangeMsg');
    if (msg) {
      msg.textContent = report.hasData
        ? `${report.total} recorded class${report.total === 1 ? '' : 'es'} across ${report.activeDays} day${report.activeDays === 1 ? '' : 's'}.`
        : 'No classes were recorded in this range. Nothing is estimated.';
    }

    const summary = $('anaRangeSummary');
    if (summary) {
      summary.innerHTML = `
        <div><span class="mini-stat-lbl">Attendance</span><strong>${report.hasData ? report.percentage + '%' : '—'}</strong></div>
        <div><span class="mini-stat-lbl">Present / held</span><strong>${report.present} / ${report.total}</strong></div>
        <div><span class="mini-stat-lbl">Missed</span><strong>${report.absent}</strong></div>
        <div><span class="mini-stat-lbl">Active days</span><strong>${report.activeDays}</strong></div>
        <div><span class="mini-stat-lbl">Subjects with classes</span><strong>${report.subjects.length}</strong></div>
        <div><span class="mini-stat-lbl">Longest absence run</span><strong>${report.longestAbsentStreak} day${report.longestAbsentStreak === 1 ? '' : 's'}</strong></div>`;
    }

    const subjectsHost = $('anaRangeSubjects');
    if (subjectsHost) {
      subjectsHost.innerHTML = report.subjects.length ? report.subjects.map((row) => `
        <div class="recent-row">
          <div class="recent-copy">
            <span class="risk-name">${esc(row.name)}</span>
            <span class="risk-meta">${row.present}/${row.total} attended · ${row.percentage}% · target ${row.target}%</span>
          </div>
          <span class="risk-pct ${row.isShort ? 'risk-danger' : 'risk-safe'}">${row.percentage}%</span>
        </div>`).join('') : '<p class="empty-inline">No subject has a recorded class in this range.</p>';
    }

    const insights = $('anaInsights');
    if (insights) {
      insights.innerHTML = C.reportInsights(report, target()).map((item) => `
        <div class="ana-insight">
          <span class="ana-insight-dot tone-${esc(item.tone)}" aria-hidden="true"></span>
          <div><strong>${esc(item.title)}</strong><span>${esc(item.detail)}</span></div>
        </div>`).join('');
    }

    const reportTitle = $('anaReportTitle');
    if (reportTitle) reportTitle.textContent = `${win.label} report`;
    renderPrintReport(win, report, state);
  }

  function renderPrintReport(win, report, state) {
    const host = $('anaPrintReport');
    if (!host) return;
    const student = (state && state.studentName) ? esc(state.studentName) : 'Guest';
    const rows = report.subjects.map((row) => `
      <tr><td>${esc(row.name)}</td><td>${row.present}</td><td>${row.absent}</td><td>${row.total}</td><td>${row.percentage}%</td><td>${row.target}%</td></tr>
    `).join('');
    const insights = C.reportInsights(report, target()).map((item) =>
      `<li><strong>${esc(item.title)}</strong> — ${esc(item.detail)}</li>`).join('');
    host.innerHTML = `
      <h1>Attendify attendance report</h1>
      <p>${student} · ${esc(win.label)} · ${esc(win.from)} to ${esc(win.to)} · generated ${esc(C.todayISO())}</p>
      <h2>Summary</h2>
      <table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody>
        <tr><td>Attendance</td><td>${report.hasData ? report.percentage + '%' : '—'}</td></tr>
        <tr><td>Present / held</td><td>${report.present} / ${report.total}</td></tr>
        <tr><td>Missed</td><td>${report.absent}</td></tr>
        <tr><td>Active days</td><td>${report.activeDays}</td></tr>
        <tr><td>Target</td><td>${report.target}%</td></tr>
      </tbody></table>
      <h2>Subjects</h2>
      <table><thead><tr><th>Subject</th><th>Present</th><th>Absent</th><th>Total</th><th>Attendance</th><th>Target</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6">No recorded classes in this range.</td></tr>'}</tbody></table>
      <h2>Insights</h2><ul>${insights}</ul>
      <p>Calculated only from attendance records stored in this app. Use your browser's Print dialog to save as PDF.</p>`;
  }

  function exportAnalyticsCSV() {
    if (!anaLastReport) return;
    const csv = C.reportToCSV(anaLastReport.report);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `attendify_report_${anaLastReport.window.from}_${anaLastReport.window.to}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    toast('Range report CSV downloaded.', 'success');
  }

  function printAnalyticsReport() {
    if (!anaLastReport) return;
    renderRangeReport(liveState());
    window.print();
    toast('Open the print dialog and choose “Save as PDF” if you want a PDF copy.', 'info', 6000);
  }

  function barChart(buckets, targetPct, opts) {
    const list = Array.isArray(buckets) ? buckets : [];
    const firstActive = list.findIndex((b) => b.total > 0);
    if (firstActive === -1) {
      return '<div class="insight-empty"><strong>No dated classes logged yet</strong><p class="empty-inline">Mark attendance on Dashboard, Calendar, or Timetable to populate this chart.</p></div>';
    }
    const minVisible = (opts && opts.minVisible) || 4;
    const startIdx = Math.min(firstActive, Math.max(0, list.length - minVisible));
    const visible = list.slice(startIdx);

    const cols = visible.map((bucket) => {
      const pct = bucket.pctNum;
      const height = pct === null ? 0 : Math.max(4, Math.min(100, pct));
      const level = pct === null ? 'is-empty' : pct < targetPct ? 'risk-danger' : pct < targetPct + 5 ? 'risk-watch' : 'risk-safe';
      const tip = pct === null
        ? `${bucket.label}: No classes recorded`
        : `${bucket.label}: ${pct.toFixed(1)}% · ${bucket.present} attended, ${bucket.absent} missed`;
      return `
        <div class="bar-col" tabindex="0" role="img" title="${esc(tip)}" aria-label="${esc(tip)}" data-tooltip="${esc(tip)}">
          <span class="bar-value ${pct === null ? 'is-empty' : ''}">${pct === null ? '—' : Math.round(pct) + '%'}</span>
          <span class="bar-track ${pct === null ? 'is-empty-track' : ''}"><span class="bar-fill ${level}" style="height:${height}%"></span></span>
          <span class="bar-label">${esc(bucket.label)}</span>
        </div>`;
    }).join('');
    return `<div class="bar-chart-inner${visible.length >= 6 ? ' is-dense' : ''}">
        <div class="bar-target-line" style="bottom:calc(18px + (100% - 36px) * ${Math.min(100, Math.max(0, targetPct)) / 100});" aria-hidden="true"><span>${targetPct}%</span></div>
        ${cols}
      </div>
      <p class="chart-caption">Hover or focus any bar for attended/missed counts. Empty slots mark periods with no recorded classes.</p>`;
  }

  // ===============================================================
  // 4. Timetable
  // ===============================================================
  let ttWeekOffset = 0;
  const SUBJECT_COLORS = ['#5b8cff', '#3ecf8e', '#f5a524', '#b57bff', '#f0657b', '#22c7d8'];

  function ensureTimetable() {
    const state = liveState();
    if (!state) return [];
    if (!Array.isArray(state.timetable)) state.timetable = [];
    return state.timetable;
  }

  function subjectColor(subjectId) {
    const state = liveState();
    const index = state && Array.isArray(state.subjects)
      ? state.subjects.findIndex((s) => s.id === subjectId)
      : -1;
    return SUBJECT_COLORS[(index < 0 ? 0 : index) % SUBJECT_COLORS.length];
  }

  function shiftDate(iso, days) {
    const d = C.parseISODate(iso);
    if (!d) return iso;
    d.setDate(d.getDate() + days);
    return C.formatISO(d);
  }

  function renderTimetable() {
    const state = liveState();
    if (!state) return;
    const hasSubjects = Array.isArray(state.subjects) && state.subjects.length > 0;
    const empty = $('ttEmpty');
    const body = $('ttBody');
    const weekCard = $('ttWeekCard');
    if (empty) empty.style.display = hasSubjects ? 'none' : 'flex';
    if (body) body.hidden = !hasSubjects;
    if (weekCard) weekCard.hidden = !hasSubjects;

    const select = $('ttSubject');
    if (select) {
      const previous = select.value;
      select.innerHTML = state.subjects
        .map((sub) => `<option value="${esc(sub.id)}">${esc(sub.name)}</option>`)
        .join('');
      if (previous && state.subjects.some((s) => s.id === previous)) select.value = previous;
    }
    if (!hasSubjects) return;

    const now = new Date();
    const todayIso = C.todayISO(now);
    const view = C.upcomingClasses(ensureTimetable(), now);
    const daily = C.timetableStats(ensureTimetable(), state, now);

    const dateEl = $('ttTodayDate');
    if (dateEl) {
      dateEl.textContent = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
    }
    const statsEl = $('ttDayStats');
    if (statsEl) {
      const next = daily.nextClass;
      const current = daily.currentClass;
      statsEl.innerHTML = `
        <span class="tt-stat"><strong>${daily.total}</strong> scheduled</span>
        <span class="tt-stat"><strong>${daily.completed}</strong> recorded</span>
        <span class="tt-stat"><strong>${daily.upcoming}</strong> upcoming</span>
        <span class="tt-stat"><strong>${current ? esc(C.formatTime12(current.start)) : '—'}</strong> current</span>
        <span class="tt-stat"><strong>${next ? esc(C.formatTime12(next.start)) : '—'}</strong> next</span>`;
    }

    const todayHost = $('ttToday');
    if (todayHost) {
      todayHost.innerHTML = daily.rows.length
        ? daily.rows.map((entry) => timetableRow(entry, true, todayIso)).join('')
        : '<p class="empty-inline">No classes scheduled for today. Add one below or in the weekly grid.</p>';
    }

    const upcomingHost = $('ttUpcoming');
    if (upcomingHost) {
      const rows = view.upcoming.filter((entry) => entry.dayLabel !== 'Today').slice(0, 5);
      upcomingHost.innerHTML = rows.length
        ? rows.map((entry) => timetableRow(entry, false, '')).join('')
        : '<p class="empty-inline">Nothing else scheduled this week.</p>';
    }

    renderWeekGrid(todayIso);
    const overlapNote = $('ttOverlapNote');
    if (overlapNote) {
      const clashes = C.timetableConflicts(ensureTimetable());
      overlapNote.textContent = clashes.length
        ? `${clashes.length} overlapping class pair${clashes.length === 1 ? '' : 's'} on the weekly schedule. Overlaps are only kept when explicitly accepted in the form.`
        : 'Class colours follow your subject list. Tap a class to edit, duplicate or mark attendance.';
    }
  }

  function renderWeekGrid(todayIso) {
    const host = $('ttWeek');
    if (!host) return;
    const monday = shiftDate(C.startOfWeekISO(todayIso), ttWeekOffset * 7);
    const label = $('ttWeekLabel');
    if (label) {
      label.textContent = ttWeekOffset === 0
        ? `Week of ${esc(C.shortDateLabel(monday))}`
        : `${esc(C.shortDateLabel(monday))} · ${ttWeekOffset > 0 ? '+' : ''}${ttWeekOffset} week${Math.abs(ttWeekOffset) === 1 ? '' : 's'}`;
    }

    const entries = ensureTimetable();
    let minStartMin = 8 * 60;
    let maxEndMin = 17 * 60;
    entries.forEach((entry) => {
      const s = C.timeToMinutes(entry.start);
      const e = entry.end ? C.timeToMinutes(entry.end) : s + 60;
      if (Number.isFinite(s) && s < minStartMin) minStartMin = Math.floor(s / 60) * 60;
      if (Number.isFinite(e) && e > maxEndMin) maxEndMin = Math.ceil(e / 60) * 60;
    });
    const pxPerHour = 56;
    const spanHours = Math.max(7, Math.ceil((maxEndMin - minStartMin) / 60));
    const gridHeight = Math.max(380, spanHours * pxPerHour + 16);

    const columns = [];
    for (let index = 0; index < 7; index++) {
      const day = (index + 1) % 7; // Monday first
      const iso = shiftDate(monday, index);
      const isToday = iso === todayIso;
      const dayEntries = C.timetableForDay(entries, day)
        .filter((entry) => entry.recurrence !== 'once' || !entry.date || entry.date === iso || ttWeekOffset !== 0);
      const blocks = dayEntries.map((entry) => {
        const start = C.timeToMinutes(entry.start);
        const end = entry.end ? C.timeToMinutes(entry.end) : start + 60;
        const top = Math.max(6, ((start - minStartMin) / 60) * pxPerHour + 6);
        const height = Math.max(46, ((end - start) / 60) * pxPerHour);
        const color = subjectColor(entry.subjectId);
        const classes = ['tt-grid-block', entry.cancelled ? 'is-cancelled' : '', entry.holiday ? 'is-holiday' : ''].filter(Boolean).join(' ');
        const tip = `${entry.subjectName} · ${C.formatTime12(entry.start)}${entry.end ? ' – ' + C.formatTime12(entry.end) : ''}${entry.room ? ' · ' + entry.room : ''}`;
        return `
          <button type="button" class="${classes}" style="top:${top}px;height:${height}px;--tt-color:${color};"
            data-action="ttEdit" data-id="${esc(entry.id)}" title="${esc(tip)}"
            aria-label="${esc(entry.subjectName)} at ${esc(C.formatTime12(entry.start))}${entry.cancelled ? ', cancelled' : ''}${entry.holiday ? ', holiday' : ''}">
            <strong>${esc(entry.subjectName)}</strong>
            <span>${esc(C.formatTime12(entry.start))}${entry.room ? ' · ' + esc(entry.room) : ''}</span>
            ${entry.cancelled ? '<em>Cancelled</em>' : ''}${entry.holiday ? '<em>Holiday</em>' : ''}
          </button>`;
      }).join('');
      columns.push(`
        <div class="tt-grid-day ${isToday ? 'is-today' : ''}">
          <div class="tt-grid-head"><span>${esc(C.dayName(day).slice(0, 3))}</span><strong>${Number(iso.slice(8, 10))}</strong></div>
          <div class="tt-grid-body" style="min-height:${gridHeight}px;">${blocks || '<span class="tt-grid-empty">No class</span>'}</div>
        </div>`);
    }
    host.innerHTML = columns.join('');
  }

  function timetableRow(entry, isToday, dateIso) {
    const time = entry.end
      ? `${C.formatTime12(entry.start)} – ${C.formatTime12(entry.end)}`
      : C.formatTime12(entry.start);
    const meta = [entry.room, entry.faculty, entry.classType && entry.classType !== 'theory' ? entry.classType : '']
      .filter(Boolean).join(' · ') || 'Room / faculty not set';
    const note = entry.notes ? `<span class="risk-meta">${esc(entry.notes)}</span>` : '';
    const flag = entry.cancelled ? '<span class="criteria-pill pill-short">Cancelled</span>'
      : entry.holiday ? '<span class="criteria-pill pill-neutral">Holiday</span>' : '';
    const recordable = isToday && entry.subjectId && !entry.cancelled && !entry.holiday;
    const status = entry.status && C.normalizeStatus(entry.status) !== 'none'
      ? `<span class="criteria-pill ${C.normalizeStatus(entry.status) === 'present' ? 'pill-safe' : C.normalizeStatus(entry.status) === 'absent' ? 'pill-short' : 'pill-neutral'}">${esc(C.normalizeStatus(entry.status))}</span>`
      : '';
    return `
      <div class="tt-row ${entry.isNow ? 'is-now' : ''}" style="--tt-color:${subjectColor(entry.subjectId)}">
        <div class="tt-time">
          <strong>${esc(time)}</strong>
          <span class="risk-meta">${esc(entry.dayLabel || C.dayName(entry.day))}</span>
        </div>
        <div class="recent-copy">
          <span class="risk-name">${esc(entry.subjectName)} ${flag}${status}</span>
          <span class="risk-meta">${esc(meta)}</span>
          ${note}
        </div>
        <div class="tt-actions">
          ${recordable ? `
            <div class="tt-action-group">
              <button type="button" class="act-btn act-present" data-action="ttMark" data-status="present" data-id="${esc(entry.id)}" title="Mark present" aria-label="Mark present">✓</button>
              <button type="button" class="act-btn act-absent" data-action="ttMark" data-status="absent" data-id="${esc(entry.id)}" title="Mark absent" aria-label="Mark absent">✕</button>
              <button type="button" class="act-btn" data-action="ttMark" data-status="off" data-id="${esc(entry.id)}" title="Mark cancelled class (does not count)">Off</button>
            </div>
          ` : ''}
          <div class="tt-action-group">
            ${isToday && entry.subjectId ? `<button type="button" class="act-btn" data-action="ttHistory" data-id="${esc(entry.id)}" title="View attendance history">History</button>` : ''}
            <button type="button" class="act-btn" data-action="ttDuplicate" data-id="${esc(entry.id)}" title="Duplicate class">Copy</button>
            <button type="button" class="act-btn" data-action="ttEdit" data-id="${esc(entry.id)}" title="Edit class">Edit</button>
            <button type="button" class="act-btn act-absent" data-action="ttDelete" data-id="${esc(entry.id)}" title="Delete class" aria-label="Delete class">✕</button>
          </div>
        </div>
      </div>`;
  }

  function resetTimetableForm() {
    const form = $('ttForm');
    if (form) form.reset();
    setText('ttFormTitle', 'Add a class');
    setText('ttFormMeta', 'Repeats weekly');
    const idInput = $('ttEditId');
    if (idInput) idInput.value = '';
    const cancel = $('ttCancelEdit');
    if (cancel) cancel.hidden = true;
    const msg = $('ttFormMsg');
    if (msg) msg.textContent = '';
    syncRecurrenceFields();
  }

  function syncRecurrenceFields() {
    const recurrence = $('ttRecurrence');
    const group = $('ttDateGroup');
    const day = $('ttDay');
    const isOnce = Boolean(recurrence && recurrence.value === 'once');
    if (group) group.hidden = !isOnce;
    if (day) day.disabled = isOnce;
    if (isOnce) {
      const dateInput = $('ttDate');
      if (dateInput && !dateInput.value) dateInput.value = C.todayISO();
    }
  }

  function handleTimetableSubmit(event) {
    event.preventDefault();
    const state = liveState();
    if (!state) return;
    const idInput = $('ttEditId');
    const subjectSelect = $('ttSubject');
    const dayInput = $('ttDay');
    const startInput = $('ttStart');
    const endInput = $('ttEnd');
    const roomInput = $('ttRoom');
    const facultyInput = $('ttFaculty');
    const msg = $('ttFormMsg');
    if (!subjectSelect || !dayInput || !startInput) return;

    const entry = C.normalizeTimetableEntry({
      id: (idInput && idInput.value) || undefined,
      day: dayInput.value,
      subjectId: subjectSelect.value,
      start: startInput.value,
      end: endInput ? endInput.value : '',
      room: roomInput ? roomInput.value : '',
      faculty: facultyInput ? facultyInput.value : '',
      classType: ($('ttClassType') || {}).value || 'theory',
      notes: ($('ttNotes') || {}).value || '',
      recurrence: ($('ttRecurrence') || {}).value || 'weekly',
      date: ($('ttDate') || {}).value || '',
      cancelled: Boolean(($('ttCancelled') || {}).checked),
      holiday: Boolean(($('ttHoliday') || {}).checked),
      allowOverlap: Boolean(($('ttAllowOverlap') || {}).checked)
    }, state.subjects);

    if (!entry) {
      if (msg) msg.textContent = 'Enter a valid start time (and an end time after it), and a valid date for one-off classes.';
      toast('Could not save the class: check the time and date fields.', 'error');
      return;
    }
    if (entry.recurrence === 'once' && !entry.date) {
      if (msg) msg.textContent = 'Choose the date for this one-off class.';
      toast('Choose a date for the one-off class.', 'warning');
      return;
    }

    const timetable = ensureTimetable();
    const clash = timetable.find((other) => other.id !== entry.id && C.timetableOverlap(other, entry));
    if (clash && !entry.allowOverlap) {
      const warning = `This overlaps "${clash.subjectName}" at ${C.formatTime12(clash.start)}. Tick “allow overlap” to save it anyway.`;
      if (msg) msg.textContent = warning;
      toast(warning, 'warning');
      return;
    }

    const existingIndex = timetable.findIndex((item) => item.id === entry.id);
    if (existingIndex >= 0) timetable[existingIndex] = entry;
    else timetable.push(entry);

    state.localUpdatedAt = Date.now();
    persist(true);
    resetTimetableForm();
    renderTimetable();
    renderDashboard();
    toast(existingIndex >= 0 ? 'Class updated.' : 'Class added to your timetable.', 'success');
  }

  function editTimetableEntry(id) {
    const state = liveState();
    if (!state) return;
    const entry = ensureTimetable().find((item) => item.id === id);
    if (!entry) return;
    const idInput = $('ttEditId');
    if (idInput) idInput.value = entry.id;
    const subject = $('ttSubject');
    if (subject) subject.value = entry.subjectId || '';
    const day = $('ttDay');
    if (day) day.value = String(entry.day);
    const start = $('ttStart');
    if (start) start.value = entry.start;
    const end = $('ttEnd');
    if (end) end.value = entry.end || '';
    const room = $('ttRoom');
    if (room) room.value = entry.room || '';
    const faculty = $('ttFaculty');
    if (faculty) faculty.value = entry.faculty || '';
    const type = $('ttClassType');
    if (type) type.value = entry.classType || 'theory';
    const notes = $('ttNotes');
    if (notes) notes.value = entry.notes || '';
    const recurrence = $('ttRecurrence');
    if (recurrence) recurrence.value = entry.recurrence || 'weekly';
    const date = $('ttDate');
    if (date) date.value = entry.date || C.todayISO();
    const cancelled = $('ttCancelled');
    if (cancelled) cancelled.checked = Boolean(entry.cancelled);
    const holiday = $('ttHoliday');
    if (holiday) holiday.checked = Boolean(entry.holiday);
    const overlap = $('ttAllowOverlap');
    if (overlap) overlap.checked = Boolean(entry.allowOverlap);
    syncRecurrenceFields();
    setText('ttFormTitle', 'Edit class');
    setText('ttFormMeta', entry.recurrence === 'once' ? `One-off · ${entry.date}` : 'Repeats weekly');
    const cancelBtn = $('ttCancelEdit');
    if (cancelBtn) cancelBtn.hidden = false;
    const form = $('ttForm');
    if (form && form.scrollIntoView) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function deleteTimetableEntry(id) {
    const state = liveState();
    if (!state) return;
    const timetable = ensureTimetable();
    const entry = timetable.find((item) => item.id === id);
    if (!entry) return;
    if (!window.confirm(`Delete ${entry.subjectName} on ${C.dayName(entry.day)} at ${C.formatTime12(entry.start)}?`)) return;
    state.timetable = timetable.filter((item) => item.id !== id);
    state.localUpdatedAt = Date.now();
    persist(true);
    renderTimetable();
    renderDashboard();
    toast('Class removed from the timetable.', 'success');
  }

  function duplicateTimetableEntry(id) {
    const state = liveState();
    if (!state) return;
    const entry = ensureTimetable().find((item) => item.id === id);
    if (!entry) return;
    const copy = Object.assign({}, entry, {
      id: 'tt_' + Date.now() + '_' + Math.floor(Math.random() * 1e6),
      subjectName: entry.subjectName,
      allowOverlap: true
    });
    // A straight duplicate overlaps the original; keep it explicit and warn.
    ensureTimetable().push(copy);
    state.localUpdatedAt = Date.now();
    persist(true);
    renderTimetable();
    toast('Class duplicated. Move its time to avoid an overlap.', 'warning');
  }

  function markTimetableAttendance(id, status) {
    const state = liveState();
    if (!state || !['present', 'absent', 'off', 'cancelled', 'medical', 'od', 'excused'].includes(status)) return;
    const entry = ensureTimetable().find((item) => item.id === id);
    if (!entry || !entry.subjectId || entry.cancelled || entry.holiday) return;
    if (typeof recordAttendanceEntry !== 'function') return;
    const dateIso = C.todayISO();
    const policy = C.sanitizeAttendancePolicy(state.attendancePolicy);
    const opts = {};
    if (policy.durationWeighting && entry.start && entry.end) {
      opts.durationWeighted = true;
      opts.start = entry.start;
      opts.end = entry.end;
    }
    // recordAttendanceEntry deduplicates by date + subject id and adjusts
    // weighted subject totals itself, so repeated taps never double-count.
    if (recordAttendanceEntry(dateIso, entry.subjectId, status, opts) === false) {
      toast('Today is marked as a holiday. Remove holiday in Calendar to log attendance.', 'warning', 3200);
      return;
    }
    const canonical = C.normalizeStatus(status);
    renderTimetable();
    renderDashboard();
    renderAnalytics();
    toast(`${entry.subjectName}: marked ${canonical === 'cancelled' ? 'off (not counted)' : canonical} for today.`, canonical === 'absent' ? 'error' : 'success');
  }

  function viewTimetableHistory(id) {
    const entry = ensureTimetable().find((item) => item.id === id);
    if (!entry || !entry.subjectId) return;
    if (typeof openSubjectHistoryDrawer === 'function') {
      openSubjectHistoryDrawer(entry.subjectId);
      return;
    }
    toast('Open My Subjects and choose this subject to see its full history.', 'info');
  }

  function shiftTimetableWeek(delta) {
    ttWeekOffset = C.clampInt(ttWeekOffset + delta, -260, 260);
    renderTimetable();
  }

  // ===============================================================
  // 5. Simulator scenario comparison
  // ===============================================================
  function renderSimulatorExtras() {
    const state = liveState();
    const host = $('simCompare');
    const targetRow = $('simTargetRow');
    if (!state) return;

    if (targetRow) {
      targetRow.innerHTML = [75, 80, 85].map((pct) => `
        <button type="button" class="filter-chip ${target() === pct ? 'active' : ''}" data-action="setTarget" data-target="${pct}">${pct}%</button>
      `).join('') + `<button type="button" class="filter-chip" data-action="openTargetModal">Custom · ${target()}%</button>`;
    }

    if (!host) return;
    const select = $('calcSubjectSelect');
    const subject = state.subjects.find((sub) => sub.id === (select && select.value)) || state.subjects[0];
    if (!subject) {
      host.innerHTML = '<p class="empty-inline">Add a subject to compare scenarios.</p>';
      return;
    }

    const attendInput = $('calcAttendNext');
    const missInput = $('calcBunkNext');
    const live = {
      label: 'Current plan',
      attend: C.clampInt(attendInput && attendInput.value, 0, 500, 0),
      miss: C.clampInt(missInput && missInput.value, 0, 500, 0)
    };
    const saved = (Array.isArray(state.simScenarios) ? state.simScenarios : [])
      .map((sc) => ({ label: 'Saved plan', attend: sc.attend, miss: sc.miss, subjectId: sc.subjectId }))
      .filter((sc) => !sc.subjectId || sc.subjectId === subject.id);

    const scenarios = [live].concat(saved).slice(0, 3);
    host.innerHTML = scenarios.map((scenario, index) => {
      const projection = C.project(subject, scenario, target());
      const tone = projection.pctNum < target() ? 'danger' : 'success';
      return `
        <div class="scenario-card ${index === 0 ? 'is-live' : ''}">
          <span class="scenario-label">${esc(scenario.label)}${index > 0 ? ' ' + index : ''}</span>
          <span class="scenario-pct tone-${tone}">${projection.percentage}%</span>
          <span class="risk-meta">+${scenario.attend} attended · +${scenario.miss} missed</span>
          <span class="scenario-note">${projection.meets
            ? `${projection.safeBunksAfter} safe bunks left`
            : `Needs ${projection.neededAfter === null ? 'an unreachable' : projection.neededAfter} more present ${projection.neededAfter === 1 ? 'class' : 'classes'}`}</span>
        </div>`;
    }).join('') + `
      <div class="scenario-actions">
        <button type="button" class="btn-quiet" data-action="simSaveScenario">Save this plan</button>
        ${saved.length ? '<button type="button" class="btn-quiet" data-action="simClearScenarios">Clear saved</button>' : ''}
      </div>`;
  }

  function saveSimScenario() {
    const state = liveState();
    if (!state) return;
    const select = $('calcSubjectSelect');
    const attendInput = $('calcAttendNext');
    const missInput = $('calcBunkNext');
    const attend = C.clampInt(attendInput && attendInput.value, 0, 500, 0);
    const miss = C.clampInt(missInput && missInput.value, 0, 500, 0);
    if (attend === 0 && miss === 0) {
      toast('Set how many classes you plan to attend or miss first.', 'warning');
      return;
    }
    state.simScenarios = (Array.isArray(state.simScenarios) ? state.simScenarios : []).slice(-2);
    state.simScenarios.push({ subjectId: select ? select.value : '', attend, miss });
    state.localUpdatedAt = Date.now();
    persist(true);
    renderSimulatorExtras();
    toast('Scenario saved for comparison.', 'success');
  }

  function clearSimScenarios() {
    const state = liveState();
    if (!state) return;
    state.simScenarios = [];
    persist(true);
    renderSimulatorExtras();
    toast('Saved scenarios cleared.', 'info');
  }

  // ===============================================================
  // 6. Calendar filter + daily summary
  // ===============================================================
  let calendarFilter = 'all';

  function renderCalendarFilter() {
    const select = $('calSubjectFilter');
    const state = liveState();
    if (!select || !state) return;
    const previous = calendarFilter;
    select.innerHTML = '<option value="all">All subjects</option>' + state.subjects
      .map((sub) => `<option value="${esc(sub.id)}">${esc(sub.name)}</option>`)
      .join('');
    if (previous !== 'all' && state.subjects.some((s) => s.id === previous)) select.value = previous;
    else {
      calendarFilter = 'all';
      select.value = 'all';
    }
  }

  function applyCalendarFilter() {
    const state = liveState();
    if (!state) return;

    const summary = $('calDaySummary');
    if (summary) {
      const day = state.calendar[calSelectedDate] || { isHoliday: false, entries: {} };
      const counts = { present: 0, absent: 0, off: 0, none: 0 };
      state.subjects.forEach((sub) => {
        const status = (day.entries && day.entries[sub.id]) || 'none';
        counts[status] = (counts[status] || 0) + 1;
      });
      summary.textContent = day.isHoliday
        ? `Holiday · ${counts.present} present · ${counts.absent} absent`
        : `${counts.present} present · ${counts.absent} absent · ${counts.off} cancelled · ${counts.none} not marked`;
    }

    const list = $('calDailySubjectsList');
    if (list && calendarFilter !== 'all') {
      Array.prototype.forEach.call(list.children, (row) => {
        const actions = row.querySelectorAll('[data-subid]');
        const subId = actions.length ? actions[0].getAttribute('data-subid') : null;
        if (!subId) return;
        row.style.display = calendarFilter === 'all' || subId === calendarFilter ? '' : 'none';
      });
    }

    const grid = $('calGridDays');
    if (grid) {
      Array.prototype.forEach.call(grid.querySelectorAll('.cal-cell[data-date]'), (cell) => {
        const date = cell.getAttribute('data-date');
        const day = state.calendar[date];
        const dotRow = cell.querySelector('.cal-dot-row');
        if (!day || !day.entries) return;
        let present = 0;
        let absent = 0;
        Object.keys(day.entries).forEach((subId) => {
          if (calendarFilter !== 'all' && subId !== calendarFilter) return;
          if (day.entries[subId] === 'present') present++;
          if (day.entries[subId] === 'absent') absent++;
        });
        const dot = dotRow && dotRow.querySelector('.cal-dot');
        if (!dot || day.isHoliday) return;
        dot.className = 'cal-dot ' + (present && absent ? 'dot-mix' : present ? 'dot-pres' : absent ? 'dot-abs' : 'dot-none');
        cell.classList.toggle('cal-filter-empty', calendarFilter !== 'all' && !present && !absent);
      });
    }
  }

  function setCalendarFilter(value) {
    calendarFilter = value || 'all';
    if (typeof renderCalendar === 'function') renderCalendar();
    else applyCalendarFilter();
  }

  // ===============================================================
  // 7. Notifications
  // ===============================================================
  let notificationFilter = 'all';

  function prefs() {
    const state = liveState();
    if (!state) return null;
    if (!state.notifPrefs || typeof state.notifPrefs !== 'object' || !state.notifPrefs.categories) {
      state.notifPrefs = C.sanitizeNotifPrefs(state.notifPrefs || {});
    }
    return state.notifPrefs;
  }

  function permissionLabel() {
    const permission = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
    if (permission === 'granted') return 'Device notifications allowed while this tab is open.';
    if (permission === 'denied') return 'Device notifications blocked in browser settings — in-app alerts still work.';
    return 'In-app alerts are on. Device pop-ups need browser permission.';
  }

  function renderNotificationSettings() {
    const p = prefs();
    if (!p) return;
    const enabled = $('notifEnabled');
    if (enabled) enabled.checked = p.enabled !== false;
    ['belowTarget', 'danger', 'classReminder', 'weekly', 'milestones'].forEach((key) => {
      const input = document.querySelector(`[data-notif-key="${key}"]`);
      if (input) input.checked = p.categories[key] !== false;
    });
    const status = $('notifPermissionStatus');
    if (status) status.textContent = permissionLabel();
    const status2 = $('notifPermissionStatus2');
    if (status2) status2.textContent = permissionLabel();

    const lead = $('notifLead');
    if (lead) {
      const allowed = [10, 30, 60, 120];
      lead.value = String(allowed.includes(p.reminderLeadMinutes) ? p.reminderLeadMinutes : 30);
    }
    const quiet = $('notifQuietEnabled');
    if (quiet) quiet.checked = Boolean(p.quietHoursEnabled);
    const quietStart = $('notifQuietStart');
    if (quietStart) quietStart.value = p.quietStart;
    const quietEnd = $('notifQuietEnd');
    if (quietEnd) quietEnd.value = p.quietEnd;

    const shouldHide = typeof Notification === 'undefined' ||
      Notification.permission === 'granted' ||
      (Notification.permission === 'denied' && p.permissionDenied);
    ['notifEnableBtn', 'notifEnableBtn2'].forEach((id) => {
      const btn = $(id);
      if (btn) btn.hidden = shouldHide;
    });
  }

  function handleNotifToggle(input) {
    const p = prefs();
    if (!p || !input) return;
    const key = input.getAttribute('data-notif-key');
    if (key === 'enabled') p.enabled = input.checked;
    else if (key) {
      p[key] = input.checked;
      if (p.categories && Object.prototype.hasOwnProperty.call(p.categories, key)) p.categories[key] = input.checked;
    }
    const state = liveState();
    state.localUpdatedAt = Date.now();
    persist(true);
    renderNotificationSettings();
    toast(`${input.checked ? 'Enabled' : 'Disabled'} ${labelForPref(key)}.`, 'info', 2400);
  }

  function labelForPref(key) {
    const labels = {
      enabled: 'notifications',
      belowTarget: 'below-target alerts',
      danger: 'danger-zone alerts',
      classReminder: 'class reminders',
      weekly: 'weekly summary',
      milestones: 'milestone alerts'
    };
    return labels[key] || 'notifications';
  }

  function requestNotificationPermission() {
    if (typeof Notification === 'undefined') {
      toast('This browser does not support device notifications. In-app alerts still work.', 'warning');
      return;
    }
    if (Notification.permission === 'denied') {
      const p = prefs();
      if (p) { p.permissionDenied = true; persist(true); }
      renderNotificationSettings();
      toast('Device notifications are blocked in browser settings. In-app alerts still work.', 'info', 6000);
      return;
    }
    Notification.requestPermission().then((result) => {
      const p = prefs();
      if (p) p.permissionDenied = result === 'denied';
      persist(true);
      renderNotificationSettings();
      toast(result === 'granted'
        ? 'Device notifications enabled for this tab.'
        : 'Device pop-ups were not enabled. In-app alerts still work.', result === 'granted' ? 'success' : 'info');
    }).catch(() => {
      toast('Could not request notification permission. In-app alerts still work.', 'error');
    });
  }

  function pushNotification(title, body, key) {
    const p = prefs();
    if (!p || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (p.permissionDenied) return;
    if (C.isQuietHour(p, new Date())) return; // quiet hours suppress only the device pop-up
    try {
      new Notification(title, { body, tag: 'attendify-' + (key || title).replace(/[^A-Za-z0-9_-]/g, '-') });
    } catch (err) {
      /* Some browsers only allow notifications from a service worker. */
    }
  }

  function notificationTone(category) {
    if (category === 'danger') return 'error';
    if (category === 'milestones') return 'success';
    if (category === 'weekly') return 'info';
    return 'warning';
  }

  function ensureNotifications() {
    const state = liveState();
    if (!state) return [];
    if (!Array.isArray(state.notifications)) state.notifications = [];
    state.notifications = C.sanitizeNotifications(state.notifications, state.notifPrefs);
    return state.notifications;
  }

  function checkNotifications() {
    const state = liveState();
    const p = prefs();
    if (!state || !p || p.enabled === false) return [];
    const now = new Date();
    const existing = ensureNotifications().map((note) => note.key);
    const result = C.buildNotificationCandidates(state, now, p, existing);

    Object.keys(result.prefUpdates).forEach((key) => { p[key] = result.prefUpdates[key]; });
    result.candidates.forEach((candidate) => {
      const record = C.sanitizeNotification(candidate);
      if (!record) return;
      state.notifications.unshift(record);
      toast(record.body, notificationTone(record.category), 6000);
      pushNotification(record.title, record.body, record.key);
    });

    state.notifications = C.sanitizeNotifications(state.notifications, p);
    if (result.candidates.length || Object.keys(result.prefUpdates).length) {
      state.localUpdatedAt = Date.now();
      persist(true);
    }
    renderNotificationCenter();
    renderNotificationSettings();
    return result.candidates;
  }

  function setNotificationFilter(filter) {
    notificationFilter = filter || 'all';
    renderNotificationCenter();
  }

  function renderNotificationCenter() {
    const state = liveState();
    if (!state) return;
    const notes = ensureNotifications();
    const unread = notes.filter((n) => !n.read).length;
    setText('notifUnreadCount', `${unread} unread`);
    if (window.AttendifyApp && typeof window.AttendifyApp.updateNotificationBell === 'function') {
      window.AttendifyApp.updateNotificationBell();
    } else {
      const badge = $('headerNotifBadge');
      if (badge) {
        badge.textContent = unread > 99 ? '99+' : String(unread);
        badge.hidden = unread === 0;
      }
    }
    document.querySelectorAll('[data-action="notifFilter"]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-filter') === notificationFilter);
    });

    const host = $('notifList');
    if (!host) return;
    const visible = notes.filter((n) => {
      if (notificationFilter === 'unread') return !n.read;
      if (notificationFilter !== 'all') return n.category === notificationFilter;
      return true;
    });
    host.innerHTML = visible.length ? visible.map((note) => `
      <div class="notif-item ${note.read ? '' : 'is-unread'}">
        <div>
          <strong>${esc(note.title)}</strong>
          <p>${esc(note.body)}</p>
          <time datetime="${esc(new Date(note.timestamp).toISOString())}">${esc(new Date(note.timestamp).toLocaleString())}</time>
        </div>
        <div class="ana-report-actions">
          ${note.read ? '' : `<button type="button" class="act-btn" data-action="notifRead" data-id="${esc(note.id)}">Mark read</button>`}
          <button type="button" class="act-btn act-absent" data-action="notifDelete" data-id="${esc(note.id)}" aria-label="Delete notification">✕</button>
        </div>
      </div>`).join('') : '<p class="empty-inline">No alerts in this view. Real alerts are created automatically when your records need attention.</p>';
  }

  function markNotificationRead(id, all) {
    const notes = ensureNotifications();
    let changed = false;
    notes.forEach((note) => {
      if ((all || note.id === id) && !note.read) { note.read = true; changed = true; }
    });
    if (!changed) return;
    stateChanged();
    toast(all ? 'All alerts marked as read.' : 'Alert marked as read.', 'success', 2400);
  }

  function deleteNotification(id, all) {
    const state = liveState();
    if (!state) return;
    const before = state.notifications.length;
    state.notifications = all ? [] : state.notifications.filter((note) => note.id !== id);
    if (state.notifications.length === before) return;
    stateChanged();
    toast(all ? 'Notification history cleared.' : 'Alert removed.', 'info', 2400);
  }

  function stateChanged() {
    const state = liveState();
    if (state) state.localUpdatedAt = Date.now();
    persist(true);
    renderNotificationCenter();
    renderNotificationSettings();
  }

  function handleReminderPreference(input) {
    const p = prefs();
    if (!p) return;
    const id = input.id;
    if (id === 'notifLead') {
      const allowed = [10, 30, 60, 120];
      const value = C.clampInt(input.value, 10, 120, 30);
      p.reminderLeadMinutes = allowed.includes(value) ? value : 30;
    } else if (id === 'notifQuietEnabled') {
      p.quietHoursEnabled = Boolean(input.checked);
    } else if (id === 'notifQuietStart') {
      p.quietStart = C.normalizeTime(input.value) || '22:00';
    } else if (id === 'notifQuietEnd') {
      p.quietEnd = C.normalizeTime(input.value) || '07:00';
    } else {
      return;
    }
    stateChanged();
  }

  // ===============================================================
  // 8. Durable offline outbox, sync guard + conflict resolution
  // ===============================================================
  let pendingConflict = null;
  let pendingImport = null;
  let lastRemoteCheckAt = 0;
  let forceRemoteCheck = false;
  let pendingConflictRevision;
  let pendingConflictAccount;
  let approvedConflict;
  let syncingNow = false;
  let retryTimer = null;
  let offlineAdapter = null;
  let offlineOps = [];
  let lastPushedFingerprint = '';

  const OFFLINE = () => (typeof window.AttendifyOffline !== 'undefined' ? window.AttendifyOffline : null);
  const isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

  function syncMeta() {
    const state = liveState();
    if (!state) return { pending: false, retries: 0, lastError: '', queuedAt: 0 };
    if (!state.syncMeta || typeof state.syncMeta !== 'object') state.syncMeta = C.sanitizeSyncMeta({});
    return state.syncMeta;
  }

  function stateFingerprint() {
    try {
      return C.fingerprintState(liveState() || {});
    } catch (err) {
      return '';
    }
  }

  function persistOfflineOps() {
    if (!offlineAdapter) return;
    offlineAdapter.put('operations', 'outbox', offlineOps)
      .catch((err) => console.warn('[Attendify] Could not persist the offline outbox:', err));
  }

  function persistOfflineMeta() {
    if (!offlineAdapter) return;
    offlineAdapter.put('meta', 'sync', {
      lastPushedFingerprint,
      storage: offlineAdapter.kind,
      updatedAt: Date.now()
    }).catch((err) => console.warn('[Attendify] Could not persist sync metadata:', err));
  }

  function queueOfflineOperation(raw) {
    if (window.AttendifyApp && typeof window.AttendifyApp.isDemoMode === 'function' && window.AttendifyApp.isDemoMode()) return;
    const O = OFFLINE();
    if (!O) return;
    const result = O.enqueueOperation(offlineOps, raw);
    if (!result.added) return;
    offlineOps = result.operations;
    persistOfflineOps();
    renderSyncStatus();
  }

  /** Every attendance mutation becomes a durable record before it is pushed. */
  function installQueueWrappers() {
    if (typeof window.recordAttendanceEntry === 'function' && !window.recordAttendanceEntry.__attendifyOffline) {
      const originalMark = window.recordAttendanceEntry;
      const wrappedMark = function () {
        const result = originalMark.apply(this, arguments);
        if (result === false) return false;
        const fp = stateFingerprint();
        const date = String(arguments[0] || '');
        const subId = String(arguments[1] || '');
        queueOfflineOperation({
          id: `attendance:${date}:${subId}:${fp}`,
          type: 'attendance',
          entity: 'calendar',
          ref: `${date}:${subId}`,
          fingerprint: fp,
          createdAt: Date.now()
        });
        return result;
      };
      wrappedMark.__attendifyOffline = true;
      window.recordAttendanceEntry = wrappedMark;
    }

    if (typeof window.queueCloudSync === 'function' && !window.queueCloudSync.__attendifyOffline) {
      const originalQueue = window.queueCloudSync;
      const wrappedQueue = function () {
        const fp = stateFingerprint();
        if (fp) {
          queueOfflineOperation({
            id: `state:${fp}`,
            type: 'state',
            entity: 'state',
            ref: '',
            fingerprint: fp,
            createdAt: Date.now()
          });
        }
        return originalQueue.apply(this, arguments);
      };
      wrappedQueue.__attendifyOffline = true;
      window.queueCloudSync = wrappedQueue;
    }
  }

  /** Load persisted work, keeping anything queued before the adapter was ready. */
  function installOfflineLayer() {
    installQueueWrappers();
    const O = OFFLINE();
    if (!O) {
      renderSyncStatus();
      return;
    }
    O.createAdapter().then((adapter) => {
      offlineAdapter = adapter;
      return Promise.all([adapter.getAll('operations'), adapter.get('meta', 'sync')]);
    }).then((results) => {
      const rows = Array.isArray(results[0]) ? results[0] : [];
      rows.forEach((row) => {
        if (!row || !Array.isArray(row.value)) return;
        row.value.forEach((item) => {
          offlineOps = O.enqueueOperation(offlineOps, item).operations;
        });
      });
      persistOfflineOps();
      const meta = results[1];
      if (meta && typeof meta === 'object' && meta.lastPushedFingerprint) {
        lastPushedFingerprint = String(meta.lastPushedFingerprint).slice(0, 40);
      }
      cancelRetry();
      if (isOnline() && O.pendingOperations(offlineOps).length) scheduleRetry();
      renderSyncStatus();
    }).catch((err) => {
      console.warn('[Attendify] Offline outbox could not be opened:', err);
      renderSyncStatus();
    });
  }

  function renderSyncStatus() {
    const pill = $('syncStatusPill');
    const note = $('syncQueueNote');
    const detail = $('syncOutboxDetail');
    const retry = $('syncRetryBtn');
    const meta = syncMeta();
    const online = isOnline();
    const state = liveState();
    const O = OFFLINE();
    const summary = O ? O.operationSummary(offlineOps) : { pending: 0, count: 0, oldestAt: 0 };
    const pending = summary.pending;

    let label = 'Not synced yet';
    let tone = 'pill-neutral';
    if (pendingConflict) { label = 'Conflict — needs review'; tone = 'pill-short'; }
    else if (!online) { label = pending ? `Offline · ${pending} queued` : 'Offline'; tone = 'pill-neutral'; }
    else if (syncingNow) { label = 'Syncing…'; tone = 'pill-neutral'; }
    else if (pending > 0) { label = `${pending} change${pending === 1 ? '' : 's'} queued`; tone = 'pill-short'; }
    else if (meta.lastError) { label = 'Sync failed'; tone = 'pill-short'; }
    else if (state && state.lastSyncedAt) { label = 'Synced'; tone = 'pill-safe'; }

    if (pill) {
      pill.textContent = label;
      pill.className = 'criteria-pill ' + tone;
    }

    let storageNote;
    if (!offlineAdapter) storageNote = 'Offline storage could not be opened — queued changes may not survive a reload.';
    else if (offlineAdapter.durable) storageNote = `Queued changes are stored on this device (${offlineAdapter.kind}).`;
    else storageNote = 'Browser storage is blocked — this queue exists only in the current tab and will be lost on reload.';

    const pendingNote = pending
      ? `${pending} change${pending === 1 ? '' : 's'} awaiting upload${summary.oldestAt ? ` since ${new Date(summary.oldestAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''}. `
      : '';
    if (note) {
      note.textContent = !online
        ? `${pendingNote}You are offline. Changes are saved locally and retried when the connection returns.`
        : pendingConflict
          ? 'A different cloud copy was found. Nothing was overwritten — choose an option below.'
          : pending > 0
            ? `${pendingNote}Retries happen automatically; an item is cleared only after the server accepts the upload.`
            : meta.lastError
              ? `Last attempt failed: ${meta.lastError}. Your local records are intact.`
              : state && state.lastSyncedAt
                ? `Last uploaded ${new Date(state.lastSyncedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`
                : 'Cloud backup starts once you add a subject.';
    }
    if (detail) detail.textContent = storageNote;
    if (retry) retry.hidden = !(pending > 0 || Boolean(meta.lastError) || !online || Boolean(pendingConflict));
  }

  function cancelRetry() {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function scheduleRetry() {
    if (retryTimer || !isOnline()) return;
    const O = OFFLINE();
    const attempts = O ? O.pendingOperations(offlineOps).map((op) => op.attempts) : [];
    const worst = attempts.length ? Math.max.apply(null, attempts) : 0;
    const delay = Math.min(300000, 5000 * Math.pow(2, Math.min(worst, 5)));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!isOnline()) return;
      forceRemoteCheck = true;
      const sync = window.syncToCloudStorage;
      if (typeof sync === 'function') Promise.resolve(sync()).catch(() => {});
    }, delay);
  }

  function noteFailure(reason) {
    const meta = syncMeta();
    meta.pending = true;
    meta.queuedAt = Date.now();
    meta.lastError = String(reason || 'Sync failed').slice(0, 160);
    const O = OFFLINE();
    if (O) {
      const ids = O.pendingOperations(offlineOps).map((op) => op.id);
      if (ids.length) {
        offlineOps = O.markOperationAttempts(offlineOps, ids, meta.lastError);
        persistOfflineOps();
      }
    }
    persist();
    renderSyncStatus();
  }

  function markSyncPending(reason) {
    noteFailure(reason || 'Offline');
  }

  function clearSyncPending() {
    const meta = syncMeta();
    meta.pending = false;
    meta.lastError = '';
    meta.retries = 0;
    persist();
    renderSyncStatus();
  }

  function storeConflictRecord(remoteData, reason) {
    if (!offlineAdapter) return;
    let remoteFingerprint = '';
    try { remoteFingerprint = C.fingerprintState(remoteData || {}); } catch (err) { /* keep empty */ }
    offlineAdapter.put('conflicts', 'latest', {
      reason: String(reason || 'diverged').slice(0, 80),
      remoteFingerprint,
      createdAt: Date.now(),
      status: 'open'
    }).catch((err) => console.warn('[Attendify] Could not record the sync conflict:', err));
  }

  function resolveConflictRecord(status) {
    if (!offlineAdapter) return;
    offlineAdapter.put('conflicts', 'latest', { status, resolvedAt: Date.now() })
      .catch((err) => console.warn('[Attendify] Could not update the sync conflict record:', err));
  }

  function recordResolution(mode, fp) {
    queueOfflineOperation({
      id: `conflict:${mode}:${Date.now()}`,
      type: 'conflict-resolution',
      entity: 'sync',
      ref: mode,
      fingerprint: fp,
      createdAt: Date.now()
    });
  }

  /** Run the real push, then acknowledge only the work captured before it. */
  async function pushWithOutbox(original, self, args) {
    const O = OFFLINE();
    const capturedIds = O ? O.pendingOperations(offlineOps).map((op) => op.id) : [];
    syncingNow = true;
    renderSyncStatus();
    let result;
    try {
      result = await original.apply(self, args);
    } catch (err) {
      result = { ok: false, error: (err && err.message) || 'Network unavailable' };
    } finally {
      syncingNow = false;
    }

    if (result && result.ok) {
      // HTTP 200 from /push is the only condition that clears queued work.
      const fp = stateFingerprint();
      if (O && capturedIds.length) {
        offlineOps = O.markOperations(offlineOps, capturedIds, {
          status: 'synced', syncedAt: Date.now(), fingerprint: fp, lastError: ''
        });
        persistOfflineOps();
      }
      lastPushedFingerprint = fp;
      persistOfflineMeta();
      clearSyncPending();
      cancelRetry();
    } else if (result && !result.busy) {
      const message = (result && result.error) || 'Sync failed';
      noteFailure(message);
      if (result.updateRequired || result.retryable === false) {
        // An incompatible/old-schema client must not retry forever. Queued
        // work stays pending and local attendance is never cleared.
        cancelRetry();
        toast(message + ' Update Attendify; unsynchronized local attendance has been preserved.', 'warning', 8000);
      } else {
        scheduleRetry();
      }
    }
    renderSyncStatus();
    return result;
  }

  /**
   * Pull first, then push. A remote copy that differs from both our current
   * data and the last snapshot we pushed is a conflict the user must resolve.
   */
  function installSyncGuard() {
    if (typeof window.syncToCloudStorage !== 'function' || window.syncToCloudStorage.__attendifyOfflineGuard) return;
    const original = window.syncToCloudStorage;

    const guarded = async function () {
      if (window.AttendifyApp?.isDemoMode?.()) return { ok: false, demo: true, error: 'Demo mode never touches cloud storage.' };
      const state = liveState();
      if (!state || !state.syncCode || !state.syncAuthKey) return { ok: false, error: 'Pairing credentials required' };
      if (!isOnline()) {
        markSyncPending('Offline');
        return { ok: false, queued: true, error: 'offline' };
      }

      const code = state.syncCode;
      const token = state.syncAuthKey;
      const stillCurrent = () => liveState() === state && state.syncCode === code && state.syncAuthKey === token;
      const approved = approvedConflict?.code === code && approvedConflict?.token === token ? approvedConflict : undefined;
      approvedConflict = undefined;
      const readCloud = async () => {
        const response = await syncApiRequest('/pull', { sync_code: code, auth_token: token });
        if (response.status === 404) {
          const missing = await response.json();
          if (missing.revision === null) return { data: null, revision: null };
          throw new Error('Cloud sync needs a server update.');
        }
        if (!response.ok) throw new Error('Cloud check failed (' + response.status + ')');
        const snapshot = await response.json();
        if (!snapshot.data || typeof snapshot.revision !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot.revision)) {
          throw new Error('Cloud sync needs a server update.');
        }
        return snapshot;
      };
      const showConflict = (snapshot) => {
        openSyncConflict(snapshot.data, snapshot.data ? 'cloud revision changed' : 'cloud backup was removed', snapshot.revision);
        noteFailure('Conflict - awaiting your choice');
        return { ok: false, conflict: true };
      };

      try {
        const remote = await readCloud();
        if (!stillCurrent()) return { ok: false, busy: true };
        const known = cloudRevisionFor(code);
        const matchesLocal = known === undefined && remote.data && C.cloudContentEquals(state, remote.data);
        const safe = approved ? approved.revision === remote.revision
          : remote.revision === known || matchesLocal || (remote.revision === null && known === undefined);
        if (!safe) return showConflict(remote);

        const result = await pushWithOutbox(original, this, [remote.revision]);
        if (result?.conflict && stillCurrent()) {
          const latest = await readCloud();
          if (stillCurrent()) return showConflict(latest);
        }
        return result;
      } catch (error) {
        if (!stillCurrent()) return { ok: false, busy: true };
        const message = error?.message || 'Cloud check unavailable';
        noteFailure(message);
        scheduleRetry();
        return { ok: false, error: message };
      }
    };
    guarded.__attendifyOfflineGuard = true;
    window.syncToCloudStorage = guarded;
  }

  function openSyncConflict(remoteData, reason, revision) {
    const state = liveState();
    if (!state) return;
    pendingConflict = remoteData;
    pendingConflictRevision = revision;
    pendingConflictAccount = { code: state.syncCode, token: state.syncAuthKey };
    storeConflictRecord(remoteData, reason);
    const summary = $('syncConflictSummary');
    if (summary) {
      let remoteSubjects = 0;
      try {
        remoteSubjects = C.sanitizeState(remoteData).subjects.length;
      } catch (err) {
        remoteSubjects = 0;
      }
      const remoteUpdated = (remoteData && Date.parse(remoteData.lastUpdated)) || 0;
      summary.textContent = `The cloud backup has ${remoteSubjects} subjects and was updated ${
        remoteUpdated ? new Date(remoteUpdated).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'recently'
      }. This device has ${state.subjects.length}. Nothing has been overwritten.${
        reason ? ` Reason: ${String(reason).replace(/_/g, ' ')}.` : ''
      }`;
    }
    const modal = $('syncConflictModal');
    if (modal) modal.classList.add('open');
    else toast('Cloud backup differs from this device. Open Settings → Cloud sync to resolve it.', 'warning', 8000);
    renderSyncStatus();
  }

  function resolveSyncConflict(mode) {
    const state = liveState();
    if (!state) return;
    const remote = pendingConflict;
    const revision = pendingConflictRevision;
    const account = pendingConflictAccount;
    pendingConflictAccount = undefined;
    pendingConflictRevision = undefined;
    let remoteFp = '';
    try { remoteFp = remote ? C.fingerprintState(remote) : ''; } catch (err) { /* keep empty */ }
    pendingConflict = null;
    const modal = $('syncConflictModal');
    if (modal) modal.classList.remove('open');
    if (account?.code !== state.syncCode || account?.token !== state.syncAuthKey) return;
    resolveConflictRecord(mode);

    if (mode === 'local') {
      // The user explicitly chose this device. Remember the cloud copy we are
      // replacing so the next probe recognises our own upload.
      lastPushedFingerprint = remoteFp;
      persistOfflineMeta();
      recordResolution('local', stateFingerprint());
      approvedConflict = { code: state.syncCode, token: state.syncAuthKey, revision };

      const doPush = window.syncToCloudStorage;
      if (typeof doPush === 'function') Promise.resolve(doPush()).catch(() => {});
      toast('Keeping this device. Uploading it as the cloud backup.', 'success');
      renderSyncStatus();
      return;
    }
    if (!remote) return;

    if (mode === 'merge') {
      try {
        const merged = C.mergeStates(remote, state);
        const creds = { syncCode: state.syncCode, syncAuthKey: state.syncAuthKey, accountEmail: state.accountEmail, authChoice: state.authChoice };
        appState = merged.state;
        appState.syncCode = creds.syncCode;
        appState.syncAuthKey = creds.syncAuthKey;
        appState.accountEmail = creds.accountEmail;
        appState.authChoice = creds.authChoice;
        appState.isSetupCompleted = true;
        // The cloud copy is the merge base; the merged state is ours to upload.
        lastPushedFingerprint = remoteFp;
        persistOfflineMeta();
        approvedConflict = { code: appState.syncCode, token: appState.syncAuthKey, revision };
        recordResolution('merge', C.fingerprintState(appState));
        persist(false);
        if (typeof renderApp === 'function') renderApp();
        renderAll();

        const sync = window.syncToCloudStorage;
        if (typeof sync === 'function') Promise.resolve(sync()).catch(() => {});
        toast(`Merged both copies: +${merged.added.subjects} subjects, +${merged.added.history} log entries.`, 'success', 6000);
      } catch (err) {
        toast('Could not merge the cloud backup: ' + err.message, 'error');
      }
      return;
    }

    // mode === 'remote': local work is deliberately discarded, not "synced".
    try {
      const O = OFFLINE();
      if (O) {
        const ids = O.pendingOperations(offlineOps).map((op) => op.id);
        if (ids.length) {
          offlineOps = O.markOperations(offlineOps, ids, {
            status: 'discarded', lastError: 'Replaced by the cloud copy on user instruction'
          });
          persistOfflineOps();
        }
      }
      const restored = C.sanitizeState(remote);
      const email = state.accountEmail;
      const choice = state.authChoice;
      appState = restored;
      appState.accountEmail = restored.accountEmail || email;
      appState.authChoice = restored.authChoice || choice || 'guest';
      appState.syncCode = state.syncCode;
      appState.syncAuthKey = state.syncAuthKey;
      appState.lastSyncedAt = Date.now();
      appState.isSetupCompleted = true;
      rememberCloudRevision(appState.syncCode, revision);
      lastPushedFingerprint = C.fingerprintState(appState);
      persistOfflineMeta();
      recordResolution('remote', lastPushedFingerprint);
      persist(false);
      if (typeof applyThemeUI === 'function') applyThemeUI(appState.activeTheme || 'graphite');
      if (typeof renderApp === 'function') renderApp();
      renderAll();
      toast(`Restored the cloud copy (${appState.subjects.length} subjects). Local-only changes were discarded as requested.`, 'success', 6000);
    } catch (err) {
      toast('The cloud backup could not be validated: ' + err.message, 'error');
    }
  }

  function retrySync() {
    const O = OFFLINE();
    const pending = O ? O.operationSummary(offlineOps).pending : 0;
    if (!pending && !syncMeta().lastError && !pendingConflict) {
      toast('Everything is already synced.', 'info', 2400);
      return;
    }
    if (!isOnline()) {
      toast('You are offline. Queued changes will retry when the connection returns.', 'info', 3000);
      return;
    }
    cancelRetry();
    forceRemoteCheck = true;
    const sync = window.syncToCloudStorage;
    if (typeof sync !== 'function') return;
    toast('Retrying cloud sync…', 'info', 2000);
    Promise.resolve(sync()).then((res) => {
      if (res && res.ok) {
        toast('Cloud sync succeeded.', 'success');
      } else if (res && res.conflict) {
        renderSyncStatus();
      } else if (res && !res.busy && !res.queued) {
        toast('Sync still failing. Your changes remain queued on this device.', 'warning');
      }
    }).catch(() => {});
    renderSyncStatus();
  }

  // ===============================================================
  // 9. Backup export + imports
  // ===============================================================
  function installExportWrapper() {
    if (typeof window.exportData !== 'function' || window.exportData.__attendifyGuarded) return;
    const original = window.exportData;
    const wrapped = function () {
      const state = liveState();
      if (!state) return original.apply(this, arguments);
      const payload = {
        app: 'Attendify',
        version: C.VERSION,
        exportDate: new Date().toISOString(),
        globalTarget: state.globalTarget,
        activeTheme: state.activeTheme,
        themeMode: state.themeMode,
        privacyMode: state.privacyMode,
        studentName: state.studentName,
        subjects: state.subjects,
        calendar: state.calendar,
        history: state.history,
        timetable: state.timetable || [],
        notifPrefs: state.notifPrefs || {},
        notifications: state.notifications || [],
        simScenarios: state.simScenarios || []
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `attendify_backup_${C.todayISO()}.json`;
      link.click();
      URL.revokeObjectURL(link.href);
      toast('Backup downloaded (subjects, logs, calendar, timetable and preferences).', 'success');
    };
    wrapped.__attendifyGuarded = true;
    window.exportData = wrapped;
  }

  function installImportWrapper() {
    if (typeof window.importData !== 'function' || window.importData.__attendifyGuarded) return;
    const wrapped = function (event) {
      const input = event && event.target;
      const file = input && input.files && input.files[0];
      if (!file) return;
      if (file.size > 5 * 1024 * 1024) {
        toast('File is larger than the 5 MB limit.', 'error');
        input.value = '';
        return;
      }
      if (/\.csv$/i.test(file.name)) {
        input.value = '';
        importCsvFile(file);
        return;
      }
      input.value = '';
      importJsonFile(file);
    };
    wrapped.__attendifyGuarded = true;
    window.importData = wrapped;
  }

  function applyIncomingStates(incoming, mode, sourceLabel) {
    const state = liveState();
    if (!state) return;
    try {
      if (mode === 'merge') {
        const merged = C.mergeStates(state, incoming);
        const creds = { syncCode: state.syncCode, syncAuthKey: state.syncAuthKey, accountEmail: state.accountEmail, authChoice: state.authChoice };
        appState = merged.state;
        appState.syncCode = creds.syncCode;
        appState.syncAuthKey = creds.syncAuthKey;
        appState.accountEmail = creds.accountEmail;
        appState.authChoice = creds.authChoice;
        appState.isSetupCompleted = true;
        persist(true);
        if (typeof renderApp === 'function') renderApp();
        renderAll();
        toast(`Merged ${sourceLabel}: ${merged.added.subjects} subjects added, ${merged.added.history} log entries added.`, 'success', 6000);
      } else {
        const restored = C.sanitizeState(incoming);
        const creds = { syncCode: state.syncCode, syncAuthKey: state.syncAuthKey, accountEmail: state.accountEmail, authChoice: state.authChoice, studentName: state.studentName };
        appState = restored;
        appState.syncCode = creds.syncCode;
        appState.syncAuthKey = creds.syncAuthKey;
        appState.accountEmail = restored.accountEmail || creds.accountEmail;
        appState.authChoice = appState.accountEmail ? 'account' : (restored.authChoice || creds.authChoice || 'guest');
        appState.isSetupCompleted = true;
        appState.studentName = restored.studentName || creds.studentName;
        persist(true);
        if (typeof applyThemeUI === 'function') applyThemeUI(appState.activeTheme || 'graphite');
        if (typeof applyPrivacyModeUI === 'function') applyPrivacyModeUI();
        if (typeof renderApp === 'function') renderApp();
        renderAll();
        toast(`Replaced local data with ${sourceLabel} (${appState.subjects.length} subjects).`, 'success', 6000);
      }
    } catch (err) {
      toast('Import failed: ' + err.message, 'error', 6000);
    }
  }

  function offerMerge(incoming, sourceLabel) {
    const state = liveState();
    if (!state) return;
    const hasLocalData = state.subjects.length > 0 || (state.history || []).length > 0;
    if (!hasLocalData) {
      applyIncomingStates(incoming, 'replace', sourceLabel);
      return;
    }
    pendingImport = { incoming, sourceLabel };
    const summary = $('mergeSummary');
    if (summary) {
      const subjectCount = Array.isArray(incoming.subjects) ? incoming.subjects.length : 0;
      const historyCount = Array.isArray(incoming.history) ? incoming.history.length : 0;
      summary.textContent = `${sourceLabel} has ${subjectCount} subjects and ${historyCount} log entries. This device has ${state.subjects.length} subjects and ${(state.history || []).length} entries.`;
    }
    const modal = $('mergeModal');
    if (modal) modal.classList.add('open');
    else applyIncomingStates(incoming, 'merge', sourceLabel);
  }

  function importJsonFile(file) {
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const parsed = JSON.parse(event.target.result);
        const validated = C.sanitizeState(parsed);
        if (!validated.subjects.length && !validated.history.length) {
          toast('That backup contains no subjects or attendance records.', 'warning');
          return;
        }
        offerMerge(validated, 'the backup');
      } catch (err) {
        toast('Backup validation failed: ' + err.message, 'error', 6000);
      }
    };
    reader.onerror = () => toast('Could not read that file.', 'error');
    reader.readAsText(file);
  }

  function importCsvFile(file) {
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const subjects = C.csvToSubjects(String(event.target.result), target());
        offerMerge({ subjects, history: [], calendar: {} }, 'the CSV file');
      } catch (err) {
        toast('CSV import failed: ' + err.message, 'error', 6000);
      }
    };
    reader.onerror = () => toast('Could not read that CSV file.', 'error');
    reader.readAsText(file);
  }

  function resolveImport(mode) {
    const modal = $('mergeModal');
    if (modal) modal.classList.remove('open');
    if (!pendingImport) return;
    const { incoming, sourceLabel } = pendingImport;
    pendingImport = null;
    applyIncomingStates(incoming, mode, sourceLabel);
  }

  // ===============================================================
  // Networking banner
  // ===============================================================
  function updateNetworkBanner() {
    const banner = $('offlineBanner');
    if (!banner) return;
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    banner.hidden = !offline;
    renderSyncStatus();
  }

  // ===============================================================
  // Wiring
  // ===============================================================
  function renderAll() {
    renderDashboard();
    renderAnalytics();
    renderTimetable();
    renderCalendarFilter();
    renderNotificationSettings();
    renderNotificationCenter();
    renderSyncStatus();
    renderSimulatorExtras();
  }

  function onTab(tab) {
    if (tab === 'analytics') renderAnalytics();
    if (tab === 'timetable') renderTimetable();
    if (tab === 'calendar') {
      renderCalendarFilter();
      applyCalendarFilter();
    }
    if (tab === 'calculator') renderSimulatorExtras();
    if (tab === 'notifications') {
      renderNotificationCenter();
      renderNotificationSettings();
    }
    if (tab === 'settings') {
      renderNotificationSettings();
      renderSyncStatus();
    }
  }

  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-action]');
    if (!el) return;
    const action = el.getAttribute('data-action');
    switch (action) {
      case 'anaRange': setAnalyticsRange(el.getAttribute('data-range')); break;
      case 'anaApplyCustom': applyCustomAnalyticsRange(); break;
      case 'anaExportCSV': exportAnalyticsCSV(); break;
      case 'anaPrintReport': printAnalyticsReport(); break;
      case 'ttEdit': editTimetableEntry(el.getAttribute('data-id')); break;
      case 'ttDelete': deleteTimetableEntry(el.getAttribute('data-id')); break;
      case 'ttDuplicate': duplicateTimetableEntry(el.getAttribute('data-id')); break;
      case 'ttMark': markTimetableAttendance(el.getAttribute('data-id'), el.getAttribute('data-status')); break;
      case 'ttHistory': viewTimetableHistory(el.getAttribute('data-id')); break;
      case 'ttPrevWeek': shiftTimetableWeek(-1); break;
      case 'ttNextWeek': shiftTimetableWeek(1); break;
      case 'ttThisWeek': ttWeekOffset = 0; renderTimetable(); break;
      case 'ttCancelEdit': resetTimetableForm(); break;
      case 'simSaveScenario': saveSimScenario(); break;
      case 'simClearScenarios': clearSimScenarios(); break;
      case 'notifEnable': requestNotificationPermission(); break;
      case 'notifTest': checkNotifications(); toast('Reminder check complete. Alerts appear only for real records.', 'info'); break;
      case 'notifRead': markNotificationRead(el.getAttribute('data-id'), false); break;
      case 'notifDelete': deleteNotification(el.getAttribute('data-id'), false); break;
      case 'notifReadAll': markNotificationRead('', true); break;
      case 'notifClear': deleteNotification('', true); break;
      case 'notifFilter': setNotificationFilter(el.getAttribute('data-filter')); break;
      case 'syncRetry': retrySync(); break;
      case 'syncKeepLocal': resolveSyncConflict('local'); break;
      case 'syncUseRemote': resolveSyncConflict('remote'); break;
      case 'syncMergeBoth': resolveSyncConflict('merge'); break;
      case 'closeSyncConflict': {
        pendingConflict = null;
        const modal = $('syncConflictModal');
        if (modal) modal.classList.remove('open');
        break;
      }
      case 'mergeImport': resolveImport('merge'); break;
      case 'replaceImport': resolveImport('replace'); break;
      case 'closeMergeModal': {
        pendingImport = null;
        const modal = $('mergeModal');
        if (modal) modal.classList.remove('open');
        break;
      }
      default: break;
    }
  });

  document.addEventListener('change', (event) => {
    const targetEl = event.target;
    if (!targetEl) return;
    if (targetEl.id === 'calSubjectFilter') {
      setCalendarFilter(targetEl.value);
      return;
    }
    if (targetEl.matches('[data-notif-key]')) {
      handleNotifToggle(targetEl);
    }
    if (['notifLead', 'notifQuietEnabled', 'notifQuietStart', 'notifQuietEnd'].includes(targetEl.id)) {
      handleReminderPreference(targetEl);
    }
    if (targetEl.id === 'ttRecurrence') syncRecurrenceFields();
  });

  window.addEventListener('online', () => {
    updateNetworkBanner();
    cancelRetry();
    if (syncMeta().pending) {
      setTimeout(() => {
        forceRemoteCheck = true;
        const sync = window.syncToCloudStorage;
        if (typeof sync === 'function') Promise.resolve(sync()).catch(() => {});
      }, 1200);
    }
  });
  window.addEventListener('offline', () => {
    cancelRetry();
    markSyncPending('Offline');
    updateNetworkBanner();
  });

  // Wrap the app's calendar renderers so the subject filter survives every
  // re-render (date selection, marking a class, month navigation).
  if (typeof window.renderCalendar === 'function') {
    const originalCalendar = window.renderCalendar;
    window.renderCalendar = function () {
      const result = originalCalendar.apply(this, arguments);
      applyCalendarFilter();
      return result;
    };
  }
  if (typeof window.renderCalendarDateDetail === 'function') {
    const originalDetail = window.renderCalendarDateDetail;
    window.renderCalendarDateDetail = function () {
      const result = originalDetail.apply(this, arguments);
      applyCalendarFilter();
      return result;
    };
  }

  window.AttendifyFeatures = {
    render: renderAll,
    onTab: onTab,
    refreshTimetable: renderTimetable,
    checkNotifications: checkNotifications,
    openSyncConflict: openSyncConflict,
    _state: liveState
  };

  document.addEventListener('DOMContentLoaded', () => {
    installOfflineLayer();
    installSyncGuard();
    installExportWrapper();
    installImportWrapper();

    const form = $('ttForm');
    if (form) form.addEventListener('submit', handleTimetableSubmit);
    syncRecurrenceFields();

    updateNetworkBanner();
    renderAll();
    // Restore the saved destination so the highlighted nav item matches the
    // visible view after a reload (dashboard and subjects share one view).
    if (typeof switchTab === 'function' && liveState()) {
      switchTab(liveState().activeTab || 'dashboard');
    }
    setTimeout(checkNotifications, 1500);
    setInterval(() => {
      renderSyncStatus();
      checkNotifications();
    }, 60000);
  });
})();
