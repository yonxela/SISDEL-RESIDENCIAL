// Pruebas de la mezcla del Sistema Financiero (finanzas-sync.js): sin emuladores.
// Uso: node test-finanzas-sync.mjs (tambien corre con npm test).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { internals: F } = require('../finanzas-sync.js');

let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}

const T1 = '2026-11-01T10:00:00.000Z';
const T2 = '2026-11-02T10:00:00.000Z';
const NOW = '2026-11-07T12:00:00.000Z';
const cloudMap = (items) => new Map(items.map((x) => [F.docIdOf(x), x]));
const syncedMap = (items) => new Map(items.map((x) => [F.docIdOf(x), F.canon(x)]));

console.log('\nClaves');
equal('clave de OIKOS por condominio', F.storageKey('condo-a', 'transactions'), 'oikos_multisys-condo-a_transactions');
equal('id de documento sin barras', F.docIdOf({ id: 'a/b/c' }), 'a_b_c');
equal('id numerico se vuelve texto', F.docIdOf({ id: 1730000000001 }), '1730000000001');
equal('lista ilegible se trata como vacia', F.parseArray('{roto'), []);
equal('lista inexistente es null', F.parseArray(null), null);

console.log('\nComparacion estable');
equal('el orden de las claves no cuenta como cambio', F.canon({ b: 1, a: { d: 2, c: 3 } }) === F.canon({ a: { c: 3, d: 2 }, b: 1 }), true);
equal('el saldo no cuenta como cambio', F.canon({ id: '1', balance: -500 }) === F.canon({ id: '1', balance: 0 }), true);
equal('periodo de cuota', F.periodOf(new Date(2026, 0, 15)), '2026-01');

console.log('\nVecino de SISDEL <-> residente de OIKOS');
equal('telefono local recibe codigo de Guatemala', F.toContact('5555-5678'), '+50255555678');
equal('telefono con codigo se respeta', F.toContact('+52 55 1234'), '+52 55 1234');
equal('sin telefono queda vacio', F.toContact(''), '');
const vecino = { id: 'u-ana', name: 'Ana García', casa: 'Casa 12', phone: '5555-5678', role: 'vecino', paymentStatus: 'al_dia', createdAt: T1 };
let res = F.toResident(vecino, { id: 'u-ana', dpi: '123', feeFrom: '2026-11', updated_at: T2 });
equal('residente toma nombre, casa y telefono del vecino', [res.id, res.name, res.unit, res.contact], ['u-ana', 'Ana García', 'Casa 12', '+50255555678']);
equal('residente conserva sus datos financieros', [res.dpi, res.feeFrom, res.createdAt], ['123', '2026-11', T1]);
equal('residente usa el sello mas reciente', res.updated_at, T2);
equal('el residente no lleva datos de acceso del vecino', ['role', 'paymentStatus', 'phone', 'casa'].some((k) => k in res), false);
res = F.toResident({ ...vecino, updatedAt: '2026-11-05T00:00:00.000Z' }, { id: 'u-ana', updated_at: T1 });
equal('una edicion en SISDEL tambien cuenta como cambio', res.updated_at, '2026-11-05T00:00:00.000Z');
let split = F.splitResident({ id: 'u-ana', name: 'Ana García', unit: 'Casa 12', contact: '+50255555678', dpi: '123', balance: -500, updated_at: T2 }, vecino);
equal('sin cambios de nombre, casa ni telefono no se toca el vecino', split.changes, {});
equal('el DPI va a los datos financieros, sin nombre ni saldo', [split.extra.dpi, 'name' in split.extra, 'balance' in split.extra], ['123', false, false]);
split = F.splitResident({ id: 'u-ana', name: 'Ana G. López', unit: 'Casa 14', contact: '+50299990000' }, vecino);
equal('cambios en OIKOS actualizan el vecino', split.changes, { name: 'Ana G. López', casa: 'Casa 14', phone: '+50299990000' });
split = F.splitResident({ id: '1731', name: ' Nuevo ', unit: '013', contact: '' }, null);
equal('residente nuevo trae los datos para crear el vecino', [split.changes, split.core], [null, { name: 'Nuevo', casa: '013', phone: '', fase: '', email: '' }]);
// Formulario con pestanas de OIKOS: fase y correo viven en el vecino; propietario, NIT, direccion y agua, en la ficha
equal('un vecino sin fase ni correo no los agrega al residente', ['fase' in F.toResident(vecino, {}), 'email' in F.toResident(vecino, {})], [false, false]);
equal('fase y correo del vecino llegan al residente', [F.toResident({ ...vecino, fase: 'Fase 2', email: 'ana@ejemplo.test' }, {}).fase, F.toResident({ ...vecino, fase: 'Fase 2', email: 'ana@ejemplo.test' }, {}).email], ['Fase 2', 'ana@ejemplo.test']);
split = F.splitResident({ id: 'u-ana', name: 'Ana García', unit: 'Casa 12', contact: '+50255555678', fase: 'Fase 3', email: 'ana@ejemplo.test', nit: 'C/F', waterUnits: 0.5, propietario: 'Otra Duena' }, vecino);
equal('cambiar fase y correo en OIKOS actualiza el vecino', split.changes, { fase: 'Fase 3', email: 'ana@ejemplo.test' });
equal('propietario, NIT y agua van a la ficha; fase y correo no', [split.extra.propietario, split.extra.nit, split.extra.waterUnits, 'fase' in split.extra, 'email' in split.extra], ['Otra Duena', 'C/F', 0.5, false, false]);
split = F.splitResident({ id: '1732', name: 'Con placas', unit: 'A-1', contact: '', fase: 'Fase 1', email: 'x@ejemplo.test', plates: ['P123ABC'] }, null);
equal('vecino nuevo con fase y correo', [split.core.fase, split.core.email], ['Fase 1', 'x@ejemplo.test']);
equal('las placas no se guardan en la ficha financiera', ['plates' in split.extra, 'plates' in F.extraOf({ id: '1', plates: ['X'] })], [false, false]);
equal('sin cambios de fase ni correo (vacios en los dos lados) no se toca el vecino', F.splitResident({ id: 'u-ana', name: 'Ana García', unit: 'Casa 12', contact: '+50255555678' }, vecino).changes, {});
equal('condominio nuevo arranca en quetzales y cobro manual', [F.INITIAL_SETTINGS.currency, F.INITIAL_SETTINGS.feeMode], ['GTQ', 'manual']);

console.log('\nMezcla al abrir');
let r = F.mergeList([{ id: '1', v: 'local', updated_at: T2 }], cloudMap([{ id: '1', v: 'nube', updated_at: T1 }]));
equal('gana lo local si es mas nuevo y se sube', [r.merged[0].v, r.toPush.length], ['local', 1]);
r = F.mergeList([{ id: '1', v: 'local', updated_at: T1 }], cloudMap([{ id: '1', v: 'nube', updated_at: T2 }]));
equal('gana la nube si es mas nueva', [r.merged[0].v, r.toPush.length], ['nube', 0]);
r = F.mergeList([{ id: '1', v: 'local', updated_at: T1 }], cloudMap([{ id: '1', v: 'nube', updated_at: T1 }]));
equal('en empate gana la nube', r.merged[0].v, 'nube');
r = F.mergeList([], cloudMap([{ id: '1', updated_at: T1 }, { id: '2', updated_at: T1 }]));
equal('equipo nuevo recibe todo de la nube', r.merged.map((x) => x.id), ['1', '2']);
r = F.mergeList([{ id: '9', updated_at: T1 }], cloudMap([]));
equal('lo que solo esta local se sube', r.toPush.map((x) => x.id), ['9']);
r = F.mergeList([{ id: '9', updated_at: T1 }], cloudMap([]), false);
equal('vecino eliminado en SISDEL no se revive desde la copia local', [r.merged.length, r.toPush.length], [0, 0]);
r = F.mergeList([{ id: '1', updated_at: T1 }, { id: '1', updated_at: T2 }], cloudMap([]));
equal('ids repetidos quedan una vez', r.merged.length, 1);
r = F.mergeList([{ id: '1', updated_at: T1 }], cloudMap([{ id: '1', deleted: true, updated_at: T2 }]));
equal('una anulacion de otro equipo se respeta', r.merged[0].deleted, true);
r = F.mergeList([{ id: 'b', updated_at: T1 }], cloudMap([{ id: 'a', updated_at: T1, created_at: T2 }, { id: 'c', updated_at: T1, created_at: T1 }]));
equal('orden: local primero, luego la nube por fecha de alta', r.merged.map((x) => x.id), ['b', 'c', 'a']);

console.log('\nCambios mientras OIKOS esta abierto');
const base = [{ id: '1', amount: 100, updated_at: T1 }, { id: '2', amount: 200, updated_at: T1 }];
let d = F.diffList(base, syncedMap(base), NOW);
equal('sin cambios no se sube nada', [d.changed.length, d.rewrite], [0, false]);
d = F.diffList([{ id: '1', amount: 150, updated_at: T2 }, base[1]], syncedMap(base), NOW);
equal('cambio con sello nuevo se sube tal cual', [d.changed.map((x) => x.amount), d.rewrite], [[150], false]);
d = F.diffList([{ id: '1', amount: 150, updated_at: T1 }, base[1]], syncedMap(base), NOW);
equal('cambio sin sello nuevo se sella ahora', [d.changed[0].updated_at, d.rewrite, d.items[0].updated_at], [NOW, true, NOW]);
d = F.diffList([base[0], base[1], { id: '3', amount: 50, updated_at: T2 }], syncedMap(base), NOW);
equal('registro nuevo se sube', d.changed.map((x) => x.id), ['3']);
d = F.diffList([base[0]], syncedMap(base), NOW);
equal('registro que desaparece ("deshacer") se anula', [d.changed[0].id, d.changed[0].deleted, d.changed[0].updated_at, d.rewrite], ['2', true, NOW, true]);
equal('la anulacion tambien queda en la lista local', d.items.map((x) => [x.id, !!x.deleted]), [['1', false], ['2', true]]);
const withTomb = [base[0], { id: '2', amount: 200, deleted: true, updated_at: T2 }];
d = F.diffList([base[0]], syncedMap(withTomb), NOW);
equal('lo ya anulado no se vuelve a anular', d.changed.length, 0);
d = F.diffList([base[0], { id: '2', amount: 200, updated_at: T1 }], syncedMap(withTomb), NOW);
equal('"rehacer" revive el registro con sello nuevo', [d.changed[0].deleted, d.changed[0].updated_at], [undefined, NOW]);

// ── Privilegios exigidos por cada escritura (espejo de firestore.rules) ──
const allow = (...keys) => (key) => keys.includes(key);
const ok = (needs, ...keys) => F.satisfied(needs, allow(...keys));

console.log('\nPrivilegios: movimientos');
const income = { id: 'p1', type: 'income', amount: 500, resiId: 'u1', updated_at: T1 };
// Un pago nuevo lleva la fecha de su registro (date = created_at, como lo guarda OIKOS)
const incomeNew = { ...income, date: T1, created_at: T1 };
equal('registrar un pago exige pagos_registrar', [ok(F.movementNeeds(incomeNew, null), 'finanzas.pagos_registrar'), ok(F.movementNeeds(incomeNew, null), 'finanzas.egresos_registrar')], [true, false]);
// Privilegio de gerente (2026-11-18): un pago con otra fecha que la de su registro exige ademas cambiar la fecha
const backdated = { ...incomeNew, date: '2026-10-15T18:00:00.000Z' };
equal('un pago con otra fecha que la de su registro exige ademas cambiar la fecha (pagos_fecha)', [ok(F.movementNeeds(backdated, null), 'finanzas.pagos_registrar'), ok(F.movementNeeds(backdated, null), 'finanzas.pagos_registrar', 'finanzas.pagos_fecha'), ok(F.movementNeeds(backdated, null), 'finanzas.pagos_fecha')], [false, true, false]);
equal('hasta 10 minutos de diferencia con su registro es la misma fecha; sin fecha o sin registro, la pide', [F.paymentDateMoved({ date: '2026-11-18T10:09:00.000Z', created_at: '2026-11-18T10:00:00.000Z' }), F.paymentDateMoved({ date: '2026-11-18T10:11:00.000Z', created_at: '2026-11-18T10:00:00.000Z' }), F.paymentDateMoved({ date: T1 }), F.paymentDateMoved({ created_at: T1 })], [false, true, true, true]);
// 2026-12-09: un pago registrado pasada la medianoche con el formulario abierto desde antes salia con la fecha de ayer y,
// sin el privilegio de cambiar la fecha, se descartaba al subir (Delco II y La Perla). Ya no se descarta: se rescata.
const midnight = { id: 'p9', type: 'income', amount: 350, resiId: 'u1', concept: 'Cuota', receiptNum: 'ER0187', docNum: 'B-77', receiptImg: 'data:image/jpeg;base64,AAAA', date: '2026-12-03T18:00:00.000Z', created_at: '2026-12-04T06:00:03.000Z', updated_at: '2026-12-04T06:00:03.000Z' };
const cashier = allow('finanzas.pagos_registrar');
const rescued = F.salvagePayment(midnight, cashier);
equal('un pago con la fecha de ayer, de quien no puede cambiar la fecha, se rescata con la fecha de su registro', [rescued && rescued.date, rescued && rescued.dateAsked, rescued && rescued.amount, rescued && rescued.receiptNum, ok(F.movementNeeds(rescued, null), 'finanzas.pagos_registrar')], [midnight.created_at, midnight.date, 350, 'ER0187', true]);
equal('el pago original no se modifica (los registros guardados nunca cambian)', [midnight.date, 'dateAsked' in midnight], ['2026-12-03T18:00:00.000Z', false]);
equal('no hay nada que rescatar: sin registrar pagos, con la fecha bien, un gasto, un ajuste de saldo o sin su registro', [F.salvagePayment(midnight, allow()), F.salvagePayment(incomeNew, cashier), F.salvagePayment({ ...midnight, type: 'expense' }, cashier), F.salvagePayment({ ...midnight, saldoAjuste: true }, allow('finanzas.pagos_registrar', 'finanzas.saldos_ajustar')), F.salvagePayment({ ...midnight, created_at: undefined }, cashier)], [null, null, null, null, null]);
const told = F.describeItem('transactions', midnight, null, F.movementNeeds(midnight, null), cashier);
equal('lo que no se guardo se describe sin la foto: que era y que privilegio falto', [told.id, told.isNew, told.type, told.amount, told.resiId, told.receiptNum, told.docNum, told.missing, told.forbidden, told.annul, 'receiptImg' in told], ['p9', true, 'income', 350, 'u1', 'ER0187', 'B-77', [['finanzas.pagos_fecha']], false, false, false]);
const toldAnnul = F.describeItem('transactions', { ...income, deleted: true, updated_at: T2 }, income, F.movementNeeds({ ...income, deleted: true, updated_at: T2 }, income), cashier);
equal('una anulacion sin privilegio se describe como anulacion', [toldAnnul.annul, toldAnnul.isNew, toldAnnul.missing], [true, false, [['finanzas.pagos_anular']]]);
equal('un cambio que nadie puede hacer se marca como no permitido', F.describeItem('transactions', { ...income, amount: 1 }, income, F.movementNeeds({ ...income, amount: 1 }, income), cashier).forbidden, true);
equal('dinero: un pago, un gasto, un descuento de mora y una actualizacion de saldo; una cuota no', [F.isMoneyMovement({ type: 'income' }), F.isMoneyMovement({ type: 'expense' }), F.isMoneyMovement({ type: 'mora_discount' }), F.isMoneyMovement({ type: 'charge', kind: 'extra', saldoAjuste: true }), F.isMoneyMovement({ type: 'charge', kind: 'fee' }), F.isMoneyMovement(null)], [true, true, true, true, false, false]);
const expense = { id: 'e1', type: 'expense', amount: 90, concept: 'Luz', updated_at: T1 };
equal('registrar un egreso exige egresos_registrar', [ok(F.movementNeeds(expense, null), 'finanzas.egresos_registrar'), ok(F.movementNeeds(expense, null), 'finanzas.pagos_registrar')], [true, false]);
equal('un movimiento nuevo en cero, negativo o con monto como texto no se sube (las reglas lo rechazan)', [ok(F.movementNeeds({ ...income, amount: 0 }, null), 'finanzas.pagos_registrar'), ok(F.movementNeeds({ ...income, amount: -5 }, null), 'finanzas.pagos_registrar'), ok(F.movementNeeds({ ...income, amount: '500' }, null), 'finanzas.pagos_registrar')], [false, false, false]);
const autoFee = { id: 'fee_u1_2026-11', type: 'charge', kind: 'fee', period: '2026-11', auto: true, amount: 300, resiId: 'u1', updated_at: T1 };
equal('la cuota automatica exige cuota del mes', [ok(F.movementNeeds(autoFee, null), 'finanzas.cuotas_mes'), ok(F.movementNeeds(autoFee, null), 'finanzas.cuotas_meses', 'finanzas.cargos_crear')], [true, false]);
const manualFee = { ...autoFee, auto: false, manual: true };
equal('la cuota manual la cobra cualquiera de las tres vias', [ok(F.movementNeeds(manualFee, null), 'finanzas.cuotas_mes'), ok(F.movementNeeds(manualFee, null), 'finanzas.cuotas_meses'), ok(F.movementNeeds(manualFee, null), 'finanzas.cargos_crear'), ok(F.movementNeeds(manualFee, null), 'finanzas.pagos_registrar')], [true, true, true, false]);
const extraCharge = { id: 'c1', type: 'charge', kind: 'extra', amount: 100, concept: 'Multa', resiId: 'u1', updated_at: T1 };
equal('un cargo especial exige cargos_crear', [ok(F.movementNeeds(extraCharge, null), 'finanzas.cargos_crear'), ok(F.movementNeeds(extraCharge, null), 'finanzas.cuotas_mes')], [true, false]);
// Descuento de mora (pedido del dueno el 2026-11-18): lo sube solo quien puede descontar mora, y anularlo pide lo mismo
const moraDiscount = { id: 'd1', type: 'mora_discount', amount: 76.8, resiId: 'u1', moraItems: [{ id: 'f10', amount: 76.8 }], reason: 'Acuerdo', byId: 'admin1', updated_at: T1 };
equal('un descuento de mora exige descontar mora (no lo da registrar pagos)', [ok(F.movementNeeds(moraDiscount, null), 'finanzas.mora_descontar'), ok(F.movementNeeds(moraDiscount, null), 'finanzas.pagos_registrar', 'finanzas.cargos_crear', 'finanzas.cargos_anular')], [true, false]);
equal('anular un descuento de mora exige descontar mora (deshacer no lo anula, como a un pago)', [ok(F.movementNeeds({ ...moraDiscount, created_at: '2026-01-01T10:00:00.000Z', deleted: true, deleted_at: T2, deleted_reason: 'error', updated_at: T2 }, { ...moraDiscount, created_at: '2026-01-01T10:00:00.000Z' }), 'finanzas.mora_descontar'), ok(F.movementNeeds({ ...moraDiscount, created_at: '2026-01-01T10:00:00.000Z', deleted: true, deleted_at: T2, deleted_reason: 'error', updated_at: T2 }, { ...moraDiscount, created_at: '2026-01-01T10:00:00.000Z' }), 'finanzas.pagos_anular', 'finanzas.cargos_anular')], [true, false]);
equal('un tipo desconocido no se acepta', ok(F.movementNeeds({ id: 'x', type: 'otro' }, null), 'finanzas.pagos_registrar', 'finanzas.cargos_crear'), false);
// Actualizar saldo (2026-11-27): un ajuste que baja lo que debe (pago que no es dinero) o lo sube (cargo especial) solo con su privilegio
const adjDown = { id: 'aj1', type: 'income', amount: 492.22, resiId: 'u1', saldoAjuste: true, reason: 'Saldo segun la hoja de la administracion anterior', respaldoIds: ['r1'], byId: 'admin1', created_at: '2026-01-01T10:00:00.000Z', updated_at: T1 };
const adjUp = { ...adjDown, id: 'aj2', type: 'charge', kind: 'extra' };
equal('un ajuste de saldo exige actualizar saldos (no lo dan registrar pagos ni crear cargos)', [ok(F.movementNeeds(adjDown, null), 'finanzas.saldos_ajustar'), ok(F.movementNeeds(adjUp, null), 'finanzas.saldos_ajustar'), ok(F.movementNeeds(adjDown, null), 'finanzas.pagos_registrar', 'finanzas.pagos_fecha'), ok(F.movementNeeds(adjUp, null), 'finanzas.cargos_crear')], [true, true, false, false]);
equal('anular o devolver un ajuste exige actualizar saldos (ni anular pagos o cargos ni deshacer, aunque sea reciente)', [ok(F.movementNeeds(annulledAdj(adjDown), adjDown), 'finanzas.saldos_ajustar'), ok(F.movementNeeds(annulledAdj(adjDown), adjDown), 'finanzas.pagos_anular'), ok(F.movementNeeds(annulledAdj({ ...adjUp, created_at: new Date().toISOString() }), { ...adjUp, created_at: new Date().toISOString() }), 'finanzas.cargos_anular', 'finanzas.deshacer'), ok(F.movementNeeds({ ...adjUp, updated_at: T2 }, annulledAdj(adjUp)), 'finanzas.saldos_ajustar'), ok(F.movementNeeds({ ...adjUp, updated_at: T2 }, annulledAdj(adjUp)), 'finanzas.deshacer')], [true, false, false, true, false]);
const annulled = (tx, extra = {}) => ({ ...tx, deleted: true, deleted_at: T2, deleted_reason: 'error', updated_at: T2, ...extra });
function annulledAdj(tx) { return { ...tx, deleted: true, deleted_at: T2, deleted_reason: 'error', updated_at: T2 }; }
const hoy = new Date().toISOString();
const reciente = { ...income, created_at: hoy };
// Anular pagos y egresos es privilegio de gerente: "deshacer" ya no los anula, ni recientes (2026-11-18)
equal('anular un pago exige anular pagos (deshacer ya no alcanza, aunque sea reciente)', [ok(F.movementNeeds(annulled(reciente), reciente), 'finanzas.pagos_anular'), ok(F.movementNeeds(annulled(reciente), reciente), 'finanzas.deshacer'), ok(F.movementNeeds(annulled(reciente), reciente), 'finanzas.egresos_anular', 'finanzas.cargos_anular')], [true, false, false]);
const cargoReciente = { ...extraCharge, created_at: hoy };
// Quien anula (2026-12-04): deleted_by y deleted_by_name viajan con la anulacion y piden lo mismo que anularlo
equal('anular con quien lo anulo pide anular pagos o anular egresos segun el tipo (no otra cosa)', [
    ok(F.movementNeeds(annulled(reciente, { deleted_by: 'u-ana', deleted_by_name: 'Ana' }), reciente), 'finanzas.pagos_anular'),
    ok(F.movementNeeds(annulled(reciente, { deleted_by: 'u-ana', deleted_by_name: 'Ana' }), reciente), 'finanzas.egresos_anular'),
    ok(F.movementNeeds(annulled(expense, { deleted_by: 'u-ana', deleted_by_name: 'Ana' }), expense), 'finanzas.egresos_anular'),
    F.changedData(annulled(reciente, { deleted_by: 'u-ana', deleted_by_name: 'Ana' }), reciente).deleted_by
], [true, false, true, 'u-ana']);
equal('deshacer si quita el alta de un cargo reciente', [ok(F.movementNeeds(annulled(cargoReciente), cargoReciente), 'finanzas.deshacer'), ok(F.movementNeeds(annulled({ ...expense, created_at: hoy }), { ...expense, created_at: hoy }), 'finanzas.deshacer')], [true, false]);
const viejo = { ...income, created_at: '2026-01-01T10:00:00.000Z' };
equal('deshacer no anula un movimiento viejo (pasaron mas de 2 horas)', [ok(F.movementNeeds(annulled(viejo), viejo), 'finanzas.deshacer'), ok(F.movementNeeds(annulled(viejo), viejo), 'finanzas.pagos_anular')], [false, true]);
equal('deshacer sin fecha de alta no anula (los movimientos sin created_at no son recientes)', ok(F.movementNeeds(annulled(income), income), 'finanzas.deshacer'), false);
equal('la ventana de deshacer se mide con la hora dada', [ok(F.movementNeeds(annulled(cargoReciente), cargoReciente, Date.parse(hoy) + 60 * 60 * 1000), 'finanzas.deshacer'), ok(F.movementNeeds(annulled(cargoReciente), cargoReciente, Date.parse(hoy) + 3 * 60 * 60 * 1000), 'finanzas.deshacer')], [true, false]);
equal('anular un egreso exige su propio privilegio', [ok(F.movementNeeds(annulled(expense), expense), 'finanzas.egresos_anular'), ok(F.movementNeeds(annulled(expense), expense), 'finanzas.pagos_anular', 'finanzas.cargos_anular')], [true, false]);
equal('anular un cargo especial exige anular cargos', [ok(F.movementNeeds(annulled(extraCharge), extraCharge), 'finanzas.cargos_anular'), ok(F.movementNeeds(annulled(extraCharge), extraCharge), 'finanzas.cuotas_corregir', 'finanzas.pagos_anular')], [true, false]);
equal('corregir cuotas duplicadas alcanza para anular una cuota', ok(F.movementNeeds(annulled(autoFee), autoFee), 'finanzas.cuotas_corregir'), true);
const anuladoHoy = { ...income, deleted: true, deleted_at: hoy, deleted_reason: 'x', updated_at: hoy };
equal('devolver una anulacion reciente es deshacer', [ok(F.movementNeeds(income, anuladoHoy), 'finanzas.deshacer'), ok(F.movementNeeds(income, anuladoHoy), 'finanzas.pagos_anular')], [true, false]);
equal('una anulacion vieja ya no se devuelve', ok(F.movementNeeds(income, annulled(income)), 'finanzas.deshacer'), false);
equal('cambiar el monto de un movimiento no lo permite nadie', ok(F.movementNeeds({ ...income, amount: 5000, updated_at: T2 }, income), 'finanzas.deshacer', 'finanzas.pagos_registrar', 'finanzas.pagos_anular'), false);
equal('solo la fecha de modificacion no pide nada', F.movementNeeds({ ...income, updated_at: T2 }, income), []);
const legacyCharge = { id: 'old', type: 'charge', amount: 100, concept: 'Cuota - Enero 2026', updated_at: T1 };
equal('migrar periodo y tipo de un cargo viejo no pide nada', F.movementNeeds({ ...legacyCharge, period: '2026-01', kind: 'fee', updated_at: T2 }, legacyCharge), []);
equal('reasignar el periodo de una cuota que ya lo tiene no lo permite nadie', ok(F.movementNeeds({ ...autoFee, period: '2026-05', updated_at: T2 }, autoFee), 'finanzas.deshacer', 'finanzas.cuotas_corregir', 'finanzas.pagos_registrar'), false);

console.log('\nPrivilegios: residentes');
const resNow = { id: 'u1', name: 'Ana', unit: 'Casa 1', contact: '+50255555678', dpi: '111', status: 'active', feeFrom: '2026-11', createdAt: T1, updated_at: T1 };
equal('registrar un residente nuevo exige residentes_crear y crear usuarios (crea al vecino)', [ok(F.residentNeeds(resNow, null, false), 'finanzas.residentes_crear', 'usuarios.crear'), ok(F.residentNeeds(resNow, null, false), 'finanzas.residentes_crear'), ok(F.residentNeeds(resNow, null, false), 'finanzas.residentes_editar', 'usuarios.crear')], [true, false, false]);
equal('cambiar el DPI exige residentes_editar', [ok(F.residentNeeds({ ...resNow, dpi: '222', updated_at: T2 }, resNow, true), 'finanzas.residentes_editar'), ok(F.residentNeeds({ ...resNow, dpi: '222', updated_at: T2 }, resNow, true), 'finanzas.residentes_finiquitar')], [true, false]);
// El nombre es ademas privilegio de gerente (usuarios.vecinos_nombre, 2026-11-18); la casa y el telefono no
equal('cambiar el nombre (vive en SISDEL) exige residentes_editar, editar usuarios y cambiar el nombre de los residentes', [ok(F.residentNeeds({ ...resNow, name: 'Ana M.', updated_at: T2 }, resNow, true), 'finanzas.residentes_editar', 'usuarios.editar', 'usuarios.vecinos_nombre'), ok(F.residentNeeds({ ...resNow, name: 'Ana M.', updated_at: T2 }, resNow, true), 'finanzas.residentes_editar', 'usuarios.editar'), ok(F.residentNeeds({ ...resNow, name: 'Ana M.', updated_at: T2 }, resNow, true), 'finanzas.residentes_editar'), ok(F.residentNeeds({ ...resNow, name: 'Ana M.', updated_at: T2 }, resNow, true), 'finanzas.residentes_finiquitar')], [true, false, false, false]);
equal('cambiar la casa o el telefono no pide cambiar el nombre', [ok(F.residentNeeds({ ...resNow, unit: 'Casa 2', updated_at: T2 }, resNow, true), 'finanzas.residentes_editar', 'usuarios.editar'), ok(F.residentNeeds({ ...resNow, contact: '+50255550000', updated_at: T2 }, resNow, true), 'finanzas.residentes_editar', 'usuarios.editar')], [true, true]);
equal('cambiar solo el DPI no exige editar usuarios', ok(F.residentNeeds({ ...resNow, dpi: '333', updated_at: T2 }, resNow, true), 'finanzas.residentes_editar'), true);
// Edicion LIMITADA (2026-12-11): solo el telefono, el NIT, el tipo (lote o casa) y el Airbnb, sin la edicion total ni editar usuarios
{
    const lim = (next) => ok(F.residentNeeds({ ...resNow, ...next, updated_at: T2 }, resNow, true), 'finanzas.residentes_editar_limitado');
    equal('la edicion limitada basta para el telefono, el NIT (con su ownerGroup), el tipo y el Airbnb con su encargado', [
        lim({ contact: '+50255550000' }), lim({ nit: '1234567K', ownerGroup: 'nit:1234567K' }), lim({ unitType: 'casa' }), lim({ airbnb: true, airbnbHost: 'Pedro', airbnbPhone: '5555 0000' }),
        lim({ contact: '+50255550000', nit: '123', ownerGroup: 'nit:123', unitType: 'lote' })], [true, true, true, true, true]);
    equal('la edicion limitada NO cambia el nombre, el lote, la fase, el correo, el propietario, la direccion, el DPI, las observaciones ni el agua', [
        lim({ name: 'Otra' }), lim({ unit: 'Casa 9' }), lim({ fase: '2' }), lim({ email: 'x@y.com' }), lim({ propietario: 'Otro' }), lim({ direccion: 'Zona 1' }),
        lim({ dpi: '999' }), lim({ notes: 'x' }), lim({ waterUnits: 1 }), lim({ nit: '123', dpi: '999' }), lim({ contact: '+50255550000', unit: 'Casa 9' })], [false, false, false, false, false, false, false, false, false, false, false]);
    equal('ni finiquita ni elimina', [lim({ status: 'closed', closedAt: T2 }), lim({ deleted: true })], [false, false]);
    equal('la edicion total sigue igual: el telefono pide editar residentes y editar usuarios; el NIT, editar residentes', [
        ok(F.residentNeeds({ ...resNow, contact: '+50255550000', updated_at: T2 }, resNow, true), 'finanzas.residentes_editar', 'usuarios.editar'),
        ok(F.residentNeeds({ ...resNow, contact: '+50255550000', updated_at: T2 }, resNow, true), 'finanzas.residentes_editar'),
        ok(F.residentNeeds({ ...resNow, nit: '123', updated_at: T2 }, resNow, true), 'finanzas.residentes_editar')], [true, false, true]);
    equal('un residente nuevo sigue pidiendo registrar residentes (la limitada no crea)', ok(F.residentNeeds(resNow, null, false), 'finanzas.residentes_editar_limitado'), false);
}

console.log('\nEscrituras por campo y vecinos eliminados');
equal('changedFields: solo lo que cambio mas id y sello', F.changedFields({ id: '1', a: 1, b: 2, updated_at: T2 }, { id: '1', a: 1, b: 1, updated_at: T1 }).sort(), ['b', 'id', 'updated_at']);
equal('pick toma solo esas claves', F.pick({ id: '1', a: 1, b: 2, c: 3 }, ['b', 'id', 'z']), { b: 2, id: '1' });
equal('un finiquito de otro equipo no se pisa: el "toque" de este equipo solo sube el sello', F.changedFields({ id: 'u1', status: 'active', dpi: '1', updated_at: T2 }, { id: 'u1', status: 'active', dpi: '1', updated_at: T1 }).sort(), ['id', 'updated_at']);
equal('un residente local que la nube ya conocio y ya no esta se descarta (lo eliminaron)', F.dropResurrected([{ id: 'u-viejo' }, { id: 'u-nuevo' }, { id: 'u-ana' }], cloudMap([{ id: 'u-ana' }]), new Set(['u-viejo', 'u-ana'])).map((r) => r.id), ['u-nuevo', 'u-ana']);
equal('sin memoria de la nube, lo local-solo se conserva', F.dropResurrected([{ id: 'u-x' }], cloudMap([]), new Set()).map((r) => r.id), ['u-x']);
const closed = { ...resNow, status: 'closed', closedAt: T2, closeReason: 'Mudanza', closeNotes: '', updated_at: T2 };
equal('finiquitar exige residentes_finiquitar y no residentes_editar', [ok(F.residentNeeds(closed, resNow, true), 'finanzas.residentes_finiquitar'), ok(F.residentNeeds(closed, resNow, true), 'finanzas.residentes_editar')], [true, false]);
const reactivated = { ...closed, status: 'active', reactivatedAt: T2, feeFrom: '2026-12', updated_at: T2 };
equal('reactivar tambien es de finiquitar', ok(F.residentNeeds(reactivated, closed, true), 'finanzas.residentes_finiquitar'), true);
equal('eliminar un residente exige residentes_eliminar', [ok(F.residentNeeds({ ...resNow, deleted: true, updated_at: T2 }, resNow, true), 'finanzas.residentes_eliminar'), ok(F.residentNeeds({ ...resNow, deleted: true, updated_at: T2 }, resNow, true), 'finanzas.residentes_editar')], [true, false]);
equal('solo la fecha de modificacion no pide nada', F.residentNeeds({ ...resNow, updated_at: T2 }, resNow, true), []);
equal('el saldo no cuenta como cambio', F.residentNeeds({ ...resNow, balance: -300 }, resNow, true), []);

console.log('\nPrivilegios: configuracion');
const settingsNow = { currency: 'GTQ', lang: 'es', name: 'Condo', theme: 'light', fee: 300, chargeDay: 1, graceDays: 5, feeMode: 'manual', chargedMonths: [], updated_at: T1 };
equal('cambiar la cuota exige config_cuota', [ok(F.settingsNeeds({ ...settingsNow, fee: 350, updated_at: T2 }, settingsNow), 'finanzas.config_cuota'), ok(F.settingsNeeds({ ...settingsNow, fee: 350, updated_at: T2 }, settingsNow), 'finanzas.config_general')], [true, false]);
equal('cambiar el desglose de la cuota exige config_cuota', [ok(F.settingsNeeds({ ...settingsNow, feeBreakdown: { maintenance: 400, water: 100 }, updated_at: T2 }, settingsNow), 'finanzas.config_cuota'), ok(F.settingsNeeds({ ...settingsNow, feeBreakdown: { maintenance: 400, water: 100 }, updated_at: T2 }, settingsNow), 'finanzas.config_general', 'finanzas.config_conceptos')], [true, false]);
equal('cambiar el precio del agua (paja completa o media paja) exige config_cuota', [ok(F.settingsNeeds({ ...settingsNow, waterUnitPrice: 160, updated_at: T2 }, settingsNow), 'finanzas.config_cuota'), ok(F.settingsNeeds({ ...settingsNow, waterHalfPrice: 100, updated_at: T2 }, settingsNow), 'finanzas.config_cuota'), ok(F.settingsNeeds({ ...settingsNow, waterUnitPrice: 160, waterHalfPrice: 100, updated_at: T2 }, settingsNow), 'finanzas.config_general', 'finanzas.config_conceptos')], [true, true, false]);
equal('cambiar el modo de cobro tambien es de la cuota', ok(F.settingsNeeds({ ...settingsNow, feeMode: 'auto', updated_at: T2 }, settingsNow), 'finanzas.config_general'), false);
equal('guardar el mensaje de los recordatorios para todos exige config_general (y no la cuota)', [ok(F.settingsNeeds({ ...settingsNow, reminderMessages: { mora: 'Debe {saldo}', pending: 'Recuerde {saldo}' }, updated_at: T2 }, settingsNow), 'finanzas.config_general'), ok(F.settingsNeeds({ ...settingsNow, reminderMessages: { mora: 'x', pending: 'y' }, updated_at: T2 }, settingsNow), 'finanzas.config_cuota', 'finanzas.residentes_contactar')], [true, false]);
equal('cambiar moneda, idioma, nombre o tema exige config_general', [ok(F.settingsNeeds({ ...settingsNow, currency: 'USD', updated_at: T2 }, settingsNow), 'finanzas.config_general'), ok(F.settingsNeeds({ ...settingsNow, theme: 'dark', updated_at: T2 }, settingsNow), 'finanzas.config_cuota')], [true, false]);
equal('un concepto de ingresos lo puede agregar quien crea cargos', [ok(F.settingsNeeds({ ...settingsNow, customIncomeConcepts: ['Parqueo'] }, settingsNow), 'finanzas.cargos_crear'), ok(F.settingsNeeds({ ...settingsNow, customIncomeConcepts: ['Parqueo'] }, settingsNow), 'finanzas.config_conceptos'), ok(F.settingsNeeds({ ...settingsNow, customIncomeConcepts: ['Parqueo'] }, settingsNow), 'finanzas.egresos_registrar')], [true, true, false]);
equal('un concepto de egresos lo puede agregar quien registra egresos', [ok(F.settingsNeeds({ ...settingsNow, customExpenseConcepts: ['Jardin'] }, settingsNow), 'finanzas.egresos_registrar'), ok(F.settingsNeeds({ ...settingsNow, customExpenseConcepts: ['Jardin'] }, settingsNow), 'finanzas.cargos_crear')], [true, false]);
equal('el contador de recibos y los meses cobrados los mueve operar', F.settingsNeeds({ ...settingsNow, receiptCounter: 7, chargedMonths: ['2026-11'], updated_at: T2 }, settingsNow), []);
equal('una clave desconocida se trata como configuracion general', ok(F.settingsNeeds({ ...settingsNow, nueva: 1 }, settingsNow), 'finanzas.config_conceptos'), false);
equal('la primera configuracion de un condominio no pide nada', F.settingsNeeds(settingsNow, null), []);
equal('claves cambiadas: ignora undefined frente a null', F.changedKeys({ a: undefined, b: 1 }, { a: null, b: 1 }), []);

// Corregir a que se aplico un pago (2026-12-11): solo el reparto y el rastro, con el privilegio de gerente finanzas.pagos_aplicar
{
    const fixEntry = { at: T2, by: 'u-ana', byName: 'Ana', reason: 'El vecino pago noviembre', before: { alloc: null, allocTo: null }, after: { alloc: { fee: 350 }, allocTo: ['c1'] } };
    const fixed = { ...income, alloc: { fee: income.amount }, allocTo: ['c1'], allocFix: [fixEntry], updated_at: T2 };
    equal('corregir a que se aplico un pago pide "Corregir a que se aplico un pago" (ni anular pagos ni deshacer)', [ok(F.movementNeeds(fixed, income), 'finanzas.pagos_aplicar'), ok(F.movementNeeds(fixed, income), 'finanzas.pagos_anular', 'finanzas.deshacer', 'finanzas.pagos_registrar')], [true, false]);
    equal('cambiar el reparto sin dejar el rastro (allocFix) o junto con el monto no se permite a nadie', [ok(F.movementNeeds({ ...income, alloc: { fee: income.amount }, allocTo: ['c1'], updated_at: T2 }, income), 'finanzas.pagos_aplicar'), ok(F.movementNeeds({ ...fixed, amount: income.amount + 1 }, income), 'finanzas.pagos_aplicar')], [false, false]);
    equal('un pago anulado no se corrige', ok(F.movementNeeds({ ...fixed, deleted: true }, { ...income, deleted: true }), 'finanzas.pagos_aplicar'), false);
    const sync = require('node:fs').readFileSync(new URL('../finanzas-sync.js', import.meta.url), 'utf8');
    equal('el reparto corregido se sube REEMPLAZANDO el campo (mergeFields), no mezclado con el de antes', /prev && data\.alloc !== undefined \? \{ mergeFields: Object\.keys\(data\) \} : \{ merge: true \}/.test(sync), true);
}

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) failures.forEach((f) => console.log(`  - ${f}`));
process.exit(failures.length ? 1 : 0);
