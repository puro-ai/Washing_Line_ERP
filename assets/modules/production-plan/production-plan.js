const planRoles = ['admin', 'supervisor', 'production'];
const planMonths = new Map();
const selectedCalendarLines = new Set();
let planningLines = [];
let calendarView = 'month';
let calendarWeek;
const planWeekdays = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const planReadableDate = new Intl.DateTimeFormat('en-MY', {
  timeZone:'UTC', day:'numeric', month:'short', year:'numeric'
});
const planCustomerColors = ['#e6d6fa', '#ffdab8', '#f8edaa', '#d6f0e2', '#f1cfe4', '#d7e6fb'];
const planDateFormat = new Intl.DateTimeFormat('en-MY', {
  timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit'
});
const planClockFormat = new Intl.DateTimeFormat('en-MY', {
  timeZone:'Asia/Kuala_Lumpur', weekday:'short', day:'numeric', month:'short',
  year:'numeric', hour:'2-digit', minute:'2-digit', hourCycle:'h23'
});
const planShiftLabel = shift => shift === 'Both' ? 'Day & Night' : shift === 'Downtime' ? 'Downtime' : shift ? shift + ' Shift' : 'Unassigned';
let planProfile, planChannel, planRefreshTimer, editingPlan, selectedPlan;
let planLoadVersion = 0;

function planLocalDate(value = new Date()) {
  const parts = Object.fromEntries(planDateFormat.formatToParts(value).map(p => [p.type, p.value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}

function planShiftDay(day, offset) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function planWeekStart(day) {
  const weekday = new Date(day + 'T00:00:00Z').getUTCDay();
  return planShiftDay(day, -((weekday + 6) % 7));
}

function planShiftMonth(month, offset) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

function planMonthBounds(month) {
  const first = month + '-01';
  return [planWeekStart(first), planShiftDay(planShiftMonth(month, 1) + '-01', -1)];
}

function canManagePlans() {
  return ['admin', 'supervisor'].includes(planProfile?.role);
}

function planSetMessage(id, message) {
  const element = $(id);
  element.textContent = message;
  element.hidden = !message;
}

function stopProductionPlanning() {
  planProfile = undefined;
  planLoadVersion++;
  clearInterval(planRefreshTimer);
  if (planChannel) void cloud.removeChannel(planChannel);
  planChannel = undefined;
  planMonths.clear();
  planningLines = [];
  selectedCalendarLines.clear();
  $('plan-day-details').close();
  $('plan-calendar').replaceChildren();
  $('plan-list').replaceChildren();
  $('plan-details').close();
  $('plan-detail-body').replaceChildren();
  $('plan-form').reset();
  editingPlan = undefined;
  selectedPlan = undefined;
}

function startProductionPlanning(profile) {
  if (!planRoles.includes(profile.role)) return;
  stopProductionPlanning();
  planProfile = profile;
  const today = planLocalDate();
  const month = today.slice(0, 7);
  calendarWeek = planWeekStart(today);
  calendarView = 'month';
  updateCalendarControls();
  $('plan-month').value = month;
  $('plan-list-month').value = month;
  $('plan-new').hidden = !canManagePlans();
  showPlanList();
  document.querySelector('.nav button[data-tab="plan-dashboard"]').click();
  updatePlanClock();
  void loadProductionPlans();
  planChannel = cloud.channel('production-planning-' + profile.id)
    .on('postgres_changes', {event:'*', schema:'public', table:'production_plans'}, loadProductionPlans)
    .on('postgres_changes', {event:'*', schema:'public', table:'production_plan_downtime'}, loadProductionPlans)
    .subscribe();
  planRefreshTimer = setInterval(() => {
    if (!document.hidden) {
      updatePlanClock();
      void loadProductionPlans();
    }
  }, 15000);
}

async function loadProductionPlans() {
  if (!planProfile) return;
  const version = ++planLoadVersion;
  const months = [...new Set([$('plan-month').value, $('plan-list-month').value].filter(Boolean))];
  try {
    const [catalog, results] = await Promise.all([
      cloud.from('production_plan_lines').select('code'),
      Promise.all(months.map(async month => {
      const [from, last] = planMonthBounds(month);
      const until = planShiftDay(planWeekStart(last), 7);
      const [plans, downtime] = await Promise.all([
        cloud.from('production_plans').select('*').is('deleted_at', null).lt('start_date', until).gte('end_date', from)
          .order('start_date').order('id'),
        cloud.from('production_plan_downtime').select('*,production_plans!inner(line,customer,shift)')
          .is('production_plans.deleted_at', null)
          .lt('started_at', until + 'T00:00:00+08:00')
          .or('ended_at.is.null,ended_at.gt.' + from + 'T00:00:00+08:00').order('started_at')
      ]);
      if (plans.error || downtime.error) throw plans.error || downtime.error;
      return [month, {plans:plans.data, downtime:downtime.data}];
      }))
    ]);
    if (version !== planLoadVersion) return;
    if (catalog.error) throw catalog.error;
    const codes = catalog.data.map(row => row.code).sort((a, b) => a.localeCompare(b, 'en', {numeric:true}));
    if (codes.join('|') !== planningLines.join('|')) {
      planningLines = codes;
      renderPlanningLineOptions();
    }
    planMonths.clear();
    results.forEach(([month, data]) => planMonths.set(month, data));
    planSetMessage('plan-calendar-error', '');
    renderProductionPlanning();
  } catch (error) {
    if (version !== planLoadVersion) return;
    planSetMessage('plan-calendar-error', 'Unable to load the calendar. ' + error.message);
    if (!$('plan-list').children.length) $('plan-list').textContent = 'Unable to load plans. ' + error.message;
  }
}

function planCustomerOptions(element, customers) {
  const previous = element.value;
  element.innerHTML = '<option value="">All customers</option>' + [...new Set([...customers, previous].filter(Boolean))]
    .sort().map(name => '<option>' + esc(name) + '</option>').join('');
  element.value = previous;
}

function planCustomerChip(name) {
  const index = Array.from(name).reduce((sum, letter) => sum + letter.codePointAt(0), 0) % planCustomerColors.length;
  return '<span class="plan-chip" style="background:' + planCustomerColors[index] + '">' + esc(name) + '</span>';
}

function planLineClass(line) {
  if (line === 'WL1') return 'plan-wl1';
  if (line === 'WL2') return 'plan-wl2';
  return 'plan-line-extra-' + (Math.max(0, planningLines.indexOf(line) - 2) % 4);
}

function renderPlanningLineOptions() {
  for (const [select, placeholder] of [
    [$('plan-form').elements.line, 'Select line'], [$('plan-list-line'), 'All lines']
  ]) {
    const value = select.value;
    select.replaceChildren(new Option(placeholder, ''), ...planningLines.map(code => new Option(code, code)));
    select.value = planningLines.includes(value) ? value : '';
  }
  const picker = $('plan-line-options');
  picker.innerHTML = '<legend>Compare production lines</legend><button class="btn ghost" id="plan-select-all-lines" type="button">All lines</button>' +
    planningLines.map(code => '<label><input type="checkbox" value="' + esc(code) + '"' +
      (selectedCalendarLines.has(code) ? ' checked' : '') + '> ' + esc(code) + '</label>').join('');
  updateSelectedLineSummary();
}

function updateSelectedLineSummary() {
  $('plan-line-summary').textContent = [...selectedCalendarLines].join(', ') || 'All lines';
}

function visibleCalendarData(data) {
  const customer = $('plan-customer').value;
  const matches = item => (!customer || item.customer === customer) &&
    (!selectedCalendarLines.size || selectedCalendarLines.has(item.line));
  return {
    plans:data.plans.filter(plan => plan.status !== 'Cancelled' && matches(plan)),
    downtime:data.downtime.filter(stop => matches(stop.production_plans))
  };
}

function planCalendarDates(stop) {
  return [
    planLocalDate(new Date(stop.started_at)),
    stop.ended_at ? planLocalDate(new Date(Date.parse(stop.ended_at) - 1)) : planLocalDate()
  ];
}


function renderProductionPlanning() {
  const calendar = planMonths.get($('plan-month').value);
  if (calendar) {
    planCustomerOptions($('plan-customer'), calendar.plans.map(p => p.customer).concat(calendar.downtime.map(d => d.production_plans.customer)));
    const month = $('plan-month').value;
    const visible = visibleCalendarData(calendar);
    if (calendarView === 'month') renderMonthOverview(month, visible);
    else renderPlanCalendar(calendarWeek, visible);
  }
  const listing = planMonths.get($('plan-list-month').value);
  if (listing) {
    const month = $('plan-list-month').value;
    const last = planMonthBounds(month)[1];
    const plans = listing.plans.filter(plan => plan.start_date <= last && plan.end_date >= month + '-01');
    planCustomerOptions($('plan-list-customer'), plans.map(plan => plan.customer));
    renderPlanList(plans);
  }
}

function calculatePlanTracks(events) {
  const tracks = [];
  for (const event of events.sort((a, b) => a.start - b.start || a.end - b.end)) {
    let track = tracks.find(lane => lane.at(-1).end < event.start);
    if (!track) {
      track = [];
      tracks.push(track);
    }
    track.push(event);
  }
  return tracks.length ? tracks : [[]];
}

function renderPlanCalendar(week, {plans,downtime}) {
  const today = planLocalDate();
  const dates = planWeekdays.map((_, i) => planShiftDay(week, i));
  const lines = planningLines.filter(code => !selectedCalendarLines.size || selectedCalendarLines.has(code));
  let html = '<div class="plan-calendar"><div class="plan-week plan-week-heading"><span></span>';
  for (const [index, day] of dates.entries()) {
    html += '<span class="plan-day' + (day === today ? ' plan-day-today' : '') + '">' +
      planWeekdays[index] + ' ' + Number(day.slice(8)) + '</span>';
  }
  html += '</div>';
  {
    let row = 0;
    html += '<div class="plan-week">';
    const lanes = lines.flatMap(lane =>
      ['Day','Night',null,'Downtime'].map(shift => ({lane,shift})));
    for (const {lane,shift} of lanes) {
      const events = [];
      for (const plan of plans.filter(p => p.line === lane && ((p.shift || null) === shift || (p.shift === 'Both' && (shift === 'Day' || shift === 'Night'))))) {
        const occupied = dates.map((day, i) => day >= plan.start_date && day <= plan.end_date ? i : -1).filter(i => i >= 0);
        if (!occupied.length) continue;
        events.push({start:occupied[0], end:occupied.at(-1), id:plan.id, style:planLineClass(lane),
          content:'<strong>' + esc(plan.customer) + '</strong><span>' + esc(plan.material) + '</span>' +
            '<small>Target FG: ' + fmt(plan.target_fg_mt) + ' MT' +
            (plan.shift === 'Both' ? ' total' : '') + '</small><small>Loading: ' + fmt(plan.loading_mt) +
            ' MT' + (plan.shift === 'Both' ? ' total' : '') + ' · ' + esc(plan.status) + '</small>',
          title:lane + ' ' + planShiftLabel(shift) + ' · ' + plan.customer + ' · ' + plan.material + ' · ' + fmt(plan.loading_mt) + (plan.shift === 'Both' ? ' MT loading total across both shifts' : ' MT loading') +
            ' · Target FG: ' + fmt(plan.target_fg_mt) + ' MT · ' + plan.status});
      }
      for (const stop of downtime.filter(d => d.production_plans.line === lane && shift === 'Downtime')) {
        const [start, finish] = planCalendarDates(stop);
        const occupied = dates.map((day, i) => day >= start && day <= finish ? i : -1).filter(i => i >= 0);
        if (!occupied.length) continue;
        const timing = downtimeSummary(stop);
        events.push({start:occupied[0], end:occupied.at(-1), id:stop.plan_id, downtimeId:stop.id, style:'plan-stop',
          content:'<strong>' + esc(stop.reason) + '</strong><span>' + esc(stop.equipment || 'Equipment not recorded') +
            '</span><small>' + esc(timing) + '</small>',
          title:lane + ' · ' + stop.reason + ' · ' + (stop.equipment || 'Equipment not recorded') + ' · ' + timing});
      }
      if ((!shift || shift === 'Downtime') && !events.length) continue;
      const shiftClass = shift === 'Day' ? 'plan-shift-day' : shift === 'Night' ? 'plan-shift-night' : '';
      for (const [index, track] of calculatePlanTracks(events).entries()) {
        row++;
        const divider = shift === 'Day' && index === 0 ? ' plan-line-start' : '';
        html += '<span class="plan-line-label' + divider + '" style="grid-row:' + row + ';grid-column:1"><strong>' +
          esc(lane) + '</strong><span class="' + shiftClass + '">' + esc(planShiftLabel(shift)) + '</span></span>';
        for (let column = 2; column <= 8; column++) {
          const current = dates[column - 2] === today ? ' plan-day-current-column' : '';
          html += '<span class="plan-day' + current + divider + '" style="grid-row:' + row + ';grid-column:' + column + '"></span>';
        }
        for (const event of track) {
          html += '<button type="button" class="plan-bar ' + event.style + '" style="grid-row:' + row +
            ';grid-column:' + (event.start + 2) + '/' + (event.end + 3) + '" data-plan-id="' + esc(event.id) +
            '"' + (event.downtimeId ? ' data-downtime-id="' + esc(event.downtimeId) + '"' : '') +
            ' title="' + esc(event.title) + '" aria-label="' + esc(event.title) + '">' + event.content + '</button>';
        }
      }
    }
    html += '</div>';
  }
  $('plan-calendar').innerHTML = html + '</div>';
}

function renderPlanList(plans) {
  const filters = {line:$('plan-list-line').value, customer:$('plan-list-customer').value, status:$('plan-status').value};
  const matching = plans.filter(plan => Object.entries(filters).every(([key,value]) => !value || plan[key] === value));
  if (!matching.length) {
    $('plan-list').innerHTML = '<p class="empty">No production plans match these filters.</p>';
    return;
  }
  const rows = matching.map(plan => '<tr><td>' + esc(plan.start_date) + ' – ' + esc(plan.end_date) + '</td><td><span class="plan-chip ' +
    planLineClass(plan.line) + '">' + esc(plan.line) + '</span></td><td>' + planCustomerChip(plan.customer) + '</td><td>' +
    esc(plan.material) + '</td><td>' + esc(planShiftLabel(plan.shift)) + '</td><td>' + fmt(plan.loading_mt) + '</td><td>' + fmt(plan.target_fg_mt) + '</td><td>' +
    esc(plan.status) + '</td><td><button type="button" class="icon-btn" data-plan-id="' + esc(plan.id) + '">View</button></td></tr>');
  $('plan-list').innerHTML = '<table class="plan-list-table"><thead><tr><th>Dates</th><th>Line</th><th>Customer</th><th>Material</th><th>Shift</th><th>Loading (MT)</th><th>Target FG (MT)</th><th>Status</th><th>Details</th></tr></thead><tbody>' +
    rows.join('') + '</tbody></table>';
}

function showPlanList() {
  $('plan-form').hidden = true;
  $('plan-list-panel').hidden = false;
  $('plan-new').className = 'btn ghost';
  $('plan-list-tab').className = 'btn primary';
  planSetMessage('plan-notice', '');
}

function showPlanForm(plan) {
  if (!canManagePlans()) return;
  const form = $('plan-form');
  form.reset();
  form.elements.line.value = '';
  editingPlan = plan;
  $('plan-form-title').textContent = plan ? 'Edit Production Plan' : 'Create Production Plan';
  $('plan-list-panel').hidden = true;
  form.hidden = false;
  $('plan-new').className = 'btn primary';
  $('plan-list-tab').className = 'btn ghost';
  planSetMessage('plan-notice', '');
  if (plan) {
    for (const field of form.elements) {
      if (field.name && field.name in plan) field.value = plan[field.name] ?? '';
    }
  } else {
    form.elements.start_date.value = planLocalDate();
    form.elements.end_date.value = planLocalDate();
  }
  updatePlanShiftHint();
}

async function updateProductionPlan(plan, values) {
  const result = await cloud.from('production_plans').update(values).eq('id', plan.id)
    .eq('updated_at', plan.updated_at).is('deleted_at', null).select('id').maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) throw new Error('The plan changed. Reopen it before saving.');
}

async function saveProductionPlan(event) {
  event.preventDefault();
  if (!canManagePlans()) return;
  const form = event.currentTarget;
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const values = Object.fromEntries(new FormData(form));
    for (const key of ['customer','material','remarks']) values[key] = values[key].trim().toUpperCase();
    if (values.end_date < values.start_date) throw new Error('End Date must be on or after Start Date.');
    if (!['Day','Night','Both'].includes(values.shift)) throw new Error('Select Day, Night or Day & Night.');
    const month = values.start_date.slice(0, 7);
    if (editingPlan) {
      await updateProductionPlan(editingPlan, {...values, start_time:null, end_time:null});
    } else {
      const {error} = await cloud.from('production_plans').insert(values);
      if (error) throw error;
    }
    $('plan-month').value = month;
    calendarWeek = planWeekStart(values.start_date);
    updateCalendarControls();
    $('plan-list-month').value = month;
    showPlanList();
    planSetMessage('plan-notice', 'Plan saved.');
    await loadProductionPlans();
  } catch (error) {
    planSetMessage('plan-notice', error.message);
  } finally {
    submit.disabled = false;
  }
}

function planLocalTimestamp(value) {
  return new Date(value).toLocaleString('en-MY', {timeZone:'Asia/Kuala_Lumpur'});
}

function downtimeStartLabel(stop) {
  return stop.start_date_only ? planLocalDate(new Date(stop.started_at)) + ' (time not recorded)' :
    planLocalTimestamp(stop.started_at);
}

function downtimeSummary(stop) {
  if (!stop.ended_at) return 'Downtime · Ongoing';
  if (stop.start_date_only) return 'Downtime';
  return 'Downtime · ' + fmt((Date.parse(stop.ended_at) - Date.parse(stop.started_at)) / 3600000) + ' h';
}

async function openPlanDetails(id, downtimeId) {
  const profile = planProfile;
  if (!profile) return;
  selectedPlan = id;
  const dialog = $('plan-details');
  $('plan-detail-body').replaceChildren();
  planSetMessage('plan-detail-notice', 'Loading plan…');
  if (!dialog.open) dialog.showModal();
  try {
    const [response, stops] = await Promise.all([
      cloud.from('production_plans').select('*').eq('id', id).is('deleted_at', null).single(),
      cloud.from('production_plan_downtime').select('*').eq('plan_id', id).order('started_at')
    ]);
    if (profile !== planProfile || selectedPlan !== id || !dialog.open) return;
    if (response.error || stops.error) throw response.error || stops.error;
    const plan = response.data;
    const editable = plan.status !== 'Cancelled';
    const edit = canManagePlans() ? '<button type="button" class="btn ghost" id="plan-edit">Edit Schedule</button>' : '';
    const cancel = canManagePlans() ? '<button type="button" class="btn ghost" id="plan-cancel">Cancel Plan</button>' : '';
    const cancelledActions = !editable && canManagePlans()
      ? '<div class="actions"><button type="button" class="btn primary" id="plan-restart">Restart Plan</button><button type="button" class="btn ghost" id="plan-delete">Delete Plan</button></div>'
      : '';
    const statusOptions = ['Scheduled','In Progress','Completed'].map(status => '<option' +
      (plan.status === status ? ' selected' : '') + '>' + status + '</option>').join('');
    const downtime = stops.data.map(stop => '<li class="plan-downtime-record' +
      (stop.id === downtimeId ? ' plan-downtime-focused' : '') + '" tabindex="-1"><strong>' + esc(stop.reason) + '</strong>' +
      '<div>Equipment / location: ' + esc(stop.equipment || 'Not recorded') + '</div>' +
      '<div>Started (MYT): ' + esc(downtimeStartLabel(stop)) + '</div>' +
      '<div>Ended (MYT): ' + (stop.ended_at ? esc(planLocalTimestamp(stop.ended_at)) :
        'Ongoing <button class="icon-btn" type="button" data-stop-id="' + esc(stop.id) + '">End Now</button>') + '</div></li>').join('');
    $('plan-detail-body').innerHTML = '<p><strong>' + esc(plan.line) + ' · ' + esc(plan.customer) + ' · ' +
      esc(plan.material) + '</strong></p><p>' + esc(plan.start_date) +
      ' – ' + esc(plan.end_date) + ' · ' + esc(planShiftLabel(plan.shift)) + '</p><p>' +
      fmt(plan.loading_mt) + (plan.shift === 'Both' ? ' MT loading total · ' : ' MT loading · ') + fmt(plan.target_fg_mt) + ' MT target FG · ' + esc(plan.status) + '</p><p>' + esc(plan.remarks) + '</p>' +
      (editable ? '<form id="plan-progress-form"><div class="plan-fields"><label>Status <select name="status">' + statusOptions +
        '</select></label><label>Actual Loading (MT) <input type="number" name="actual_loading_mt" min="0" max="9999999.999" step=".001" value="' +
        esc(plan.actual_loading_mt ?? '') + '"></label><label>Actual FG (MT) <input type="number" name="actual_fg_mt" min="0" max="9999999.999" step=".001" value="' +
        esc(plan.actual_fg_mt ?? '') + '"></label></div><div class="actions"><button class="btn primary" type="submit">Save Progress</button>' + edit + cancel +
        '</div></form>' : '<p>Actual loading: ' + (plan.actual_loading_mt ?? '—') + ' MT · Actual FG: ' + (plan.actual_fg_mt ?? '—') + ' MT</p>') +
      cancelledActions + '<h3>Downtime</h3>' + (downtime ? '<ul class="plan-downtime-list">' + downtime + '</ul>' : '<p>No downtime recorded.</p>') +
      (editable ? '<form id="plan-downtime-form"><div class="plan-fields"><label>Started (MYT) <input name="started_at" type="datetime-local" required></label>' +
        '<label>Ended (MYT, optional) <input name="ended_at" type="datetime-local"></label><label>Equipment / Location (optional) <input name="equipment" maxlength="120" data-plan-uppercase></label><label>Reason <input name="reason" maxlength="300" required data-plan-uppercase></label></div>' +
        '<div class="actions"><button class="btn ghost" type="submit">Record Downtime</button></div></form>' : '');
    planSetMessage('plan-detail-notice', '');
    $('plan-edit')?.addEventListener('click', () => {
      dialog.close();
      document.querySelector('[data-tab="plan-management"]').click();
      showPlanForm(plan);
    });
    $('plan-cancel')?.addEventListener('click', event => {
      if (confirm('Cancel this production plan? It will remain in Plan List.')) {
        void runPlanDetailAction(event.currentTarget, id, () => updateProductionPlan(plan, {status:'Cancelled'}));
      }
    });
    $('plan-restart')?.addEventListener('click', event => {
      if (confirm('Restart this plan as Scheduled using its current dates?')) {
        void runPlanDetailAction(event.currentTarget, id, () => updateProductionPlan(plan, {status:'Scheduled'}));
      }
    });
    $('plan-delete')?.addEventListener('click', event => {
      if (confirm('Delete this cancelled plan from Plan List?')) {
        void runPlanDetailAction(event.currentTarget, id, async () => {
          await updateProductionPlan(plan, {deleted_at:new Date().toISOString()});
          if (selectedPlan === id) {
            dialog.close();
            planSetMessage('plan-notice', 'Plan deleted.');
          }
        });
      }
    });
    $('plan-progress-form')?.addEventListener('submit', event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.currentTarget));
      data.actual_loading_mt ||= null;
      data.actual_fg_mt ||= null;
      void runPlanDetailAction(event.submitter, id, () => updateProductionPlan(plan, data));
    });
    const downtimeForm = $('plan-downtime-form');
    if (downtimeForm) {
      downtimeForm.elements.started_at.value = new Date(Date.now() + 8 * 3600000).toISOString().slice(0,16);
      downtimeForm.addEventListener('submit', event => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(downtimeForm));
        void runPlanDetailAction(event.submitter, id, async () => {
          const {error} = await cloud.from('production_plan_downtime').insert({
            plan_id:id, started_at:data.started_at + '+08:00', equipment:data.equipment.trim().toUpperCase() || null,
            ended_at:data.ended_at ? data.ended_at + '+08:00' : null, reason:data.reason.trim().toUpperCase()
          });
          if (error) throw error;
        });
      });
    }
    $('plan-detail-body').querySelectorAll('[data-stop-id]').forEach(button => button.addEventListener('click', () => {
      void runPlanDetailAction(button, id, async () => {
        const {data,error} = await cloud.from('production_plan_downtime').update({ended_at:new Date().toISOString()})
          .eq('id', button.dataset.stopId).is('ended_at', null).select('id').maybeSingle();
        if (error) throw error;
        if (!data) throw new Error('This downtime has already ended.');
      });
    }));
    const focusedStop = $('plan-detail-body').querySelector('.plan-downtime-focused');
    if (focusedStop) {
      focusedStop.focus({preventScroll:true});
      focusedStop.scrollIntoView({block:'center'});
    }
  } catch (error) {
    if (profile === planProfile && selectedPlan === id && dialog.open) planSetMessage('plan-detail-notice', error.message);
  }
}

async function runPlanDetailAction(button, id, action) {
  if (button) button.disabled = true;
  try {
    await action();
    if ($('plan-details').open && selectedPlan === id) await openPlanDetails(id);
    await loadProductionPlans();
  } catch (error) {
    if (selectedPlan === id) planSetMessage('plan-detail-notice', error.message);
  } finally {
    if (button) button.disabled = false;
  }
}

function uppercasePlanText(event) {
  const field = event.target;
  if (!field.matches('[data-plan-uppercase]') || event.isComposing) return;
  const value = field.value;
  const upper = value.toUpperCase();
  if (upper === value) return;
  const start = value.slice(0, field.selectionStart).toUpperCase().length;
  const end = value.slice(0, field.selectionEnd).toUpperCase().length;
  field.value = upper;
  field.setSelectionRange(start, end);
}

window.addEventListener('fgms:profile', event => startProductionPlanning(event.detail));
$('plan-new').addEventListener('click', () => showPlanForm());
$('plan-list-tab').addEventListener('click', showPlanList);
$('plan-form-cancel').addEventListener('click', showPlanList);
$('plan-form').addEventListener('submit', saveProductionPlan);
$('plan-detail-close').addEventListener('click', () => $('plan-details').close());
for (const id of ['plan-form','plan-detail-body']) {
  $(id).addEventListener('input', uppercasePlanText);
  $(id).addEventListener('compositionend', uppercasePlanText);
}
for (const id of ['plan-calendar','plan-list']) $(id).addEventListener('click', event => {
  const button = event.target.closest('[data-plan-id]');
  if (button) void openPlanDetails(button.dataset.planId, button.dataset.downtimeId);
});
for (const id of ['plan-month','plan-list-month']) $(id).addEventListener('change', event => {
  if (!event.target.value) event.target.value = planLocalDate().slice(0, 7);
  if (event.target.id === 'plan-month') calendarWeek = planWeekStart(event.target.value + '-01');
  void loadProductionPlans();
});
for (const id of ['plan-customer','plan-list-line','plan-list-customer','plan-status']) $(id).addEventListener('change', renderProductionPlanning);
for (const [id, offset] of [['plan-prev',-1],['plan-next',1]]) $(id).addEventListener('click', () => {
  if (calendarView === 'week') {
    calendarWeek = planShiftDay(calendarWeek, offset * 7);
    const thursday = planShiftDay(calendarWeek, 3);
    $('plan-month').value = thursday.slice(0, 7);
  } else {
    $('plan-month').value = planShiftMonth($('plan-month').value, offset);
    calendarWeek = planWeekStart($('plan-month').value + '-01');
  }
  updateCalendarControls();
  void loadProductionPlans();
});

function updatePlanClock() {
  const now = new Date();
  const clock = $('plan-current-myt');
  clock.dateTime = now.toISOString();
  clock.textContent = planClockFormat.format(now) + ' MYT';
}

$('plan-today').addEventListener('click', async () => {
  updatePlanClock();
  const today = planLocalDate();
  $('plan-month').value = today.slice(0, 7);
  calendarWeek = planWeekStart(today);
  updateCalendarControls();
  await loadProductionPlans();
  $('plan-calendar').querySelector('.plan-day-today')?.scrollIntoView({block:'nearest', inline:'nearest'});
});

function dateLabel(day) {
  return planReadableDate.format(new Date(day + 'T00:00:00Z'));
}

function updateCalendarControls() {
  const weekly = calendarView === 'week';
  $('plan-calendar-hint').textContent = weekly ? 'Tap a plan or downtime card for details.' : 'Tap a date to see its plans.';
  $('plan-month-control').hidden = weekly;
  $('plan-week-range').hidden = !weekly;
  if (weekly) {
    $('plan-week-range').textContent = dateLabel(calendarWeek) + ' – ' + dateLabel(planShiftDay(calendarWeek, 6));
  }
  for (const [id, active] of [['plan-overview-view', !weekly], ['plan-shift-view', weekly]]) {
    $(id).setAttribute('aria-pressed', active);
    $(id).className = active ? 'btn primary' : 'btn ghost';
  }
  $('plan-prev').setAttribute('aria-label', weekly ? 'Previous week' : 'Previous month');
  $('plan-next').setAttribute('aria-label', weekly ? 'Next week' : 'Next month');
}

function calendarDayEntries(day, data) {
  const plans = data.plans.filter(plan => plan.start_date <= day && day <= plan.end_date);
  const downtime = data.downtime.filter(stop => {
    const [start, finish] = planCalendarDates(stop);
    return start <= day && day <= finish;
  });
  return {plans, downtime};
}

function renderMonthOverview(month, data) {
  const [firstWeek, last] = planMonthBounds(month);
  const today = planLocalDate();
  let html = '<div class="plan-month-grid">' + planWeekdays.map(day =>
    '<span class="plan-overview-weekday">' + day + '</span>').join('');
  for (let day = firstWeek; day <= planShiftDay(planWeekStart(last), 6); day = planShiftDay(day, 1)) {
    const date = Number(day.slice(8));
    if (day.slice(0, 7) !== month) {
      html += '<span class="plan-overview-cell plan-outside">' + date + '</span>';
      continue;
    }
    const {plans, downtime} = calendarDayEntries(day, data);
    const grouped = new Map();
    for (const plan of plans) {
      if (!grouped.has(plan.line)) grouped.set(plan.line, new Set());
      grouped.get(plan.line).add(plan.customer);
    }
    const lines = planningLines.filter(code => grouped.has(code));
    const badges = lines.slice(0, 2).map(code => {
      const customers = [...grouped.get(code)].sort((a, b) => a.localeCompare(b));
      const label = code + ' · ' + customers.join(', ');
      return '<span class="plan-overview-badge plan-overview-customer ' + planLineClass(code) +
        '" title="' + esc(label) + '"><span class="plan-overview-customer-name">' + esc(code + ' · ' + customers[0]) +
        '</span>' + (customers.length > 1 ? '<span class="plan-overview-customer-more">+' +
          (customers.length - 1) + '</span>' : '') + '</span>';
    }).join('');
    const extra = lines.length > 2 ? '<span class="plan-overview-extra">+' + (lines.length - 2) + ' lines</span>' : '';
    const stopBadge = downtime.length ? '<span class="plan-overview-badge plan-stop">Downtime</span>' : '';
    const customerSummary = lines.map(code => code + ': ' + [...grouped.get(code)].sort().join(', ')).join('; ');
    html += '<button type="button" class="plan-overview-cell' + (day === today ? ' plan-day-today' : '') +
      '" data-plan-day="' + day + '" aria-label="' + esc(dateLabel(day) + ', ' + plans.length + ' plans, ' + downtime.length + ' downtime records' +
        (customerSummary ? '. ' + customerSummary : '')) + '">' +
      '<strong>' + date + (day === today ? '<span class="plan-today-label">Today</span>' : '') +
      '</strong>' + badges + extra + stopBadge + '</button>';
  }
  $('plan-calendar').innerHTML = html + '</div>';
}

function openPlanDay(day) {
  const data = planMonths.get($('plan-month').value);
  if (!data) return;
  const {plans, downtime} = calendarDayEntries(day, visibleCalendarData(data));
  const shiftOrder = ['Day','Both','Night',null];
  const sections = planningLines.map(line => {
    const linePlans = plans.filter(plan => plan.line === line)
      .sort((a, b) => shiftOrder.indexOf(a.shift || null) - shiftOrder.indexOf(b.shift || null));
    const lineStops = downtime.filter(stop => stop.production_plans.line === line);
    if (!linePlans.length && !lineStops.length) return '';
    const planCards = linePlans.map(plan => '<button class="plan-day-entry ' + planLineClass(line) +
      '" type="button" data-plan-id="' + esc(plan.id) + '"><strong>' + esc(planShiftLabel(plan.shift)) + '</strong><span>' +
      esc(plan.customer + ' · ' + plan.material) + '</span><small>Target FG: ' + fmt(plan.target_fg_mt) +
      ' MT' + (plan.shift === 'Both' ? ' · both shifts' : '') + ' · ' + esc(plan.status) + '</small></button>').join('');
    const stopCards = lineStops.map(stop => '<button class="plan-day-entry plan-stop" type="button" data-plan-id="' +
      esc(stop.plan_id) + '" data-downtime-id="' + esc(stop.id) + '"><strong>' + esc(stop.reason) + '</strong><span>' +
      esc(stop.equipment || 'Equipment not recorded') + '</span><small>' + esc(downtimeSummary(stop)) +
      ' · ' + esc(downtimeStartLabel(stop)) + '</small></button>').join('');
    return '<section class="plan-day-line"><h3>' + esc(line) + '</h3><div class="plan-day-entries">' +
      planCards + (stopCards ? '<h4>Downtime</h4>' + stopCards : '') + '</div></section>';
  }).join('');
  $('plan-day-title').textContent = dateLabel(day);
  $('plan-day-body').innerHTML = sections || '<p>No plans or downtime for this date with the current filters.</p>';
  $('plan-day-details').showModal();
}

$('plan-calendar').addEventListener('click', event => {
  const day = event.target.closest('[data-plan-day]');
  if (day) openPlanDay(day.dataset.planDay);
});
$('plan-day-close').addEventListener('click', () => $('plan-day-details').close());
$('plan-day-body').addEventListener('click', event => {
  const entry = event.target.closest('[data-plan-id]');
  if (!entry) return;
  $('plan-day-details').close();
  void openPlanDetails(entry.dataset.planId, entry.dataset.downtimeId);
});

for (const [id, view] of [['plan-overview-view','month'],['plan-shift-view','week']]) {
  $(id).addEventListener('click', () => {
    if (view === calendarView) return;
    calendarView = view;
    updateCalendarControls();
    renderProductionPlanning();
  });
}

$('plan-line-options').addEventListener('change', event => {
  const checkbox = event.target;
  if (checkbox.type !== 'checkbox') return;
  if (checkbox.checked) selectedCalendarLines.add(checkbox.value);
  else selectedCalendarLines.delete(checkbox.value);
  updateSelectedLineSummary();
  renderProductionPlanning();
});
$('plan-line-options').addEventListener('click', event => {
  if (event.target.id !== 'plan-select-all-lines') return;
  selectedCalendarLines.clear();
  renderPlanningLineOptions();
  renderProductionPlanning();
});

function updatePlanShiftHint() {
  $('plan-both-note').hidden = $('plan-form').elements.shift.value !== 'Both';
}

$('plan-form').elements.shift.addEventListener('change', updatePlanShiftHint);
