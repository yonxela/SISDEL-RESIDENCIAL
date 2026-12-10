// Pruebas del recibo de la SAT de un pago (finanzas/sisdel-recibo.js) con el motor de mora de verdad: sin emuladores.
// Uso: node test-finanzas-recibo.mjs (tambien corre con npm test). Datos inventados.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const R = require('../finanzas/sisdel-recibo.js');
const P = require('../finanzas/sisdel-pago.js');
const M = require('../finanzas/sisdel-mora.js');
const D = require('../functions/src/fel/digifact.js');

let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, value) => equal(name, !!value, true);

// Un condominio con mora del 3 % al mes, 5 dias de plazo y primero la cuota (como La Perla)
const RULES = { moraRules: [{ from: '2026-01-01', percent: 3, graceDays: 5, payFirst: 'fee' }] };
const fee = (period, extra) => ({ id: `fee_${period}`, type: 'charge', kind: 'fee', resiId: 'r1', period, amount: 380, date: `${period}-01`, breakdown: { maintenance: 300, water: 80 }, concept: 'Cuota', ...extra });
const pay = (id, amount, date, extra) => ({ id, type: 'income', resiId: 'r1', amount, date, concept: 'Pago', ...extra });
const charge = (id, amount, date, concept, extra) => ({ id, type: 'charge', kind: 'extra', resiId: 'r1', amount, date, concept, ...extra });
const TODAY = '2026-12-10';
const brief = (list) => list.map((l) => [l.description, l.qty, l.price]);
const linesOf = (payment, txs, settings = RULES, opts) => R.lines(R.paidBy(payment, txs, settings, M), { concept: payment.concept, amount: payment.amount, ...opts });

console.log('\nLos meses como van en el documento');
equal('un mes', R.monthsLabel(['2026-10']), 'octubre 2026');
equal('dos meses', R.monthsLabel(['2026-10', '2026-11']), 'octubre y noviembre 2026');
equal('tres o mas seguidos: de ... a ... (como el recibo de La Perla)', R.monthsLabel(['2026-10', '2026-11', '2026-12']), 'octubre a diciembre 2026');
equal('cruzando el ano', R.monthsLabel(['2025-11', '2025-12', '2026-01', '2026-02']), 'noviembre 2025 a febrero 2026');
equal('con huecos, cada tramo aparte', R.monthsLabel(['2026-03', '2026-09', '2026-10', '2026-11']), 'marzo 2026 y septiembre a noviembre 2026');
equal('desordenados y repetidos', R.monthsLabel(['2026-11', '2026-09', '2026-10', '2026-09']), 'septiembre a noviembre 2026');
equal('sin meses o con basura', [R.monthsLabel([]), R.monthsLabel(null), R.monthsLabel(['x', '2026-13'])], ['', '', '']);

console.log('\nUn pago que cubre varias cuotas y su mora (el recibo de La Perla)');
{
    const debts = [fee('2026-09'), fee('2026-10'), fee('2026-11'), fee('2026-12')];
    const owed = M.stateOf('r1', debts, RULES, TODAY);
    equal('debe cuatro cuotas y la mora de las tres vencidas', [owed.capital, owed.mora], [1520, 68.4]);
    const p = pay('p1', 1588.4, TODAY);
    const txs = debts.concat([p]);
    const paid = R.paidBy(p, txs, RULES, M);
    equal('lo cubierto suma el pago al centavo: cuotas, mora y nada a favor', [paid.exact, paid.capital, paid.mora, paid.credit, paid.amount], [true, 152000, 6840, 0, 158840]);
    equal('cada cuota con lo que se le pago y su mora', paid.rows.map((r) => [r.period, r.capitalPaid, r.capitalLeft, r.moraPaid]), [['2026-09', 38000, 0, 3420], ['2026-10', 38000, 0, 2280], ['2026-11', 38000, 0, 1140], ['2026-12', 38000, 0, 0]]);
    const lines = R.lines(paid, { concept: p.concept });
    equal('las cuotas en una linea por cantidad y la mora como "Gastos administrativos"', brief(lines), [['Cuota de mantenimiento y agua - septiembre a diciembre 2026', 4, 380], ['Gastos administrativos', 1, 68.4]]);
    yes('ninguna linea nombra la mora', lines.every((l) => !/mora/i.test(l.description)));
    equal('el total de las lineas es el pago', R.total(lines), 1588.4);
    equal('todas las lineas son servicios', lines.map((l) => l.type), ['Servicio', 'Servicio']);
    equal('el servidor arma el mismo total con esas lineas', D.grandTotal(D.normalizeItems(lines)), 1588.4);
    equal('otro texto para la mora', brief(R.lines(paid, { moraText: '  Gastos   de cobranza ' }))[1], ['Gastos de cobranza', 1, 68.4]);
}

console.log('\nAbonos, complementos y pagos que se reparten solos');
{
    const debts = [fee('2026-09'), fee('2026-10'), fee('2026-11')];
    // Primero la cuota: 500 pagan septiembre completa y 120 de octubre; la mora queda pendiente
    const p1 = pay('p1', 500, '2026-12-10');
    const p2 = pay('p2', 260, '2026-12-11');
    const p3 = pay('p3', 1000, '2026-12-12');
    const txs = debts.concat([p1, p2, p3]);
    equal('un pago que no alcanza: la cuota completa y un abono a la siguiente, sin mora', brief(linesOf(p1, txs)), [['Cuota de mantenimiento y agua - septiembre 2026', 1, 380], ['Abono a cuota de mantenimiento y agua - octubre 2026', 1, 120]]);
    equal('el siguiente pago completa esa cuota', brief(linesOf(p2, txs)), [['Complemento de cuota de mantenimiento y agua - octubre 2026', 1, 260]]);
    const paid3 = R.paidBy(p3, txs, RULES, M);
    equal('el tercero paga noviembre, toda la mora y deja saldo a favor', [paid3.capital, paid3.mora, paid3.credit, paid3.exact], [38000, 6840, 55160, true]);
    equal('y su recibo: la cuota, los gastos administrativos y el anticipo', brief(R.lines(paid3)), [['Cuota de mantenimiento y agua - noviembre 2026', 1, 380], ['Gastos administrativos', 1, 68.4], ['Anticipo de cuotas de mantenimiento', 1, 551.6]]);
    // Lo que se registre despues no cambia lo que cubrio un pago viejo
    const later = txs.concat([fee('2026-12'), pay('p4', 50, '2026-12-20')]);
    equal('un pago viejo se arma igual aunque despues haya mas movimientos', brief(linesOf(p1, later)), brief(linesOf(p1, txs)));
    // Dos pagos el mismo dia: cada uno cubre lo suyo, en el orden de la lista
    const a = pay('a', 380, '2026-12-10');
    const b = pay('b', 380, '2026-12-10');
    const same = debts.concat([a, b]);
    equal('dos pagos el mismo dia: el primero paga septiembre y el segundo octubre', [brief(linesOf(a, same)), brief(linesOf(b, same))], [[['Cuota de mantenimiento y agua - septiembre 2026', 1, 380]], [['Cuota de mantenimiento y agua - octubre 2026', 1, 380]]]);
    // Sin deudas: todo queda a favor
    equal('un pago sin nada que deba es un anticipo', brief(linesOf(pay('solo', 700, TODAY), [pay('solo', 700, TODAY)])), [['Anticipo de cuotas de mantenimiento', 1, 700]]);
    equal('otro texto para el anticipo', brief(linesOf(pay('solo', 700, TODAY), [pay('solo', 700, TODAY)], RULES, { creditText: 'Anticipo de cuotas - enero y febrero 2027' })), [['Anticipo de cuotas - enero y febrero 2027', 1, 700]]);
}

console.log('\nUn pago dirigido desde los meses pendientes');
{
    const debts = [fee('2026-09'), fee('2026-10'), fee('2026-11'), fee('2026-12')];
    const st = M.stateOf('r1', debts, RULES, TODAY);
    const sel = P.select(P.pendingItems(st, debts, M), 2);
    const p = pay('dir', sel.amount, TODAY, { alloc: sel.alloc, concept: P.concept(sel) });
    const txs = debts.concat([p]);
    const paid = R.paidBy(p, txs, RULES, M);
    equal('paga exactamente las dos cuotas marcadas y su mora', [paid.rows.map((r) => r.period), paid.capital, paid.mora, paid.credit, paid.exact], [['2026-09', '2026-10'], 76000, 5700, 0, true]);
    equal('y el recibo lo dice asi', brief(R.lines(paid)), [['Cuota de mantenimiento y agua - septiembre y octubre 2026', 2, 380], ['Gastos administrativos', 1, 57]]);
}

console.log('\nCuotas de distinto monto, sin desglose y cargos que no son cuota');
{
    const debts = [
        fee('2026-08', { amount: 300, breakdown: { maintenance: 300 } }), fee('2026-09'), fee('2026-10'),
        fee('2026-11', { breakdown: undefined, amount: 350 }),
        charge('m1', 25, '2026-10-15', 'Pago de marbetes'), charge('m2', 25, '2026-10-16', 'Pago de marbetes'), charge('multa', 150, '2026-11-20', 'Multa   por ruido')
    ];
    const NONE = {}; // un condominio sin mora (Delco II)
    const p = pay('p', 300 + 380 + 380 + 25 + 25 + 350 + 100, TODAY);
    const txs = debts.concat([p]);
    equal('cada monto y cada juego de conceptos en su linea; los cargos iguales juntos; el que no se pago entero, como abono', brief(linesOf(p, txs, NONE)), [
        ['Cuota de mantenimiento - agosto 2026', 1, 300], ['Cuota de mantenimiento y agua - septiembre y octubre 2026', 2, 380],
        ['Pago de marbetes', 2, 25], ['Cuota de mantenimiento - noviembre 2026', 1, 350], ['Abono a multa por ruido', 1, 100]
    ]);
    equal('sin regla de mora no hay linea de gastos administrativos', linesOf(p, txs, NONE).some((l) => l.description === R.MORA_TEXT), false);
    // La mora cargada como movimiento (de otro sistema) tambien va como gastos administrativos
    const fixed = [fee('2026-11'), { id: 'mf', type: 'charge', resiId: 'r1', amount: 40, date: '2026-11-30', concept: 'Mora anterior', moraFixed: true }];
    const pf = pay('pf', 420, '2026-12-02');
    equal('la mora cargada de otro sistema tampoco se nombra', brief(linesOf(pf, fixed.concat([pf]))), [['Cuota de mantenimiento y agua - noviembre 2026', 1, 380], ['Gastos administrativos', 1, 40]]);
    equal('los nombres de los conceptos', [R.feeName(['maintenance', 'water', 'garbage']), R.feeName([]), R.feeName(['electricity', 'other'])], ['Cuota de mantenimiento, agua y recolección de basura', 'Cuota de mantenimiento', 'Cuota de electricidad y otros servicios']);
}

console.log('\nLo que no es un pago de un residente');
{
    const other = { id: 'x', type: 'income', amount: 500, date: TODAY, concept: 'Alquiler del  salón' };
    equal('un ingreso sin residente no se desglosa', R.paidBy(other, [other], RULES, M), null);
    equal('y su recibo lleva una sola linea con su concepto', brief(R.lines(null, { concept: other.concept, amount: other.amount })), [['Alquiler del salón', 1, 500]]);
    equal('un pago anulado no tiene recibo', R.paidBy(pay('del', 100, TODAY, { deleted: true }), [], RULES, M), null);
    equal('un cargo no es un pago', R.paidBy(fee('2026-10'), [fee('2026-10')], RULES, M), null);
    equal('sin concepto ni monto no hay lineas', [R.lines(null, {}), brief(R.lines(null, { amount: 10 }))], [[], [['Pago', 1, 10]]]);
    equal('si lo cubierto no sumara el pago, una sola linea con el concepto', brief(R.lines({ exact: false, amount: 12345, rows: [], capital: 0, mora: 0, credit: 0 }, { concept: 'Pago de cuota' })), [['Pago de cuota', 1, 123.45]]);
}

console.log('\nHistorias al azar: lo cubierto por cada pago siempre suma el pago');
{
    let seed = 20261204;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    let checked = 0;
    let bad = null;
    for (let h = 0; h < 400 && !bad; h++) {
        const txs = [];
        const settings = rnd() < 0.8 ? { moraRules: [{ from: '2026-01-01', percent: pick([2, 3, 5]), graceDays: 5, payFirst: pick(['fee', 'mora']) }] } : {};
        for (let m = 1; m <= 11; m++) {
            const period = `2026-${String(m).padStart(2, '0')}`;
            if (rnd() < 0.85) txs.push(rnd() < 0.7 ? fee(period) : fee(period, { breakdown: undefined, amount: pick([250, 300, 350]) }));
            if (rnd() < 0.2) txs.push(charge(`c${h}_${m}`, pick([25, 60, 150.5]), `${period}-${pick(['05', '15', '28'])}`, pick(['Pago de marbetes', 'Multa'])));
            const n = Math.floor(rnd() * 3);
            for (let k = 0; k < n; k++) {
                const date = `${period}-${pick(['03', '06', '06', '17', '28'])}`;
                const directed = rnd() < 0.3;
                if (directed) {
                    const own = txs.slice();
                    const items = P.pendingItems(M.stateOf('r1', own, settings, date), own, M);
                    const sel = P.select(items, 1 + Math.floor(rnd() * 3), { withMora: rnd() < 0.7 });
                    if (sel.amount > 0) { txs.push(pay(`p${h}_${m}_${k}`, sel.amount, date, { alloc: sel.alloc })); continue; }
                }
                txs.push(pay(`p${h}_${m}_${k}`, pick([50, 120.75, 380, 400, 760, 1000, 33.33]), date));
            }
        }
        txs.filter((t) => t.type === 'income').forEach((p) => {
            if (bad) return;
            const paid = R.paidBy(p, txs, settings, M);
            const lines = R.lines(paid, { concept: 'Pago' });
            checked++;
            const sums = paid && paid.exact && paid.capital >= 0 && paid.mora >= 0 && paid.credit >= 0 && paid.rows.every((r) => r.capitalPaid >= 0 && r.moraPaid >= 0);
            const fits = Math.round(R.total(lines) * 100) === Math.round(p.amount * 100) && lines.every((l) => l.description && l.qty > 0 && l.price > 0);
            // El servidor acepta esas lineas y saca el mismo total
            let server = false;
            try { server = Math.round(D.grandTotal(D.normalizeItems(lines)) * 100) === Math.round(p.amount * 100); } catch (error) { server = false; }
            if (!sums || !fits || !server) bad = { h, id: p.id, amount: p.amount, paid, lines };
        });
    }
    equal(`cada pago de 400 historias (${checked} pagos) queda cubierto al centavo, con lineas que suman el pago y que el servidor acepta`, bad, null);
    yes('se probaron suficientes pagos', checked > 3000);
}

console.log('\nEl receptor');
{
    equal('el digito verificador del NIT (tambien la K) es el del servidor', ['12345679', '1234567-9', '6K', '6k', '12345678', 'CF', '', '1234'].map((n) => [R.validNit(n), D.validNit(n)]), [[true, true], [true, true], [true, true], [true, true], [false, false], [false, false], [false, false], [false, false]]);
    equal('con NIT valido en la ficha: NIT, a nombre del propietario', R.buyerFrom({ name: 'Ana Inquilina', propietario: 'Luis  Dueño', nit: '1234567-9', dpi: '1234567890123', direccion: ' 4a calle 5-6 ' }), { kind: 'NIT', taxId: '12345679', name: 'Luis Dueño', address: '4a calle 5-6' });
    equal('sin NIT valido pero con DPI: DPI', R.buyerFrom({ name: 'Ana', nit: '123', dpi: '1234 56789 0123' }), { kind: 'CUI', taxId: '1234567890123', name: 'Ana', address: '' });
    equal('sin nada: consumidor final, con su nombre', R.buyerFrom({ name: 'Ana', nit: 'CF', dpi: '12' }), { kind: 'CF', taxId: 'CF', name: 'Ana', address: '' });
    equal('sin residente', R.buyerFrom(null), { kind: 'CF', taxId: 'CF', name: '', address: '' });
    equal('consumidor final por menos de Q2,500 se puede', R.buyerProblem({ kind: 'CF' }, 2499.99), '');
    equal('desde Q2,500 la SAT no deja y hay que escribir NIT o DPI', R.buyerProblem({ kind: 'CF' }, 2500), 'Desde Q2,500.00 la SAT no admite consumidor final: escriba el NIT o el DPI del receptor.');
    equal('el limite es el del servidor', R.CF_LIMIT, D.CF_LIMIT);
    let serverSays = '';
    try { D.normalizeBuyer({ kind: 'CF' }, 2500); } catch (error) { serverSays = error.message; }
    yes('el servidor rechaza lo mismo', /no admite consumidor final/.test(serverSays));
    equal('NIT que no cuadra, DPI incompleto y nombre vacio', [R.buyerProblem({ kind: 'NIT', taxId: '12345678', name: 'X' }, 10), R.buyerProblem({ kind: 'CUI', taxId: '123', name: 'X' }, 10), R.buyerProblem({ kind: 'NIT', taxId: '12345679', name: ' ' }, 10), R.buyerProblem({ kind: 'CUI', taxId: '1234567890123', name: '' }, 10)],
        ['El NIT del receptor no es válido: revise los números y el dígito verificador.', 'El DPI del receptor debe tener 13 números.', 'Falta el nombre del receptor: pulse Buscar.', 'Escriba el nombre del receptor.']);
    equal('con NIT o DPI validos, cualquier monto', [R.buyerProblem({ kind: 'NIT', taxId: '12345679', name: 'X' }, 90000), R.buyerProblem({ kind: 'CUI', taxId: '1234567890123', name: 'X' }, 90000)], ['', '']);
}

// Pedido del usuario el 2026-12-04: "que en NIT vaya recordando el ultimo utilizado para proximos poder seleccionarlo"
console.log('\nLos NIT o DPI usados antes con un residente');
{
    const doc = (createdAt, buyer, status = 'certified') => ({ id: 'd' + createdAt, status, createdAt, buyer });
    const docs = [
        doc('2026-10-05T15:00:00.000Z', { kind: 'NIT', taxId: '12345679', name: 'CONTRIBUYENTE  UNO', address: 'CIUDAD' }),
        doc('2026-12-04T15:00:00.000Z', { kind: 'NIT', taxId: '6K', name: 'CONTRIBUYENTE DOS', address: '1a calle 2-3' }, 'failed'),
        doc('2026-11-05T15:00:00.000Z', { kind: 'CF', taxId: 'CF', name: 'CONSUMIDOR FINAL', address: 'CIUDAD' }),
        doc('2026-11-20T15:00:00.000Z', { kind: 'NIT', taxId: '1234567-9', name: 'CONTRIBUYENTE UNO (NOMBRE NUEVO)', address: '' }, 'canceled'),
        doc('2026-09-05T15:00:00.000Z', { kind: 'CUI', taxId: '1234 56789 0123', name: 'Ana Vecina', address: 'Lote 5' }),
        doc('2026-08-05T15:00:00.000Z', { kind: 'NIT', taxId: '12345678', name: 'NIT QUE NO CUADRA' }),
        doc('2026-07-05T15:00:00.000Z', { kind: 'CUI', taxId: '123', name: 'DPI INCOMPLETO' }),
        { id: 'sin-receptor', status: 'uncertain', createdAt: '2026-12-04T16:00:00.000Z' }, null
    ];
    const recent = R.recentBuyers(docs, { max: 5 });
    equal('del mas reciente al mas viejo, sin repetir, sin consumidor final ni numeros que no son validos',
        recent.map((r) => [r.kind, r.taxId, r.name]), [['NIT', '6K', 'CONTRIBUYENTE DOS'], ['NIT', '12345679', 'CONTRIBUYENTE UNO (NOMBRE NUEVO)'], ['CUI', '1234567890123', 'Ana Vecina']]);
    equal('de un NIT repetido queda su documento mas reciente (aunque este anulado o no se haya certificado)', recent[1].at, '2026-11-20T15:00:00.000Z');
    equal('la direccion "CIUDAD" que pone el servidor no es un dato del receptor', R.recentBuyers([docs[0]])[0].address, '');
    equal('y la que si se escribio se conserva', [recent[0].address, recent[2].address], ['1a calle 2-3', 'Lote 5']);
    equal('por defecto, los tres mas recientes; con max, los que se pidan', [R.recentBuyers(docs).length, R.recentBuyers(docs, { max: 1 }).map((r) => r.taxId), R.recentBuyers(docs, { max: 2 }).length], [3, ['6K'], 2]);
    equal('sin documentos, o con algo que no es una lista, nada', [R.recentBuyers([]), R.recentBuyers(null), R.recentBuyers('x'), R.recentBuyers([{ buyer: 'texto' }, { buyer: null }])], [[], [], [], []]);
    equal('no cambia la lista que recibe', docs[0].createdAt, '2026-10-05T15:00:00.000Z');
}

console.log('\nUn pago, un documento');
{
    const { REQUEST_ID } = require('../functions/src/fel/core.js');
    const ids = ['1796411137453', 'pago_u-maria_2026-11', 'a', 'pago con espacios y ñ', 'x'.repeat(90), 'x'.repeat(89) + 'y'];
    const out = ids.map((id) => R.requestId(id));
    equal('el identificador sale del pago', out.slice(0, 3), ['recibo_1796411137453', 'recibo_pago_u-maria_2026-11', 'recibo_a']);
    yes('siempre es uno que el servidor acepta (tambien el de un id con signos o muy largo)', out.every((id) => REQUEST_ID.test(id)) && ids.every((id) => REQUEST_ID.test(R.requestId(id, 9))));
    yes('el mismo pago da siempre el mismo', ids.every((id, i) => R.requestId(id) === out[i] && R.requestId(id, 1) === out[i]));
    equal('pagos distintos, documentos distintos', new Set(out).size, ids.length);
    equal('despues de una anulacion, otro intento', [R.requestId('1796411137453', 2), R.requestId('1796411137453', 3)], ['recibo_1796411137453_2', 'recibo_1796411137453_3']);
    equal('la observacion: propiedad, comprobante y boleta', R.observations({ receiptNum: '000123', docNum: ' 3226534 ' }, { unit: 'C038' }), 'Propiedad C038. Comprobante No. 000123. Boleta 3226534');
    equal('sin datos no dice nada', R.observations({}, {}), '');
}

console.log('\n"Aplicado a": lo que cubrio un pago, para el comprobante y el aviso del Ingreso');
{
    // El caso de Delco II: debe octubre y noviembre (sin mora en ese condominio) y paga UNA cuota diciendo "noviembre"
    const NO_RULES = {};
    const f = (period) => ({ id: `fee_${period}`, type: 'charge', kind: 'fee', resiId: 'r1', period, amount: 350, date: `${period}-01`, concept: 'Cuota' });
    const txs = [f('2026-10'), f('2026-11')];
    const p = pay('p1', 350, '2026-12-03T18:00:00.000Z', { concept: 'Cuota - Noviembre 2026' });
    const paid = R.paidBy(p, txs.concat([p]), NO_RULES, M);
    equal('un pago de una cuota cubre la mas antigua que se debe, se llame como se llame', R.applied(paid), [{ label: 'Cuota de mantenimiento - octubre 2026', amount: 350 }]);
    equal('los periodos a los que les llego algo', R.coveredPeriods(paid), ['2026-10']);
    equal('el concepto nombra noviembre y el pago cubre octubre: se avisa con los dos meses', R.monthMismatch(p.concept, paid), { named: 'noviembre 2026', covers: 'octubre 2026' });
    equal('si el concepto nombra el mes que cubre, o no nombra ninguno, no hay aviso', [R.monthMismatch('Cuota - Octubre 2026', paid), R.monthMismatch('Pago de mantenimiento', paid), R.monthMismatch('Pago de marbetes', paid)], [null, null, null]);
    const both = pay('p2', 700, '2026-12-03T18:00:00.000Z', { concept: 'Pago de noviembre' });
    const paidBoth = R.paidBy(both, txs.concat([both]), NO_RULES, M);
    equal('si paga las dos, le llega tambien al mes nombrado: sin aviso, y las cuotas iguales van juntas', [R.monthMismatch(both.concept, paidBoth), R.applied(paidBoth)], [null, [{ label: 'Cuota de mantenimiento - octubre y noviembre 2026 (x2)', amount: 700 }]]);
    // Con mora y saldo a favor (las reglas de La Perla): la mora se llama mora y lo que sobra, saldo a favor
    const withMora = [fee('2026-09'), fee('2026-10')];
    const big = pay('p3', 1000, '2026-12-10T18:00:00.000Z', { concept: 'Abono' });
    const paidBig = R.paidBy(big, withMora.concat([big]), RULES, M);
    const labels = R.applied(paidBig);
    yes('con mora: las cuotas, la mora con su nombre y lo que sobra como saldo a favor; suma el pago', labels.some((l) => l.label === 'Mora' && l.amount > 0) && labels.some((l) => l.label === 'Saldo a favor para las próximas cuotas') && !labels.some((l) => /Gastos administrativos|Anticipo/.test(l.label)) && Math.round(labels.reduce((a, l) => a + l.amount * 100, 0)) === 100000);
    equal('el recibo de la SAT sigue con sus propias palabras (la mora no se nombra)', brief(R.lines(paidBig, { concept: 'Abono', amount: 1000 })).filter((l) => /Gastos administrativos|Anticipo de cuotas/.test(l[0])).length, 2);
    // Un adelanto: no debe nada y el pago queda a favor (no hay cuota cubierta: no se avisa)
    const adv = pay('p4', 350, '2026-12-03T18:00:00.000Z', { concept: 'Cuota - Enero 2027' });
    const paidAdv = R.paidBy(adv, [adv], NO_RULES, M);
    equal('un adelanto queda como saldo a favor y no se avisa por el mes', [R.applied(paidAdv), R.monthMismatch(adv.concept, paidAdv)], [[{ label: 'Saldo a favor para las próximas cuotas', amount: 350 }], null]);
    equal('los meses que nombra un texto, con o sin ano, sin importar acentos ni mayusculas', [R.monthsNamed('Cuota - NOVIEMBRE 2026'), R.monthsNamed('pago de octubre y noviembre de 2026'), R.monthsNamed('Setiembre'), R.monthsNamed('Pago de marbetes y mayordomía'), R.monthsNamed('')], [[{ m: 10, y: 2026 }], [{ m: 9, y: null }, { m: 10, y: 2026 }], [{ m: 8, y: null }], [], []]);
    equal('el ano nombrado cuenta: noviembre 2025 no es noviembre 2026', R.monthMismatch('Cuota noviembre 2025', R.paidBy(both, txs.concat([both]), NO_RULES, M)), { named: 'noviembre 2025', covers: 'octubre y noviembre 2026' });
    equal('sin pago, o un gasto, no hay nada que decir', [R.applied(null), R.coveredPeriods(null), R.monthMismatch('noviembre', null)], [[], [], null]);
}

console.log(`\n${passed} pruebas pasaron, ${failures.length} fallaron`);
if (failures.length) { console.log('Fallaron:\n  - ' + failures.join('\n  - ')); process.exit(1); }
