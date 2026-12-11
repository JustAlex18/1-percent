'use strict';

import {
  auth, db, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  onAuthStateChanged, signOut, doc, getDoc, getDocs, setDoc, deleteDoc,
  collection, waitForPendingWrites,
} from './firebase.js';
import { computeYearSummary, availableYears } from './summary.js';

const MONTHS_ES = [
  'Enero','Febrero','Marzo','Abril','Mayo','Junio',
  'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
];
const DAYS_SHORT_ES = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];

const STORAGE_KEYS = {
  notes:  'sky_notes',
  habits: 'sky_habits',
  cells:  'sky_habit_cells',
  tasks:  'sky_tasks',   // { "2026-07": [{ id, text, done }] }
  goals:  'sky_goals',
  ideas:  'sky_ideas',   // { "2026-07": [{ id, text, colorIndex, createdAt }] }
};

const DEFAULT_HABITS = [
  { id: 'h1', name: 'Ejercicio',    color: '#10b981' },
  { id: 'h2', name: 'Lectura',      color: '#3b82f6' },
  { id: 'h3', name: 'Meditación',   color: '#8b5cf6' },
  { id: 'h4', name: 'Agua 8 vasos', color: '#06b6d4' },
  { id: 'h5', name: 'Sin azúcar',   color: '#f59e0b' },
];

const HABIT_COLORS = [
  '#10b981','#3b82f6','#8b5cf6','#06b6d4',
  '#f59e0b','#ef4444','#ec4899','#f97316',
  '#a3e635','#38bdf8','#fb923c','#e879f9',
];

const IDEA_ACCENT_COLORS = [
  { bg: 'rgba(16,185,129,0.07)',  border: 'rgba(16,185,129,0.28)',  dot: '#10b981' },
  { bg: 'rgba(59,130,246,0.07)',  border: 'rgba(59,130,246,0.28)',  dot: '#3b82f6' },
  { bg: 'rgba(139,92,246,0.07)', border: 'rgba(139,92,246,0.28)', dot: '#8b5cf6' },
  { bg: 'rgba(245,158,11,0.07)', border: 'rgba(245,158,11,0.28)', dot: '#f59e0b' },
  { bg: 'rgba(236,72,153,0.07)', border: 'rgba(236,72,153,0.28)', dot: '#ec4899' },
  { bg: 'rgba(6,182,212,0.07)',  border: 'rgba(6,182,212,0.28)',  dot: '#06b6d4' },
];

let state = {
  currentYear:  new Date().getFullYear(),
  currentMonth: new Date().getMonth(),
  currentView:  'diary',
  taskFilter:   'all',
  notes:        {},
  habits:       [],
  habitCells:   {},
  tasks:        {},
  goals:        [],
  ideas:        {},
  summaryYear:  new Date().getFullYear(),
  user:         null,
};

let consistencyChartInstance = null;

function debounce(fn, ms = 300) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}

// Claves antiguas de localStorage: solo se leen para migrar datos previos a la cuenta.
const LEGACY_KEYS = Object.values(STORAGE_KEYS);

const Storage = {
  uid: null,
  synced: {},   // id de documento -> JSON ya enviado a Firestore
  timer: null,

  _ref(id) {
    return id === 'profile'
      ? doc(db, 'users', this.uid, 'profile', 'main')
      : doc(db, 'users', this.uid, 'months', id.slice(7));   // "months/2026-12"
  },

  // Documentos de la cuenta: un perfil (hábitos y objetivos) y uno por mes.
  _buildDocs() {
    const clean = v => JSON.parse(JSON.stringify(v));
    const docs = { profile: JSON.stringify(clean({ habits: state.habits, goals: state.goals })) };
    const months = new Set([
      ...Object.keys(state.notes), ...Object.keys(state.tasks),
      ...Object.keys(state.ideas), ...Object.keys(state.habitCells),
    ]);
    months.forEach(mk => {
      const notes = {};
      Object.entries(state.notes[mk] || {}).forEach(([d, t]) => { if (t && t.trim()) notes[d] = t; });
      const month = {
        notes,
        tasks: state.tasks[mk] || [],
        ideas: state.ideas[mk] || [],
        habitCells: {},
      };
      // Solo se guardan los días marcados; los vacíos no ocupan espacio.
      Object.entries(state.habitCells[mk] || {}).forEach(([hid, days]) => {
        const done = {};
        Object.entries(days).forEach(([d, v]) => { if (v) done[d] = true; });
        if (Object.keys(done).length) month.habitCells[hid] = done;
      });
      const empty = !Object.keys(notes).length && !month.tasks.length &&
                    !month.ideas.length && !Object.keys(month.habitCells).length;
      if (!empty) docs['months/' + mk] = JSON.stringify(clean(month));
    });
    return docs;
  },

  async loadAll(user) {
    this.uid = user.uid;
    this.synced = {};
    clearTimeout(this.timer);

    const [profileSnap, monthsSnap] = await Promise.all([
      getDoc(doc(db, 'users', user.uid, 'profile', 'main')),
      getDocs(collection(db, 'users', user.uid, 'months')),
    ]);

    const profile = profileSnap.exists() ? profileSnap.data() : null;
    state.habits     = profile?.habits ?? JSON.parse(JSON.stringify(DEFAULT_HABITS));
    state.goals      = profile?.goals  ?? [];
    state.notes = {}; state.tasks = {}; state.ideas = {}; state.habitCells = {};

    monthsSnap.forEach(snap => {
      const m = snap.data(), mk = snap.id;
      if (m.notes && Object.keys(m.notes).length) state.notes[mk]      = m.notes;
      if (m.tasks?.length)                        state.tasks[mk]      = m.tasks;
      if (m.ideas?.length)                        state.ideas[mk]      = m.ideas;
      if (m.habitCells && Object.keys(m.habitCells).length) state.habitCells[mk] = m.habitCells;
    });

    Storage.normalizeCells();
    this.synced = this._buildDocs();   // lo recién cargado ya está en la nube
    return { isNewAccount: !profileSnap.exists() };
  },

  normalizeCells() {
    Object.keys(state.habitCells).forEach(mk => {
      Object.keys(state.habitCells[mk]).forEach(hid => {
        Object.keys(state.habitCells[mk][hid]).forEach(d => {
          const v = state.habitCells[mk][hid][d];
          state.habitCells[mk][hid][d] = (v === true || v === 'done');
        });
      });
    });
  },

  // Se llama tras cada cambio; agrupa las escrituras para no saturar Firestore.
  saveAll() {
    if (!this.uid) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 600);
  },

  // Envía solo los documentos que cambiaron.
  flush() {
    if (!this.uid) return;
    clearTimeout(this.timer);
    const docs = this._buildDocs();
    const uid = this.uid;

    Object.entries(docs).forEach(([id, json]) => {
      if (this.synced[id] === json) return;
      const previous = this.synced[id];
      this.synced[id] = json;
      setDoc(this._ref(id), JSON.parse(json)).catch(e => {
        console.warn('[1%] Error al guardar', id, e);
        if (this.uid === uid) {
          if (previous === undefined) delete this.synced[id]; else this.synced[id] = previous;
          showToast('No se pudo guardar en tu cuenta. Reintentando…', 'warning');
          this.saveAll();
        }
      });
    });

    Object.keys(this.synced).forEach(id => {
      if (id in docs) return;
      const previous = this.synced[id];
      delete this.synced[id];
      deleteDoc(this._ref(id)).catch(e => {
        console.warn('[1%] Error al borrar', id, e);
        if (this.uid === uid) { this.synced[id] = previous; this.saveAll(); }
      });
    });
  },

  // Espera a que Firestore confirme lo pendiente (máx. 8 s si no hay conexión).
  async settle() {
    this.flush();
    await Promise.race([
      waitForPendingWrites(db).then(() => true),
      new Promise(r => setTimeout(() => r(false), 8000)),
    ]);
  },

  // Borra de la nube todo lo de esta cuenta.
  async wipeAccount() {
    const snap = await getDocs(collection(db, 'users', this.uid, 'months'));
    await Promise.all(snap.docs.map(d => deleteDoc(d.ref)));
    await deleteDoc(doc(db, 'users', this.uid, 'profile', 'main'));
    this.synced = {};
  },

  detach() { clearTimeout(this.timer); this.uid = null; this.synced = {}; },
};

function readLegacyData() {
  const get = (key, fallback) => {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
    catch { return fallback; }
  };
  const data = {
    notes: get(STORAGE_KEYS.notes, {}), habits: get(STORAGE_KEYS.habits, null),
    habitCells: get(STORAGE_KEYS.cells, {}), tasks: get(STORAGE_KEYS.tasks, {}),
    goals: get(STORAGE_KEYS.goals, []), ideas: get(STORAGE_KEYS.ideas, {}),
  };
  const hasData = Object.keys(data.notes).length || Object.keys(data.tasks).length ||
    Object.keys(data.ideas).length || data.goals.length ||
    Object.keys(data.habitCells).length || data.habits;
  return hasData ? data : null;
}

/* ── Diálogos propios (sustituyen a prompt/confirm) ───────── */
function openDialog({ title, message = '', input = null, confirmText = 'Aceptar', danger = false }) {
  return new Promise(resolve => {
    const modal    = document.getElementById('dialog-modal');
    const form     = document.getElementById('dialog-form');
    const inputEl  = document.getElementById('dialog-input');
    const okBtn    = document.getElementById('dialog-ok');
    const cancelBt = document.getElementById('dialog-cancel');
    if (!modal) { resolve(input ? null : false); return; }

    setEl('dialog-title', title);
    setEl('dialog-message', message);
    okBtn.textContent = confirmText;
    okBtn.classList.toggle('danger', danger);
    inputEl.hidden = !input;
    if (input) {
      inputEl.value = '';
      inputEl.maxLength = input.maxLength || 80;
      inputEl.placeholder = input.placeholder || '';
    }

    const cancelValue = input ? null : false;
    let finished = false;
    const finish = value => {
      if (finished) return;
      finished = true;
      modal.classList.remove('open');
      setTimeout(() => modal.setAttribute('hidden', ''), 200);
      document.removeEventListener('keydown', onKey, true);
      resolve(value);
    };
    const onKey = e => {
      if (e.key === 'Escape') { e.stopPropagation(); finish(cancelValue); }
    };
    document.addEventListener('keydown', onKey, true);

    form.onsubmit  = e => { e.preventDefault(); finish(input ? inputEl.value : true); };
    cancelBt.onclick = () => finish(cancelValue);
    modal.onclick  = e => { if (e.target === modal) finish(cancelValue); };

    modal.removeAttribute('hidden');
    requestAnimationFrame(() => modal.classList.add('open'));
    (input ? inputEl : (danger ? cancelBt : okBtn)).focus();
  });
}
const uiConfirm = (title, message, confirmText = 'Confirmar', danger = true) =>
  openDialog({ title, message, confirmText, danger });
const uiPrompt = (title, message, input = {}) =>
  openDialog({ title, message, input, confirmText: 'Añadir' });

function getMonthKey(year, month) {
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}
function getDaysInMonth(year, month) {
  return new Date(year, month + 1, 0).getDate();
}
function getWeekdayShort(year, month, day) {
  return DAYS_SHORT_ES[new Date(year, month, day).getDay()];
}
function isToday(year, month, day) {
  const n = new Date();
  return n.getFullYear() === year && n.getMonth() === month && n.getDate() === day;
}
function isFutureDay(year, month, day) {
  const n = new Date();
  return new Date(year, month, day) > new Date(n.getFullYear(), n.getMonth(), n.getDate());
}
function getCountableDays(year, month) {
  const n = new Date();
  const total = getDaysInMonth(year, month);
  return (n.getFullYear() === year && n.getMonth() === month)
    ? Math.min(n.getDate(), total) : total;
}
function escapeHtml(str) {
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
const svgIcon = n => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
function setEl(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function updateMonthLabel() {
  const label = `${MONTHS_ES[state.currentMonth]} ${state.currentYear}`;
  ['month-label','diary-badge','habits-badge','review-badge','tasks-badge','ideas-badge']
    .forEach(id => setEl(id, label));
  const sub = document.getElementById('current-month-name');
  if (sub) sub.textContent = label;
  updateStats();
}

function updateStats() {
  const { currentYear: y, currentMonth: m } = state;
  const key   = getMonthKey(y, m);
  const total = getDaysInMonth(y, m);
  const notes = state.notes[key] || {};
  const notesCount = Object.values(notes).filter(v => v && v.trim()).length;

  setEl('stat-notes', notesCount);
  setEl('stat-notes-pct', `de ${total} días`);
  setEl('stat-habits', state.habits.length);

  const n = new Date();
  const dayInfo = document.getElementById('stat-day-info');
  if (n.getFullYear() === y && n.getMonth() === m) {
    setEl('stat-day', n.getDate());
    if (dayInfo) { dayInfo.textContent = '↑ Hoy'; dayInfo.className = 'stat-change up'; }
  } else {
    setEl('stat-day', total);
    if (dayInfo) { dayInfo.textContent = 'días en el mes'; dayInfo.className = 'stat-change'; }
  }

  let streak = 0, cy = n.getFullYear(), cm = n.getMonth(), cd = n.getDate();
  for (let i = 0; i < 120; i++) {
    const cKey = getMonthKey(cy, cm);
    const val  = (state.notes[cKey] || {})[cd];
    if (val && val.trim()) {
      streak++;
      const prev = new Date(cy, cm, cd - 1);
      cy = prev.getFullYear(); cm = prev.getMonth(); cd = prev.getDate();
    } else break;
  }
  setEl('stat-streak', streak);
}

function renderDaysGrid() {
  const container = document.getElementById('days-grid');
  if (!container) return;
  container.innerHTML = '';

  const { currentYear: y, currentMonth: m } = state;
  const key   = getMonthKey(y, m);
  const notes = state.notes[key] || {};
  const total = getDaysInMonth(y, m);

  for (let day = 1; day <= total; day++) {
    const todayDay = isToday(y, m, day);
    const noteVal  = notes[day] || '';

    const entry = document.createElement('div');
    entry.className = ['day-entry', todayDay ? 'today' : '', noteVal.trim() ? 'has-note' : ''].filter(Boolean).join(' ');
    entry.setAttribute('role', 'listitem');
    entry.innerHTML = `
      <div class="day-number">
        <span class="day-num">${String(day).padStart(2,'0')}</span>
        <span class="day-weekday">${getWeekdayShort(y, m, day)}</span>
      </div>
      <div class="day-separator" aria-hidden="true"></div>
      <div class="day-input-wrap">
        <textarea class="day-note-input" id="note-day-${day}" rows="1"
          placeholder="${todayDay ? '¿Qué destacas de hoy?' : 'Escribe algo memorable…'}"
          aria-label="Nota del día ${day}" data-day="${day}"></textarea>
      </div>`;

    const ta = entry.querySelector('textarea');
    ta.value = noteVal;
    autoResizeTextarea(ta);

    const debouncedStats = debounce(updateStats, 350);
    ta.addEventListener('input', () => {
      autoResizeTextarea(ta);
      saveNoteForDay(day, ta.value);
      entry.classList.toggle('has-note', ta.value.trim().length > 0);
      debouncedStats();
    });
    ta.addEventListener('blur', () => Storage.saveAll());
    container.appendChild(entry);
  }

  requestAnimationFrame(() => {
    const todayEl = container.querySelector('.today');
    if (todayEl) todayEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

function saveNoteForDay(day, value) {
  const key = getMonthKey(state.currentYear, state.currentMonth);
  if (!state.notes[key]) state.notes[key] = {};
  state.notes[key][day] = value;
}
function flushCurrentNotes() {
  document.querySelectorAll('.day-note-input').forEach(ta => {
    saveNoteForDay(Number(ta.dataset.day), ta.value);
  });
}
function autoResizeTextarea(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 80) + 'px';
}

function renderHabitsTable() {
  const { currentYear: y, currentMonth: m } = state;
  const key   = getMonthKey(y, m);
  const total = getDaysInMonth(y, m);
  if (!state.habitCells[key]) state.habitCells[key] = {};

  const labelsEl = document.getElementById('habits-day-labels');
  if (labelsEl) {
    labelsEl.innerHTML = '';
    for (let d = 1; d <= total; d++) {
      const span = document.createElement('span');
      span.className = 'habit-day-label' + (isToday(y, m, d) ? ' today-label' : '');
      span.textContent = d;
      labelsEl.appendChild(span);
    }
  }

  const container = document.getElementById('habits-rows-container');
  const namesContainer = document.getElementById('habits-names-container');
  const table = document.getElementById('habits-table');
  if (!container || !namesContainer) return;
  container.innerHTML = '';
  namesContainer.innerHTML = '';
  table?.classList.toggle('is-empty', state.habits.length === 0);

  if (state.habits.length === 0) {
    container.innerHTML = `<div class="habits-empty-state"><div class="habits-empty-icon">${svgIcon('habits')}</div>
      <p>No hay hábitos configurados.</p><p style="font-size:0.78rem;">Usa el botón de abajo para agregar tu primer hábito.</p></div>`;
    return;
  }

  state.habits.forEach(habit => {
    if (!state.habitCells[key][habit.id]) state.habitCells[key][habit.id] = {};
    const cells = state.habitCells[key][habit.id];
    const countable = getCountableDays(y, m);
    let doneCount = 0;
    for (let d = 1; d <= countable; d++) { if (cells[d]) doneCount++; }
    const pct = countable > 0 ? Math.round((doneCount / countable) * 100) : 0;

    const nameCol = document.createElement('div');
    nameCol.className = 'habit-name';
    nameCol.innerHTML = `
      <span class="habit-dot" style="background:${habit.color}"></span>
      <span class="habit-name-text" title="${escapeHtml(habit.name)}">${escapeHtml(habit.name)}</span>
      <span class="habit-row-pct" style="color:${habit.color}">${pct}%</span>`;

    const delBtn = document.createElement('button');
    delBtn.className = 'delete-habit-btn';
    delBtn.setAttribute('aria-label', `Eliminar ${habit.name}`);
    delBtn.innerHTML = '×';
    delBtn.addEventListener('click', e => { e.stopPropagation(); deleteHabit(habit.id, habit.name); });
    nameCol.appendChild(delBtn);
    namesContainer.appendChild(nameCol);

    const cellsWrap = document.createElement('div');
    cellsWrap.className = 'habit-cells';
    for (let d = 1; d <= total; d++) {
      const done   = !!cells[d];
      const future = isFutureDay(y, m, d);
      const cell   = document.createElement('button');
      cell.type = 'button';
      cell.className = ['habit-cell', done ? 'done' : '', future ? 'future' : ''].filter(Boolean).join(' ');
      cell.setAttribute('aria-label', `${habit.name} día ${d}`);
      cell.setAttribute('aria-pressed', String(done));
      cell.dataset.day = d;
      if (!future) cell.addEventListener('click', () => toggleHabitCell(habit.id, d, cell, nameCol, y, m));
      cellsWrap.appendChild(cell);
    }
    const row = document.createElement('div');
    row.className = 'habit-row';
    row.dataset.habitId = habit.id;
    row.appendChild(cellsWrap);
    container.appendChild(row);
  });
}

function toggleHabitCell(habitId, day, cellEl, nameCol, year, month) {
  const key = getMonthKey(year, month);
  if (!state.habitCells[key])          state.habitCells[key] = {};
  if (!state.habitCells[key][habitId]) state.habitCells[key][habitId] = {};
  const next = !state.habitCells[key][habitId][day];
  state.habitCells[key][habitId][day] = next;
  cellEl.classList.toggle('done', next);
  cellEl.setAttribute('aria-pressed', String(next));

  const cells = state.habitCells[key][habitId];
  const countable = getCountableDays(year, month);
  let doneCount = 0;
  for (let d = 1; d <= countable; d++) { if (cells[d]) doneCount++; }
  const pct = countable > 0 ? Math.round((doneCount / countable) * 100) : 0;
  const pctLabel = nameCol.querySelector('.habit-row-pct');
  if (pctLabel) pctLabel.textContent = `${pct}%`;
  Storage.saveAll();
  updateStats();
}

async function addHabit() {
  const name = await uiPrompt('Nuevo hábito', 'Ponle un nombre corto a tu hábito o meta.', { maxLength: 50, placeholder: 'Ej. Caminar 30 min' });
  if (!name?.trim()) return;
  if (name.trim().length > 50) { showToast('Máximo 50 caracteres.', 'warning'); return; }
  if (state.habits.find(h => h.name.toLowerCase() === name.trim().toLowerCase())) {
    showToast('Ya existe ese hábito.', 'warning'); return;
  }
  const color = HABIT_COLORS[state.habits.length % HABIT_COLORS.length];
  state.habits.push({ id: 'h_' + Date.now(), name: name.trim(), color });
  Storage.saveAll(); renderHabitsTable(); updateStats();
  showToast(`"${name.trim()}" añadido`, 'success');
}

async function deleteHabit(id, name) {
  if (!await uiConfirm('Eliminar hábito', `Se borrará "${name}" y todos sus registros.`, 'Eliminar')) return;
  state.habits = state.habits.filter(h => h.id !== id);
  Object.keys(state.habitCells).forEach(mk => delete state.habitCells[mk][id]);
  Storage.saveAll(); renderHabitsTable(); updateStats();
  showToast(`"${name}" eliminado`, 'warning');
}

function renderTasks() {
  const { currentYear: y, currentMonth: m } = state;
  const key    = getMonthKey(y, m);
  const tasks  = state.tasks[key] || [];
  const filter = state.taskFilter;

  const filtered = tasks.filter(t =>
    filter === 'pending' ? !t.done : filter === 'done' ? t.done : true
  );

  const container = document.getElementById('tasks-list');
  const emptyEl   = document.getElementById('tasks-empty');
  if (!container) return;
  container.innerHTML = '';

  const pending = tasks.filter(t => !t.done).length;
  setEl('tasks-badge', pending > 0 ? `${pending} pendiente${pending !== 1 ? 's' : ''}` : 'Al día ✓');

  if (filtered.length === 0) {
    if (emptyEl) emptyEl.style.display = '';
    return;
  }
  if (emptyEl) emptyEl.style.display = 'none';

  filtered.forEach(task => {
    const item = document.createElement('div');
    item.className = 'task-item' + (task.done ? ' done' : '');
    item.setAttribute('role', 'listitem');
    item.innerHTML = `
      <button class="task-check ${task.done ? 'checked' : ''}"
              aria-label="${task.done ? 'Desmarcar' : 'Completar'} tarea"
              aria-pressed="${task.done}" type="button">
        ${task.done ? '✓' : ''}
      </button>
      <span class="task-text ${task.done ? 'done' : ''}">${escapeHtml(task.text)}</span>
      <button class="item-delete-btn" aria-label="Eliminar tarea" type="button">×</button>`;

    item.querySelector('.task-check').addEventListener('click', () => toggleTask(task.id, key));
    item.querySelector('.item-delete-btn').addEventListener('click', () => deleteTask(task.id, key));
    container.appendChild(item);
  });
}

function addTask() {
  const input = document.getElementById('task-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) { input.focus(); return; }
  const key = getMonthKey(state.currentYear, state.currentMonth);
  if (!state.tasks[key]) state.tasks[key] = [];
  state.tasks[key].push({ id: 't_' + Date.now(), text, done: false });
  input.value = '';
  Storage.saveAll(); renderTasks();
  showToast('Tarea agregada', 'success');
}

function toggleTask(id, key) {
  const task = (state.tasks[key] || []).find(t => t.id === id);
  if (task) { task.done = !task.done; Storage.saveAll(); renderTasks(); }
}

function deleteTask(id, key) {
  state.tasks[key] = (state.tasks[key] || []).filter(t => t.id !== id);
  Storage.saveAll(); renderTasks();
}

function setTaskFilter(filter) {
  state.taskFilter = filter;
  document.querySelectorAll('#task-filter-tabs .filter-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === filter);
  });
  renderTasks();
}

function renderGoals() {
  const shortList  = document.getElementById('goals-short-list');
  const longList   = document.getElementById('goals-long-list');
  if (!shortList || !longList) return;

  shortList.innerHTML = '';
  longList.innerHTML  = '';

  const shorts = state.goals.filter(g => g.type === 'short');
  const longs  = state.goals.filter(g => g.type === 'long');

  const sDone = shorts.filter(g => g.done).length;
  const lDone = longs.filter(g => g.done).length;

  setEl('goals-short-count', `${sDone}/${shorts.length}`);
  setEl('goals-long-count',  `${lDone}/${longs.length}`);

  const shortEmpty = document.getElementById('goals-short-empty');
  const longEmpty  = document.getElementById('goals-long-empty');
  if (shortEmpty) shortEmpty.style.display = shorts.length === 0 ? '' : 'none';
  if (longEmpty)  longEmpty.style.display  = longs.length  === 0 ? '' : 'none';

  const renderGoalItem = (goal, container) => {
    const item = document.createElement('div');
    item.className = 'task-item goal-item' + (goal.done ? ' done' : '');
    item.innerHTML = `
      <button class="task-check ${goal.done ? 'checked' : ''}"
              aria-label="${goal.done ? 'Reabrir' : 'Completar'} objetivo"
              aria-pressed="${goal.done}" type="button">
        ${goal.done ? '✓' : ''}
      </button>
      <div class="goal-content">
        <span class="task-text ${goal.done ? 'done' : ''}">${escapeHtml(goal.text)}</span>
      </div>
      <button class="item-delete-btn" aria-label="Eliminar objetivo" type="button">×</button>`;

    item.querySelector('.task-check').addEventListener('click', () => toggleGoal(goal.id));
    item.querySelector('.item-delete-btn').addEventListener('click', () => deleteGoal(goal.id, goal.text));
    container.appendChild(item);
  };

  shorts.forEach(g => renderGoalItem(g, shortList));
  longs.forEach(g  => renderGoalItem(g, longList));
}

function addGoal() {
  const input  = document.getElementById('goal-input');
  const typeEl = document.getElementById('goal-type');
  if (!input || !typeEl) return;
  const text = input.value.trim();
  if (!text) { input.focus(); return; }
  state.goals.push({ id: 'g_' + Date.now(), text, type: typeEl.value, done: false, createdAt: new Date().toISOString() });
  input.value = '';
  Storage.saveAll(); renderGoals();
  showToast(`Objetivo añadido`, 'success');
}

function toggleGoal(id) {
  const goal = state.goals.find(g => g.id === id);
  if (goal) {
    goal.done = !goal.done;
    goal.doneAt = goal.done ? new Date().toISOString() : null;
    Storage.saveAll(); renderGoals();
  }
}

async function deleteGoal(id, text) {
  if (!await uiConfirm('Eliminar objetivo', `Se borrará "${text}".`, 'Eliminar')) return;
  state.goals = state.goals.filter(g => g.id !== id);
  Storage.saveAll(); renderGoals();
  showToast('Objetivo eliminado', 'warning');
}

function renderIdeas() {
  const { currentYear: y, currentMonth: m } = state;
  const key   = getMonthKey(y, m);
  const ideas = [...(state.ideas[key] || [])].reverse();

  const grid  = document.getElementById('ideas-grid');
  const empty = document.getElementById('ideas-empty');
  if (!grid) return;
  grid.innerHTML = '';

  setEl('ideas-badge', ideas.length > 0 ? `${ideas.length} idea${ideas.length !== 1 ? 's' : ''}` : `${MONTHS_ES[m]} ${y}`);

  if (ideas.length === 0) {
    if (empty) empty.style.display = '';
    return;
  }
  if (empty) empty.style.display = 'none';

  ideas.forEach((idea, idx) => {
    const color = IDEA_ACCENT_COLORS[idea.colorIndex ?? (idx % IDEA_ACCENT_COLORS.length)];
    const card  = document.createElement('div');
    card.className = 'idea-card';
    card.setAttribute('role', 'listitem');
    card.style.cssText = `background:${color.bg};border-color:${color.border};`;

    const date    = new Date(idea.createdAt);
    const dateStr = date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', hour:'2-digit', minute:'2-digit' });

    card.innerHTML = `
      <div class="idea-card-header">
        <span class="idea-dot" style="background:${color.dot}"></span>
        <span class="idea-date">${dateStr}</span>
        <button class="idea-delete-btn" aria-label="Eliminar idea" type="button">×</button>
      </div>
      <p class="idea-text">${escapeHtml(idea.text)}</p>`;

    card.querySelector('.idea-delete-btn').addEventListener('click', () => deleteIdea(idea.id));
    grid.appendChild(card);
  });
}

function addIdea() {
  const input = document.getElementById('idea-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) { input.focus(); return; }

  const { currentYear: y, currentMonth: m } = state;
  const key = getMonthKey(y, m);
  if (!state.ideas[key]) state.ideas[key] = [];

  const colorIndex = state.ideas[key].length % IDEA_ACCENT_COLORS.length;
  state.ideas[key].push({ id: 'i_' + Date.now(), text, colorIndex, createdAt: new Date().toISOString() });

  input.value = '';
  input.style.height = 'auto';
  Storage.saveAll(); renderIdeas();
  showToast('Idea guardada', 'success');
}

function deleteIdea(id) {
  const key = getMonthKey(state.currentYear, state.currentMonth);
  state.ideas[key] = (state.ideas[key] || []).filter(i => i.id !== id);
  Storage.saveAll(); renderIdeas();
}

function renderReview() {
  const { currentYear: y, currentMonth: m } = state;
  const key         = getMonthKey(y, m);
  const total       = getDaysInMonth(y, m);
  const countable   = getCountableDays(y, m);
  const monthCells  = state.habitCells[key] || {};

  const habitStats = state.habits.map(habit => {
    const cells = monthCells[habit.id] || {};
    let done = 0;
    for (let d = 1; d <= countable; d++) { if (cells[d]) done++; }
    const pct = countable > 0 ? Math.round((done / countable) * 100) : 0;
    return { ...habit, done, total: countable, pct };
  });

  const totalPossible = state.habits.length * countable;
  const totalDone     = habitStats.reduce((s, h) => s + h.done, 0);
  const overallPct    = totalPossible > 0 ? Math.round((totalDone / totalPossible) * 100) : 0;
  const bestHabit     = habitStats.length > 0 ? habitStats.reduce((b, h) => h.pct > b.pct ? h : b) : null;

  let maxDay = 0, maxDayCount = 0;
  for (let d = 1; d <= countable; d++) {
    let count = 0;
    state.habits.forEach(h => { if ((monthCells[h.id] || {})[d]) count++; });
    if (count > maxDayCount) { maxDayCount = count; maxDay = d; }
  }

  const notes      = state.notes[key] || {};
  const notesCount = Object.values(notes).filter(v => v && v.trim()).length;
  const tasks      = state.tasks[key] || [];
  const tasksDone  = tasks.filter(t => t.done).length;

  const color = overallPct >= 75 ? '#10b981' : overallPct >= 50 ? '#f59e0b' : '#ef4444';
  const statsGrid = document.getElementById('review-stats-grid');
  if (statsGrid) {
    statsGrid.innerHTML = `
      <div class="stat-card">
        <span class="stat-label">Cumplimiento Global</span>
        <span class="stat-value" style="color:${color}">${overallPct}%</span>
        <span class="stat-change">${totalDone}/${totalPossible} posibles</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Mejor Hábito</span>
        <span class="stat-value" style="font-size:1rem;line-height:1.4">${bestHabit ? escapeHtml(bestHabit.name) : '—'}</span>
        <span class="stat-change up">${bestHabit ? bestHabit.pct + '% cumplimiento' : 'Sin datos'}</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Tareas Completadas</span>
        <span class="stat-value accent">${tasksDone}</span>
        <span class="stat-change">de ${tasks.length} tareas del mes</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Notas Escritas</span>
        <span class="stat-value">${notesCount}</span>
        <span class="stat-change">de ${total} días</span>
      </div>`;
  }

  renderConsistencyChart();
}

function renderConsistencyChart() {
  const canvas = document.getElementById('consistency-chart');
  if (!canvas || typeof Chart === 'undefined') return;

  if (consistencyChartInstance) {
    consistencyChartInstance.destroy();
    consistencyChartInstance = null;
  }

  const { currentYear: y, currentMonth: m } = state;
  const key        = getMonthKey(y, m);
  const total      = getDaysInMonth(y, m);
  const countable  = getCountableDays(y, m);
  const monthCells = state.habitCells[key] || {};
  const nHabits    = state.habits.length;
  const labels     = Array.from({ length: total }, (_, i) => i + 1);

  
  if (nHabits === 0) {
    const wrap = canvas.closest('.chart-container');
    if (wrap) wrap.innerHTML = `<div class="chart-empty"><span style="font-size:2rem">${svgIcon('trend')}</span><p>Agrega hábitos para ver el rendimiento.</p></div>`;
    const legendEl = document.getElementById('consistency-legend');
    if (legendEl) legendEl.innerHTML = '';
    return;
  }

  
  const dailyDone = labels.map(day => {
    if (day > countable) return null;
    let done = 0;
    for (const habit of state.habits) {
      if ((monthCells[habit.id] || {})[day]) done++;
    }
    return done;
  });

  
  let streak = 0;
  for (let d = countable; d >= 1; d--) {
    const anyDone = state.habits.some(h => (monthCells[h.id] || {})[d]);
    if (anyDone) streak++;
    else break;
  }

  
  const bestDayIdx = dailyDone.reduce((best, v, i) =>
    v !== null && v > (dailyDone[best] ?? -1) ? i : best, 0);
  const bestVal = dailyDone[bestDayIdx] ?? 0;

  
  const filled  = dailyDone.filter(v => v !== null);
  const avgDone = filled.length
    ? (filled.reduce((s, v) => s + v, 0) / filled.length).toFixed(1)
    : 0;

  
  const streakChip = document.getElementById('consistency-streak-chip');
  if (streakChip) {
    if (streak > 0) {
      streakChip.textContent = `${streak} día${streak !== 1 ? 's' : ''} seguido${streak !== 1 ? 's' : ''}`;
      streakChip.style.display = '';
    } else {
      streakChip.style.display = 'none';
    }
  }
  const badge = document.getElementById('consistency-badge');
  if (badge) badge.textContent = `Promedio: ${avgDone} / ${nHabits} hábitos`;

  
  const legendEl = document.getElementById('consistency-legend');
  if (legendEl) {
    const pct = nHabits > 0 && countable > 0
      ? Math.round((filled.reduce((s, v) => s + v, 0) / (nHabits * countable)) * 100)
      : 0;
    legendEl.innerHTML = [
      { label: `Mejor día: ${bestVal} / ${nHabits}` },
      { label: `Cumplimiento global: ${pct}%` },
      { label: `Días registrados: ${filled.length} / ${total}` },
    ].map(({ label }) =>
      `<span style="display:flex;align-items:center;gap:5px;font-size:0.72rem;
        color:var(--text-secondary);background:rgba(255,255,255,0.04);
        border:1px solid var(--glass-border);border-radius:99px;padding:3px 10px;">
        ${label}
      </span>`
    ).join('');
  }

  
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 160);
  gradient.addColorStop(0,   'rgba(16,185,129,0.35)');
  gradient.addColorStop(0.6, 'rgba(16,185,129,0.08)');
  gradient.addColorStop(1,   'rgba(16,185,129,0.00)');

  
  const radii = dailyDone.map((v, i) => {
    if (v === null) return 0;
    if (i === bestDayIdx && bestVal > 0) return 7;
    if (i === countable - 1) return 5;
    return v > 0 ? 3 : 2;
  });
  const dotColors = dailyDone.map((_, i) =>
    i === bestDayIdx && bestVal > 0 ? '#fbbf24' : '#10b981'
  );

  Chart.defaults.color = '#8b949e';
  Chart.defaults.font.family = "'Inter', system-ui, sans-serif";

  consistencyChartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label:                'Hábitos cumplidos',
        data:                 dailyDone,
        borderColor:          '#10b981',
        backgroundColor:      gradient,
        borderWidth:          2.5,
        tension:              0.35,
        fill:                 true,
        pointRadius:          radii,
        pointHoverRadius:     7,
        pointBackgroundColor: dotColors,
        pointBorderColor:     'rgba(10,14,20,0.5)',
        pointBorderWidth:     1.5,
        spanGaps:             false,
      }],
    },
    options: {
      responsive:          true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      animation:   { duration: 600, easing: 'easeOutQuart' },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: 'rgba(10,14,20,0.90)',
          borderColor:     'rgba(255,255,255,0.08)',
          borderWidth:     1,
          titleColor:      '#e6edf3',
          bodyColor:       '#8b949e',
          padding:         10,
          callbacks: {
            title: items => `Día ${items[0].label}`,
            label: item => {
              const v = item.raw;
              if (v === null) return '  Sin registro';
              const pctDay = nHabits > 0 ? Math.round((v / nHabits) * 100) : 0;
              return `  ${v} de ${nHabits} hábitos (${pctDay}%)`;
            },
          },
        },
      },
      scales: {
        x: {
          grid:   { color: 'rgba(255,255,255,0.03)', drawTicks: false },
          border: { color: 'rgba(255,255,255,0.05)' },
          ticks:  {
            color: '#4a5568',
            font:  { size: 10 },
            maxTicksLimit: 10,
            callback: (_, i) => (i + 1) % 5 === 0 || i === 0 ? labels[i] : '',
          },
        },
        y: {
          min:    0,
          max:    nHabits,
          grid:   { color: 'rgba(255,255,255,0.03)', drawTicks: false },
          border: { display: false },
          ticks:  {
            color:     '#4a5568',
            font:      { size: 10 },
            stepSize:  1,
            precision: 0,
            callback:  v => Number.isInteger(v) ? v : '',
          },
        },
      },
    },
  });
}

function openSearch() {
  const modal = document.getElementById('search-modal');
  if (!modal) return;
  modal.removeAttribute('hidden');
  modal.classList.add('open');
  const input = document.getElementById('search-input');
  if (input) { input.value = ''; input.focus(); }
  const results = document.getElementById('search-results');
  if (results) results.innerHTML = getSearchHint();
}

function closeSearch() {
  const modal = document.getElementById('search-modal');
  if (!modal) return;
  modal.classList.remove('open');
  setTimeout(() => modal.setAttribute('hidden', ''), 200);
}

function getSearchHint() {
  return `<div class="search-hint">
    <span class="search-hint-icon">${svgIcon('search')}</span>
    <p>Busca en <strong>notas diarias</strong>, <strong>tareas</strong>, <strong>objetivos</strong> e <strong>ideas</strong>.</p>
    <p class="search-hint-sub">Escribe al menos 2 caracteres para comenzar.</p>
  </div>`;
}

function performSearch(rawQuery) {
  const q       = rawQuery.trim().toLowerCase();
  const results = document.getElementById('search-results');
  if (!results) return;

  if (!q || q.length < 2) { results.innerHTML = getSearchHint(); return; }

  const hits = [];

  Object.keys(state.notes).forEach(mk => {
    Object.entries(state.notes[mk] || {}).forEach(([day, text]) => {
      if (text && text.toLowerCase().includes(q)) {
        const [yr, mn] = mk.split('-').map(Number);
        hits.push({ section: `Notas — ${MONTHS_ES[mn-1]} ${yr}`, text: `Día ${day}: ${text}`, view: 'diary', mk, yr, mn: mn-1 });
      }
    });
  });

  Object.keys(state.tasks).forEach(mk => {
    (state.tasks[mk] || []).forEach(t => {
      if (t.text.toLowerCase().includes(q)) {
        const [yr, mn] = mk.split('-').map(Number);
        hits.push({ section: `Tareas — ${MONTHS_ES[mn-1]} ${yr}`, text: t.text, done: t.done, view: 'tasks', mk, yr, mn: mn-1 });
      }
    });
  });

  state.goals.forEach(g => {
    if (g.text.toLowerCase().includes(q))
      hits.push({ section: 'Objetivos', text: g.text, done: g.done, view: 'goals' });
  });

  Object.keys(state.ideas).forEach(mk => {
    (state.ideas[mk] || []).forEach(i => {
      if (i.text.toLowerCase().includes(q)) {
        const [yr, mn] = mk.split('-').map(Number);
        hits.push({ section: `Ideas — ${MONTHS_ES[mn-1]} ${yr}`, text: i.text, view: 'notes', mk, yr, mn: mn-1 });
      }
    });
  });

  if (hits.length === 0) {
    results.innerHTML = `<div class="search-no-results">
      <span style="font-size:2rem;">${svgIcon('search')}</span>
      <p>Sin resultados para <strong>"${escapeHtml(rawQuery)}"</strong></p>
      <p class="search-hint-sub">Intenta con otras palabras clave.</p>
    </div>`;
    return;
  }

  const hl = (text, q) => {
    const i = text.toLowerCase().indexOf(q);
    if (i === -1) return escapeHtml(text);
    return escapeHtml(text.slice(0, i)) +
      `<mark>${escapeHtml(text.slice(i, i + q.length))}</mark>` +
      escapeHtml(text.slice(i + q.length));
  };

  results.innerHTML = `
    <div class="search-count">${hits.length} resultado${hits.length !== 1 ? 's' : ''}</div>
    ${hits.map((h, idx) => `
      <div class="search-result-item" data-idx="${idx}">
        <div class="search-result-section">${h.section}${h.done ? ' <span class="search-done-chip">✓ completado</span>' : ''}</div>
        <div class="search-result-text">${hl(h.text, q)}</div>
      </div>`).join('')}`;

  results.querySelectorAll('.search-result-item').forEach((el, idx) => {
    el.addEventListener('click', () => {
      const h = hits[idx];
      if (h.yr !== undefined) {
        state.currentYear  = h.yr;
        state.currentMonth = h.mn;
        updateMonthLabel();
      }
      closeSearch();
      switchView(h.view);
    });
  });
}

function openSettings() {
  const modal = document.getElementById('settings-modal');
  if (!modal) return;
  modal.removeAttribute('hidden');
  modal.classList.add('open');
}

function closeSettings() {
  const modal = document.getElementById('settings-modal');
  if (!modal) return;
  modal.classList.remove('open');
  setTimeout(() => modal.setAttribute('hidden', ''), 200);
}

function exportData() {
  const data = {
    version: '2.0', exportedAt: new Date().toISOString(),
    notes: state.notes, habits: state.habits, habitCells: state.habitCells,
    tasks: state.tasks, goals: state.goals, ideas: state.ideas,
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement('a'), {
    href: url, download: `1pct-backup-${new Date().toISOString().slice(0,10)}.json`
  });
  a.click();
  URL.revokeObjectURL(url);
  showToast('Datos exportados correctamente', 'success');
}

function importData(file) {
  const reader = new FileReader();
  reader.onload = async e => {
    try {
      const data = JSON.parse(e.target.result);
      if (!await uiConfirm('Importar datos', 'Esto reemplazará todo lo que tienes actualmente.', 'Importar')) return;
      if (data.notes)      state.notes      = data.notes;
      if (data.habits)     state.habits     = data.habits;
      if (data.habitCells) state.habitCells = data.habitCells;
      if (data.tasks)      state.tasks      = data.tasks;
      if (data.goals)      state.goals      = data.goals;
      if (data.ideas)      state.ideas      = data.ideas;
      Storage.saveAll();
      updateMonthLabel();
      switchView(state.currentView);
      closeSettings();
      showToast('Datos importados correctamente', 'success');
    } catch {
      showToast('El archivo no es un JSON válido.', 'warning');
    }
  };
  reader.readAsText(file);
}

async function clearCurrentMonth() {
  const { currentYear: y, currentMonth: m } = state;
  const name = `${MONTHS_ES[m]} ${y}`;
  if (!await uiConfirm(`Limpiar ${name}`, 'Se borrarán las notas, tareas, ideas y registros de hábitos de ese mes. Tus hábitos y objetivos no se tocan.', 'Limpiar mes')) return;
  const key = getMonthKey(y, m);
  delete state.notes[key];
  delete state.tasks[key];
  delete state.ideas[key];
  delete state.habitCells[key];
  Storage.saveAll();
  switchView(state.currentView);
  showToast(`${name} limpiado`, 'warning');
  closeSettings();
}

async function clearAllData() {
  if (!await uiConfirm('Borrar todos los datos', 'Se eliminarán notas, hábitos, tareas, objetivos e ideas. No se puede deshacer.', 'Continuar')) return;
  if (!await uiConfirm('Última confirmación', '¿Seguro que quieres borrar todo?', 'Borrar todo')) return;
  try {
    await Storage.wipeAccount();
  } catch (e) {
    console.warn('[1%] No se pudo borrar la cuenta:', e);
    showToast('No se pudieron borrar los datos. Revisa tu conexión.', 'warning');
    return;
  }
  state.notes = {}; state.tasks = {}; state.ideas = {}; state.habitCells = {}; state.goals = [];
  state.habits = JSON.parse(JSON.stringify(DEFAULT_HABITS));
  closeSettings();
  updateMonthLabel();
  switchView(state.currentView);
  showToast('Todos tus datos fueron borrados', 'warning');
}

/* ── Resumen anual ───────────────────────────────────────── */
const MONTHS_SHORT_ES = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
const DAYS_FULL_ES = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
let summaryChartInstance = null;

function renderAvatar(el, user) {
  if (!el) return;
  el.textContent = '';
  const initial = (user?.displayName || user?.email || '?').trim().charAt(0).toUpperCase();
  if (!user?.photoURL) { el.textContent = initial; return; }
  const img = document.createElement('img');
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', () => { el.textContent = initial; });
  img.src = user.photoURL;
  el.appendChild(img);
}

function formatShortDate(iso) {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS_SHORT_ES[m - 1].toLowerCase()}`;
}

function shiftSummaryYear(delta) {
  const years = availableYears(state);
  const next = years[years.indexOf(state.summaryYear) + delta];
  if (next === undefined) return;
  state.summaryYear = next;
  renderSummary();
}

function renderSummary() {
  const body = document.getElementById('summary-body');
  if (!body) return;
  if (summaryChartInstance) { summaryChartInstance.destroy(); summaryChartInstance = null; }

  const years = availableYears(state);
  if (!years.includes(state.summaryYear)) state.summaryYear = years[years.length - 1];
  const year = state.summaryYear;
  const idx = years.indexOf(year);

  setEl('summary-year', year);
  setEl('summary-name', state.user?.displayName || 'Mi cuenta');
  renderAvatar(document.getElementById('summary-avatar'), state.user);
  const prevBtn = document.getElementById('prev-year-btn');
  const nextBtn = document.getElementById('next-year-btn');
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx >= years.length - 1;

  const s = computeYearSummary(state, year);
  if (!s.hasData) {
    body.innerHTML = `<div class="empty-state">
      <span class="empty-icon">${svgIcon('trophy')}</span>
      <p>Todavía no hay datos de ${year}.</p>
      <p class="empty-sub">Marca hábitos, completa tareas o escribe notas y tu resumen aparecerá aquí.</p>
    </div>`;
    return;
  }

  const { bestMonth: best, strongestWeekday: wd, longestStreak: streak, totals: t } = s;
  const tile = (label, value, note, text = false) => `
    <div class="stat-card">
      <span class="stat-label">${label}</span>
      <span class="stat-value${text ? ' stat-text' : ' accent'}">${escapeHtml(value)}</span>
      <span class="stat-change">${escapeHtml(note)}</span>
    </div>`;

  const highlights = [
    tile('Días activos', s.activeDays, 'con al menos un hábito'),
    tile('Racha más larga', streak.length,
      streak.length ? `días · ${formatShortDate(streak.start)} – ${formatShortDate(streak.end)}` : 'aún sin racha'),
    tile('Mejor mes', best ? MONTHS_ES[best.month] : '—', best ? `${best.pct}% de cumplimiento` : 'sin datos', true),
    tile('Día más fuerte', wd ? DAYS_FULL_ES[wd.weekday] : '—', wd ? `${wd.avg} hábitos por día` : 'sin datos', true),
  ].join('');

  const maxDone = s.topHabits[0]?.done || 1;
  const ranking = s.topHabits.length ? s.topHabits.map(h => `
    <div class="rank-row">
      <div class="rank-name"><span class="habit-dot" style="background:${escapeHtml(h.color)}"></span><span>${escapeHtml(h.name)}</span></div>
      <div class="rank-bar"><span style="width:${Math.round((h.done / maxDone) * 100)}%;background:${escapeHtml(h.color)}"></span></div>
      <div class="rank-value">${h.done} días · ${h.pct}%</div>
    </div>`).join('') : '<p class="summary-note">Aún no marcaste hábitos este año.</p>';

  const platinum = s.platinum.length ? `<div class="platinum-list">${s.platinum.map(h => `
    <div class="platinum-card">
      <div class="platinum-head">${svgIcon('medal')}<span>${escapeHtml(h.name)}</span></div>
      <div class="month-chips">${h.months.map(m => `<span class="month-chip">${MONTHS_SHORT_ES[m]}</span>`).join('')}</div>
    </div>`).join('')}</div>`
    : '<p class="summary-note">Todavía no hay hábitos platinados. Un mes cuenta cuando ya terminó y marcaste todos sus días.</p>';

  body.innerHTML = `
    <div class="stats-row summary-highlights">${highlights}</div>

    <div class="summary-block">
      <h3>Hábitos más repetidos</h3>
      <div class="rank-list">${ranking}</div>
    </div>

    <div class="summary-block">
      <h3>Hábitos platinados <small>100% de cumplimiento en el mes</small></h3>
      ${platinum}
    </div>

    <div class="summary-block">
      <h3>Cumplimiento por mes</h3>
      <div class="chart-container summary-chart"><canvas id="summary-chart" aria-label="Cumplimiento por mes"></canvas></div>
    </div>

    <div class="summary-block">
      <h3>Totales del año</h3>
      <div class="stats-row summary-totals">
        ${tile('Tareas completadas', t.tasksDone, `de ${t.tasksTotal} tareas`)}
        ${tile('Notas escritas', t.notes, 'días con nota')}
        ${tile('Ideas guardadas', t.ideas, 'ideas sueltas')}
        ${tile('Objetivos cumplidos', t.goalsDone, 'metas completadas')}
      </div>
    </div>`;

  renderSummaryChart(s);
}

function renderSummaryChart(s) {
  const canvas = document.getElementById('summary-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  const best = s.bestMonth?.month;
  Chart.defaults.color = '#8b949e';
  Chart.defaults.font.family = "'Inter', system-ui, sans-serif";
  summaryChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: MONTHS_SHORT_ES,
      datasets: [{
        label: 'Cumplimiento',
        data: s.monthlyPct,
        backgroundColor: s.monthlyPct.map((_, i) => i === best ? '#34d399' : 'rgba(16,185,129,0.42)'),
        borderRadius: 4,
        maxBarThickness: 28,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 500 },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: item => item.raw === null ? ' Sin datos' : ` ${item.raw}% de cumplimiento` } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#6b7280', font: { size: 10 } } },
        y: {
          min: 0, max: 100,
          grid: { color: 'rgba(255,255,255,0.04)' },
          border: { display: false },
          ticks: { color: '#6b7280', font: { size: 10 }, stepSize: 25, callback: v => v + '%' },
        },
      },
    },
  });
}

const VIEW_META = {
  diary:  { title: 'Notas del Mes',     subtitle: 'Registro diario' },
  habits: { title: 'Hábitos & Metas',   subtitle: 'Seguimiento mensual' },
  tasks:  { title: 'Tareas',            subtitle: 'Pendientes del mes' },
  goals:  { title: 'Objetivos',         subtitle: 'Metas a corto y largo plazo' },
  notes:  { title: 'Ideas Sueltas',     subtitle: 'Captura libre de ideas' },
  review: { title: 'Revisión Mensual',  subtitle: 'Análisis y estadísticas' },
  summary: { title: 'Resumen anual',    subtitle: 'Tu año en 1%' },
};

function switchView(view) {
  state.currentView = view;
  document.querySelectorAll('.view-section').forEach(el => { el.style.display = 'none'; });
  const target = document.getElementById(`view-${view}`);
  if (target) target.style.display = '';

  const meta = VIEW_META[view] || { title: view, subtitle: '' };
  setEl('view-title', meta.title);
  const subEl = document.getElementById('view-subtitle');
  if (subEl) {
    if (view === 'summary') subEl.textContent = meta.subtitle;
    else subEl.innerHTML = `${meta.subtitle} — <span id="current-month-name">${MONTHS_ES[state.currentMonth]} ${state.currentYear}</span>`;
  }
  const yearView = view === 'summary';
  document.getElementById('app')?.classList.toggle('is-year-view', yearView);
  const monthStats = document.getElementById('month-stats');
  if (monthStats) monthStats.style.display = yearView ? 'none' : '';
  if (!yearView && summaryChartInstance) { summaryChartInstance.destroy(); summaryChartInstance = null; }

  document.querySelectorAll('.nav-item[data-view]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === view);
    btn.setAttribute('aria-current', btn.dataset.view === view ? 'page' : 'false');
  });
  document.querySelectorAll('.bottom-nav-item[data-view]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });

  if (view === 'diary')  renderDaysGrid();
  if (view === 'habits') renderHabitsTable();
  if (view === 'tasks')  renderTasks();
  if (view === 'goals')  renderGoals();
  if (view === 'notes')  renderIdeas();
  if (view === 'review') renderReview();
  if (view === 'summary') renderSummary();

  const mc = document.getElementById('main-content');
  if (mc) mc.scrollTop = 0;
}

function changeMonth(delta) {
  flushCurrentNotes();
  Storage.saveAll();

  if (consistencyChartInstance) { consistencyChartInstance.destroy(); consistencyChartInstance = null; }
  state.currentMonth += delta;
  if (state.currentMonth < 0)  { state.currentMonth = 11; state.currentYear--; }
  if (state.currentMonth > 11) { state.currentMonth = 0;  state.currentYear++; }
  updateMonthLabel();
  switchView(state.currentView);
  showToast(`${delta < 0 ? '◀ ' : ' ▶'} ${MONTHS_ES[state.currentMonth]} ${state.currentYear}`, 'success');
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => { toast.classList.add('hiding'); setTimeout(() => toast.remove(), 220); }, 2600);
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    // Si ya había una versión controlando la página y llega una nueva, recargar una sola vez.
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
      if (!hadController || reloaded || typing) return;
      reloaded = true;
      location.reload();
    });
    navigator.serviceWorker.register('./sw.js')
      .then(r => console.log('[1% SW]', r.scope))
      .catch(e => console.warn('[1% SW] Error:', e));
  }
}

/* ── Sesión y cuenta ─────────────────────────────────────── */
function hideSplash() {
  const splash = document.getElementById('splash');
  if (!splash) return;
  splash.classList.add('hidden');
  setTimeout(() => splash.remove(), 450);
}

function setLoginError(message = '') {
  const el = document.getElementById('login-error');
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
}

function showLogin() {
  document.getElementById('app')?.setAttribute('hidden', '');
  document.getElementById('login-screen')?.removeAttribute('hidden');
}

function showApp() {
  document.getElementById('login-screen')?.setAttribute('hidden', '');
  document.getElementById('app')?.removeAttribute('hidden');
}

function updateAccountUI(user) {
  state.user = user ? { displayName: user.displayName, email: user.email, photoURL: user.photoURL } : null;
  renderAvatar(document.getElementById('profile-btn'), state.user);
  setEl('account-name', user?.displayName || 'Mi cuenta');
  setEl('account-email', user?.email || '');
  const img = document.getElementById('account-photo');
  if (!img) return;
  if (user?.photoURL) { img.src = user.photoURL; img.hidden = false; }
  else { img.removeAttribute('src'); img.hidden = true; }
}

// Vacía la pantalla para que nada de una cuenta quede visible en la siguiente.
function clearRenderedData() {
  ['days-grid', 'habits-rows-container', 'habits-names-container', 'habits-day-labels', 'tasks-list',
   'goals-short-list', 'goals-long-list', 'ideas-grid', 'review-stats-grid',
   'search-results', 'summary-body'].forEach(id => { const el = document.getElementById(id); if (el) el.innerHTML = ''; });
  const searchInput = document.getElementById('search-input');
  if (searchInput) searchInput.value = '';
  if (consistencyChartInstance) { consistencyChartInstance.destroy(); consistencyChartInstance = null; }
  if (summaryChartInstance) { summaryChartInstance.destroy(); summaryChartInstance = null; }
}

function resetState() {
  state.notes = {}; state.habits = []; state.habitCells = {};
  state.tasks = {}; state.goals = []; state.ideas = {};
  state.user = null; state.summaryYear = new Date().getFullYear();
}

// Los datos antiguos del navegador se ofrecen una sola vez, a la primera cuenta que entra,
// para que otra persona que use este mismo navegador no pueda importarlos por error.
const LEGACY_OFFER_FLAG = 'sky_legacy_offered';

async function offerLegacyImport() {
  try { if (localStorage.getItem(LEGACY_OFFER_FLAG)) return; } catch { return; }
  const legacy = readLegacyData();
  if (!legacy) return;
  try { localStorage.setItem(LEGACY_OFFER_FLAG, '1'); } catch { return; }
  const ok = await uiConfirm(
    'Datos de este navegador',
    'Se guardaron datos en este navegador antes de que existieran las cuentas. Solo te lo preguntamos una vez: pásalos a tu cuenta únicamente si son tuyos.',
    'Son míos, pasarlos', false);
  if (!ok) return;
  state.notes      = legacy.notes;
  state.habits     = legacy.habits || state.habits;
  state.habitCells = legacy.habitCells;
  state.tasks      = legacy.tasks;
  state.goals      = legacy.goals;
  state.ideas      = legacy.ideas;
  Storage.normalizeCells();
  await Storage.settle();
  // Se borran las copias locales para que otra cuenta de este navegador no las vea.
  LEGACY_KEYS.forEach(k => { try { localStorage.removeItem(k); } catch { /* sin acceso */ } });
  showToast('Tus datos se pasaron a tu cuenta', 'success');
}

async function startSession(user) {
  try {
    const { isNewAccount } = await Storage.loadAll(user);
    updateAccountUI(user);
    if (isNewAccount) await offerLegacyImport();
    showApp();
    updateMonthLabel();
    switchView('diary');
    if (isNewAccount) Storage.saveAll();   // crea el perfil con los hábitos iniciales
  } catch (e) {
    console.warn('[1%] No se pudo cargar la cuenta:', e);
    Storage.detach();
    resetState();
    showLogin();
    setLoginError(e?.code === 'permission-denied'
      ? 'Tu cuenta no tiene permiso para leer sus datos. Revisa las reglas de Firestore.'
      : 'No pudimos cargar tus datos. Revisa tu conexión e inténtalo de nuevo.');
    try { await signOut(auth); } catch { /* ya sin sesión */ }
  }
}

function endSession() {
  Storage.detach();
  resetState();
  clearRenderedData();
  updateAccountUI(null);
  closeSettings();
  closeSearch();
  showLogin();
}

async function signInWithGoogle() {
  const btn = document.getElementById('google-signin-btn');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  setLoginError('');
  if (btn) btn.disabled = true;
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
      try { await signInWithRedirect(auth, provider); return; } catch (e2) { e = e2; }
    }
    if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
      console.warn('[1%] Error de inicio de sesión:', e);
      setLoginError(e.code === 'auth/network-request-failed'
        ? 'Sin conexión. Conéctate a internet para iniciar sesión.'
        : 'No se pudo iniciar sesión. Inténtalo de nuevo.');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function signOutUser() {
  flushCurrentNotes();
  await Storage.settle();
  try { await signOut(auth); } catch (e) { showToast('No se pudo cerrar sesión.', 'warning'); }
}

function init() {
  document.getElementById('prev-month-btn')?.addEventListener('click', () => changeMonth(-1));
  document.getElementById('next-month-btn')?.addEventListener('click', () => changeMonth(+1));

  document.querySelectorAll('[data-view]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.view) switchView(btn.dataset.view);
    });
  });

  document.getElementById('save-btn')?.addEventListener('click', () => {
    flushCurrentNotes(); Storage.flush(); updateStats();
    showToast('Todo guardado', 'success');
  });

  document.getElementById('add-habit-btn')?.addEventListener('click', addHabit);

  const taskInput = document.getElementById('task-input');
  document.getElementById('task-add-btn')?.addEventListener('click', addTask);
  taskInput?.addEventListener('keydown', e => { if (e.key === 'Enter') addTask(); });
  document.getElementById('task-filter-tabs')?.addEventListener('click', e => {
    const tab = e.target.closest('.filter-tab');
    if (tab?.dataset.filter) setTaskFilter(tab.dataset.filter);
  });

  const goalInput = document.getElementById('goal-input');
  document.getElementById('goal-add-btn')?.addEventListener('click', addGoal);
  goalInput?.addEventListener('keydown', e => { if (e.key === 'Enter') addGoal(); });

  document.getElementById('idea-add-btn')?.addEventListener('click', addIdea);
  const ideaInput = document.getElementById('idea-input');
  ideaInput?.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) addIdea(); });
  ideaInput?.addEventListener('input', () => autoResizeTextarea(ideaInput));

  document.getElementById('search-btn')?.addEventListener('click', openSearch);
  document.getElementById('search-close-btn')?.addEventListener('click', closeSearch);
  document.getElementById('search-input')?.addEventListener('input', e => performSearch(e.target.value));
  document.getElementById('search-modal')?.addEventListener('click', e => {
    if (e.target === e.currentTarget) closeSearch();
  });

  document.getElementById('settings-btn')?.addEventListener('click', openSettings);
  document.getElementById('settings-close-btn')?.addEventListener('click', closeSettings);
  document.getElementById('settings-modal')?.addEventListener('click', e => {
    if (e.target === e.currentTarget) closeSettings();
  });
  document.getElementById('export-btn')?.addEventListener('click', exportData);
  document.getElementById('import-btn')?.addEventListener('click', () => {
    document.getElementById('import-file-input')?.click();
  });
  document.getElementById('import-file-input')?.addEventListener('change', e => {
    const file = e.target.files[0];
    if (file) { importData(file); e.target.value = ''; }
  });
  document.getElementById('clear-month-btn')?.addEventListener('click', clearCurrentMonth);
  document.getElementById('clear-all-btn')?.addEventListener('click', clearAllData);

  document.addEventListener('keydown', e => {
    if (e.altKey && e.key === 'ArrowLeft')  changeMonth(-1);
    if (e.altKey && e.key === 'ArrowRight') changeMonth(+1);
    if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); document.getElementById('save-btn')?.click(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); openSearch(); }
    if (e.key === 'Escape') { closeSearch(); closeSettings(); }
  });

  setInterval(() => { flushCurrentNotes(); Storage.saveAll(); }, 30_000);

  document.getElementById('prev-year-btn')?.addEventListener('click', () => shiftSummaryYear(-1));
  document.getElementById('next-year-btn')?.addEventListener('click', () => shiftSummaryYear(+1));
  document.getElementById('google-signin-btn')?.addEventListener('click', signInWithGoogle);
  document.getElementById('signout-btn')?.addEventListener('click', signOutUser);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { flushCurrentNotes(); Storage.flush(); }
  });

  let firstAuthEvent = true;
  onAuthStateChanged(auth, async user => {
    if (user) await startSession(user); else endSession();
    if (firstAuthEvent) { firstAuthEvent = false; hideSplash(); }
  });

  registerServiceWorker();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
