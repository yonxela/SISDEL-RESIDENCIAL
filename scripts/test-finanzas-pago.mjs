// Pruebas de los meses pendientes en el pago (finanzas/sisdel-pago.js) con el motor de mora de verdad: sin emuladores.
// Uso: node test-finanzas-pago.mjs (tambien corre con npm test). Datos inventados.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const P = require('../finanzas/sisdel-pago.js');
const M = require('../finanzas/sisdel-mora.js');
const R = require('../finanzas/sisdel-recibo.js');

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
const pay = (id, amount, date, extra) => ({ id, type: 'income', resiId: 'r1', amount, date, ...extra });
const TODAY = '2026-12-10';
const stateOf = (txs, settings = RULES, day = TODAY) => M.stateOf('r1', txs, settings, day);

console.log('\nTexto de los meses');
equal('un mes', P.monthsText(['2026-09']), 'septiembre de 2026');
equal('dos meses', P.monthsText(['2026-09', '2026-10']), 'septiembre y octubre de 2026');
equal('tres meses seguidos se nombran', P.monthsText(['2026-09', '2026-10', '2026-11']), 'septiembre, octubre y noviembre de 2026');
equal('cuatro o mas seguidos: de ... a ...', P.monthsText(['2026-03', '2026-04', '2026-05', '2026-06', '2026-07']), 'marzo a julio de 2026');
equal('cruzando el ano', P.monthsText(['2025-11', '2025-12', '2026-01', '2026-02']), 'noviembre de 2025 a febrero de 2026');
equal('con huecos, cada tramo aparte', P.monthsText(['2026-03', '2026-09', '2026-10', '2026-11']), 'marzo de 2026 y de septiembre a noviembre de 2026');
equal('desordenados y repetidos', P.monthsText(['2026-11', '2026-09', '2026-10', '2026-09']), 'septiembre, octubre y noviembre de 2026');
equal('sin meses o con basura', [P.monthsText([]), P.monthsText(null), P.monthsText(['x', '2026-13'])], ['', '', '']);

console.log('\nLo pendiente, en el orden en que se paga');
{
    // Cargadas en desorden, con un cargo extra en octubre y septiembre ya pagada a medias
    const txs = [fee('2026-11'), fee('2026-09'), { id: 'multa', type: 'charge', kind: 'extra', resiId: 'r1', amount: 150, date: '2026-10-15', concept: 'Multa   por ruido' }, fee('2026-10'), fee('2026-12'), pay('p1', 100, '2026-09-20')];
    const st = stateOf(txs);
    const items = P.pendingItems(st, txs, M);
    equal('de la mas antigua a la mas nueva; el cargo, en su fecha', items.map((x) => x.id), ['fee_2026-09', 'fee_2026-10', 'multa', 'fee_2026-11', 'fee_2026-12']);
    equal('lo que falta de cada una, en centavos (septiembre ya tiene un abono)', items.map((x) => x.capital), [28000, 38000, 15000, 38000, 38000]);
    equal('el concepto del cargo, sin espacios de mas', items[2].concept, 'Multa por ruido');
    yes('la de diciembre sigue en su plazo y las demas ya vencieron', items[4].overdue === false && items.slice(0, 4).every((x) => x.overdue));
    yes('las vencidas llevan mora y la que esta en plazo no', items[0].mora > 0 && items[1].mora > 0 && items[4].mora === 0);

    const sel = P.select(items, 2);
    equal('marcar dos: septiembre y octubre', sel.periods, ['2026-09', '2026-10']);
    equal('el monto es lo que falta de las dos y su mora', Math.round(sel.amount * 100), items[0].capital + items[1].capital + items[0].mora + items[1].mora);
    equal('el reparto por concepto suma el monto', Math.round(Object.values(sel.alloc).reduce((a, v) => a + v, 0) * 100), Math.round(sel.amount * 100));
    yes('el reparto trae mantenimiento, agua y mora', sel.alloc.maintenance > 0 && sel.alloc.water > 0 && sel.alloc.mora > 0);
    equal('la descripcion', P.concept(sel), 'Pago de cuotas de mantenimiento y servicio de agua correspondientes a septiembre y octubre de 2026 y mora');

    // El motor aplica un pago asi exactamente a lo marcado
    const after = stateOf(txs.concat([pay('sim', sel.amount, TODAY, { alloc: sel.alloc })]));
    yes('un pago dirigido asi deja pagadas exactamente las dos (covers)', P.covers(st, after, sel));
    const byId = Object.fromEntries(after.items.map((x) => [x.id, x]));
    equal('septiembre y octubre quedan en cero; noviembre intacta', [byId['fee_2026-09'].capital, byId['fee_2026-09'].mora, byId['fee_2026-10'].capital, byId['fee_2026-10'].mora, byId['fee_2026-11'].capital], [0, 0, 0, 0, 380]);
    // El mismo monto SIN dirigir paga la cuota del siguiente antes que la mora: por eso hace falta el reparto
    const plain = stateOf(txs.concat([pay('sim', sel.amount, TODAY)]));
    yes('sin dirigir, el mismo monto no paga lo marcado (primero la cuota): covers lo detecta', !P.covers(st, plain, sel));

    // Los cargos no entran al marcar meses: se marcan aparte (opts.picked)
    equal('marcar tres meses no arrastra el cargo: septiembre, octubre y noviembre', P.select(items, 3).periods, ['2026-09', '2026-10', '2026-11']);
    const three = P.select(items, 2, { picked: ['multa'] });
    equal('con el cargo marcado aparte: lo nombra por su concepto', P.concept(three), 'Pago de cuotas de mantenimiento y servicio de agua correspondientes a septiembre y octubre de 2026, Multa por ruido y mora');
    equal('el cargo va al concepto extra y lo marcado lleva sus ids', [three.alloc.extra, three.ids, three.count, three.cargos], [150, ['fee_2026-09', 'fee_2026-10', 'multa'], 2, 1]);
    const twice = { ...three, extras: ['Pago de marbetes', 'Pago de marbetes', 'Multa por ruido', 'Pago de marbetes'] };
    equal('un cargo repetido se nombra una sola vez (y sin repetir "Pago de")', P.concept(twice), 'Pago de cuotas de mantenimiento y servicio de agua correspondientes a septiembre y octubre de 2026, marbetes, Multa por ruido y mora');
    yes('y el motor lo aplica igual', P.covers(st, stateOf(txs.concat([pay('sim', three.amount, TODAY, { alloc: three.alloc, allocTo: three.ids })])), three));

    const noMora = P.select(items, 2, { withMora: false });
    equal('sin la mora: solo las cuotas', [noMora.amount, noMora.mora, noMora.alloc.mora], [660, 0, undefined]);
    equal('y la descripcion no la nombra', P.concept(noMora), 'Pago de cuotas de mantenimiento y servicio de agua correspondientes a septiembre y octubre de 2026');
    const afterNoMora = stateOf(txs.concat([pay('sim', noMora.amount, TODAY, { alloc: noMora.alloc })]));
    yes('sin la mora, las cuotas quedan pagadas y la mora sigue debiendose', P.covers(st, afterNoMora, noMora, { withMora: false }) && !P.covers(st, afterNoMora, noMora));

    const all = P.select(items, 99, { picked: ['multa'] });
    equal('marcar de mas marca todas las cuotas (y el cargo, marcado aparte)', [all.count, all.cargos], [4, 1]);
    equal('todo: el monto es todo lo que debe', Math.round(all.amount * 100), Math.round((st.capital + st.mora) * 100));
    yes('pagar todo no necesita dirigirse: el pago normal tambien lo cubre', P.covers(st, stateOf(txs.concat([pay('sim', all.amount, TODAY)])), all));
    equal('nada marcado', [P.select(items, 0).amount, P.concept(P.select(items, 0))], [0, '']);
}

console.log('\nCuota pagada que solo debe mora, y cuotas sin desglose');
{
    // Septiembre se pago tarde (despues del cargo de mora del 6 de octubre): queda su mora
    const txs = [fee('2026-09'), pay('p1', 380, '2026-10-20'), fee('2026-10'), fee('2026-11')];
    const st = stateOf(txs);
    const items = P.pendingItems(st, txs, M);
    equal('septiembre sale solo con mora', [items[0].id, items[0].capital, items[0].mora > 0], ['fee_2026-09', 0, true]);
    const sel = P.select(items, 2);
    equal('la descripcion nombra solo el mes al que se le paga cuota', P.concept(sel), 'Pago de cuota de mantenimiento y servicio de agua correspondiente a octubre de 2026 y mora');
    equal('cuenta la que solo debia mora', sel.moraOnly, 1);
    yes('el motor lo aplica a esas dos', P.covers(st, stateOf(txs.concat([pay('sim', sel.amount, TODAY, { alloc: sel.alloc })])), sel));
    equal('solo la mora de septiembre', P.concept(P.select(items, 1)), 'Pago de mora');

    // Sin desglose y sin regla de mora (un condominio que no cobra mora)
    const plainFee = (period) => ({ id: `fee_${period}`, type: 'charge', kind: 'fee', resiId: 'r1', period, amount: 350, date: `${period}-01`, concept: 'Cuota' });
    const txs2 = [plainFee('2026-10'), plainFee('2026-11'), plainFee('2026-12')];
    const st2 = stateOf(txs2, {});
    const items2 = P.pendingItems(st2, txs2, M);
    const sel2 = P.select(items2, 2);
    equal('sin desglose: "cuotas" a secas y sin mora', [P.concept(sel2), sel2.amount, sel2.alloc], ['Pago de cuotas correspondientes a octubre y noviembre de 2026', 700, { fee: 700 }]);
    yes('sin mora, el pago normal ya paga lo marcado', P.covers(st2, stateOf(txs2.concat([pay('sim', 700, TODAY)]), {}), sel2));
}

console.log('\nCargos que se marcan solos (pedido del 2026-12-09: un "Pago de marbetes" se aplico a la cuota de diciembre)');
{
    // Como Delco II: sin regla de mora, la cuota de diciembre en su plazo y el cargo del marbete registrado el 9
    const NO_MORA = {};
    const cuota = { id: 'fee_2026-12', type: 'charge', kind: 'fee', resiId: 'r1', period: '2026-12', amount: 350, date: '2026-12-01', concept: 'Cuota' };
    const marbete = { id: 'marb', type: 'charge', kind: 'extra', resiId: 'r1', amount: 60, date: '2026-12-09T15:00:00.000Z', concept: 'Pago de marbetes' };
    const txs = [cuota, marbete];
    const st = stateOf(txs, NO_MORA);
    const items = P.pendingItems(st, txs, M);
    equal('lo pendiente: la cuota (mas antigua) y el marbete', items.map((x) => x.id), ['fee_2026-12', 'marb']);
    const chips = P.chips(items);
    equal('casillas: el mes y despues el cargo, que se marca solo (pick)', chips.map((c) => [c.label, c.upTo, c.pick || null, !!c.cargo]), [['Dic 2026', 1, null, false], ['Pago de marbetes', null, 'marb', true]]);
    const sel = P.select(items, 0, { picked: ['marb'] });
    equal('marcar solo el marbete: Q60, al concepto extra, sin meses', [sel.amount, sel.alloc, sel.periods, sel.ids, sel.count, sel.cargos], [60, { extra: 60 }, [], ['marb'], 0, 1]);
    equal('la descripcion es "Pago de marbetes" (no "Pago de Pago de marbetes")', P.concept(sel), 'Pago de marbetes');
    const plain = stateOf(txs.concat([pay('p', 60, '2026-12-09T19:03:00.000Z')]), NO_MORA);
    yes('ASI PASO: sin dirigir, Q60 se aplican a la cuota de diciembre y el marbete sigue debiendose', !P.covers(st, plain, sel) && plain.items.find((x) => x.id === 'marb').capital === 60);
    const directed = stateOf(txs.concat([pay('p', 60, '2026-12-09T19:03:00.000Z', { alloc: sel.alloc, allocTo: sel.ids })]), NO_MORA);
    yes('dirigido: el marbete queda pagado y la cuota intacta', P.covers(st, directed, sel) && directed.items.find((x) => x.id === 'fee_2026-12').capital === 350);
    equal('marcar el mes y el marbete', [P.select(items, 1, { picked: ['marb'] }).amount, P.concept(P.select(items, 1, { picked: ['marb'] }))], [410, 'Pago de cuota correspondiente a diciembre de 2026 y marbetes']);
    equal('un id marcado que no es un cargo no cuenta', P.select(items, 0, { picked: ['fee_2026-12', 'no-existe'] }).amount, 0);

    // Con una multa MAS ANTIGUA: el concepto "extra" solo no basta (iria a la multa); allocTo lo lleva al marbete
    const multa = { id: 'multa', type: 'charge', kind: 'extra', resiId: 'r1', amount: 100, date: '2026-11-20', concept: 'Multa por ruido' };
    const txs2 = [multa, cuota, marbete];
    const st2 = stateOf(txs2, NO_MORA);
    const items2 = P.pendingItems(st2, txs2, M);
    const sel2 = P.select(items2, 0, { picked: ['marb'] });
    const onlyAlloc = stateOf(txs2.concat([pay('p', 60, TODAY, { alloc: sel2.alloc })]), NO_MORA);
    yes('solo con alloc { extra: 60 } se pagaria la multa (la mas antigua)', !P.covers(st2, onlyAlloc, sel2) && onlyAlloc.items.find((x) => x.id === 'multa').capital === 40);
    const withTo = stateOf(txs2.concat([pay('p', 60, TODAY, { alloc: sel2.alloc, allocTo: sel2.ids })]), NO_MORA);
    yes('con allocTo va al marbete: la multa y la cuota quedan intactas', P.covers(st2, withTo, sel2) && withTo.items.find((x) => x.id === 'multa').capital === 100);
    const toWithoutAlloc = stateOf(txs2.concat([pay('p', 60, TODAY, { allocTo: ['marb'] })]), NO_MORA);
    yes('allocTo sin alloc no dirige nada (un pago normal: lo mas antiguo primero)', toWithoutAlloc.items.find((x) => x.id === 'multa').capital === 40);
    const toPlusExtra = stateOf(txs2.concat([pay('p', 100, TODAY, { alloc: { extra: 100 }, allocTo: ['marb'] })]), NO_MORA);
    equal('lo que sobra del cargo marcado sigue al siguiente cargo, del mas antiguo al mas nuevo', [toPlusExtra.items.find((x) => x.id === 'marb').capital, toPlusExtra.items.find((x) => x.id === 'multa').capital], [0, 60]);

    // El aviso del Ingreso: el concepto nombra un cargo y el pago iria a otra cosa
    const paidBy = (payment, list) => R.paidBy(payment, list.concat([payment]), NO_MORA, M);
    const normal = paidBy(pay('nuevo', 60, '2026-12-09T19:03:00.000Z', { concept: 'Pago de marbetes' }), txs);
    equal('pago normal "Pago de marbetes": se avisa (debe el marbete y el pago va a la cuota)', P.cargoMismatch('Pago de marbetes', items, normal, { known: ['Pago de marbetes'] }), { named: 'Pago de marbetes', pending: true, ids: ['marb'] });
    const good = paidBy(pay('nuevo', 60, '2026-12-09T19:03:00.000Z', { alloc: sel.alloc, allocTo: sel.ids }), txs);
    equal('pago dirigido al marbete: sin aviso', P.cargoMismatch('Pago de marbetes', items, good, { known: ['Pago de marbetes'] }), null);
    equal('sin acentos, mayusculas ni "Pago de": "MARBETES" es el mismo cargo', P.cargoMismatch('  MARBETES ', items, normal), { named: 'Pago de marbetes', pending: true, ids: ['marb'] });
    const noCargo = paidBy(pay('nuevo', 60, '2026-12-09T19:03:00.000Z'), [cuota]);
    equal('sin el cargo y con un concepto fijo de cargo: se avisa que no lo debe', P.cargoMismatch('Pago de marbetes', P.pendingItems(stateOf([cuota], NO_MORA), [cuota], M), noCargo, { known: ['Pago de marbetes'] }), { named: 'Pago de marbetes', pending: false, ids: [] });
    equal('un concepto que no es de un cargo: sin aviso', [P.cargoMismatch('Cuota de diciembre', items, normal, { known: ['Pago de marbetes'] }), P.cargoMismatch('Pago de marbetes', [], noCargo)], [null, null]);
    yes('el motor del servidor es la misma copia (allocTo tambien decide quien es moroso)', read('finanzas/sisdel-mora.js') === read('functions/src/finanzas/mora-diaria.js') && /'alloc', 'allocTo'/.test(read('functions/src/finanzas/recalc.js')));
}

console.log('\nCasillas');
{
    const txs = [];
    for (let y = 2024; y <= 2026; y++) for (let m = 1; m <= 12; m++) txs.push(fee(`${y}-${String(m).padStart(2, '0')}`));
    const items = P.pendingItems(stateOf(txs), txs, M);
    const chips = P.chips(items);
    equal('36 cuotas: los anos viejos juntos y las ultimas 12 una por una', [chips.length, chips[0].label, chips[0].count, chips[1].label, chips[1].count, chips[2].label], [14, '2024', 12, '2025', 12, 'Ene 2026']);
    equal('cada casilla dice hasta donde marca', [chips[0].upTo, chips[1].upTo, chips[2].upTo, chips[13].upTo], [12, 24, 25, 36]);
    equal('el ano suma sus cuotas', chips[0].capital, 12 * 380);
    const few = P.chips(items.slice(0, 3));
    equal('pocas: una por cuota', few.map((c) => [c.label, c.upTo]), [['Ene 2024', 1], ['Feb 2024', 2], ['Mar 2024', 3]]);
    const long = P.concept(P.select(items, 36));
    equal('muchos meses: un tramo', long, 'Pago de cuotas de mantenimiento y servicio de agua de enero de 2024 a diciembre de 2026 y mora');
    equal('cuatro meses seguidos: "de septiembre a diciembre" (no "a septiembre a diciembre")', P.concept(P.select(items.slice(32), 4)), 'Pago de cuotas de mantenimiento y servicio de agua de septiembre a diciembre de 2026 y mora');
}

console.log('\nIntegracion en OIKOS');
{
    const oikos = read('finanzas/index.html');
    const lock = read('finanzas-bloqueo.js');
    yes('OIKOS carga sisdel-pago.js despues del motor de mora', /sisdel-mora\.js\?v=\w+"><\/script>\s*<!--[^>]*-->\s*<script src="\.\/sisdel-pago\.js\?v=\w+"><\/script>/.test(oikos));
    yes('las casillas estan en la pestana Pago, antes del concepto', /id="inc-pane-pago"[^>]*>\s*<!--[^>]*-->\s*<div id="inc-months"[\s\S]{0,1400}<select id="inc-concept-type"/.test(oikos));
    yes('el saldo las pone al dia despues del Detalle por concepto', /syncIncAlloc\(r\);\s*syncIncMonths\(r\);/.test(oikos) && /syncIncAlloc\(null\); syncIncMonths\(null\);/.test(oikos));
    yes('antes de marcar se comprueba con el motor (covers) y lo marcado vale mientras el monto sea el suyo', /SisdelPago\.covers\(incMonths\.before, after, sel/.test(oikos) && /if \(incMonthsAny\(\) && amtCents !== incMonths\.cents\)/.test(oikos));
    yes('cada casilla dice su cuota, su mora y el total (Q300.00 + mora Q13.80 = Q313.80)', /\$\{formatMoney\(ch\.capital\)\} \+ mora \$\{formatMoney\(ch\.mora\)\} = /.test(oikos));
    yes('anotar a mano en el Detalle quita lo marcado', /incAlloc\.manual = true;\s*incMonths\.count = 0;/.test(oikos));
    yes('lo que debe por mes se oculta y se bloquea sin ver estados de cuenta', /'#inc-months'/.test(lock) && /incMonthPick\|incCargoPick\|incMonthsMora\|incMonthsClear/.test(lock));
    yes('un cargo se marca solo (incCargoPick, el id en data-pick y no dentro del onclick)', /onclick="incCargoPick\(this\.dataset\.pick\)"/.test(oikos) && /Cargos · se marcan uno por uno/.test(oikos));
    yes('elegir en el concepto un cargo que debe (Pago de marbetes) lo marca', /incPickCargoForConcept\(\);   \/\/ SISDEL/.test(oikos) && /function incPickCargoForConcept\(\)/.test(oikos));
    yes('el pago registrado y la vista previa llevan allocTo (a que cargos va)', /if \(alloc && type === 'income'\) \{ const to = incMonthsAllocTo\(/.test(oikos) && /if \(to\) fake\.allocTo = to;/.test(oikos) && /allocTo: sel\.ids/.test(oikos));
    yes('el Ingreso avisa si el concepto nombra un cargo y el pago se aplicaria a otra cosa', /SisdelPago\.cargoMismatch\(incConceptNow\(\), incMonths\.items, paid, \{ known: fixedIncomeConcepts\(\) \}\)/.test(oikos));
    yes('un pago dirigido a un cargo dice a que se aplico con el nombre del cargo (el motor), no "Cargos especiales"', (oikos.match(/tx\.alloc && !tx\.allocTo/g) || []).length === 3 && /\(!tx\.alloc \|\| tx\.allocTo\)/.test(oikos));
    yes('OIKOS carga las versiones nuevas del motor y de los meses pendientes', /sisdel-mora\.js\?v=20261209a/.test(oikos) && /sisdel-pago\.js\?v=20261209a/.test(oikos));
}

console.log(`\n${passed} pruebas pasaron, ${failures.length} fallaron`);
if (failures.length) { console.log('Fallaron:\n  - ' + failures.join('\n  - ')); process.exit(1); }
