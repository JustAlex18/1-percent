import test from 'node:test';
import assert from 'node:assert/strict';
import { computeYearSummary, availableYears } from '../summary.js';

// "Hoy" fijo para que las pruebas no dependan del reloj: 11 de diciembre de 2026.
const TODAY = new Date(2026, 11, 11);

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

// Marca como hechos los días indicados de un hábito en un mes.
function mark(cells, year, month1, habitId, days) {
  const mk = `${year}-${String(month1).padStart(2, '0')}`;
  cells[mk] ??= {};
  cells[mk][habitId] ??= {};
  days.forEach(d => { cells[mk][habitId][d] = true; });
}

const habit = (id, name) => ({ id, name, color: '#10b981' });
const base = (over = {}) => ({
  habits: [habit('h1', 'Ejercicio'), habit('h2', 'Lectura')],
  habitCells: {}, tasks: {}, notes: {}, ideas: {}, goals: [],
  ...over,
});

test('año sin datos: todo vacío', () => {
  const s = computeYearSummary(base(), 2026, TODAY);
  assert.equal(s.hasData, false);
  assert.deepEqual(s.topHabits, []);
  assert.deepEqual(s.platinum, []);
  assert.equal(s.bestMonth, null);
  assert.equal(s.longestStreak.length, 0);
  assert.equal(s.strongestWeekday, null);
  assert.equal(s.activeDays, 0);
  assert.equal(s.monthlyPct.length, 12);
});

test('hábitos más repetidos: orden por días cumplidos y máximo 5', () => {
  const cells = {};
  mark(cells, 2026, 10, 'h1', range(1, 10));
  mark(cells, 2026, 10, 'h2', range(1, 4));
  const habits = [habit('h1', 'Ejercicio'), habit('h2', 'Lectura'), habit('h3', 'A'),
    habit('h4', 'B'), habit('h5', 'C'), habit('h6', 'D')];
  mark(cells, 2026, 10, 'h3', [1]); mark(cells, 2026, 10, 'h4', [1]);
  mark(cells, 2026, 10, 'h5', [1]); mark(cells, 2026, 10, 'h6', [1]);
  const s = computeYearSummary(base({ habits, habitCells: cells }), 2026, TODAY);
  assert.equal(s.topHabits.length, 5);
  assert.equal(s.topHabits[0].id, 'h1');
  assert.equal(s.topHabits[0].done, 10);
  assert.equal(s.topHabits[1].id, 'h2');
  assert.equal(s.topHabits[1].done, 4);
  assert.ok(s.topHabits[0].pct > s.topHabits[1].pct);
});

test('los hábitos sin ningún día cumplido no aparecen en el ranking', () => {
  const cells = {};
  mark(cells, 2026, 10, 'h1', [5]);
  const s = computeYearSummary(base({ habitCells: cells }), 2026, TODAY);
  assert.deepEqual(s.topHabits.map(h => h.id), ['h1']);
});

test('platinado: mes completo y terminado cuenta; el mes de inicio no', () => {
  const cells = {};
  mark(cells, 2026, 10, 'h1', range(10, 31));   // primer mes con datos (inicio)
  mark(cells, 2026, 11, 'h1', range(1, 30));    // noviembre completo -> platino
  const s = computeYearSummary(base({ habitCells: cells }), 2026, TODAY);
  assert.equal(s.platinum.length, 1);
  assert.equal(s.platinum[0].id, 'h1');
  assert.deepEqual(s.platinum[0].months, [10]);   // 0-based: noviembre = 10
});

test('platinado: aunque octubre esté completo, es el mes de inicio y no cuenta', () => {
  const cells = {};
  mark(cells, 2026, 10, 'h1', range(1, 31));
  const s = computeYearSummary(base({ habitCells: cells }), 2026, TODAY);
  assert.deepEqual(s.platinum, []);
});

test('platinado: el mes en curso nunca cuenta', () => {
  const cells = {};
  mark(cells, 2026, 11, 'h1', [20]);
  mark(cells, 2026, 12, 'h1', range(1, 11));      // diciembre completo hasta hoy
  const s = computeYearSummary(base({ habitCells: cells }), 2026, TODAY);
  assert.deepEqual(s.platinum, []);
});

test('platinado: un día sin marcar rompe el mes', () => {
  const cells = {};
  mark(cells, 2026, 9, 'h1', [1]);
  mark(cells, 2026, 10, 'h1', range(1, 31).filter(d => d !== 15));
  const s = computeYearSummary(base({ habitCells: cells }), 2026, TODAY);
  assert.deepEqual(s.platinum, []);
});

test('hábito propio: el mes de creación no cuenta, el siguiente sí', () => {
  const created = new Date(2026, 2, 15).getTime();       // 15 de marzo
  const id = `h_${created}`;
  const cells = {};
  mark(cells, 2026, 3, id, range(15, 31));
  mark(cells, 2026, 4, id, range(1, 30));
  const s = computeYearSummary(
    base({ habits: [habit(id, 'Caminar')], habitCells: cells }), 2026, TODAY);
  assert.equal(s.platinum.length, 1);
  assert.deepEqual(s.platinum[0].months, [3]);            // abril
});

test('hábito propio: el porcentaje solo cuenta desde su creación', () => {
  const created = new Date(2026, 10, 20).getTime();      // 20 de noviembre
  const id = `h_${created}`;
  const cells = {};
  mark(cells, 2026, 11, id, range(20, 30));              // 11 días de 11 posibles
  const s = computeYearSummary(
    base({ habits: [habit(id, 'Caminar')], habitCells: cells }), 2026, TODAY);
  const top = s.topHabits[0];
  assert.equal(top.done, 11);
  assert.equal(top.possible, 11 + 11);                   // nov 20-30 y dic 1-11
  assert.equal(top.pct, 50);
});

test('platinado ordenado por cantidad de meses', () => {
  const cells = {};
  mark(cells, 2026, 7, 'h1', [1]);
  for (const m of [8, 9, 10]) mark(cells, 2026, m, 'h1', range(1, new Date(2026, m, 0).getDate()));
  mark(cells, 2026, 8, 'h2', range(1, 31));
  const s = computeYearSummary(base({ habitCells: cells }), 2026, TODAY);
  assert.equal(s.platinum[0].id, 'h1');
  assert.deepEqual(s.platinum[0].months, [7, 8, 9]);
  assert.equal(s.platinum[1].id, 'h2');
  assert.deepEqual(s.platinum[1].months, [7]);
});

test('racha más larga cruza el cambio de mes', () => {
  const cells = {};
  mark(cells, 2026, 1, 'h1', [30, 31]);
  mark(cells, 2026, 2, 'h2', [1, 2, 3]);
  mark(cells, 2026, 3, 'h1', [10, 11]);
  const s = computeYearSummary(base({ habitCells: cells }), 2026, TODAY);
  assert.equal(s.longestStreak.length, 5);
  assert.equal(s.longestStreak.start, '2026-01-30');
  assert.equal(s.longestStreak.end, '2026-02-03');
  assert.equal(s.activeDays, 7);
});

test('día de la semana más fuerte', () => {
  const cells = {};
  // 6, 13, 20 y 27 de octubre de 2026 son martes
  mark(cells, 2026, 10, 'h1', [6, 13, 20, 27]);
  mark(cells, 2026, 10, 'h2', [6, 13, 20, 27]);
  mark(cells, 2026, 10, 'h1', [7]);                      // un miércoles
  const s = computeYearSummary(base({ habitCells: cells }), 2026, TODAY);
  assert.equal(s.strongestWeekday.weekday, 2);
  assert.ok(s.strongestWeekday.avg > 0);
});

test('mejor mes: el de mayor cumplimiento global', () => {
  const cells = {};
  mark(cells, 2026, 9, 'h1', range(1, 30));
  mark(cells, 2026, 9, 'h2', range(1, 30));
  mark(cells, 2026, 10, 'h1', range(1, 10));
  const s = computeYearSummary(base({ habitCells: cells }), 2026, TODAY);
  assert.equal(s.bestMonth.month, 8);                    // septiembre
  assert.equal(s.bestMonth.pct, 100);
  assert.equal(s.monthlyPct[0], null);                   // enero: antes del inicio
  assert.ok(s.monthlyPct[9] < s.monthlyPct[8]);
});

test('totales del año: tareas, notas, ideas y objetivos', () => {
  const data = base({
    tasks: {
      '2026-03': [{ id: 't1', text: 'a', done: true }, { id: 't2', text: 'b', done: false }],
      '2025-03': [{ id: 't3', text: 'c', done: true }],
    },
    notes: { '2026-03': { 1: 'hola', 2: '   ', 3: 'otra' }, '2025-12': { 1: 'x' } },
    ideas: { '2026-05': [{ id: 'i1', text: 'idea' }] },
    goals: [
      { id: 'g1', text: 'x', done: true, doneAt: '2026-04-01T10:00:00.000Z', createdAt: '2025-01-01T00:00:00.000Z' },
      { id: 'g2', text: 'y', done: true, createdAt: '2026-02-01T00:00:00.000Z' },
      { id: 'g3', text: 'z', done: false, createdAt: '2026-02-01T00:00:00.000Z' },
      { id: 'g4', text: 'w', done: true, doneAt: '2025-06-01T00:00:00.000Z', createdAt: '2025-01-01T00:00:00.000Z' },
    ],
  });
  const s = computeYearSummary(data, 2026, TODAY);
  assert.deepEqual(s.totals, { tasksDone: 1, tasksTotal: 2, notes: 2, ideas: 1, goalsDone: 2 });
  assert.equal(s.hasData, true);
});

test('un año pasado cuenta todos sus días como posibles', () => {
  const cells = {};
  mark(cells, 2025, 2, 'h1', range(1, 28));
  mark(cells, 2025, 3, 'h1', range(1, 31));
  const s = computeYearSummary(base({ habitCells: cells }), 2025, TODAY);
  assert.deepEqual(s.platinum[0].months, [2]);           // marzo; febrero es el mes de inicio
});

test('availableYears: años con datos y siempre el actual', () => {
  const data = base({
    habitCells: { '2024-05': { h1: { 3: true } } },
    tasks: { '2025-01': [{ id: 't', text: 'x', done: false }] },
    goals: [{ id: 'g', text: 'y', done: false, createdAt: '2023-07-01T00:00:00.000Z' }],
  });
  assert.deepEqual(availableYears(data, TODAY), [2023, 2024, 2025, 2026]);
});
