// Pruebas de los calculos de Bancos del Sistema Financiero (finanzas/sisdel-bancos.js): que pago o gasto le toca a cada
// cuenta, la cuenta favorita en el tiempo, el libro con su saldo y los saldos de hoy. Sin emuladores ni navegador.
// Uso: node test-finanzas-bancos.mjs (tambien corre con npm test).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const B = require('../finanzas/sisdel-bancos.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}

const acc = (id, openedAt, openingBalance, extra) => ({ id, bankName: 'Banco ' + id, accountNumber: '00' + id, accountType: 'monetaria', currency: 'GTQ', openingBalance, openedAt, active: true, ...(extra || {}) });
const pay = (id, created, amount, extra) => ({ id, type: 'income', amount, date: created, created_at: created, concept: 'Pago', ...(extra || {}) });
const exp = (id, created, amount, extra) => ({ id, type: 'expense', amount, date: created, created_at: created, concept: 'Gasto', ...(extra || {}) });

console.log('\nCuenta favorita');
const A = acc('A', '2026-11-10T15:00:00.000Z', 1000);
const C = acc('C', '2026-11-12T15:00:00.000Z', 500);
equal('sin cuentas no hay favorita', B.favoriteAt([], [], '2026-11-15T00:00:00.000Z'), null);
equal('sin historial, la favorita es la primera cuenta que se abrio (desde que se abrio)', [B.favoriteAt([C, A], [], '2026-11-11T00:00:00.000Z'), B.favoriteAt([C, A], [], '2026-11-09T00:00:00.000Z'), B.currentFavorite([C, A], [])], ['A', null, 'A']);
const history = [{ accountId: 'A', from: A.openedAt }, { accountId: 'C', from: '2026-11-14T12:00:00.000Z' }];
equal('con historial, cada momento tiene su favorita', [B.favoriteAt([A, C], history, '2026-11-13T00:00:00.000Z'), B.favoriteAt([A, C], history, '2026-11-14T12:00:00.000Z'), B.currentFavorite([A, C], history)], ['A', 'C', 'C']);

console.log('\nPagos y gastos automaticos');
const txs = [
    pay('p0', '2026-11-09T15:00:00.000Z', 999),                       // antes de abrir la cuenta: no entra
    pay('p1', '2026-11-10T16:00:00.000Z', 300),                       // despues de abrir: entra a A
    exp('g1', '2026-11-11T16:00:00.000Z', 120),
    pay('p2', '2026-11-12T10:00:00.000Z', 450, { deleted: true }),    // anulado: no cuenta
    { id: 'c1', type: 'charge', amount: 300, created_at: '2026-11-12T10:00:00.000Z', date: '2026-11-01' }, // una cuota no es dinero
    pay('p3', '2026-11-15T09:00:00.000Z', 200)                        // despues del cambio de favorita: entra a C
];
const auto = B.automaticByAccount([A, C], history, txs);
equal('solo lo registrado despues de abrir; sin anulados ni cuotas', [(auto.get('A') || []).map((t) => t.id), (auto.get('C') || []).map((t) => t.id)], [['p1', 'g1'], ['p3']]);
equal('un ajuste de saldo que baja lo que debe (Actualizar saldo) no es dinero: no entra al banco', (B.automaticByAccount([A], [], [pay('aj', '2026-11-11T10:00:00.000Z', 300, { saldoAjuste: true }), pay('py', '2026-11-11T11:00:00.000Z', 50)]).get('A') || []).map((t) => t.id), ['py']);
equal('el saldo a favor inicial de una carga de saldos no es dinero: no entra al banco', (B.automaticByAccount([A], [], [pay('sf', '2026-11-11T10:00:00.000Z', 600, { openingCredit: true }), pay('py', '2026-11-11T11:00:00.000Z', 50)]).get('A') || []).map((t) => t.id), ['py']);
equal('un pago registrado hoy con fecha de antes de abrir la cuenta tambien entra (cuenta la fecha de registro)', B.automaticByAccount([A], [], [pay('px', '2026-11-11T10:00:00.000Z', 50, { date: '2026-11-01T10:00:00.000Z' })]).get('A').map((t) => t.id), ['px']);

console.log('\nLibro de una cuenta');
const manual = [
    { id: 'm1', accountId: 'A', type: 'comision', direction: 'out', amount: 15, concept: 'Comision', date: '2026-11-11T20:00:00.000Z', created_at: '2026-11-11T20:00:00.000Z' },
    { id: 'm2', accountId: 'A', type: 'deposito', direction: 'in', amount: 80, concept: 'Deposito efectivo', reference: 'B-123', date: '2026-11-12T20:00:00.000Z', created_at: '2026-11-12T20:00:00.000Z' },
    { id: 'm3', accountId: 'A', type: 'retiro', direction: 'out', amount: 1000, concept: 'Error', date: '2026-11-12T21:00:00.000Z', created_at: '2026-11-12T21:00:00.000Z', deleted: true },
    { id: 't-out', accountId: 'A', type: 'transferencia_salida', direction: 'out', amount: 100, concept: 'A C', transferId: 't1', date: '2026-11-13T10:00:00.000Z', created_at: '2026-11-13T10:00:00.000Z' },
    { id: 't-in', accountId: 'C', type: 'transferencia_entrada', direction: 'in', amount: 100, concept: 'Desde A', transferId: 't1', date: '2026-11-13T10:00:00.000Z', created_at: '2026-11-13T10:00:00.000Z' }
];
const day = (v) => String(v).slice(0, 10);
const la = B.ledger(A, { accounts: [A, C], favorites: history, txs, manual }, { dayKey: day, residentName: () => 'Lote 1' });
equal('cada fila con su ingreso, egreso y saldo despues (apertura Q1,000)', la.rows.map((r) => [r.id, r.in, r.out, r.balance]), [['p1', 300, 0, 1300], ['g1', 0, 120, 1180], ['m1', 0, 15, 1165], ['m2', 80, 0, 1245], ['t-out', 0, 100, 1145]]);
equal('los pagos dicen de quien son; los movimientos a mano, su tipo y referencia', [la.rows[0].concept, la.rows[0].typeLabel, la.rows[3].typeLabel, la.rows[3].reference], ['Pago · Lote 1', 'Pago registrado', 'Depósito', 'B-123']);
equal('totales y saldo (lo anulado no cuenta)', [la.totalIn, la.totalOut, la.balance], [380, 235, 1145]);
const lc = B.ledger(C, { accounts: [A, C], favorites: history, txs, manual }, { dayKey: day });
equal('la otra cuenta: su apertura, la transferencia y lo que entro despues de ser favorita', [lc.rows.map((r) => r.id), lc.balance], [['t-in', 'p3'], 800]);
const ranged = B.ledger(A, { accounts: [A, C], favorites: history, txs, manual }, { dayKey: day, from: '2026-11-12', to: '2026-11-12' });
equal('con rango: saldo anterior, solo las filas del rango y su saldo al cierre', [ranged.previous, ranged.rows.map((r) => r.id), ranged.closing], [1165, ['m2'], 1245]);
equal('los centavos se suman sin errores de redondeo', B.ledger(acc('Z', '2026-01-01T00:00:00.000Z', 0.1), { accounts: [acc('Z', '2026-01-01T00:00:00.000Z', 0.1)], favorites: [], txs: [pay('a', '2026-02-01T00:00:00.000Z', 0.2)], manual: [] }).balance, 0.3);

console.log('\nSaldos de hoy');
const bal = B.balances([A, C], history, txs, manual);
equal('el saldo de cada cuenta se calcula (nunca se guarda)', [bal.get('A'), bal.get('C')], [1145, 800]);

console.log('\nTipos');
equal('el sentido de cada movimiento a mano', ['deposito', 'retiro', 'comision', 'intereses', 'cheque_emitido', 'transferencia_entrada'].map(B.directionOf), ['in', 'out', 'out', 'in', 'out', 'in']);
equal('el nombre de un tipo de cuenta (y el personalizado)', [B.accountTypeLabel('monetaria'), B.accountTypeLabel('otro', 'Fideicomiso')], ['Monetaria', 'Fideicomiso']);

console.log('\nServidor y navegador');
const server = require('../functions/src/bancos.js');
equal('el servidor decide la favorita igual que la pantalla', [server.currentFavorite([C, A], []), server.currentFavorite([A, C], history)], [B.currentFavorite([C, A], []), B.currentFavorite([A, C], history)]);
console.log('\nSaldo de inicio a partir del saldo de hoy (2026-12-02)');
{
    // Cuenta abierta en cero: despues entraron 300 y 200 y salio 120 (neto +380). Si hoy el banco tiene 10,380, el de inicio era 10,000
    const Z = acc('Z', '2026-11-16T04:00:00.000Z', 0);
    const zData = { accounts: [Z], favorites: [], txs: [pay('z1', '2026-11-20T15:00:00.000Z', 300), exp('z2', '2026-11-21T15:00:00.000Z', 120)], manual: [{ id: 'zm', accountId: 'Z', direction: 'in', amount: 200, type: 'deposito', concept: 'Deposito', date: '2026-11-22T15:00:00.000Z', created_at: '2026-11-22T15:00:00.000Z' }] };
    equal('el de inicio es el de hoy menos lo que ya entro y salio', B.openingFromToday(10380, Z, zData), 10000);
    const fixed = { ...Z, openingBalance: B.openingFromToday(10380, Z, zData) };
    equal('con ese saldo de inicio, el saldo de hoy de la cuenta es el que dijo el banco', B.ledger(fixed, zData).balance, 10380);
    equal('si ya tenia un saldo de inicio, se reemplaza (no se suma)', B.openingFromToday(10380, { ...Z, openingBalance: 5000 }, zData), 10000);
    equal('centavos sin errores de redondeo y saldos negativos', [B.openingFromToday(0.3, { ...Z, openingBalance: 0.1 }, { accounts: [Z], favorites: [], txs: [], manual: [] }), B.openingFromToday(-50, Z, zData)], [0.3, -430]);
}

console.log('\nMovimientos anteriores a la cuenta (2026-12-15, Delco II)');
{
    // Cuenta abierta el 15/12; el ano se registro antes (cargas del 19 y 20/11 y pagos de diciembre): sin historyFrom no entra nada
    const H = acc('H', '2026-12-15T12:37:42.000Z', 0);
    const H2 = acc('H2', '2026-12-15T12:37:43.000Z', 0);
    const year = [
        pay('h1', '2026-11-19T12:00:00.000Z', 350, { date: '2026-01-15T18:00:00.000Z', docNum: '' }),
        exp('h2', '2026-11-20T18:00:00.000Z', 120.5, { date: '2026-01-03T18:00:00.000Z', docNum: '7600', receiptNum: 'EG0001', notes: 'Proveedor: JERICO' }),
        pay('h3', '2026-12-10T15:00:00.000Z', 390, { date: '2026-12-10T15:00:00.000Z', docNum: '28189876', receiptNum: 'ER0186', resiId: 'r19' }),
        pay('h4', '2025-12-20T15:00:00.000Z', 500, { date: '2025-12-20T15:00:00.000Z' }),               // de otro ano: antes de la fecha
        pay('h5', '2026-12-11T15:00:00.000Z', 80, { date: '2026-12-11T15:00:00.000Z', deleted: true }),  // anulado: nunca
        pay('h6', '2026-12-15T13:00:00.000Z', 400, { date: '2026-12-15T13:00:00.000Z', docNum: 'B-77' })  // despues de abrir: entra solo
    ];
    const ids = (m, id) => (m.get(id) || []).map((t) => t.id);
    equal('sin movimientos anteriores, solo entra lo registrado despues de abrir', ids(B.automaticByAccount([H, H2], [], year), 'H'), ['h6']);
    const withHist = { ...H, historyFrom: '2026-01-01' };
    const auto2 = B.automaticByAccount([withHist, H2], [], year);
    equal('con historyFrom entran los registrados antes con fecha desde ese dia (no los de antes, ni anulados)', ids(auto2, 'H').sort(), ['h1', 'h2', 'h3', 'h6']);
    equal('la otra cuenta (no favorita) no recibe nada', ids(auto2, 'H2'), []);
    equal('lo que no entro a ninguna cuenta', B.unassigned([withHist, H2], [], year), { incomes: 1, expenses: 0, totalIn: 500, totalOut: 0, first: '2025-12-20', last: '2025-12-20' });
    equal('sin movimientos anteriores: lo que esta sin cuenta, con su primer y ultimo dia', B.unassigned([H, H2], [], year), { incomes: 3, expenses: 1, totalIn: 1240, totalOut: 120.5, first: '2025-12-20', last: '2026-12-10' });
    equal('un movimiento no cuenta en dos cuentas aunque las dos tengan movimientos anteriores', (() => {
        const m = B.automaticByAccount([withHist, { ...H2, historyFrom: '2025-01-01' }], [], year);
        return [ids(m, 'H').sort(), ids(m, 'H2')];
    })(), [['h1', 'h2', 'h3', 'h6'], ['h4']]);
    equal('una fecha que no es AAAA-MM-DD no hace nada', ids(B.automaticByAccount([{ ...H, historyFrom: '01/01/2026' }], [], year), 'H'), ['h6']);
    equal('el dia de la fecha se toma con el dia local (opts.dayKey)', ids(B.automaticByAccount([{ ...H, historyFrom: '2026-12-11' }], [], [pay('lx', '2026-12-01T00:00:00.000Z', 10, { date: '2026-12-11T03:00:00.000Z' })], { dayKey: () => '2026-12-10' }), 'H'), []);
    const book = B.ledger(withHist, { accounts: [withHist, H2], favorites: [], txs: year, manual: [{ id: 'hm', accountId: 'H', type: 'deposito', direction: 'in', amount: 25, concept: 'Intereses del mes', reference: 'DEP-9', date: '2026-12-15T20:00:00.000Z', created_at: '2026-12-15T20:00:00.000Z' }] }, { dayKey: day, residentName: (id) => (id === 'r19' ? '19 - Vecina' : '') });
    equal('el libro en orden de fecha, con su saldo', book.rows.map((r) => [r.id, r.in, r.out, r.balance]), [['h2', 0, 120.5, -120.5], ['h1', 350, 0, 229.5], ['h3', 390, 0, 619.5], ['h6', 400, 0, 1019.5], ['hm', 25, 0, 1044.5]]);
    equal('boleta del pago, factura del gasto, recibo y detalle (el gasto con su proveedor)', book.rows.map((r) => [r.doc, r.receipt, r.detail, r.previous]), [
        ['7600', 'EG0001', 'Gasto · Proveedor: JERICO', true], ['', '', 'Pago', true], ['28189876', 'ER0186', 'Pago · 19 - Vecina', true], ['B-77', '', 'Pago', false], ['DEP-9', '', 'Depósito: Intereses del mes', false]]);
    equal('el libro empieza el dia de los movimientos anteriores (o el dia en que se abrio)', [B.startDay(withHist), B.startDay(H), B.startDay({ ...H, historyFrom: '2027-01-01' })], ['2026-01-01', '2026-12-15', '2026-12-15']);
    equal('el saldo de inicio desde el saldo de hoy tambien cuenta los anteriores', B.openingFromToday(10000, withHist, { accounts: [withHist, H2], favorites: [], txs: year, manual: [] }), Math.round((10000 - 1019.5) * 100) / 100);
    equal('balances acepta el dia local', B.balances([withHist, H2], [], year, [], { dayKey: day }).get('H'), 1019.5);
    // Que entra de lo anterior (Delco II: solo los pagos registrados en Finanzas con la foto de la boleta)
    const mixed = [
        pay('x1', '2026-11-19T12:00:00.000Z', 350, { date: '2026-01-15T18:00:00.000Z', loadedFrom: 'excel' }),            // de la carga
        pay('x2', '2026-12-01T15:00:00.000Z', 390, { date: '2026-12-01T15:00:00.000Z', receiptImg: 'data:image/jpeg;base64,AAA' }),
        pay('x3', '2026-12-04T15:00:00.000Z', 60, { date: '2026-12-04T15:00:00.000Z', docNum: '18712586411' }),           // sin foto
        pay('x4', '2026-11-20T15:00:00.000Z', 300, { date: '2026-11-20T15:00:00.000Z', importedFrom: 'cartera', receiptImg: 'data:image/png;base64,B' }),
        exp('x5', '2026-12-14T21:35:00.000Z', 15200, { date: '2026-12-14T21:35:00.000Z', receiptImg: 'data:image/jpeg;base64,C' })
    ];
    const ruled = (rule) => ids(B.automaticByAccount([{ ...H, historyFrom: '2026-01-01', historyRule: rule }], [], mixed), 'H').sort();
    equal('sin regla entra todo (como antes)', ruled(undefined), ['x1', 'x2', 'x3', 'x4', 'x5']);
    equal('solo pagos', ruled({ income: true, expense: false }), ['x1', 'x2', 'x3', 'x4']);
    equal('solo pagos registrados en Finanzas (sin las cargas: loadedFrom ni importedFrom)', ruled({ income: true, expense: false, manualOnly: true }), ['x2', 'x3']);
    equal('solo pagos registrados en Finanzas con la foto de la boleta', ruled({ income: true, expense: false, manualOnly: true, withPhoto: true }), ['x2']);
    equal('solo gastos con foto', ruled({ income: false, expense: true, withPhoto: true }), ['x5']);
    equal('lo que la regla deja fuera queda sin cuenta (no se pierde)', B.unassigned([{ ...H, historyFrom: '2026-01-01', historyRule: { expense: false, manualOnly: true, withPhoto: true } }], [], mixed).incomes, 3);
    equal('la regla no toca lo registrado despues de abrir la cuenta (entra siempre)', ids(B.automaticByAccount([{ ...H, historyFrom: '2026-01-01', historyRule: { income: false, expense: false } }], [], [pay('n1', '2026-12-15T13:00:00.000Z', 80, { loadedFrom: 'x' })]), 'H'), ['n1']);
    equal('la regla con sus valores por defecto', [B.historyRuleOf({}), B.historyRuleOf({ historyRule: { income: false, withPhoto: true } })], [{ income: true, expense: true, manualOnly: false, withPhoto: false }, { income: false, expense: true, manualOnly: false, withPhoto: true }]);
}

const sandbox = { self: {} };
vm.createContext(sandbox);
vm.runInContext(read('finanzas/sisdel-bancos.js'), sandbox);
equal('en el navegador queda como SisdelBancos y calcula lo mismo', JSON.stringify([...sandbox.self.SisdelBancos.balances([A, C], history, txs, manual)]), JSON.stringify([...bal]));

console.log('\nBusqueda inteligente en el libro (2026-12-16)');
{
    const S = require('../sisdel-busqueda.js');
    equal('montos: 350, Q350, 350.00 y Q 1,200.50', [B.parseAmount('350'), B.parseAmount('Q350'), B.parseAmount('350.00'), B.parseAmount('Q 1,200.50')].map((a) => [a.min, a.max, a.strict, a.digits]),
        [[35000, 35000, false, '350'], [35000, 35000, true, ''], [35000, 35000, true, ''], [120050, 120050, true, '']]);
    equal('rangos y signos: 300-500, 500 a 300, >1000, >=1000, mas de 1000, <200, hasta 200', [B.parseAmount('300-500'), B.parseAmount('500 a 300'), B.parseAmount('>1000'), B.parseAmount('>= 1000'), B.parseAmount('más de 1000'), B.parseAmount('<200'), B.parseAmount('hasta 200')].map((a) => [a.min, a.max === Infinity ? 'inf' : a.max]),
        [[30000, 50000], [30000, 50000], [100001, 'inf'], [100000, 'inf'], [100001, 'inf'], [0, 19999], [0, 20000]]);
    equal('un nombre o una fecha no son un monto', [B.parseAmount('roberto'), B.parseAmount('24/11'), B.parseAmount('')], [null, null, null]);
    const L = acc('L', '2026-11-01T12:00:00.000Z', 0);
    const units = { r42: '42', r6: '6', r27: '27', r5: 'A005' };
    const names = { r42: '42 - ROBERTO RIVAS', r6: '6 - ANA AVILA', r27: '27 - PATRICIA DE LEON', r5: 'A005 - PERLA MAS' };
    const lt = [
        pay('p1', '2026-11-24T15:00:00.000Z', 700, { resiId: 'r42', concept: 'Mes de mantenimiento de noviembre y diciembre', docNum: '86784382', receiptNum: 'RO0117' }),
        pay('p2', '2026-11-24T16:00:00.000Z', 350, { resiId: 'r6', concept: 'Cuota - Noviembre 2026', docNum: '1553818749', receiptNum: 'AN0118' }),
        pay('p3', '2026-11-24T17:00:00.000Z', 700, { resiId: 'r27', concept: 'Mes de mantenimiento de octubre y noviembre', docNum: '79740170', receiptNum: 'PA0119' }),
        pay('p4', '2026-11-25T15:00:00.000Z', 350, { resiId: 'r5', concept: 'Mantenimiento mes de octubre', docNum: '80214374', receiptNum: 'PE0121' }),
        exp('g1', '2026-11-26T15:00:00.000Z', 42, { concept: 'Luz de la garita', docNum: 'F-350', receiptNum: 'EG0122' })
    ];
    const book = B.ledger(L, { accounts: [L], favorites: [], txs: lt, manual: [] }, { residentName: (id) => names[id] || '' });
    equal('cada pago del libro lleva su residente (para buscar por lote)', book.rows.map((r) => r.resiId), ['r42', 'r6', 'r27', 'r5', '']);
    const opts = { score: S.score, query: S.query, unitOf: (r) => units[r.resiId] || '',
        fields: (r) => [r.detail || r.concept, r.doc, r.receipt, r.typeLabel, units[r.resiId] ? 'lote ' + units[r.resiId] : '', String(r.in || r.out), Number(r.in || r.out).toFixed(2)] };
    const ids = (res) => res.rows.map((r) => r.id);
    const q = (t) => B.searchRows(book.rows, t, opts);
    equal('sin texto: todo el libro', [q('').mode, q('').count], ['', 5]);
    equal('"Q350": los movimientos de ese monto, con sus totales', [q('Q350').mode, ids(q('Q350')), q('Q350').totalIn, q('Q350').totalOut], ['monto', ['p2', 'p4'], 700, 0]);
    equal('"700.00" y "300-500"', [ids(q('700.00')), ids(q('300-500'))], [['p1', 'p3'], ['p2', 'p4']]);
    equal('">500" y "<100" (el gasto)', [ids(q('>500')), ids(q('<100')), q('<100').totalOut], [['p1', 'p3'], ['g1'], 42]);
    equal('"42": el monto Q42, el lote 42 (y no la boleta 86784382 que solo lo contiene)', [q('42').mode, ids(q('42'))], ['numero', ['p1', 'g1']]);
    equal('"5": el lote A005 (sin la letra ni los ceros)', ids(q('5')), ['p4']);
    equal('"350": los de Q350 (no la factura F-350 por contenerlo: es de menos de 4 cifras)', ids(q('350')), ['p2', 'p4']);
    equal('una boleta completa (7 cifras o mas) o parte de ella desde 4 cifras', [q('1553818749').mode, ids(q('1553818749')), ids(q('8678'))], ['boleta', ['p2'], ['p1']]);
    equal('el recibo', ids(q('ro0117')), ['p1']);
    equal('el nombre, sin acentos ni mayusculas y en cualquier orden', [ids(q('leon patricia')), ids(q('roberto')), q('roberto').mode], [['p3'], ['p1'], 'texto']);
    equal('nombre y monto juntos ("mantenimiento 700")', ids(q('mantenimiento 700')), ['p1', 'p3']);
    equal('"lote 6" y el concepto del gasto', [ids(q('lote 6')), ids(q('garita'))], [['p2'], ['g1']]);
    equal('sigue el orden del libro y el saldo de cada linea es el del libro', q('octubre').rows.map((r) => [r.id, r.balance]), [['p3', 1750], ['p4', 2100]]);
    equal('nada coincide: cero, sin totales', [q('zzzz').count, q('zzzz').totalIn], [0, 0]);
    const oikos = read('finanzas/index.html');
    equal('OIKOS: el libro busca con SisdelBancos.searchRows (boleta, nombre, lote, monto, recibo y fecha) y lo dice con sus totales', /SisdelBancos\.searchRows\(rows, text, \{/.test(oikos) && oikos.includes('id="bank-search-info"') && /function paintBankSearchInfo\(now\)/.test(oikos)
        && /oninput="bankSearchInput\(\)" onkeydown="bankSearchKey\(event\)"/.test(oikos) && oikos.includes('id="bank-search-clear"') && /bankSearchAllDates\(\)/.test(oikos), true);
    equal('lo encontrado se resalta y el monto lleva su marco; al exportar, el total es de lo encontrado', /SisdelBusqueda\.highlight\(String\(v == null \? '' : v\), now\.text\)/.test(oikos) && oikos.includes('bank-amount-hit') && oikos.includes("'TOTAL ENCONTRADO'"), true);
    equal('OIKOS carga la version nueva de sisdel-bancos.js', /sisdel-bancos\.js\?v=20261216a/.test(oikos), true);
}

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) failures.forEach((f) => console.log(`  - ${f}`));
process.exit(failures.length ? 1 : 0);
