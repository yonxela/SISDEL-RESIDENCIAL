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
    yes('antes de marcar se comprueba con el motor (covers); lo marcado se queda aunque cambie el monto (abono o lo que sobra a lo mas antiguo)', /SisdelPago\.covers\(incMonths\.before, after, sel/.test(oikos) && /Lo marcado se queda aunque cambie el monto/.test(oikos) && !/amtCents !== incMonths\.cents/.test(oikos));
    yes('los meses se marcan uno por uno (cada casilla con sus ids) y lo marcado siempre dirige el pago (SisdelPago.direct)', /const on = ch\.ids\.every\(id => incMonths\.months\.indexOf\(id\) >= 0\);/.test(oikos) && /SisdelPago\.direct\(incMonths\.items, t\.ids, amountCents/.test(oikos) && /if \(incMonthsAny\(\)\) return \{ kind: 'marcado', ids: incMonthsIds\(\) \};/.test(oikos) && !/function incMonthsDirect\(/.test(oikos));
    yes('cada casilla dice su cuota, su mora y el total (Q300.00 + mora Q13.80 = Q313.80)', /\$\{formatMoney\(ch\.capital\)\} \+ mora \$\{formatMoney\(ch\.mora\)\} = /.test(oikos));
    yes('anotar a mano en el Detalle quita lo marcado', /incAlloc\.manual = true;\s*incMonthsReset\(\);/.test(oikos));
    yes('lo que debe por mes se oculta y se bloquea sin ver estados de cuenta', /'#inc-months'/.test(lock) && /incMonthPick\|incCargoPick\|incMonthsMora\|incMonthsClear/.test(lock));
    yes('un cargo se marca solo (incCargoPick, el id en data-pick y no dentro del onclick)', /onclick="incCargoPick\(this\.dataset\.pick\)"/.test(oikos) && /Cargos · se marcan uno por uno/.test(oikos));
    yes('elegir en el concepto un cargo que debe (Pago de marbetes) lo marca', /incPickCargoForConcept\(\);   \/\/ SISDEL/.test(oikos) && /function incPickCargoForConcept\(\)/.test(oikos));
    yes('el pago registrado y la vista previa llevan alloc y allocTo de lo marcado', /if \(dir\) \{ alloc = dir\.alloc; allocTo = dir\.allocTo; \}/.test(oikos) && /if \(alloc && allocTo && type === 'income'\) tx\.allocTo = allocTo;/.test(oikos) && /if \(dir\) \{ fake\.alloc = dir\.alloc; fake\.allocTo = dir\.allocTo; \}/.test(oikos));
    yes('el Ingreso no registra un pago cuyo concepto nombra un mes o un cargo que no recibiria el pago: hay que elegir (recuadro ambar)', /SisdelPago\.conceptCheck\(concept, incMonths\.items, paid, \{ known: fixedIncomeConcepts\(\) \}\)/.test(oikos) && /const problem = incApplyProblem\(conceptVal, resId, paymentPaid\(fake\)\);\s*if \(problem\) \{/.test(oikos) && /<div id="inc-apply-choice" class="hidden [^"]*" role="alert"><\/div>/.test(oikos) && /function incApplyNamed\(\)/.test(oikos) && /function incApplyOldest\(\)/.test(oikos));
    yes('un pago dirigido a un cargo dice a que se aplico con el nombre del cargo (el motor), no "Cargos especiales"', (oikos.match(/tx\.alloc && !tx\.allocTo/g) || []).length === 3 && (/\(!tx\.alloc \|\| tx\.allocTo\)/.test(oikos) || /if \(tx\.type === 'income' && tx\.alloc && !tx\.allocTo\) \{[\s\S]{0,200}\} else if \(tx\.type === 'income' && !tx\.deleted && paymentAppliedLines\(tx\)\.length\)/.test(oikos)));
    yes('OIKOS carga las versiones nuevas del motor y de los meses pendientes', /sisdel-mora\.js\?v=20261209a/.test(oikos) && /sisdel-pago\.js\?v=20261211b/.test(oikos));
}

console.log('\nCada pago a lo que dice su concepto (2026-12-11: la casa 25 de Delco II)');
{
    // ASI PASO: debia octubre (de la carga) y noviembre; se registro "Cuota - Noviembre 2026" por Q350 y se aplico a octubre.
    // Despues, "Pago de marbetes" por Q40 se aplico a noviembre. Sin regla de mora, como Delco II.
    const NO_MORA = {};
    const c = (period) => ({ id: `fee_${period}`, type: 'charge', kind: 'fee', resiId: 'r1', period, amount: 350, date: `${period}-01T12:00:00.000Z`, breakdown: { maintenance: 350 }, concept: 'Por aporte para mantenimiento' });
    const marb = { id: 'marb', type: 'charge', kind: 'extra', resiId: 'r1', amount: 40, date: '2026-12-04T02:00:26.000Z', concept: 'Pago de marbetes' };
    const base = [c('2026-10'), c('2026-11')];
    const st = M.stateOf('r1', base, NO_MORA, '2026-11-28');
    const items = P.pendingItems(st, base, M);
    const paidOf = (payment, list, settings = NO_MORA) => R.paidBy(payment, list.concat([payment]), settings, M);
    const nov = pay('ma0129', 350, '2026-11-28T16:03:07.000Z', { concept: 'Cuota - Noviembre 2026' });
    const normal = paidOf(nov, base);
    equal('los meses que nombra un concepto', [P.monthsNamed('Cuota - Noviembre 2026'), P.monthsNamed('Mantenimiento mes de octubre '), P.monthsNamed('Pago de marbetes')], [[{ m: 10, y: 2026 }], [{ m: 9, y: null }], []]);
    equal('un mes sin ano toma el del siguiente que lo dice ("septiembre, octubre y noviembre de 2026")', P.monthsNamed('septiembre, octubre y noviembre de 2026').map((x) => x.y), [2026, 2026, 2026]);
    equal('"X a Y" nombra tambien los meses de en medio, con su ano', [P.monthsNamed('cuotas de enero a diciembre de 2025').map((x) => `${x.m}/${x.y}`).join(' '), P.monthsNamed('noviembre de 2025 a febrero de 2026').map((x) => `${x.m}/${x.y}`).join(' '), P.monthsNamed('Pago cuota de mantenimiento octubre a diciembre 2026').length, P.monthsNamed('del mes de agosto a noviembre del año 2026').map((x) => `${x.m}/${x.y}`).join(' ')], ['0/2025 1/2025 2/2025 3/2025 4/2025 5/2025 6/2025 7/2025 8/2025 9/2025 10/2025 11/2025', '10/2025 11/2025 0/2026 1/2026', 3, '7/2026 8/2026 9/2026 10/2026']);
    equal('"julio Q200 - agosto Q100" no es un rango', P.monthsNamed('Complemento Julio Q200 - Agosto Q100.00').length, 2);
    {
        // Un cargo que nombra los meses ("Cuota de Agua - Noviembre y Diciembre 2026") es lo que el concepto nombra
        const agua = { id: 'agua', type: 'charge', kind: 'extra', resiId: 'r1', amount: 320, date: '2026-12-01T12:00:00.000Z', concept: 'Cuota de Agua - Noviembre y Diciembre 2026' };
        const ag = [agua];
        const ia = P.pendingItems(M.stateOf('r1', ag, NO_MORA, '2026-12-09'), ag, M);
        const pa = pay('pa', 320, '2026-12-09T15:00:00.000Z', { concept: 'Pago de Cuota de Agua - Noviembre y Diciembre 2...' });
        equal('un pago a un cargo que nombra los mismos meses no avisa (aunque el concepto venga cortado)', P.conceptCheck(pa.concept, ia, R.paidBy(pa, ag.concat([pa]), NO_MORA, M), {}), null);
    }
    {
        // La descripcion que arma el Ingreso al marcar un ano entero no avisa aunque deba el enero siguiente
        const yr = [];
        for (let mth = 1; mth <= 12; mth++) yr.push(c(`2025-${String(mth).padStart(2, '0')}`));
        yr.push(c('2026-01'));
        const sy = M.stateOf('r1', yr, NO_MORA, '2026-02-20');
        const iy = P.pendingItems(sy, yr, M);
        const ids2025 = iy.filter((x) => x.period.startsWith('2025')).map((x) => x.id);
        const selY = P.select(iy, 0, { months: ids2025 });
        const dY = P.direct(iy, ids2025, Math.round(selY.amount * 100), {});
        const pY = pay('py', selY.amount, '2026-02-20', { alloc: dY.alloc, allocTo: dY.allocTo });
        equal('marcar todo 2025 (con enero de 2026 pendiente): la descripcion no avisa', [P.concept(selY), P.conceptCheck(P.concept(selY), iy, R.paidBy(pY, yr.concat([pY]), NO_MORA, M), {})], ['Pago de cuotas de mantenimiento de enero a diciembre de 2025', null]);
    }
    const prob = P.conceptCheck(nov.concept, items, normal, {});
    equal('ASI PASO: "Cuota - Noviembre 2026" sin dirigir se aplicaria a octubre: se detecta (debe noviembre)', prob && [prob.pending, prob.named, prob.ids, prob.goes], [true, 'noviembre de 2026', ['fee_2026-11'], ['fee_2026-10']]);
    const d = P.direct(items, prob.ids, 35000, {});
    equal('dirigido a noviembre: Q350 de mantenimiento a esa cuota', [d.alloc, d.allocTo, d.covered, d.partial, d.extra], [{ maintenance: 350 }, ['fee_2026-11'], 35000, false, 0]);
    const fixed = M.stateOf('r1', base.concat([{ ...nov, alloc: d.alloc, allocTo: d.allocTo }]), NO_MORA, '2026-11-28');
    equal('con el pago dirigido, noviembre queda pagado y octubre sigue debiendose', fixed.items.map((x) => [x.id, x.capital]), [['fee_2026-10', 350], ['fee_2026-11', 0]]);
    equal('y ya no hay nada que avisar', P.conceptCheck(nov.concept, items, paidOf({ ...nov, alloc: d.alloc, allocTo: d.allocTo }, base), {}), null);
    equal('si el concepto dice octubre (lo mas antiguo), no hay nada que avisar', P.conceptCheck('Mantenimiento mes de octubre', items, normal, {}), null);
    equal('un concepto que no nombra meses ni cargos ("Abono") no avisa', P.conceptCheck('Abono a cuenta', items, normal, {}), null);

    // Un pago de MAS de lo nombrado: noviembre completo y lo que sobra a lo mas antiguo (octubre)
    const d400 = P.direct(items, ['fee_2026-11'], 40000, {});
    equal('Q400 dirigidos a noviembre: Q350 a noviembre y Q50 a un concepto que nadie debe (se reparte como pago normal)', [d400.alloc, d400.extra], [{ maintenance: 350, fee: 50 }, 5000]);
    const s400 = M.stateOf('r1', base.concat([pay('x', 400, '2026-11-28', { alloc: d400.alloc, allocTo: d400.allocTo })]), NO_MORA, '2026-11-28');
    equal('el motor: noviembre pagado y los Q50 a octubre', s400.items.map((x) => [x.id, x.capital]), [['fee_2026-10', 300], ['fee_2026-11', 0]]);
    equal('noviembre completo con lo que sobra en octubre: no avisa', P.conceptCheck(nov.concept, items, paidOf(pay('x', 400, '2026-11-28', { alloc: d400.alloc, allocTo: d400.allocTo, concept: nov.concept }), base), {}), null);
    // Un pago de MENOS: abono a noviembre
    const d100 = P.direct(items, ['fee_2026-11'], 10000, {});
    equal('Q100 dirigidos a noviembre: abono a esa cuota', [d100.alloc, d100.partial], [{ maintenance: 100 }, true]);
    const s100 = M.stateOf('r1', base.concat([pay('x', 100, '2026-11-28', { alloc: d100.alloc, allocTo: d100.allocTo })]), NO_MORA, '2026-11-28');
    equal('el motor: noviembre queda debiendo Q250 y octubre intacto', s100.items.map((x) => [x.id, x.capital]), [['fee_2026-10', 350], ['fee_2026-11', 250]]);
    equal('un abono que va todo a lo nombrado no avisa', P.conceptCheck('Abono cuota noviembre 2026', items, paidOf(pay('x', 100, '2026-11-28', { alloc: d100.alloc, allocTo: d100.allocTo }), base), {}), null);
    const partialOther = P.conceptCheck('Abono cuota noviembre 2026', items, paidOf(pay('x', 100, '2026-11-28'), base), {});
    equal('un abono "de noviembre" que el reparto normal llevaria a octubre si avisa', partialOther && partialOther.ids, ['fee_2026-11']);

    // El marbete (con la cuota de diciembre en su plazo): un "Pago de marbetes" normal va a la cuota mas antigua
    const withMarb = [c('2026-11'), c('2026-12'), marb];
    const stM = M.stateOf('r1', withMarb, NO_MORA, '2026-12-04');
    const itemsM = P.pendingItems(stM, withMarb, M);
    const mPay = pay('ma0161', 40, '2026-12-04T02:01:47.000Z', { concept: 'Pago de marbetes' });
    const probM = P.conceptCheck(mPay.concept, itemsM, paidOf(mPay, withMarb), { known: ['Pago de marbetes'] });
    equal('ASI PASO: "Pago de marbetes" sin dirigir se aplicaria a noviembre: se detecta', probM && [probM.pending, probM.named, probM.cargos, probM.months], [true, 'marbetes', ['marb'], []]);
    const dM = P.direct(itemsM, probM.ids, 4000, {});
    equal('dirigido al marbete', [dM.alloc, dM.allocTo], [{ extra: 40 }, ['marb']]);
    equal('un concepto libre con la cuota y el marbete ("cuota de diciembre mas 2 marbetes") nombra los dos', (() => { const x = P.conceptCheck('cuota de diciembre mas 2 marbetes', itemsM, paidOf(pay('y', 390, '2026-12-04'), withMarb), {}); return x && [x.months, x.cargos]; })(), [['fee_2026-12'], ['marb']]);
    // Lo nombrado que ya no se debe
    const paidNov = withMarb.concat([pay('pn', 350, '2026-12-02', { alloc: { maintenance: 350 }, allocTo: ['fee_2026-11'] })]);
    const stP = M.stateOf('r1', paidNov, NO_MORA, '2026-12-04');
    const itemsP = P.pendingItems(stP, paidNov, M);
    const probP = P.conceptCheck('Cuota - Noviembre 2026', itemsP, paidOf(pay('z', 350, '2026-12-04'), paidNov), {});
    equal('"Cuota - Noviembre 2026" cuando noviembre ya esta pagado y el pago iria a diciembre: avisa que no lo debe', probP && [probP.pending, probP.named, probP.missing], [false, 'noviembre 2026', 'noviembre 2026']);
    equal('un adelanto (no debe nada y el pago queda a favor) no avisa', P.conceptCheck('Cuota - Enero 2027', [], { rows: [], credit: 35000 }, {}), null);
    const noCargo = P.conceptCheck('Pago de marbetes', itemsP.filter((x) => x.id !== 'marb'), paidOf(pay('z', 40, '2026-12-04'), paidNov.filter((t) => t.id !== 'marb')), { known: ['Pago de marbetes'] });
    equal('"Pago de marbetes" sin tener el cargo: avisa que no lo debe', noCargo && [noCargo.pending, noCargo.named], [false, 'marbetes']);

    // Meses sueltos: marcar noviembre sin octubre
    equal('select con meses marcados uno por uno (opts.months)', (() => { const x = P.select(items, 0, { months: ['fee_2026-11'] }); return [x.periods, x.amount, x.ids]; })(), [['2026-11'], 350, ['fee_2026-11']]);
    equal('las casillas traen los ids que marcan (una por cuota y por cargo)', P.chips(itemsM).map((ch) => ch.ids), [['fee_2026-11'], ['fee_2026-12'], ['marb']]);
    const many = Array.from({ length: 16 }, (_, i) => ({ id: 'f' + i, kind: 'fee', period: `2025-${String((i % 12) + 1).padStart(2, '0')}`, capital: 100, mora: 0, amount: 100, parts: { fee: 100 } }));
    yes('una casilla de un ano junto marca todas las cuotas de ese ano', P.chips(many)[0].kind === 'year' && P.chips(many)[0].ids.length === P.chips(many)[0].count);

    // Con mora (La Perla): marcar un mes con su mora, y sin ella
    const lp = [fee('2026-09'), fee('2026-10')];
    const stL = stateOf(lp);
    const itemsL = P.pendingItems(stL, lp, M);
    const oct = itemsL.find((x) => x.id === 'fee_2026-10');
    const dL = P.direct(itemsL, ['fee_2026-10'], oct.capital + oct.mora, {});
    const sL = stateOf(lp.concat([pay('pl', (oct.capital + oct.mora) / 100, TODAY, { alloc: dL.alloc, allocTo: dL.allocTo })]));
    equal('con mora: octubre y su mora pagados, septiembre intacto (aunque sea mas antiguo)', [sL.items.find((x) => x.id === 'fee_2026-10').capital, sL.items.find((x) => x.id === 'fee_2026-10').mora, sL.items.find((x) => x.id === 'fee_2026-09').capital], [0, 0, 380]);
    const dLn = P.direct(itemsL, ['fee_2026-10'], oct.capital, { withMora: false });
    equal('sin su mora: solo la cuota', dLn.alloc, { maintenance: 300, water: 80 });

    // Al azar: el motor aplica cualquier pago dirigido a lo marcado, primero, y nunca pierde un centavo
    let bad = 0;
    for (let k = 0; k < 400; k++) {
        const n = 2 + (k % 4);
        const txs = [];
        for (let i = 0; i < n; i++) txs.push(fee(`2026-0${i + 3}`, { amount: 380 }));
        if (k % 3 === 0) txs.push({ id: 'cx', type: 'charge', kind: 'extra', resiId: 'r1', amount: 55, date: '2026-07-15', concept: 'Multa' });
        if (k % 5 === 0) txs.push(pay('prev', 100 + (k % 7) * 30, '2026-06-20'));
        const s0 = stateOf(txs);
        const it = P.pendingItems(s0, txs, M);
        const pick = it.filter((_, i) => (k >> i) % 2 === 1).map((x) => x.id);
        if (!pick.length) continue;
        const amount = 100 + ((k * 7919) % 250000);
        const dd = P.direct(it, pick, amount, {});
        const sumAlloc = Math.round(Object.values(dd.alloc).reduce((a, v) => a + v * 100, 0));
        const s1 = stateOf(txs.concat([pay('pz', amount / 100, TODAY, { alloc: dd.alloc, allocTo: dd.allocTo })]));
        const before = Object.fromEntries(s0.items.map((x) => [x.id, x]));
        const toMarked = s1.items.filter((x) => pick.includes(x.id)).reduce((a, x) => a + Math.round((before[x.id].capital - x.capital + before[x.id].mora - x.mora) * 100), 0);
        const owedBefore = Math.round((s0.capital + s0.mora) * 100), owedAfter = Math.round((s1.capital + s1.mora) * 100);
        const used = owedBefore - owedAfter + Math.round((s1.credit - s0.credit) * 100);
        if (sumAlloc !== amount || toMarked !== Math.min(amount, dd.covered) || used !== amount) bad++;
    }
    equal('400 pagos dirigidos al azar: lo marcado recibe primero (todo o lo que alcanza) y lo aplicado suma el pago', bad, 0);
}

console.log('\nLas cuentas no se cruzan (2026-12-11, segunda vez: la casa 25 de Delco II)');
{
    // ASI PASO: debia noviembre Q310, diciembre Q350 y un marbete Q40. Se marco noviembre y se cobraron Q350 (Q310 de noviembre
    // y Q40 del marbete): los Q40 que sobraron fueron a la cuota de diciembre y el marbete siguio sin pagar.
    const NO_MORA = {};
    const c = (period) => ({ id: `fee_${period}`, type: 'charge', kind: 'fee', resiId: 'r1', period, amount: 350, date: `${period}-01T12:00:00.000Z`, breakdown: { maintenance: 350 }, concept: 'Por aporte para mantenimiento' });
    const marb = { id: 'marb', type: 'charge', kind: 'extra', resiId: 'r1', amount: 40, date: '2026-12-11T17:02:33.000Z', concept: 'Pago de marbetes' };
    const base = [c('2026-11'), c('2026-12'), pay('ab', 40, '2026-11-20T15:00:00.000Z', { alloc: { maintenance: 40 }, allocTo: ['fee_2026-11'] }), marb];
    const items = P.pendingItems(M.stateOf('r1', base, NO_MORA, '2026-12-11'), base, M);
    equal('debe noviembre Q310, diciembre Q350 y el marbete Q40', items.map((x) => [x.id, x.capital]), [['fee_2026-11', 31000], ['fee_2026-12', 35000], ['marb', 4000]]);
    const paidOf = (payment) => R.paidBy(payment, base.concat([payment]), NO_MORA, M);
    // Lo que paso: noviembre marcado y Q350
    const d1 = P.direct(items, ['fee_2026-11'], 35000, {});
    const p1 = paidOf(pay('ma0209', 350, '2026-12-11T17:10:18.000Z', { alloc: d1.alloc, allocTo: d1.allocTo }));
    equal('con solo noviembre marcado sobran Q40 y se cruzarian a diciembre (el Ingreso ya no lo registra)', P.crossed(p1, d1.allocTo).map((r) => [r.id, r.capitalPaid]), [['fee_2026-12', 4000]]);
    // Lo correcto: noviembre y el marbete marcados
    const d2 = P.direct(items, ['fee_2026-11', 'marb'], 35000, {});
    const p2 = paidOf(pay('ma0209', 350, '2026-12-11T17:10:18.000Z', { alloc: d2.alloc, allocTo: d2.allocTo }));
    equal('con noviembre y el marbete marcados no se cruza nada: Q310 a noviembre y Q40 al marbete', [P.crossed(p2, d2.allocTo).length, p2.rows.map((r) => [r.id, r.capitalPaid])], [0, [['fee_2026-11', 31000], ['marb', 4000]]]);
    // Un abono a lo marcado (menos de lo marcado) tampoco se cruza
    const d3 = P.direct(items, ['fee_2026-11'], 20000, {});
    equal('un abono a lo marcado no se cruza', P.crossed(paidOf(pay('ab2', 200, '2026-12-11T17:10:18.000Z', { alloc: d3.alloc, allocTo: d3.allocTo })), d3.allocTo).length, 0);
    // Si lo marcado es todo lo que debe, lo que sobra queda a favor (no hay a donde cruzarse)
    const d4 = P.direct(items, ['fee_2026-11', 'fee_2026-12', 'marb'], 80000, {});
    const p4 = paidOf(pay('todo', 800, '2026-12-11T17:10:18.000Z', { alloc: d4.alloc, allocTo: d4.allocTo }));
    equal('marcado todo y sobra: queda a favor', [P.crossed(p4, d4.allocTo).length, p4.credit], [0, 10000]);

    // A que se aplica un pago sin nada marcado, segun su concepto
    const known = ['Pago de marbetes'];
    equal('"Pago de marbetes" va solo a los marbetes', P.conceptTarget(items, 'Pago de marbetes', { known }), { kind: 'cargo', ids: ['marb'] });
    equal('la cuota del mes va solo a las cuotas', P.conceptTarget(items, 'Cuota - Diciembre 2026', { fee: true, known }), { kind: 'cuota', ids: ['fee_2026-11', 'fee_2026-12'] });
    equal('Personalizar con otro texto pide marcar', P.conceptTarget(items, 'Pago de Mario', { custom: true, known }), { kind: 'libre', ids: [] });
    equal('Personalizar con el nombre de un cargo que debe va a ese cargo', P.conceptTarget(items, 'pago de MARBETES', { custom: true, known }), { kind: 'cargo', ids: ['marb'] });
    equal('un concepto guardado que dice cuota va a las cuotas; otro cualquiera pide marcar', [P.conceptTarget(items, 'Pago de mantenimiento', { known }).kind, P.conceptTarget(items, 'Aportación', { known }).kind], ['cuota', 'libre']);
    const noMarb = items.filter((x) => x.id !== 'marb');
    equal('"Pago de marbetes" sin marbete pendiente: es de un cargo, pero no hay a que aplicarlo', P.conceptTarget(noMarb, 'Pago de marbetes', { known }), { kind: 'cargo', ids: [] });
    equal('sin concepto, nada', P.conceptTarget(items, '', {}), null);
    // Un pago de cuota sin marcar por mas de lo que debe de cuotas iria al marbete: se cruza
    const plain = paidOf(pay('cuotas', 700, '2026-12-11T17:10:18.000Z'));
    equal('Q700 de cuotas sin dirigir pagarian tambien el marbete (se cruza)', P.crossed(plain, ['fee_2026-11', 'fee_2026-12']).map((r) => r.id), ['marb']);
}

{
    const oikos = read('finanzas/index.html');
    yes('el Ingreso: lo marcado o, sin marcar, el concepto (incTarget); Personalizar pide marcar y lo que sobra no se cruza (incApplyProblem)', /function incTarget\(\)/.test(oikos) && /SisdelPago\.conceptTarget\(incMonths\.items, incConceptNow\(\), \{ fee: type === 'fee', custom: type === 'custom', known: fixedIncomeConcepts\(\) \}\)/.test(oikos) && /return \{ type: 'select'/.test(oikos) && /return \{ type: 'overflow'/.test(oikos) && /Las cuentas no se cruzan: marque arriba/.test(oikos));
    yes('un pago de cuota sin marcar sigue siendo uno normal salvo que fuera a dar a un cargo', /if \(t\.kind === 'cuota'\) \{[\s\S]{0,400}if \(!SisdelPago\.crossed\(plain, t\.ids\)\.length\) return null;/.test(oikos));
    yes('Corregir a que se aplico no guarda si lo que sobra se cruza', /afx\.cross = SisdelPago\.crossed\(paidNext, dir\.allocTo\)/.test(oikos) && /reason\.length < 5 \|\| afx\.cross > 0/.test(oikos));
    yes('el aviso del tablero trae los pagos dirigidos cuyo sobrante cayo en otra cosa', /const cross = directed \? SisdelPago\.crossed\(paid, t\.allocTo\)/.test(oikos) && /Sobraron \$\{formatMoney\(row\.problem\.cross \/ 100\)\}/.test(oikos));
}

console.log(`\n${passed} pruebas pasaron, ${failures.length} fallaron`);
if (failures.length) { console.log('Fallaron:\n  - ' + failures.join('\n  - ')); process.exit(1); }
