/**
 * 1% — summary.js
 * Cálculo del resumen anual. Funciones puras (sin DOM) para poder probarlas con node --test.
 *
 * Datos de entrada (mismo formato que `state` en app.js):
 *   habits:     [{ id, name, color }]
 *   habitCells: { "YYYY-MM": { habitId: { dia: true } } }
 *   tasks:      { "YYYY-MM": [{ id, text, done }] }
 *   notes:      { "YYYY-MM": { dia: "texto" } }
 *   ideas:      { "YYYY-MM": [{ id, text }] }
 *   goals:      [{ id, text, done, createdAt, doneAt? }]
 */

const pad = n => String(n).padStart(2, '0');
const monthKey = (year, m0) => `${year}-${pad(m0 + 1)}`;
const daysIn = (year, m0) => new Date(year, m0 + 1, 0).getDate();
const isoDate = (year, m0, d) => `${year}-${pad(m0 + 1)}-${pad(d)}`;
const dayStart = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const monthIndex = date => date.getFullYear() * 12 + date.getMonth();

const isDone = (cells, year, m0, habitId, day) =>
  cells[monthKey(year, m0)]?.[habitId]?.[day] === true;

/** Días del mes que ya pasaron (o son hoy). Los meses futuros no cuentan. */
function countableDays(year, m0, today) {
  const ty = today.getFullYear(), tm = today.getMonth();
  if (year < ty || (year === ty && m0 < tm)) return daysIn(year, m0);
  if (year === ty && m0 === tm) return today.getDate();
  return 0;
}

const monthFinished = (year, m0, today) => {
  const ty = today.getFullYear(), tm = today.getMonth();
  return year < ty || (year === ty && m0 < tm);
};

/** Primer día con algún hábito marcado, en cualquier año. */
function firstDataDate(habitCells) {
  let first = null;
  Object.keys(habitCells).sort().forEach(mk => {
    if (first) return;
    const [y, m] = mk.split('-').map(Number);
    let minDay = Infinity;
    Object.values(habitCells[mk] || {}).forEach(days => {
      Object.entries(days || {}).forEach(([d, v]) => { if (v === true) minDay = Math.min(minDay, Number(d)); });
    });
    if (minDay !== Infinity) first = new Date(y, m - 1, minDay);
  });
  return first;
}

function ownFirstDate(habitCells, habitId) {
  let first = null;
  Object.keys(habitCells).sort().forEach(mk => {
    if (first) return;
    const [y, m] = mk.split('-').map(Number);
    const days = Object.entries(habitCells[mk]?.[habitId] || {})
      .filter(([, v]) => v === true).map(([d]) => Number(d));
    if (days.length) first = new Date(y, m - 1, Math.min(...days));
  });
  return first;
}

/**
 * Desde cuándo "existe" un hábito para medir su cumplimiento: su fecha de creación
 * (los propios llevan `h_<timestamp>` en el id) o, en los iniciales, el primer día
 * con datos de la cuenta. Nunca después de su primera marca.
 */
function habitStart(habit, habitCells, globalFirst) {
  const own = ownFirstDate(habitCells, habit.id);
  const m = /^h_(\d+)$/.exec(habit.id);
  let start = m ? dayStart(new Date(Number(m[1]))) : globalFirst;
  if (own && (!start || own < start)) start = own;
  return start;
}

/** Primer día del mes (1-based) desde el que cuenta el hábito, o 0 si aún no existía. */
function firstCountedDay(start, year, m0) {
  if (!start) return 0;
  const idx = year * 12 + m0, startIdx = monthIndex(start);
  if (idx < startIdx) return 0;
  return idx === startIdx ? start.getDate() : 1;
}

export function computeYearSummary(data, year, today = new Date()) {
  const { habits = [], habitCells = {}, tasks = {}, notes = {}, ideas = {}, goals = [] } = data;
  const globalFirst = firstDataDate(habitCells);
  const starts = new Map(habits.map(h => [h.id, habitStart(h, habitCells, globalFirst)]));

  // Por hábito: días cumplidos y posibles en el año.
  const perHabit = habits.map(h => {
    const start = starts.get(h.id);
    let done = 0, possible = 0;
    for (let m0 = 0; m0 < 12; m0++) {
      const last = countableDays(year, m0, today);
      const from = firstCountedDay(start, year, m0);
      if (!from || last < from) continue;
      possible += last - from + 1;
      for (let d = from; d <= last; d++) if (isDone(habitCells, year, m0, h.id, d)) done++;
    }
    return { id: h.id, name: h.name, color: h.color, done, possible,
             pct: possible > 0 ? Math.round((done / possible) * 100) : 0 };
  });

  const topHabits = perHabit
    .filter(h => h.done > 0)
    .sort((a, b) => b.done - a.done || b.pct - a.pct || a.name.localeCompare(b.name))
    .slice(0, 5);

  // Platinados: meses terminados con todos los días marcados, posteriores al mes de inicio.
  const platinum = habits.map(h => {
    const start = starts.get(h.id);
    const months = [];
    if (start) {
      for (let m0 = 0; m0 < 12; m0++) {
        if (!monthFinished(year, m0, today)) continue;
        if (year * 12 + m0 <= monthIndex(start)) continue;
        let all = true;
        for (let d = 1; d <= daysIn(year, m0) && all; d++) all = isDone(habitCells, year, m0, h.id, d);
        if (all) months.push(m0);
      }
    }
    return { id: h.id, name: h.name, color: h.color, months };
  }).filter(h => h.months.length > 0)
    .sort((a, b) => b.months.length - a.months.length || a.name.localeCompare(b.name));

  // Cumplimiento global por mes y mejor mes.
  const monthlyPct = [];
  let bestMonth = null;
  for (let m0 = 0; m0 < 12; m0++) {
    let done = 0, possible = 0;
    habits.forEach(h => {
      const last = countableDays(year, m0, today);
      const from = firstCountedDay(starts.get(h.id), year, m0);
      if (!from || last < from) return;
      possible += last - from + 1;
      for (let d = from; d <= last; d++) if (isDone(habitCells, year, m0, h.id, d)) done++;
    });
    const pct = possible > 0 ? Math.round((done / possible) * 100) : null;
    monthlyPct.push(pct);
    if (done > 0 && (!bestMonth || pct > bestMonth.pct)) bestMonth = { month: m0, pct };
  }

  // Racha más larga (días seguidos con al menos un hábito) y días activos del año.
  const lastDate = new Date(Math.min(new Date(year, 11, 31).getTime(), dayStart(today).getTime()));
  let activeDays = 0, run = 0, runStart = null;
  let longestStreak = { length: 0, start: null, end: null };
  const weekdays = Array.from({ length: 7 }, () => ({ done: 0, days: 0 }));
  for (let t = new Date(year, 0, 1); t <= lastDate; t = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1)) {
    const m0 = t.getMonth(), d = t.getDate();
    const count = habits.reduce((n, h) => n + (isDone(habitCells, year, m0, h.id, d) ? 1 : 0), 0);
    if (count > 0) {
      activeDays++;
      if (run === 0) runStart = isoDate(year, m0, d);
      run++;
      if (run > longestStreak.length) longestStreak = { length: run, start: runStart, end: isoDate(year, m0, d) };
    } else {
      run = 0;
    }
    if (globalFirst && t >= globalFirst) {
      weekdays[t.getDay()].days++;
      weekdays[t.getDay()].done += count;
    }
  }

  // Día de la semana más fuerte: promedio de hábitos cumplidos por cada día de ese tipo.
  let strongestWeekday = null;
  weekdays.forEach((w, weekday) => {
    if (w.done === 0 || w.days === 0) return;
    const avg = w.done / w.days;
    if (!strongestWeekday || avg > strongestWeekday.avg) {
      strongestWeekday = { weekday, avg, done: w.done, days: w.days };
    }
  });
  if (strongestWeekday) strongestWeekday.avg = Math.round(strongestWeekday.avg * 10) / 10;

  // Totales del año.
  const prefix = `${year}-`;
  const totals = { tasksDone: 0, tasksTotal: 0, notes: 0, ideas: 0, goalsDone: 0 };
  Object.keys(tasks).filter(k => k.startsWith(prefix)).forEach(k => {
    (tasks[k] || []).forEach(t => { totals.tasksTotal++; if (t.done) totals.tasksDone++; });
  });
  Object.keys(notes).filter(k => k.startsWith(prefix)).forEach(k => {
    Object.values(notes[k] || {}).forEach(v => { if (v && String(v).trim()) totals.notes++; });
  });
  Object.keys(ideas).filter(k => k.startsWith(prefix)).forEach(k => { totals.ideas += (ideas[k] || []).length; });
  goals.forEach(g => {
    if (!g.done) return;
    const when = new Date(g.doneAt || g.createdAt);
    if (!isNaN(when) && when.getFullYear() === year) totals.goalsDone++;
  });

  const habitDays = perHabit.reduce((n, h) => n + h.done, 0);
  const hasData = habitDays > 0 || totals.tasksTotal > 0 || totals.notes > 0 ||
                  totals.ideas > 0 || totals.goalsDone > 0;

  return { year, hasData, topHabits, platinum, monthlyPct, bestMonth,
           longestStreak, activeDays, strongestWeekday, totals };
}

/** Años con algún dato, más el año actual, de menor a mayor. */
export function availableYears(data, today = new Date()) {
  const { habitCells = {}, tasks = {}, notes = {}, ideas = {}, goals = [] } = data;
  const years = new Set([today.getFullYear()]);
  const yearOf = key => Number(key.split('-')[0]);

  Object.keys(habitCells).forEach(k => {
    const any = Object.values(habitCells[k] || {}).some(days => Object.values(days || {}).some(v => v === true));
    if (any) years.add(yearOf(k));
  });
  Object.keys(tasks).forEach(k => { if ((tasks[k] || []).length) years.add(yearOf(k)); });
  Object.keys(notes).forEach(k => {
    if (Object.values(notes[k] || {}).some(v => v && String(v).trim())) years.add(yearOf(k));
  });
  Object.keys(ideas).forEach(k => { if ((ideas[k] || []).length) years.add(yearOf(k)); });
  goals.forEach(g => {
    const y = new Date(g.createdAt).getFullYear();
    if (!isNaN(y)) years.add(y);
    if (g.doneAt) { const dy = new Date(g.doneAt).getFullYear(); if (!isNaN(dy)) years.add(dy); }
  });
  return [...years].sort((a, b) => a - b);
}
