// Pruebas de los calculos del Presupuesto del Sistema Financiero (finanzas/sisdel-presupuesto.js): la clave de una categoria,
// el reparto del ano en 12 meses, el semaforo, el gasto real por categoria y mes, el presupuesto del mes y del ano contra lo
// gastado (con su acumulado a la fecha) y copiar el ano anterior. Sin emuladores ni navegador.
// Uso: node test-finanzas-presupuesto.mjs (tambien corre con npm test).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = require('../finanzas/sisdel-presupuesto.js');

let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, value) => equal(name, !!value, true);

const exp = (id, date, amount, concept, extra) => ({ id, type: 'expense', date, amount, concept, ...(extra || {}) });
const line = (year, name, months, extra) => ({ id: `${year}_${B.categoryKey(name)}`, year, key: B.categoryKey(name), name, months, active: true, ...(extra || {}) });
const flat = (v) => Array(12).fill(v);

console.log('\nClave de una categoria');
equal('sin acentos ni mayusculas', B.categoryKey('Útiles de Oficina'), 'utiles_de_oficina');
equal('los signos y espacios se vuelven un guion bajo', B.categoryKey('  Sueldos / Planilla (IGSS) '), 'sueldos_planilla_igss');
equal('la enie queda como n', B.categoryKey('Mantenimiento de piña'), 'mantenimiento_de_pina');
equal('"Sueldos" y "sueldos " son la misma categoria', B.categoryKey('Sueldos') === B.categoryKey('sueldos '), true);
equal('un nombre sin letras ni numeros no tiene clave', B.categoryKey('!!! ---'), '');
equal('la clave no pasa de 40 y no termina en guion bajo', B.categoryKey('a'.repeat(39) + ' b' + 'c'.repeat(20)).length <= 40 && !B.categoryKey('a'.repeat(39) + ' b' + 'c'.repeat(20)).endsWith('_'), true);
equal('el id de una linea', B.lineId(2026, 'sueldos'), '2026_sueldos');

console.log('\nLos 12 meses de un ano');
equal('siempre son 12 numeros, de cero para arriba', B.cleanMonths([100, -5, 'x', 12.345, null]), [100, 0, 0, 12.35, 0, 0, 0, 0, 0, 0, 0, 0]);
equal('sin lista, 12 ceros', B.cleanMonths(undefined), flat(0));
equal('repartir 1200 en 12 da 100 cada mes', B.splitYear(1200), flat(100));
{
    const parts = B.splitYear(1000);
    equal('repartir 1000 suma EXACTO 1000 (los centavos sobrantes van a los primeros meses)', [parts.length, Math.round(parts.reduce((a, v) => a + v, 0) * 100), parts[0], parts[11]], [12, 100000, 83.34, 83.33]);
}
equal('repartir un total negativo o vacio da ceros', [B.splitYear(-50), B.splitYear('')].every((p) => p.every((v) => v === 0)), true);
equal('el anual de una linea es la suma de sus meses', B.annualOf({ months: [100, 200.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 299.5] }), 600);

console.log('\nDocumento de una linea');
{
    const doc = B.lineDoc(2026, '  Sueldos / Planilla ', [100, 100], { uid: 'u1', name: 'Fernando' }, '2026-11-30T12:00:00.000Z');
    equal('el id, la clave y el nombre limpio', [doc.id, doc.key, doc.name, doc.year], ['2026_sueldos_planilla', 'sueldos_planilla', 'Sueldos / Planilla', 2026]);
    equal('trae 12 meses, esta activa y dice quien la creo', [doc.months.length, doc.active, doc.created_by, doc.updated_by, doc.created_by_name], [12, true, 'u1', 'u1', 'Fernando']);
    equal('solo trae los campos que las reglas aceptan', Object.keys(doc).sort(), ['active', 'created_at', 'created_by', 'created_by_name', 'id', 'key', 'months', 'name', 'updated_at', 'updated_by', 'updated_by_name', 'year']);
}

console.log('\nSemaforo');
equal('sin presupuesto y sin gasto: sin movimiento', B.statusOf(0, 0), 'empty');
equal('gasto sin presupuesto: sin presupuesto', B.statusOf(0, 50), 'no_budget');
equal('hasta el 70 % es verde (el 70 justo tambien)', [B.statusOf(100, 0), B.statusOf(100, 69.99), B.statusOf(100, 70)], ['green', 'green', 'green']);
equal('pasado el 70 % es amarillo, hasta el 100 % (el 100 justo tambien)', [B.statusOf(100, 70.01), B.statusOf(100, 99), B.statusOf(100, 100)], ['yellow', 'yellow', 'yellow']);
equal('pasado el 100 % es rojo', [B.statusOf(100, 100.01), B.statusOf(100, 500)], ['red', 'red']);
equal('el porcentaje', [B.percentOf(200, 50), B.percentOf(0, 50)], [25, 0]);

console.log('\nGasto real por categoria y mes');
const TXS = [
    exp('e1', '2026-01-15T10:00:00.000Z', 100, 'Sueldos'),
    exp('e2', '2026-01-20T10:00:00.000Z', 50, 'sueldos '),
    exp('e3', '2026-03-05T10:00:00.000Z', 75.5, 'Agua potable'),
    exp('e4', '2026-03-06T10:00:00.000Z', 30, 'Agua potable', { deleted: true }),
    { id: 'p1', type: 'income', date: '2026-03-06T10:00:00.000Z', amount: 999, concept: 'Pago' },
    exp('e5', '2025-12-30T10:00:00.000Z', 400, 'Sueldos'),
    exp('e6', '2026-03-10T10:00:00.000Z', 20, ''),
    exp('e7', '2026-03-11T10:00:00.000Z', 10, 'Reparaciones')
];
{
    const spent = B.spendByCategory(TXS, 2026);
    equal('Sueldos y sueldos juntos, solo de enero', [spent.get('sueldos').total, spent.get('sueldos').months[0], spent.get('sueldos').months[2]], [150, 150, 0]);
    equal('un egreso anulado, un pago y otro ano no cuentan', [spent.get('agua_potable').total, spent.has('pago'), spent.get('sueldos').total], [75.5, false, 150]);
    equal('un egreso sin categoria va a "Sin categoría"', [spent.get('sin_categoria').name, spent.get('sin_categoria').months[2]], ['Sin categoría', 20]);
    equal('un gasto de la carga inicial no cuenta contra el presupuesto (2026-12-15)', B.spendByCategory([exp('x', '2026-06-10', 500, 'Seguridad'), { ...exp('y', '2026-06-11', 15200, 'Seguridad'), loadedFrom: 'libro' }], 2026).get('seguridad').total, 500);
    equal('el ano anterior se ve aparte', B.spendByCategory(TXS, 2025).get('sueldos').total, 400);
    equal('el dia lo decide quien llama (el de OIKOS es el local)', B.spendByCategory([exp('x', 'cualquiera', 10, 'A')], 2026, { dayKey: () => '2026-06-30' }).get('a').months[5], 10);
}

console.log('\nPresupuesto de un mes');
const LINES = [
    line(2026, 'Sueldos', [200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200]),
    line(2026, 'Agua potable', [100, 100, 80, 100, 100, 100, 100, 100, 100, 100, 100, 100]),
    line(2026, 'Reparaciones', flat(0), { active: false }),
    line(2025, 'Sueldos', flat(150))
];
{
    const jan = B.compareMonth(LINES, TXS, 2026, 1);
    equal('enero: Sueldos gasto 150 de 200 (75 %, amarillo) y Agua 0 de 100', jan.rows.map((r) => [r.name, r.budget, r.spent, r.remaining, Math.round(r.pct), r.status]), [['Sueldos', 200, 150, 50, 75, 'yellow'], ['Agua potable', 100, 0, 100, 0, 'green']]);
    equal('enero: los totales', [jan.totals.budget, jan.totals.spent, jan.totals.remaining, Math.round(jan.totals.pct), jan.totals.status], [300, 150, 150, 50, 'green']);
    const mar = B.compareMonth(LINES, TXS, 2026, 3);
    equal('marzo: el presupuesto del mes es el de marzo (80) y el gasto 75.5 (94 %, amarillo)', mar.rows.find((r) => r.key === 'agua_potable') && [mar.rows.find((r) => r.key === 'agua_potable').budget, mar.rows.find((r) => r.key === 'agua_potable').spent, Math.round(mar.rows.find((r) => r.key === 'agua_potable').pct), mar.rows.find((r) => r.key === 'agua_potable').status], [80, 75.5, 94, 'yellow']);
    equal('marzo: lo gastado en categorias sin linea sale "sin presupuesto"', mar.rows.filter((r) => r.status === 'no_budget').map((r) => [r.name, r.spent]).sort(), [['Reparaciones', 10], ['Sin categoría', 20]].sort());
    equal('marzo: Sueldos con presupuesto y sin gasto sigue en la lista', mar.rows.some((r) => r.key === 'sueldos' && r.budget === 200 && r.spent === 0), true);
    equal('marzo: se cuentan los rojos, los sin presupuesto y los totales', [mar.totals.noBudget, mar.totals.red, mar.totals.spent, mar.totals.budget], [2, 0, 105.5, 280]);
    equal('una linea quitada (active false) no se cuenta como linea, pero su gasto aparece sin presupuesto', B.compareMonth(LINES, TXS, 2026, 3).rows.find((r) => r.key === 'reparaciones').status, 'no_budget');
    equal('orden: de mayor a menor presupuesto', mar.rows.map((r) => r.budget), [...mar.rows.map((r) => r.budget)].sort((a, b) => b - a));
    equal('un mes sin nada no trae filas', B.compareMonth(LINES, [], 2026, 12).rows.length, 2);
    equal('otro ano usa las lineas de ese ano', B.compareMonth(LINES, TXS, 2025, 12).rows.map((r) => [r.name, r.budget, r.spent]), [['Sueldos', 150, 400]]);
    equal('pasarse del tope da rojo y dice cuanto', (() => { const r = B.compareMonth([line(2026, 'Luz', flat(100))], [exp('x', '2026-02-02T10:00:00.000Z', 130, 'Luz')], 2026, 2).rows[0]; return [r.status, r.over, r.remaining, Math.round(r.pct)]; })(), ['red', 30, -30, 130]);
}

console.log('\nPresupuesto del ano');
{
    const feb = new Date(2026, 2, 15); // marzo (los meses de Date empiezan en 0)
    equal('los meses que ya empezaron: el ano en curso hasta hoy, uno pasado 12, uno futuro 0', [B.monthsElapsed(2026, feb), B.monthsElapsed(2025, feb), B.monthsElapsed(2027, feb)], [3, 12, 0]);
    const y = B.compareYear(LINES, TXS, 2026, { today: feb });
    const sueldos = y.rows.find((r) => r.key === 'sueldos');
    equal('el anual de Sueldos es la suma de sus meses (2400) y lleva 150 gastado', [sueldos.budget, sueldos.spent, sueldos.remaining, sueldos.status], [2400, 150, 2250, 'green']);
    equal('el acumulado a marzo: presupuesto 600 (3 meses) y gastado 150', [sueldos.ytdBudget, sueldos.ytdSpent, sueldos.ytdRemaining, Math.round(sueldos.ytdPct), sueldos.ytdStatus], [600, 150, 450, 25, 'green']);
    const agua = y.rows.find((r) => r.key === 'agua_potable');
    equal('Agua: 1180 al ano, acumulado a marzo 280 (100 + 100 + 80) y gastado 75.5', [agua.budget, agua.ytdBudget, agua.ytdSpent, agua.budgetMonths[2], agua.spentMonths[2]], [1180, 280, 75.5, 80, 75.5]);
    equal('los totales por mes suman las lineas', [y.monthBudget[0], y.monthBudget[2], y.monthSpent[0], y.monthSpent[2]], [300, 280, 150, 105.5]);
    equal('los totales del ano y del acumulado', [y.totals.budget, y.totals.spent, y.totals.ytdBudget, y.totals.ytdSpent], [3580, 255.5, 880, 255.5]);
    equal('hay categorias sin presupuesto en el ano', y.totals.noBudget, 2);
    equal('el ano pasado se ve completo (12 meses)', B.compareYear(LINES, TXS, 2025, { today: feb }).through, 12);
    equal('con `through` se fija el acumulado', B.compareYear(LINES, TXS, 2026, { through: 1 }).totals.ytdBudget, 300);
    const late = B.compareYear([line(2026, 'Luz', flat(100))], [exp('a', '2026-01-10T10:00:00.000Z', 400, 'Luz')], 2026, { today: feb });
    equal('el acumulado puede estar en rojo aunque el ano vaya bien: 400 de 300 a marzo, 33 % del ano', [late.rows[0].status, late.rows[0].ytdStatus, Math.round(late.rows[0].pct)], ['green', 'red', 33]);
}

console.log('\nCopiar el ano anterior y elegir anos');
equal('copiar sin cambio', B.copyYear(LINES, 2025, 0).map((l) => [l.name, l.months[0], l.months[11]]), [['Sueldos', 150, 150]]);
equal('copiar con un aumento del 10 %', B.copyYear(LINES, 2025, 10)[0].months[0], 165);
equal('copiar con una rebaja del 20 %', B.copyYear(LINES, 2025, -20)[0].months[0], 120);
equal('no copia las lineas quitadas', B.copyYear(LINES, 2026, 0).map((l) => l.name), ['Agua potable', 'Sueldos']);
{
    const years = B.yearsOf(LINES, TXS, { today: new Date(2026, 10, 30) });
    equal('anos: el siguiente, el actual y los que tienen datos, del mas nuevo al mas viejo', years, [2027, 2026, 2025]);
}

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
