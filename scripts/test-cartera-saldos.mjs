// Pruebas del reemplazo de saldos con una cartera "Saldos por Antiguedad" (lib-cartera-saldos.mjs): sin emuladores.
// Datos inventados. Uso: node test-cartera-saldos.mjs
import { createRequire } from 'node:module';
import { readCartera, buildCarteraReplacement, simulateCartera, carteraDay, parseCode, cents } from './lib-cartera-saldos.mjs';

const require = createRequire(import.meta.url);
const Mora = require('../finanzas/sisdel-mora.js');
let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, value) => equal(name, !!value, true);

// ── Fechas y codigos ──
console.log('Fechas y codigos');
equal('d/m/aa', carteraDay('30/09/26'), '2026-09-30');
equal('doble barra', carteraDay('30//11/26'), '2026-11-30');
equal('con guiones', carteraDay('30-11-26'), '2026-11-30');
equal('ano de cuatro cifras', carteraDay('31/12/2025'), '2025-12-31');
equal('numero de serie de Excel', carteraDay('46295'), '2026-09-30');
equal('texto que no es fecha', carteraDay('B'), null);
equal('codigo de mantenimiento', parseCode('A002-M26'), { lot: 'A002', type: 'M', year: 26 });
equal('codigo de agua con dos letras y numero corto', parseCode('BA6-A25'), { lot: 'BA006', type: 'A', year: 25 });
equal('codigo sin tipo', parseCode('A083-26'), { lot: 'A083', type: '', year: 26 });
equal('no es codigo', parseCode('Cuotas Vencidas'), null);

// ── Una cartera como la entrega lib-xlsx ──
let rn = 0;
const row = (cols) => ({ r: ++rn, cells: Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, { v: String(v) }])) });
const account = (code, cuotas, opts = {}) => {
    const rows = [row({ 1: code, 2: 'PERSONA INVENTADA' }), row({ 1: 'Cuotas Vencidas' }), row({ 2: 'Cuota', 3: 'Fecha Esperada', 4: 'Capital', 5: 'Interes', 6: 'Mora', 7: 'Total' })];
    cuotas.forEach(([n, fecha, capital, mora, total]) => rows.push(row({ ...(n === null ? {} : { 2: n }), 3: fecha, 4: capital, 5: 0, 6: mora, 7: total === undefined ? capital + mora : total })));
    if (!opts.noTotal) rows.push(row({ 2: 'Total', 4: 0, 6: 0, 7: 0 }));
    return rows;
};
const sheet = {
    name: '25 - Administradora Inventada',
    rows: [
        row({ 0: 'PR Prestamos' }), row({ 0: 'Saldos por Antiguedad' }), row({ 0: 'ADMINISTRADORA INVENTADA, S.A.' }), row({ 0: 'A la Fecha: 15/11/26' }),
        // X001: debe septiembre y octubre con mora; noviembre sin fila (lo debe completo)
        ...account('X001-M26', [[9, '30/09/26', 300, 13.8], [10, '31/10/26', 300, 4.5]]),
        // X002: agua; debe el agua de octubre; pago noviembre y adelanto diciembre
        ...account('X002-M26', [[10, '31/10/26', 0, 0], [11, '30/11/26', 0, 0], [12, '31/12/26', 0, 0]]),
        ...account('X002-A26', [[10, '31/10/26', 80, 1.2], [11, '30/11/26', 0, 0], [12, '31/12/26', 0, 0]]),
        // X003: al dia, noviembre pagado; sin fila de diciembre (lo cubria el saldo a favor anterior)
        ...account('X003-M26', [[10, '31/10/26', 0, 0], [11, '30/11/26', 0, 0]]),
        // X004: tiene cuenta de agua (sin tipo) y en la base es "lote" sin agua: pasa a casa con media paja
        ...account('X004-M26', [[10, '31/10/26', 0, 0], [11, '30/11/26', 0, 0]]),
        ...account('X004-26', [[11, '30/11/26', 0, 0]]),
        // X005: en la base es "casa" pero no tiene cuenta de agua: pasa a solo lote
        ...account('X005-M26', [[11, '30//11/26', 0, 0]]),
        // X006: mora que queda de una cuota pagada (agosto) y septiembre con la mora exonerada en la carga anterior
        ...account('X006-M26', [[8, '31/08/26', 0, 12.5, 12.5], [9, '30/09/26', 300, 0, 0], [10, '31/10/26', 0, 0], [11, '30/11/26', 0, 0]]),
        // X007: al dia; tenia una Actualizacion de saldo que se pide anular; pago en efectivo de diciembre registrado en OIKOS
        ...account('X007-M26', [[10, '31/10/26', 0, 0], [11, '30/11/26', 0, 0]]),
        // X009: abono a noviembre (debe 100); diciembre con capital (lo debe) y una fila suelta sin numero de cuota; mora en noviembre (no se carga)
        ...account('X009-M26', [[10, '31/10/26', 0, 0], [11, '30-11-26', 100, 5], [null, '31/12/26', 300, 0, 0]]),
        // Una cuenta de un ano viejo y una fila sin fecha con monto (aviso)
        ...account('X010-M24', [[12, '31/12/24', 200, 125.4]], { noTotal: true }),
        row({ 3: '', 4: 80, 6: 0, 7: 0 }),
        ...account('X010-M26', [[11, '30/11/26', 0, 0]]),
        // X011: al dia sin fila de noviembre; el saldo a favor de la carga anterior ya cubria noviembre (no diciembre)
        ...account('X011-M26', [[10, '31/10/26', 0, 0]]),
        row({ 6: 'TOTALES ......', 7: 999999 })
    ]
};
const wb = { sheets: [{ name: 'Otra', rows: [row({ 0: 'nada' })] }, sheet] };
const cartera = readCartera(wb);
console.log('Lectura de la cartera');
equal('sin problemas', cartera.problems, []);
equal('a la fecha', cartera.asOf, '2026-11-15');
equal('lotes', [...cartera.lots.keys()].sort(), ['X001', 'X002', 'X003', 'X004', 'X005', 'X006', 'X007', 'X009', 'X010', 'X011']);
equal('cuenta sin tipo se toma como agua', [...cartera.lots.get('X004').waterYears], [2026]);
equal('X002 tiene agua de 2026', cartera.lots.get('X002').waterYears.has(2026), true);
equal('fila suelta sin numero de cuota se lee', cartera.lots.get('X009').rows.filter((r) => r.period === '2026-12').length, 1);
yes('avisa la fila sin fecha con monto', cartera.warnings.some((w) => /sin fecha esperada/.test(w)));
yes('avisa la cuenta sin Total', cartera.warnings.some((w) => /X010-M24 no tiene fila Total/.test(w)));
yes('avisa la cuenta sin tipo', cartera.warnings.some((w) => /X004-26 no dice/.test(w)));
equal('sin la hoja de saldos: problema', readCartera({ sheets: [{ name: 'x', rows: [row({ 0: 'otra cosa' })] }] }).problems.length, 1);

// ── La base: lo de la carga anterior ──
const S = { fee: 300, feeBreakdown: { maintenance: 300 }, waterUnitPrice: 160, waterHalfPrice: 80, chargeDay: 1, moraRules: [{ from: '2000-01-01', percent: 3, graceDays: 5, payFirst: 'fee' }] };
const P = 'inv-';
const OLD = 'carga vieja';
const SRC = 'cartera al 30/11/2026';
const lots = ['X001', 'X002', 'X003', 'X004', 'X005', 'X006', 'X007', 'X008', 'X009', 'X010', 'X011'];
const users = lots.map((l) => ({ id: P + l, role: 'vecino', name: `Vecino ${l}`, casa: l, fase: 'X' }));
users.find((u) => u.id === 'inv-X001').fase = '';
const fichas = lots.map((l) => ({ id: P + l, feeFrom: '2026-11', unitType: 'lote', waterUnits: 0 }));
fichas.find((f) => f.id === 'inv-X002').unitType = 'casa'; fichas.find((f) => f.id === 'inv-X002').waterUnits = 0.5;
fichas.find((f) => f.id === 'inv-X005').unitType = 'casa';
const day = (d, h = 18) => `${d}T${String(h).padStart(2, '0')}:00:00.000Z`;
const oldFee = (l, period, amount, extra = {}) => ({ id: `sr_${P}${l}_${period}`, type: 'charge', kind: 'fee', period, amount, resiId: P + l, date: day(`${period}-28`), importedFrom: OLD, created_at: day('2026-11-20', 17), ...extra });
const autoDec = (l, amount) => ({ id: `fee_${P}${l}_2026-12`, type: 'charge', kind: 'fee', period: '2026-12', amount, resiId: P + l, date: day('2026-12-01', 12), auto: true, serverGenerated: true, created_at: day('2026-12-01', 11) });
const movements = [
    oldFee('X001', '2026-08', 300), oldFee('X001', '2026-09', 300), oldFee('X001', '2026-10', 300), oldFee('X001', '2026-11', 300), autoDec('X001', 300),
    oldFee('X002', '2026-11', 380), autoDec('X002', 380),
    { id: `sf_${P}X003`, type: 'income', amount: 1100, resiId: P + 'X003', date: day('2026-11-09'), openingCredit: true, importedFrom: OLD, created_at: day('2026-11-20', 17) },
    oldFee('X003', '2026-11', 300), autoDec('X003', 300),
    oldFee('X004', '2026-11', 300), autoDec('X004', 300),
    oldFee('X005', '2026-11', 300), autoDec('X005', 300),
    oldFee('X006', '2026-09', 300, { id: `sr_${P}X006_2026-09_exo`, moraExempt: true, moraOpening: 0, moraOpeningAt: '2026-11-09' }), oldFee('X006', '2026-11', 300), autoDec('X006', 300),
    { id: `sf_${P}X007`, type: 'income', amount: 900, resiId: P + 'X007', date: day('2026-11-09'), openingCredit: true, importedFrom: OLD, created_at: day('2026-11-20', 17) },
    oldFee('X007', '2026-11', 300), autoDec('X007', 300),
    { id: 'ajuste-X007', type: 'charge', kind: 'extra', amount: 300, resiId: P + 'X007', date: day('2026-11-27'), saldoAjuste: true, created_at: day('2026-11-27') },
    { id: 'pago-dic-X007', type: 'income', amount: 300, resiId: P + 'X007', date: day('2026-12-02'), created_at: day('2026-12-02') },
    oldFee('X008', '2026-10', 300), oldFee('X008', '2026-11', 300), autoDec('X008', 300),
    oldFee('X009', '2026-11', 300), autoDec('X009', 300),
    oldFee('X010', '2026-11', 300), autoDec('X010', 300),
    { id: `sf_${P}X011`, type: 'income', amount: 300, resiId: P + 'X011', date: day('2026-11-09'), openingCredit: true, importedFrom: OLD, created_at: day('2026-11-20', 17) },
    oldFee('X011', '2026-11', 300), autoDec('X011', 300),
    { id: `sr_${P}X001_2026-07`, type: 'charge', kind: 'fee', period: '2026-07', amount: 300, resiId: P + 'X001', importedFrom: OLD, deleted: true, created_at: day('2026-11-20', 17) }
];
const existing = { users, fichas, movements };
const base = { cartera, existing, settings: S, prefix: P, cut: '2026-11-30', source: SRC, nowIso: '2026-12-02T20:00:00.000Z', currentPeriod: '2026-12', annulIds: ['ajuste-X007'] };
const plan = buildCarteraReplacement(base);
const byId = new Map(plan.creates.map((t) => [t.id, t]));
const lotRow = (l) => plan.perLot.find((r) => r.lot === l);
console.log('El reemplazo');
equal('sin problemas', plan.problems, []);
equal('lotes', plan.stats.lots, 10);
// X001: septiembre y octubre con su mora al 15/11; noviembre completo
equal('X001 septiembre con mora al 15/11', [byId.get('c30_inv-X001_2026-09').amount, byId.get('c30_inv-X001_2026-09').moraOpening, byId.get('c30_inv-X001_2026-09').moraOpeningAt], [300, 13.8, '2026-11-15']);
equal('X001 noviembre lo debe completo (sin fila)', [byId.get('c30_inv-X001_2026-11').amount, lotRow('X001').cutHow], [300, 'debe (sin fila)']);
yes('X001 noviembre sin mora al corte', !('moraOpening' in byId.get('c30_inv-X001_2026-11')));
equal('X001 no recibe saldo a favor', byId.has('c30sf_inv-X001'), false);
// X002: agua de octubre; noviembre pagado; diciembre adelantado (cuota del lote 380)
equal('X002 octubre: solo el agua', [byId.get('c30_inv-X002_2026-10').amount, byId.get('c30_inv-X002_2026-10').breakdown], [80, { water: 80 }]);
equal('X002 noviembre pagado', [byId.has('c30_inv-X002_2026-11'), lotRow('X002').cutHow], [false, 'pagado (fila en 0)']);
equal('X002 diciembre adelantado = saldo a favor de la cuota del lote', [byId.get('c30sf_inv-X002').amount, byId.get('c30sf_inv-X002').openingCredit], [380, true]);
// X003: saldo a favor anterior: cubria noviembre y diciembre y le quedaban 500
equal('X003 noviembre pagado por su fila', lotRow('X003').cutHow, 'pagado (fila en 0)');
equal('X003 diciembre (lo cubria el saldo anterior) + lo que le quedaba', [lotRow('X003').advance, lotRow('X003').carried, byId.get('c30sf_inv-X003').amount], [300, 500, 800]);
// X004: a casa con media paja: la cuota de diciembre cambia a 380
equal('X004 ficha: casa, media paja, cobra desde diciembre', plan.fichas.find((f) => f.id === 'inv-X004').data, { feeFrom: '2026-12', unitType: 'casa', waterUnits: 0.5, updated_at: base.nowIso });
yes('X004 se anula la cuota de diciembre de 300', plan.annuls.some((a) => a.id === 'fee_inv-X004_2026-12'));
equal('X004 nueva cuota de diciembre de 380 con su agua', [byId.get('c30_inv-X004_2026-12').amount, byId.get('c30_inv-X004_2026-12').breakdown], [380, { maintenance: 300, water: 80 }]);
// X005: a solo lote
equal('X005 pasa a solo lote', plan.fichas.find((f) => f.id === 'inv-X005').data.unitType, 'lote');
equal('X005 noviembre pagado aunque la fecha venga con doble barra', lotRow('X005').cutHow, 'pagado (fila en 0)');
// X006: mora de cuota pagada y exoneracion que sigue
equal('X006 mora fija de agosto', [byId.get('c30m_inv-X006_2026-08').amount, byId.get('c30m_inv-X006_2026-08').moraFixed, byId.get('c30m_inv-X006_2026-08').kind], [12.5, true, 'extra']);
equal('X006 septiembre sigue con la mora exonerada', byId.get('c30_inv-X006_2026-09').moraExempt, true);
// X007: la Actualizacion de saldo se anula; el pago en efectivo de diciembre se queda y no se cuenta dos veces
yes('X007 se anula la Actualizacion de saldo', plan.annuls.some((a) => a.id === 'ajuste-X007'));
yes('X007 el pago de diciembre se queda', !plan.annuls.some((a) => a.id === 'pago-dic-X007'));
equal('X007 saldo que ya tenia (sin el pago en efectivo)', lotRow('X007').carried, 0);
// X008: no esta en la cartera: no se toca
yes('X008 no se toca', !plan.annuls.some((a) => a.resiId === 'inv-X008') && !plan.creates.some((t) => t.resiId === 'inv-X008') && !plan.fichas.some((f) => f.id === 'inv-X008'));
// X009: abono a noviembre; diciembre lo debe (no hay adelanto)
equal('X009 noviembre: debe 100', [byId.get('c30_inv-X009_2026-11').amount, lotRow('X009').cutHow], [100, 'debe (fila)']);
equal('X009 sin adelanto', byId.has('c30sf_inv-X009'), false);
yes('X009 avisa la mora en noviembre (no se carga)', lotRow('X009').warnings.some((w) => /noviembre de 2026 trae mora/.test(w)));
// X010: cuota vieja de 2024
equal('X010 diciembre de 2024 con su mora', [byId.get('c30_inv-X010_2024-12').amount, byId.get('c30_inv-X010_2024-12').moraOpening], [200, 125.4]);
// X011: sin fila de noviembre, pero el saldo a favor anterior lo cubria: no se le cobra; diciembre lo debe
equal('X011 noviembre lo cubria el saldo a favor anterior', [lotRow('X011').cutHow, byId.has('c30_inv-X011_2026-11'), byId.has('c30sf_inv-X011')], ['pagado (lo cubria el saldo a favor anterior)', false, false]);
// Anulaciones y fases
equal('se anula todo lo de la carga vieja de los lotes de la cartera (y nada de X008)', plan.annuls.filter((a) => a.reason === plan.reason).length, movements.filter((m) => !m.deleted && m.importedFrom === OLD && m.resiId !== 'inv-X008').length);
yes('no se anulan las cuotas de diciembre que ya estan bien', !plan.annuls.some((a) => a.id === 'fee_inv-X001_2026-12'));
equal('fase de X001 = letras del lote', plan.users.find((u) => u.id === 'inv-X001').data.fase, 'X');
equal('a las demas no se les cambia la fase', plan.users.length, 1);
yes('todos los movimientos nuevos son de esta carga', plan.creates.every((t) => t.importedFrom === SRC));

// ── Cuadre con el motor de mora ──
console.log('Cuadre con el motor');
const fichaAfter = new Map(fichas.map((f) => [f.id, f])); plan.fichas.forEach((u) => fichaAfter.set(u.id, { ...fichaAfter.get(u.id), ...u.data }));
const sim = simulateCartera(plan, movements, S, { cut: '2026-11-30', asOf: '2026-12-02', prefix: P, fichaOf: (id) => fichaAfter.get(id) });
equal('al corte cada lote da lo de la cartera', sim.mismatches, 0);
const s = (l) => sim.rows.find((r) => r.lot === l);
equal('X001 hoy: debe sept, oct, nov y dic; mora 18.30', [s('X001').capital, s('X001').mora], [1200, 18.3]);
equal('X001 es moroso (vencido mas de una cuota)', s('X001').moroso, true);
// El adelanto se aplica primero a lo mas viejo (como cualquier pago): debe lo mismo (80 + 1.20 de mora), ahora como resto de diciembre
equal('X002 hoy: debe lo mismo que dice la cartera (agua de octubre y su mora)', [s('X002').balance, s('X002').creditNow], [-81.2, 0]);
equal('X003 hoy: al dia con 500 a favor', [s('X003').capital, s('X003').creditNow], [0, 500]);
equal('X004 hoy: diciembre de 380 sin pagar', s('X004').capital, 380);
equal('X006 hoy: septiembre sin mora (exonerada) mas la mora fija', [s('X006').capital, s('X006').mora], [600, 12.5]);
// El saldo anterior ya cubria diciembre: el pago en efectivo de diciembre le deja 300 a favor, antes y despues (no se cuenta dos veces)
const before007 = Mora.stateOf('inv-X007', movements, S, '2026-12-02');
equal('X007 hoy: lo mismo que antes de la carga (el pago en efectivo no se cuenta dos veces)', [s('X007').capital, s('X007').creditNow], [before007.capital, before007.credit]);
equal('X007 antes de la carga: 300 a favor', before007.credit, 300);
// Despues del 6 de diciembre: 3 % sobre lo vencido (septiembre y octubre de X001; noviembre ya vencio)
const after = movements.map((m) => { const a = plan.annuls.find((x) => x.id === m.id); return a ? { ...m, deleted: true, deleted_reason: a.reason } : m; }).concat(plan.creates);
const x001 = Mora.stateOf('inv-X001', after, S, '2026-12-07');
equal('X001 el 7 de diciembre: 18.30 + 3 % de sept, oct y nov', x001.mora, 18.3 + 27);
const x006 = Mora.stateOf('inv-X006', after, S, '2026-12-07');
equal('X006 el 7 de diciembre: la exonerada no lleva mora', x006.mora, 12.5);

// ── Volver a correr no repite nada ──
console.log('Volver a correr');
const existing2 = { users: users.map((u) => { const up = plan.users.find((x) => x.id === u.id); return up ? { ...u, ...up.data } : u; }), fichas: [...fichaAfter.values()], movements: after };
const plan2 = buildCarteraReplacement({ ...base, existing: existing2 });
equal('nada por crear', plan2.creates.length, 0);
equal('nada por anular', plan2.annuls.length, 0);
equal('fichas y fases al dia', [plan2.fichas.length, plan2.users.length], [0, 0]);
yes('avisa que el movimiento pedido ya estaba anulado', plan2.notes.some((n) => /ajuste-X007 ya estaba anulado/.test(n)));
const sim2 = simulateCartera({ ...plan2, creates: [], annuls: [] }, after, S, { cut: '2026-11-30', asOf: '2026-12-02', prefix: P, fichaOf: (id) => fichaAfter.get(id) });
equal('la base escrita sigue cuadrando', sim2.mismatches, 0);

// ── Errores ──
console.log('Errores');
equal('un lote sin vecino en la base', buildCarteraReplacement({ ...base, existing: { ...existing, users: users.filter((u) => u.id !== 'inv-X002') } }).problems.some((p) => /X002 no tiene vecino/.test(p)), true);
equal('--anular de un movimiento que no existe', buildCarteraReplacement({ ...base, annulIds: ['no-existe'] }).problems.some((p) => /no existe el movimiento no-existe/.test(p)), true);
equal('--anular de un lote que no esta en la cartera', buildCarteraReplacement({ ...base, annulIds: ['sr_inv-X008_2026-10'] }).problems.some((p) => /no es de un lote de la cartera/.test(p)), true);

console.log(`\n${passed} correctas, ${failures.length} fallas`);
if (failures.length) { console.log('Fallas:\n - ' + failures.join('\n - ')); process.exit(1); }
process.exit(0);
