// Shared, versioned learning check-ins. Responses are never sent to AI services.
(function () {
  'use strict';
  const items = [
    { key: 'explain', label: 'I can explain the math ideas in this activity.' },
    { key: 'connect', label: 'I can explain how these math ideas connect.' },
    { key: 'apply', label: 'I can use these math ideas to solve a problem.' },
  ];
  const scale = ['Not yet', 'With lots of help', 'With a little help', 'On my own'];
  const pending = new WeakMap();
  const demo = new Map();
  let serial = 0;
  function element(tag, text, parent, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    if (parent) parent.appendChild(el);
    return el;
  }
  function button(text, parent, action) {
    const el = element('button', text, parent);
    el.type = 'button'; el.onclick = action;
    return el;
  }
  function status(parent) {
    const el = element('p', '', parent, 'survey-status');
    el.setAttribute('role', 'status'); return el;
  }
  function fail(parent, error, retry) {
    element('p', 'Learning check-ins could not load. Try again. If this continues, ask your teacher to check that learning check-ins are enabled.', parent, 'hint');
    button('Try again', parent, retry);
    console.warn('[Span] Learning check-ins unavailable', error?.code || 'request failed');
  }
  const sampleRows = id => {
    const rows = [];
    for (let i = 0; i < 3; i++) {
      for (const phase of ['before', 'after']) rows.push({
        id: id + i + phase, activity_id: id, student_id: 'sample-' + i, phase,
        explain: (phase === 'before' ? 1 : 2) + i % 2,
        connect: (phase === 'before' ? 2 : 3), apply: (phase === 'before' ? 1 : 3),
        reflection: phase === 'after' ? ['Fractions and division can show the same amount.', 'I still need help choosing a common denominator.', 'A number line helped me explain equivalent fractions.'][i] : '',
      });
    }
    return rows;
  };
  function summarize(rows) {
    // Exclude incomplete and mismatched versions instead of manufacturing a zero.
    const valid = rows.filter(r => (!r.survey_version || r.survey_version === 1)
      && ['before', 'after'].includes(r.phase)
      && items.every(i => Number.isInteger(r[i.key]) && r[i.key] >= 1 && r[i.key] <= 4));
    const people = new Map();
    valid.forEach(r => { if (!people.has(r.student_id)) people.set(r.student_id, {}); people.get(r.student_id)[r.phase] = r; });
    const paired = [...people.values()].filter(p => p.before && p.after);
    return {
      before: [...people.values()].filter(p => p.before).length,
      after: [...people.values()].filter(p => p.after).length,
      paired: paired.length,
      metrics: items.map(item => {
        const average = phase => paired.length ? paired.reduce((sum, p) => sum + p[phase][item.key], 0) / paired.length : null;
        const before = average('before'), after = average('after');
        return { ...item, before, after, change: paired.length ? after - before : null };
      }),
      reflections: valid.filter(r => r.phase === 'after' && r.reflection).map(r => r.reflection),
    };
  }
  function form(parent, phase, submit, cancel) {
    const form = element('form', undefined, parent, 'survey-form');
    element('h3', phase === 'before' ? 'Before you start' : 'After your activity', form);
    element('p', 'How much help would you need right now? Choose one answer for each line.', form, 'hint');
    const group = 'checkin-' + (++serial);
    items.forEach(item => {
      const fieldset = element('fieldset', undefined, form);
      element('legend', item.label, fieldset);
      const choices = element('div', undefined, fieldset, 'survey-scale');
      scale.forEach((text, index) => {
        const label = element('label', undefined, choices);
        const input = element('input', undefined, label);
        input.type = 'radio'; input.name = group + '-' + item.key; input.value = String(index + 1); input.required = true;
        element('span', text, label);
      });
    });
    let reflection;
    if (phase === 'after') {
      const label = element('label', 'Optional — share one connection you can explain now, or one question you still have.', form, 'survey-reflection-label');
      reflection = element('textarea', undefined, label);
      reflection.maxLength = 240; reflection.rows = 2;
      element('small', 'Up to 240 characters. Leave out names and personal information.', label);
    }
    const actions = element('div', undefined, form, 'survey-actions');
    const save = element('button', 'Save check-in', actions); save.type = 'submit';
    const later = button('Maybe later', actions, cancel);
    const message = status(form);
    form.onsubmit = async event => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const answers = {};
      items.forEach(item => { answers[item.key] = Number(form.querySelector('input[name="' + group + '-' + item.key + '"]:checked').value); });
      answers.reflection = reflection?.value.trim() || '';
      if (answers.reflection.length > 240) { message.textContent = 'Keep your sentence to 240 characters.'; return; }
      save.disabled = later.disabled = true;
      message.textContent = 'Saving…';
      try { await submit(answers); }
      catch (_) { message.textContent = 'Your check-in was not saved. Your answers are still here. Try again.'; save.disabled = later.disabled = false; }
    };
    form.querySelector('input').focus();
  }
  async function renderStudent(host, activity, sample = false) {
    const token = {}; pending.set(host, token);
    host.className = 'learning-survey student-survey'; host.replaceChildren();
    element('p', 'Learning check-in · 3 quick choices · about 30 seconds', host, 'survey-heading');
    element('p', sample ? 'Demo only. Responses stay in this page and are not sent to a class.' : 'Optional. Your teacher can see your answers. This is a reflection, not a graded test.', host, 'hint');
    const body = element('div', undefined, host);
    let rows;
    try { rows = sample ? (demo.get(activity.id) || []) : await window.SpanAuth.listLearningSurveys(activity.id); }
    catch (error) { if (pending.get(host) === token) fail(body, error, () => renderStudent(host, activity, sample)); return; }
    if (pending.get(host) !== token || !host.isConnected) return;
    const before = rows.find(r => r.phase === 'before'), after = rows.find(r => r.phase === 'after');
    function show(phase) {
      body.replaceChildren();
      if (phase === 'after' && !before) element('p', 'No before check-in was saved. You can still reflect now. This response will not count as a matched before-and-after result.', body, 'hint');
      form(body, phase, async answers => {
        if (sample) demo.set(activity.id, [...(demo.get(activity.id) || []), { id: activity.id + phase, phase, ...answers }]);
        else await window.SpanAuth.submitLearningSurvey(activity.id, phase, answers);
        if (pending.get(host) === token) {
          await renderStudent(host, activity, sample);
          const message = status(host); message.textContent = sample ? 'Demo check-in saved for this page.' : 'Thank you. Your check-in is saved.';
          message.tabIndex = -1; message.focus();
        }
      }, () => renderStudent(host, activity, sample));
    }
    const actions = element('div', undefined, body, 'survey-actions');
    if (!before && !after) button('Before activity', actions, () => show('before'));
    if (!after) button('After activity', actions, () => show('after'));
    if (after && !before) element('p', 'After check-in saved. No before rating was recorded.', body, 'hint');
    [before, after].filter(Boolean).forEach(row => {
      const details = element('details', undefined, body);
      element('summary', (row.phase === 'before' ? 'Before' : 'After') + ' check-in saved', details);
      items.forEach(i => element('p', i.label + ' — ' + scale[row[i.key] - 1], details));
      if (row.reflection) element('p', row.reflection, details);
      const message = status(details);
      const remove = button('Delete this response', details, async () => {
        remove.disabled = true;
        try {
          if (sample) demo.set(activity.id, (demo.get(activity.id) || []).filter(r => r.id !== row.id));
          else await window.SpanAuth.deleteLearningSurvey(row.id);
          if (pending.get(host) === token) renderStudent(host, activity, sample);
        } catch (_) { message.textContent = 'Could not delete this response. Try again.'; remove.disabled = false; }
      });
    });
  }
  async function renderTeacher(host, activity, rosterSize, { sample = false, anonymous = false } = {}) {
    const token = {}; pending.set(host, token); host.replaceChildren(); host.classList.add('learning-survey');
    element('h2', 'Learning check-ins', host);
    if (!activity) { element('p', 'Select an activity above to see its before-and-after reflections.', host, 'hint'); return; }
    element('p', activity.name, host, 'survey-heading');
    const body = element('div', undefined, host);
    element('p', 'Loading check-ins…', body, 'hint');
    let rows;
    try { rows = sample ? sampleRows(activity.id) : await window.SpanAuth.listLearningSurveys(activity.id); }
    catch (error) { if (pending.get(host) === token) { body.replaceChildren(); fail(body, error, () => renderTeacher(host, activity, rosterSize, { sample, anonymous })); } return; }
    if (pending.get(host) !== token || !host.isConnected) return;
    body.replaceChildren();
    if (sample) element('p', 'Sample responses for demonstration. These are not student submissions.', body, 'hint');
    const summary = summarize(rows);
    element('p', summary.before + ' before · ' + summary.after + ' after · ' + summary.paired + ' matched pairs · ' + rosterSize + ' students in class', body);
    element('p', 'These are students’ ratings of the help they need. They do not measure demonstrated mastery or show that Span caused a change. Compare them with map explanations and class work.', body, 'hint');
    if (!rows.length) element('p', 'No responses yet. Students can open My classes → Activities on their dashboard and choose Before activity or After activity. Each check-in has three choices and takes about 30 seconds.', body);
    if (summary.paired) {
      const wrap = element('div', undefined, body, 'survey-table-wrap');
      const table = element('table', undefined, wrap);
      element('caption', 'Average ratings for the same ' + summary.paired + ' students at both time points. Scale 1–4, from “Not yet” to “On my own”.', table);
      const head = element('tr', undefined, element('thead', undefined, table));
      ['Learning statement', 'Before', 'After', 'Change'].forEach(title => { const th = element('th', title, head); th.scope = 'col'; });
      const tbody = element('tbody', undefined, table);
      summary.metrics.forEach(metric => {
        const tr = element('tr', undefined, tbody);
        const th = element('th', metric.label, tr); th.scope = 'row';
        [metric.before.toFixed(2), metric.after.toFixed(2), (metric.change > 0 ? '+' : '') + metric.change.toFixed(2)].forEach(value => element('td', value, tr));
      });
    } else if (rows.length) element('p', 'No matched pairs yet. Changes appear only when the same student has completed both check-ins.', body, 'hint');
    // Free text can identify a student, even without a name. Never project it.
    if (summary.reflections.length && !anonymous) {
      const details = element('details', undefined, body, 'survey-private-reflections');
      element('summary', 'Optional student reflections (' + summary.reflections.length + ')', details);
      element('p', 'Reflections may contain identifying details. They are hidden in Anonymous mode and printed reports.', details, 'hint');
      const list = element('ul', undefined, details);
      summary.reflections.forEach(text => element('li', text, list));
    }
  }
  window.SpanLearningSurvey = { items, scale, summarize, renderStudent, renderTeacher };
})();
