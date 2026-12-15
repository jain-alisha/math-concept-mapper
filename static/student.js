// Student Dashboard: a student's own saved maps + joined classes, at a
// glance. Mirrors dashboard.js's structure (pure data-in/DOM-out render
// functions, shared by the real Supabase-backed view and the no-login
// ?sample=1 preview) but scoped to one person instead of a whole class -
// there's no roster/insights here, just "what have I built."

document.addEventListener('DOMContentLoaded', () => {
  if (new URLSearchParams(window.location.search).get('sample') === '1') {
    renderSampleStudentDashboard();
  } else {
    setupStudentDashboardAuth();
  }
});

// ============================================================
// Pure render/analysis helpers over {n,e} map data.
// ============================================================

// Same renderer as dashboard.js's Class-at-a-Glance thumbnails, duplicated
// rather than shared (no module system here) - self-contained on purpose.
function renderMapThumbnail(svg, mapData) {
  const NODE_H = 40, NODE_R = 20;
  svg.innerHTML = '';
  const originalNodes = (mapData && mapData.n) || [];
  // Compact arrangement keeps labels visible on wide maps. Only preview
  // coordinates change; the saved map retains its authored positions.
  const wide = originalNodes.length && Math.max(...originalNodes.map(n=>n.x)) - Math.min(...originalNodes.map(n=>n.x)) > 800;
  const nodesArr = wide ? originalNodes.map((n,i)=>({...n,x:(i%2)*200,y:Math.floor(i/2)*70})) : originalNodes;
  svg.setAttribute('aria-label', wide ? 'Connection preview arranged to fit; open map for original layout' : 'Map connection preview');
  const edgesArr = (mapData && mapData.e) || [];
  if (!nodesArr.length) { svg.setAttribute('viewBox', '0 0 300 100'); return; }

  const palette = [['#eaf2ff','#b9d4f8','#1f4f91'],['#f1edff','#cabdf7','#6b4fd8'],['#e8f7f7','#a8dede','#1f7a7a'],['#eafbf1','#a9e6c3','#1f8a4c'],['#fff8e8','#f0d896','#a6790a'],['#fdeef8','#f2b8e0','#b23d8f']];
  function widthFor(label) { return Math.max(50, Math.min(label.length * 6.5 + 16, 170)); }

  const byId = new Map(nodesArr.map(n => [n.i, n]));
  for (const e of edgesArr) {
    const src = byId.get(e.s), tgt = byId.get(e.t);
    if (!src || !tgt) continue;
    const x1 = src.x + widthFor(src.l) / 2, y1 = src.y + NODE_H / 2;
    const x2 = tgt.x + widthFor(tgt.l) / 2, y2 = tgt.y + NODE_H / 2;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const bend = Math.min(42, Math.hypot(x2-x1,y2-y1)*0.1);
    path.setAttribute('d', `M${x1},${y1} Q${(x1+x2)/2+bend},${(y1+y2)/2-bend} ${x2},${y2}`);
    path.setAttribute('stroke', '#aab4c2');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('fill', 'none');
    svg.appendChild(path);
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodesArr) {
    const w = widthFor(n.l);
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('transform', `translate(${n.x},${n.y})`);
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('width', w);
    rect.setAttribute('height', NODE_H);
    rect.setAttribute('rx', NODE_R);
    const accent = n.m && n.m.presentationColor;
    const color = palette[Number.isInteger(accent) && accent >= 0 && accent < palette.length ? accent : 0];
    rect.setAttribute('fill', color[0]);
    rect.setAttribute('stroke', color[1]);
    rect.setAttribute('fill-opacity', '1');
    g.appendChild(rect);
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    label.textContent = n.l.length > 23 ? n.l.slice(0, 22) + '…' : n.l;
    label.setAttribute('x', w / 2); label.setAttribute('y', NODE_H / 2);
    label.setAttribute('text-anchor', 'middle'); label.setAttribute('dominant-baseline', 'middle');
    label.setAttribute('font-size', '13'); label.setAttribute('font-family', 'system-ui, sans-serif');
    label.setAttribute('fill', color[2]);
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title'); title.textContent = n.l;
    g.appendChild(title); g.appendChild(label);
    svg.appendChild(g);
    minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + w); maxY = Math.max(maxY, n.y + NODE_H);
  }
  const pad = 18;
  svg.setAttribute('viewBox', `${minX - pad} ${minY - pad} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}`);
}

// Full-size frame renderer for the Timeline viewer - unlike
// renderMapThumbnail (compact labels for a quick preview), this fills most of a dash-card and is meant to be
// scrubbed/watched frame by frame, so labels are the whole point. Mirrors
// app.js's own renderTimelineFrame in the playground, minus the
// getNodeWidth/NODE_HEIGHT globals that only exist there.
function renderTimelineFrame(svg, mapData, bounds) {
  const NODE_H = 46, NODE_R = 23;
  svg.innerHTML = '';
  const nodesArr = (mapData && mapData.n) || [];
  const edgesArr = (mapData && mapData.e) || [];
  if (!nodesArr.length) { svg.setAttribute('viewBox', '0 0 300 150'); return; }

  function widthFor(label) { return Math.max(70, Math.min(label.length * 8 + 36, 260)); }
  const byId = new Map(nodesArr.map(n => [n.i, n]));

  for (const e of edgesArr) {
    const src = byId.get(e.s), tgt = byId.get(e.t);
    if (!src || !tgt) continue;
    const x1 = src.x + widthFor(src.l) / 2, y1 = src.y + NODE_H / 2;
    const x2 = tgt.x + widthFor(tgt.l) / 2, y2 = tgt.y + NODE_H / 2;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const bend = Math.min(42, Math.hypot(x2-x1,y2-y1)*0.1);
    path.setAttribute('d', `M${x1},${y1} Q${(x1+x2)/2+bend},${(y1+y2)/2-bend} ${x2},${y2}`);
    path.setAttribute('stroke', '#9aa5b5');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('fill', 'none');
    svg.appendChild(path);
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodesArr) {
    const w = widthFor(n.l);
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('transform', `translate(${n.x},${n.y})`);
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('width', w);
    rect.setAttribute('height', NODE_H);
    rect.setAttribute('rx', NODE_R);
    const palette = [['#eaf2ff','#b9d4f8','#1f4f91'],['#f1edff','#cabdf7','#6b4fd8'],['#e8f7f7','#a8dede','#1f7a7a'],['#eafbf1','#a9e6c3','#1f8a4c'],['#fff8e8','#f0d896','#a6790a'],['#fdeef8','#f2b8e0','#b23d8f']];
    const accent=n.m && n.m.presentationColor;
    const color=palette[Number.isInteger(accent) && accent>=0 && accent<palette.length ? accent : 0];
    rect.setAttribute('fill', color[0]);
    rect.setAttribute('stroke', color[1]);
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.textContent = n.l;
    text.setAttribute('x', w / 2);
    text.setAttribute('y', NODE_H / 2);
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'middle');
    text.setAttribute('font-size', '14');
    if (n.l.length > 27) { text.setAttribute('textLength', String(w - 20)); text.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
    text.setAttribute('font-weight', '600');
    text.setAttribute('fill', color[2]);
    text.setAttribute('font-family', "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif");
    g.appendChild(rect);
    g.appendChild(text);
    svg.appendChild(g);
    minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + w); maxY = Math.max(maxY, n.y + NODE_H);
  }
  const framePad = 28;
  svg.setAttribute('viewBox', bounds ? bounds.join(' ') : `${minX - framePad} ${minY - framePad} ${maxX - minX + framePad * 2} ${maxY - minY + framePad * 2}`);
}

// A one-line, first-person read across all of a student's own maps - same
// byUnit-ratio heuristic and prompt-toward-a-gap framing as the playground's
// per-map AI summary and the teacher dashboard's class summary, just rolled
// up differently (across a person's maps instead of within one map, or
// across a class). Deliberately doesn't manufacture a gap when there isn't
// a real one.
function computeStudentSummary(mapsData) {
  if (!mapsData.length) return 'No saved maps yet — build one in the Playground to see a summary here.';
  // Timeline checkpoints belong to one evolving map; unrelated maps with
  // the same title remain separate.
  const latest = new Map();
  for (const m of mapsData) {
    const key = m.timeline_id || m.id || m;
    const previous = latest.get(key);
    if (!previous || new Date(m.updated_at || 0) > new Date(previous.updated_at || 0)) latest.set(key, m);
  }
  const maps = [...latest.values()];
  const labels = new Set();
  const isolated = new Set();
  let connectionCount = 0, notedCount = 0;
  for (const m of maps) {
    const nodes = (m.data && m.data.n) || [];
    const byId = new Map(nodes.map(n => [n.i, n]));
    const connected = new Set();
    for (const edge of (m.data && m.data.e) || []) {
      if (!byId.has(edge.s) || !byId.has(edge.t)) continue;
      connected.add(edge.s); connected.add(edge.t); connectionCount++;
      if ((edge.no || '').trim()) notedCount++;
    }
    for (const node of nodes) {
      labels.add(node.l);
      if (!connected.has(node.i)) isolated.add(node.l);
    }
  }
  if (!labels.size) return 'Your saved maps are empty so far. Add a concept to get started.';
  const topics = [...labels].slice(0, 3).map(label => `“${label}”`).join(', ');
  const next = isolated.size ? `Try connecting “${[...isolated][0]}” and explain your reasoning in an arrow note.`
    : notedCount < connectionCount ? 'Add arrow notes to explain why your concepts connect.' : 'Your connections have notes — revisit one and add an example.';
  return `${labels.size} distinct concept${labels.size === 1 ? '' : 's'} and ${connectionCount} connection${connectionCount === 1 ? '' : 's'}, including ${topics}. ${next}`;
}

function renderMyMapCards(container, maps, hrefFor) {
  container.innerHTML = '';
  if (!maps.length) {
    container.innerHTML = '<p class="settings-empty">No saved maps yet. <a href="playground">Build one in the Playground →</a></p>';
    return;
  }
  const grid = document.createElement('div');
  grid.className = 'map-cards-grid';
  maps.forEach(m => {
    const card = document.createElement('a');
    card.className = 'map-card';
    card.href = hrefFor(m);
    card.title = 'Open map';
    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'map-card-thumb';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.style.width = '100%'; svg.style.height = '100%';
    thumbWrap.appendChild(svg);
    renderMapThumbnail(svg, m.data);
    const body = document.createElement('div');
    body.className = 'map-card-body';
    const titleEl = document.createElement('div');
    titleEl.className = 'map-card-title';
    titleEl.textContent = m.title;
    body.appendChild(titleEl);
    if (m.updated_at) {
      const metaEl = document.createElement('div');
      metaEl.className = 'map-card-meta';
      metaEl.textContent = `Updated ${new Date(m.updated_at).toLocaleDateString()}`;
      body.appendChild(metaEl);
    }
    card.appendChild(thumbWrap);
    card.appendChild(body);
    const item=document.createElement('div'); item.className='map-card-item'; item.dataset.title=m.title; item.dataset.date=m.updated_at || ''; item.dataset.checkpoint=String(!!m.is_checkpoint); item.appendChild(card);
    const counts=document.createElement('p'); counts.className='map-card-counts'; counts.textContent=`${(m.data?.n||[]).length} concepts · ${(m.data?.e||[]).length} connections`; body.appendChild(counts);
    if(window.SpanAuth?.isConfigured && !String(m.id).startsWith('sample-') && new URLSearchParams(window.location.search).get('sample')!=='1') {
      const action=document.createElement('a'); action.textContent=m.is_checkpoint?'Make working copy':'Edit map';
      action.href=m.is_checkpoint?'#':'playground?edit='+encodeURIComponent(m.id);
      if(m.is_checkpoint)action.onclick=async e=>{e.preventDefault();try{const result=await window.SpanAuth.saveMap({title:m.title+' — working copy',data:m.data,activityId:m.activity_id});if(m.timeline_id)await window.SpanAuth.setMapTimeline(result.row.id,m.timeline_id);window.location.href='playground?edit='+encodeURIComponent(result.row.id);}catch(error){alert('Could not copy map: '+error.message);}};
      action.className='map-card-action'; item.appendChild(action);
    }
    grid.appendChild(item);
  });
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Find my map';
  search.setAttribute('aria-label', 'Find my map');
  search.oninput = () => {
    const query = search.value.trim().toLocaleLowerCase();
    [...grid.children].forEach(item => { item.hidden = !item.textContent.toLocaleLowerCase().includes(query); });
  };
  const controls=document.createElement('div'); controls.className='map-list-controls';
  const type=document.createElement('select'); type.setAttribute('aria-label','Map type');
  for(const [value,label] of [['all','All saved maps'],['working','Working maps'],['checkpoints','Starting checkpoints']]) {const option=document.createElement('option');option.value=value;option.textContent=label;type.appendChild(option);}
  const sort=document.createElement('select');sort.setAttribute('aria-label','Sort maps');
  for(const [value,label] of [['recent','Most recent'],['name','Name A–Z']]) {const option=document.createElement('option');option.value=value;option.textContent=label;sort.appendChild(option);}
  function applyFilter() {const query=search.value.trim().toLocaleLowerCase();for(const item of grid.children)item.hidden=!item.textContent.toLocaleLowerCase().includes(query)||(type.value==='working'&&item.dataset.checkpoint==='true')||(type.value==='checkpoints'&&item.dataset.checkpoint!=='true');}
  search.oninput=applyFilter;type.onchange=applyFilter;sort.onchange=()=>{const items=[...grid.children];items.sort((a,b)=>sort.value==='name'?a.dataset.title.localeCompare(b.dataset.title):b.dataset.date.localeCompare(a.dataset.date));grid.append(...items);};
  controls.append(search,type,sort);container.append(controls,grid);
}

// 'sample-class' can't hit the real Supabase table (it's not a real row),
// so the sample dashboard's one activity is hardcoded here, matching the
// seed in dashboard.js's buildSampleActivityFns exactly (same id, so a
// click-through still lands on a Playground session the teacher-side demo
// would recognize if they were the same backing data).
function listActivitiesFor(classId) {
  if (classId.startsWith('sample-') && window.SpanDemo) return Promise.resolve(window.SpanDemo.activities.filter(a=>a.class_id===classId));
  return window.SpanAuth.listClassActivities(classId);
}

function renderClassList(container, classes) {
  container.innerHTML = '';
  if (!classes.length) {
    container.innerHTML = '<p class="settings-empty">You haven\'t joined a class yet. <a href="settings">Join one in Settings →</a></p>';
    return;
  }
  const ul = document.createElement('ul');
  ul.className = 'class-list';
  classes.forEach(cls => {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'class-list-row';
    const name = document.createElement('span');
    name.className = 'class-name';
    name.textContent = cls.name;
    row.appendChild(name);
    const toggle = document.createElement('button');
    toggle.className = 'class-activities-toggle';
    toggle.textContent = 'Activities ▸';
    row.appendChild(toggle);
    li.appendChild(row);

    const activitiesUl = document.createElement('ul');
    activitiesUl.className = 'class-activities-list';
    activitiesUl.style.display = 'none';
    li.appendChild(activitiesUl);

    let loaded = false;
    toggle.onclick = async () => {
      const isOpen = activitiesUl.style.display !== 'none';
      if (isOpen) {
        activitiesUl.style.display = 'none';
        toggle.textContent = 'Activities ▸';
        return;
      }
      toggle.textContent = 'Activities ▾';
      activitiesUl.style.display = 'block';
      if (loaded) return;
      loaded = true;
      activitiesUl.innerHTML = '<li class="settings-empty">Loading…</li>';
      try {
        const activities = await listActivitiesFor(cls.id);
        if (!activities.length) {
          activitiesUl.innerHTML = '<li class="settings-empty">No activities assigned yet.</li>';
          return;
        }
        activitiesUl.innerHTML = '';
        activities.forEach(a => {
          const aLi = document.createElement('li');
          aLi.id = 'learning-activity-' + a.id;
          const link = document.createElement('a');
          link.href = a.preview_data ? `playground?share=${encodeMapForShare(a.preview_data)}&demoActivity=${a.id}` : `playground?activity=${a.id}`;
          link.textContent = a.name;
          aLi.appendChild(link);
          activitiesUl.appendChild(aLi);
          if (window.SpanLearningSurvey) {
            const checkin = document.createElement('div');
            aLi.appendChild(checkin);
            window.SpanLearningSurvey.renderStudent(checkin, a, cls.id.startsWith('sample-'));
          }
          if (window.location.hash === '#' + aLi.id) aLi.scrollIntoView?.({ block: 'center' });
        });
      } catch (e) {
        activitiesUl.innerHTML = '<li class="settings-empty">Could not load activities.</li>';
      }
    };

    ul.appendChild(li);
    if (window.location.hash.startsWith('#learning-activity-')) toggle.click();
  });
  container.appendChild(ul);
}

// Assembles the full page body: summary banner, map grid, timeline, class
// list. hrefFor(map) is the click-through link - real maps link to the
// read-only playground view (same mechanism a teacher uses to view a
// student's map); the sample preview links to a ?share= of the (unsaved,
// fake) map data. timelineMaps is the ordered ({title, created_at, data})
// snapshot list for the "My Timeline" card - omitted/empty hides the card.
function renderStudentDashboardBody(wrap, mapsWithData, classes, hrefFor, timelineMaps) {
  wrap.innerHTML = '';

  const banner = document.createElement('div');
  banner.className = 'ai-summary-banner';
  banner.innerHTML = '<p></p>';
  banner.querySelector('p').innerHTML = '<strong>My summary</strong><br>';
  banner.querySelector('p').append(computeStudentSummary(mapsWithData));
  wrap.appendChild(banner);

  const mapsCard = document.createElement('div');
  mapsCard.className = 'dash-card';
  mapsCard.innerHTML = '<h2>My maps</h2><p class="hint">Preview a map, edit your work, or make a working copy of a starting checkpoint.</p>';
  const mapsBody = document.createElement('div');
  mapsCard.appendChild(mapsBody);
  wrap.appendChild(mapsCard);
  renderMyMapCards(mapsBody, mapsWithData, hrefFor);

  if (timelineMaps && timelineMaps.length) {
    const timelineCard = document.createElement('div');
    timelineCard.className = 'dash-card';
    timelineCard.innerHTML = '<h2>My Timeline</h2><p class="hint">Scrub through saved snapshots of a map in order, or press play to watch it build up over time.</p>';
    const timelineBody = document.createElement('div');
    timelineCard.appendChild(timelineBody);
    wrap.appendChild(timelineCard);
    renderTimelineViewer(timelineBody, timelineMaps);
  } else if (window.SpanAuth && window.SpanAuth.isConfigured) {
    // Real mode with no timeline yet - point at where one gets created,
    // rather than silently omitting the section (sample mode always has
    // one, so its absence here would otherwise look like a missing feature).
    const timelineCard = document.createElement('div');
    timelineCard.className = 'dash-card';
    timelineCard.innerHTML = '<h2>My Timeline</h2><p class="settings-empty">No timeline yet - save a map, then add it to a timeline from the Playground\'s Timeline panel.</p>';
    wrap.appendChild(timelineCard);
  }

  const classesCard = document.createElement('div');
  classesCard.className = 'dash-card';
  classesCard.innerHTML = '<h2>My classes</h2>';
  const classesBody = document.createElement('div');
  classesCard.appendChild(classesBody);
  wrap.appendChild(classesCard);
  renderClassList(classesBody, classes);
  const nav = document.createElement('nav');
  nav.className = 'dashboard-sections';
  nav.setAttribute('aria-label', 'Student dashboard sections');
  [...wrap.querySelectorAll('.dash-card')].forEach((card, index) => {
    card.id = 'student-section-' + index;
    const link = document.createElement('a');
    link.href = '#' + card.id;
    link.textContent = card.querySelector('h2').textContent;
    nav.appendChild(link);
  });
  wrap.prepend(nav);
}

// Slider + play button that scrubs through an ordered list of map
// snapshots, same interaction as the playground's own Timeline panel
// (app.js's showTimelineFrame/timelinePlayBtn) but rendered inline in a
// dashboard card instead of a popover. The labeled frame renderer uses
// one shared viewport across every snapshot.
function renderTimelineViewer(container, timelineMaps) {
  if(container.stopPlayback)container.stopPlayback();
  if (!timelineMaps.length) {
    container.textContent = 'This timeline has no maps yet. Add a saved map from the Playground.';
    return;
  }
  container.innerHTML = `
    <div id="timelineFrameWrap"><svg id="timelineFrame"></svg></div>
    <div id="timelineControls">
      <button id="timelinePlayBtn" title="Play" aria-label="Play timeline">&#9654;</button>
      <input type="range" id="timelineSlider" aria-label="Timeline snapshot" min="0" max="0" value="0" step="1" />
      <span id="timelineLabel"></span>
    </div>
  `;
  const svg = container.querySelector('#timelineFrame');
  const slider = container.querySelector('#timelineSlider');
  const playBtn = container.querySelector('#timelinePlayBtn');
  const label = container.querySelector('#timelineLabel');
  let playTimer = null;
  // Hold one viewport across all snapshots so growth doesn't look like zooming.
  const allNodes = timelineMaps.flatMap(m => (m.data && m.data.n) || []);
  const timelineBounds = allNodes.length ? [
    Math.min(...allNodes.map(n => n.x)) - 28,
    Math.min(...allNodes.map(n => n.y)) - 28,
    Math.max(...allNodes.map(n => n.x + Math.max(70, Math.min(n.l.length * 8 + 36, 260)))),
    Math.max(...allNodes.map(n => n.y + 46)),
  ] : null;
  if (timelineBounds) { timelineBounds[2] -= timelineBounds[0] - 28; timelineBounds[3] -= timelineBounds[1] - 28; }

  function stopPlayback() {
    if (playTimer) { clearInterval(playTimer); playTimer = null; }
    playBtn.innerHTML = '&#9654;';
    playBtn.setAttribute('aria-label','Play timeline');
  }
  container.stopPlayback=stopPlayback;
  function showFrame(index) {
    const m = timelineMaps[index];
    if (!m) return;
    renderTimelineFrame(svg, m.data, timelineBounds);
    label.textContent = `Snapshot ${index+1} of ${timelineMaps.length} · ${m.title} — ${new Date(m.created_at).toLocaleDateString()}`;
  }

  slider.max = String(timelineMaps.length - 1);
  slider.value = '0';
  showFrame(0);

  slider.oninput = () => { stopPlayback(); showFrame(Number(slider.value)); };
  playBtn.onclick = () => {
    if (playTimer) { stopPlayback(); return; }
    if (timelineMaps.length < 2) return;
    playBtn.innerHTML = '&#10074;&#10074;';
    playBtn.setAttribute('aria-label','Pause timeline');
    playTimer = setInterval(() => {
      let next = Number(slider.value) + 1;
      if (next > timelineMaps.length - 1) next = 0;
      slider.value = String(next);
      showFrame(next);
    }, 1400);
  };
}

// ============================================================
// Sample dashboard (student?sample=1): no login, no Supabase calls.
// One well-connected map and one just-started map, so the summary has a
// real (not manufactured) gap to point at, plus one joined class.
// ============================================================

// Sample classes are unrelated to maps/timeline - just the one joined class.
function buildSampleClasses() { return window.SpanDemo.classes; }
function buildSampleTimelineMaps() { return window.SpanDemo.timelines[0].frames; }

// base64url-encodes map data the same way app.js's share-link mechanism
// does, so "view this map" works even for fake, unsaved sample data.
function encodeMapForShare(data) {
  const json = JSON.stringify(data);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  bytes.forEach(b => { binary += String.fromCharCode(b); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function renderSampleStudentDashboard() {
  const dashWrap = document.getElementById('dashWrap');
  dashWrap.innerHTML = '';

  const banner = document.createElement('div');
  banner.className = 'sample-banner';
  banner.textContent = 'Demo student · All maps are fictional. Open a map to explore a separate local copy.';
  dashWrap.appendChild(banner);

  const header = document.createElement('div');
  header.className = 'dash-header';
  header.innerHTML = '<h1>My Dashboard</h1>';
  dashWrap.appendChild(header);
  const meta = document.createElement('p');
  meta.className = 'dash-meta';
  meta.textContent = 'Maya Patel · 6 projects · 2 classes · Fictional demo portfolio';
  dashWrap.appendChild(meta);

  // "My maps" and "My Timeline" share one source: every timeline snapshot
  // really is its own saved map (same as the real, Supabase-backed path -
  // each "save as new" into a timeline is its own row in listMyMaps()), so
  // the two sections stay in sync by construction instead of drifting out
  // of sync the way two independently-authored sample datasets would.
  const timelineMaps = buildSampleTimelineMaps();
  const maps = window.SpanDemo.studentMaps;
  const classes = buildSampleClasses();

  const body = document.createElement('div');
  dashWrap.appendChild(body);
  renderStudentDashboardBody(
    body, maps, classes,
    (m) => `playground?share=${encodeMapForShare(m.data)}`,
    timelineMaps
  );
  const viewer=body.querySelector('#timelineFrameWrap')?.parentElement;
  if(viewer) {
    const label=document.createElement('label');label.textContent='Choose a growth timeline ';
    const select=document.createElement('select');select.setAttribute('aria-label','Growth timeline');
    window.SpanDemo.timelines.forEach(t=>{const option=document.createElement('option');option.value=t.id;option.textContent=t.name;select.appendChild(option);});
    label.appendChild(select);viewer.parentElement.insertBefore(label,viewer);
    select.onchange=()=>renderTimelineViewer(viewer,window.SpanDemo.timelines.find(t=>t.id===select.value).frames);
  }
}

// ============================================================
// Real (Supabase-backed) dashboard
// ============================================================

function setupStudentDashboardAuth() {
  const dashWrap = document.getElementById('dashWrap');
  const signInBtn = document.getElementById('signInBtn');
  const userMenu = document.getElementById('userMenu');
  const userLabel = document.getElementById('userLabel');
  const signOutBtn = document.getElementById('signOutBtn');
  const authModal = document.getElementById('authModal');
  const authModalClose = document.getElementById('authModalClose');
  const tabSignIn = document.getElementById('tabSignIn');
  const tabSignUp = document.getElementById('tabSignUp');
  const signInForm = document.getElementById('signInForm');
  const signUpForm = document.getElementById('signUpForm');
  const forgotPasswordLink = document.getElementById('forgotPasswordLink');
  const forgotPasswordForm = document.getElementById('forgotPasswordForm');
  const forgotBackBtn = document.getElementById('forgotBackBtn');

  function showSignedOutEmptyState() {
    dashWrap.innerHTML = `
      <div class="dash-empty-state">
        <p>Sign in to see your Student Dashboard.</p>
        <button id="dashSignInBtn" style="background:var(--brand);color:#fff;border:none;padding:0.7em 1.4em;border-radius:8px;font-family:inherit;font-size:0.95em;font-weight:600;cursor:pointer;">Sign in</button>
        <p style="margin-top:1.6em;">Curious what this looks like? <a href="student?sample=1">Preview a sample student →</a></p>
      </div>
    `;
    document.getElementById('dashSignInBtn').onclick = openModal;
  }

  if (!window.SpanAuth || !window.SpanAuth.isConfigured) {
    dashWrap.innerHTML = '<div class="dash-empty-state"><p>Accounts are not configured for this deployment yet.</p></div>';
    signInBtn.style.display = 'none';
    return;
  }

  function openModal() { authModal.style.display = 'flex'; }
  function closeModal() { authModal.style.display = 'none'; }
  function showSignIn() {
    tabSignIn.classList.add('active'); tabSignUp.classList.remove('active');
    signInForm.style.display = ''; signUpForm.style.display = 'none';
    if (forgotPasswordForm) forgotPasswordForm.style.display = 'none';
  }
  function showSignUp() {
    tabSignUp.classList.add('active'); tabSignIn.classList.remove('active');
    signUpForm.style.display = ''; signInForm.style.display = 'none';
    if (forgotPasswordForm) forgotPasswordForm.style.display = 'none';
  }

  signInBtn.onclick = openModal;
  authModalClose.onclick = closeModal;
  authModal.onclick = (e) => { if (e.target === authModal) closeModal(); };
  tabSignIn.onclick = showSignIn;
  tabSignUp.onclick = showSignUp;

  if (forgotPasswordLink) forgotPasswordLink.onclick = () => {
    signInForm.style.display = 'none';
    forgotPasswordForm.style.display = '';
    document.getElementById('forgotEmail').value = document.getElementById('signInEmail').value;
  };
  if (forgotBackBtn) forgotBackBtn.onclick = () => {
    forgotPasswordForm.style.display = 'none';
    signInForm.style.display = '';
  };
  if (forgotPasswordForm) forgotPasswordForm.onsubmit = async (e) => {
    e.preventDefault();
    const email = document.getElementById('forgotEmail').value.trim();
    const errEl = document.getElementById('forgotError');
    errEl.style.color = '';
    errEl.textContent = '';
    try {
      await window.SpanAuth.resetPasswordForEmail(email);
      errEl.style.color = '#1f8a4c';
      errEl.textContent = 'Check your email for a reset link.';
    } catch (err) {
      errEl.textContent = err.message || 'Could not send reset link.';
    }
  };

  signInForm.onsubmit = async (e) => {
    e.preventDefault();
    const email = document.getElementById('signInEmail').value.trim();
    const password = document.getElementById('signInPassword').value;
    const errEl = document.getElementById('signInError');
    errEl.textContent = '';
    try {
      await window.SpanAuth.signIn(email, password);
      closeModal();
    } catch (err) {
      errEl.textContent = err.message || 'Sign in failed.';
    }
  };

  signUpForm.onsubmit = async (e) => {
    e.preventDefault();
    const name = document.getElementById('signUpName').value.trim();
    const email = document.getElementById('signUpEmail').value.trim();
    const password = document.getElementById('signUpPassword').value;
    const errEl = document.getElementById('signUpError');
    errEl.style.color = '';
    errEl.textContent = '';
    try {
      const result = await window.SpanAuth.signUp(email, password, name);
      if (result.session) {
        // Email confirmation is off for this project - signUp() already
        // returned an active session, so there's no email to check. The
        // auth-state listener picks up the session; just close the modal.
        closeModal();
      } else {
        errEl.style.color = '#1f8a4c';
        errEl.textContent = 'Check your email to confirm your account, then sign in.';
      }
    } catch (err) {
      errEl.textContent = err.message || 'Sign up failed.';
    }
  };

  signOutBtn.onclick = async () => { await window.SpanAuth.signOut(); };

  let dashboardLoadVersion=0;
  async function showStudentDashboard() {
    const version=++dashboardLoadVersion;
    dashWrap.innerHTML = '<div class="dash-empty-state">Loading your maps…</div>';
    let mapRows, classes;
    try {
      [mapRows, classes] = await Promise.all([
        window.SpanAuth.listMyMaps(),
        window.SpanAuth.listMyClasses(),
      ]);
    } catch (e) {
      if(version!==dashboardLoadVersion)return;
      dashWrap.innerHTML = '<div class="dash-empty-state"><p>Could not load your dashboard.</p></div>';
      return;
    }
    // listMyMaps() omits map contents (id/title/updated_at only) - fetch
    // full data per map for thumbnails/summary, same data loadMapById
    // returns for the read-only playground view these cards link to. Fine
    // at a student's scale (a handful of saved maps, not a whole class).
    let mapsWithData = [];
    try {
      mapsWithData = await Promise.all(mapRows.map(m => window.SpanAuth.loadMapById(m.id)));
    } catch (e) {
      mapsWithData = mapRows.map(m => ({ ...m, data: { n: [], e: [] } }));
    }

    // Most-recently-created timeline, if any - timelines themselves are
    // created/managed from the Playground's own Timeline panel; this view
    // is read-only, same division of labor as maps (build in the
    // Playground, review here).
    let timelineMaps = [];
    let timelines = [];
    try {
      timelines = await window.SpanAuth.listMyTimelines();
      if (timelines.length) timelineMaps = await window.SpanAuth.listTimelineMaps(timelines[0].id);
    } catch (e) {
      timelineMaps = [];
    }

    if(version!==dashboardLoadVersion)return;
    dashWrap.innerHTML = '';
    const header = document.createElement('div');
    header.className = 'dash-header';
    header.innerHTML = '<h1>My Dashboard</h1>';
    dashWrap.appendChild(header);

    const body = document.createElement('div');
    dashWrap.appendChild(body);
    renderStudentDashboardBody(body, mapsWithData, classes, (m) => `playground?view=${m.id}&readonly=1`, timelineMaps);
    if(timelines.length) {
      const card=[...body.querySelectorAll('.dash-card')].find(c=>c.querySelector('h2')?.textContent==='My Timeline');
      const viewer=card.querySelector('#timelineFrameWrap')?.parentElement || document.createElement('div');
      if(!viewer.parentElement)card.appendChild(viewer);
      const label=document.createElement('label');label.textContent='Choose a growth timeline ';
      const select=document.createElement('select');select.setAttribute('aria-label','Growth timeline');
      timelines.forEach(t=>{const option=document.createElement('option');option.value=t.id;option.textContent=t.name;select.appendChild(option);});label.appendChild(select);card.insertBefore(label,viewer);
      let loadVersion=0;
      select.onchange=async()=>{const version=++loadVersion;try{const frames=await window.SpanAuth.listTimelineMaps(select.value);if(version===loadVersion)renderTimelineViewer(viewer,frames);}catch(error){if(version===loadVersion)viewer.textContent='Could not load timeline. Choose it again to retry.';}};
    }
  }

  function updateAuthUI(session) {
    ++dashboardLoadVersion;
    if (session) {
      signInBtn.style.display = 'none';
      userMenu.style.display = 'flex';
      const name = (session.user.user_metadata && session.user.user_metadata.display_name) || session.user.email;
      const role = window.SpanAuth.role(session);
      userLabel.textContent = `${name} (${role})`;
      if (role === 'teacher') {
        dashWrap.innerHTML = `
          <div class="dash-empty-state">
            <p>The Student Dashboard is for student accounts.</p>
            <p><a href="dashboard">Go to your Teacher Dashboard →</a></p>
          </div>
        `;
      } else {
        showStudentDashboard();
      }
    } else {
      signInBtn.style.display = '';
      userMenu.style.display = 'none';
      showSignedOutEmptyState();
    }
  }

  window.SpanAuth.getSession().then(updateAuthUI);
  window.SpanAuth.onAuthStateChange(updateAuthUI);
}
