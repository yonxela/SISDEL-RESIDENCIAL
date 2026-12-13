// Pruebas del plan para corregir a que se aplicaron los pagos ya registrados (lib-aplicacion-pagos.mjs): sin emuladores.
// Uso: node test-aplicacion-pagos.mjs (tambien corre con npm test). Datos inventados.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { planCorrections, planByRule, sameCoverage, sameDirection, isCashPayment, isDefaultFeeConcept } from './lib-aplicacion-pagos.mjs';

const require = createRequire(import.meta.url);
const M = require('../finanzas/sisdel-mora.js');
const A = require('../finanzas/sisdel-aplicacion.js');
const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, value) => equal(name, !!value, true);

const NO_MORA = {};
const AT = '2026-12-11T15:00:00.000Z';
const fee = (rid, period, amount = 350) => ({ id: `fee_${rid}_${period}`, type: 'charge', kind: 'fee', resiId: rid, period, amount, date: `${period}-01T12:00:00.000Z`, breakdown: { maintenance: amount }, concept: 'Cuota' });
const pay = (rid, id, amount, date, concept, extra) => ({ id, type: 'income', resiId: rid, amount, date, concept, receiptNum: id.toUpperCase(), ...extra });
const capitals = (txs, rid, day = '2026-12-11') => M.stateOf(rid, txs, NO_MORA, day).items.map((x) => [x.id, x.capital]);

console.log('\nUn pago "de noviembre" aplicado a octubre y uno "de marbetes" aplicado a noviembre (como la casa 25 de Delco II)');
const marb = { id: 'marb_r1', type: 'charge', kind: 'extra', resiId: 'r1', amount: 40, date: '2026-12-04T02:00:26.000Z', concept: 'Pago de marbetes' };
const txs = [
    fee('r1', '2026-10'), fee('r1', '2026-11'), fee('r1', '2026-12'), marb,
    pay('r1', 'ma0129', 350, '2026-12-02T16:03:07.000Z', 'Cuota - Noviembre 2026'),
    pay('r1', 'ma0161', 40, '2026-12-04T02:01:47.000Z', 'Pago de marbetes'),
    // otro residente sin problemas: su pago dice octubre y cubre octubre
    fee('r2', '2026-10'), pay('r2', 'ok0001', 350, '2026-10-20T15:00:00.000Z', 'Cuota - Octubre 2026'),
    // un pago anulado no se toca
    pay('r2', 'an0001', 350, '2026-11-20T15:00:00.000Z', 'Cuota - Noviembre 2026', { deleted: true }),
    // un saldo a favor inicial tampoco
    pay('r3', 'sf', 100, '2026-11-01T12:00:00.000Z', 'Saldo a favor inicial', { openingCredit: true })
];
equal('ASI ESTA: octubre pagado, noviembre con Q40 de abono y el marbete sin pagar', capitals(txs, 'r1').sort(), [['fee_r1_2026-10', 0], ['fee_r1_2026-11', 310], ['fee_r1_2026-12', 350], ['marb_r1', 40]]);
const plan = planCorrections(txs, NO_MORA, { at: AT });
equal('dos pagos por corregir, los dos de r1, en orden', plan.map((r) => [r.id, r.status, r.named]), [['ma0129', 'corregir', 'noviembre de 2026'], ['ma0161', 'corregir', 'marbetes']]);
equal('antes y despues, en palabras', plan.map((r) => [r.before, r.after]), [['Cuota de mantenimiento - octubre 2026 Q350.00', 'Cuota de mantenimiento - noviembre 2026 Q350.00'], ['Abono a cuota de mantenimiento - octubre 2026 Q40.00', 'Pago de marbetes Q40.00']]);
equal('el reparto dirigido de cada uno', plan.map((r) => [r.alloc, r.allocTo]), [[{ maintenance: 350 }, ['fee_r1_2026-11']], [{ extra: 40 }, ['marb_r1']]]);
const fixed = txs.map((t) => { const r = plan.find((x) => x.id === t.id); return r ? { ...t, alloc: r.alloc, allocTo: r.allocTo, allocFix: r.allocFix } : t; });
equal('con la correccion: noviembre y el marbete pagados; se deben octubre y diciembre (el total no cambia)', capitals(fixed, 'r1').filter(([, c]) => c > 0).map(([id]) => id), ['fee_r1_2026-10', 'fee_r1_2026-12']);
equal('lo que debe en total es el mismo', [M.stateOf('r1', txs, NO_MORA, '2026-12-11').capital, M.stateOf('r1', fixed, NO_MORA, '2026-12-11').capital], [700, 700]);
const fix0 = plan[0].allocFix[0];
equal('el rastro: quien, motivo y como estaba', [fix0.by, fix0.byName, fix0.at, fix0.before, /El concepto dice «noviembre de 2026» y el pago se había aplicado a: Cuota de mantenimiento - octubre 2026/.test(fix0.reason), fix0.reason.length <= 300], ['sistema', 'Revisión de SISDEL', AT, { alloc: null, allocTo: null }, true, true]);
equal('volver a correr sobre lo corregido no cambia nada (los pagos con allocFix no se tocan)', planCorrections(fixed, NO_MORA, { at: AT }), []);

console.log('\nLo que no se decide solo');
{
    // Noviembre ya estaba pagado (pago dirigido) y otro pago dice "noviembre" otra vez: no lo debia (posible duplicado)
    const dup = [fee('r1', '2026-10'), fee('r1', '2026-11'),
        pay('r1', 'p1', 350, '2026-11-10T15:00:00.000Z', 'Cuota - Noviembre 2026', { alloc: { maintenance: 350 }, allocTo: ['fee_r1_2026-11'] }),
        pay('r1', 'p2', 350, '2026-11-20T15:00:00.000Z', 'Pago cuota noviembre 2026')];
    const p = planCorrections(dup, NO_MORA, { at: AT });
    equal('un pago que nombra un mes ya pagado queda "revisar" (no se toca)', p.map((r) => [r.id, r.status, r.why]), [['p2', 'revisar', 'no debía noviembre 2026 al pagar']]);
    // Un adelanto: dice enero de 2027 (aun sin cuota) y no debia nada: queda a favor, no es un error
    const adv = [fee('r1', '2026-11'), pay('r1', 'p1', 350, '2026-11-10T15:00:00.000Z', 'Cuota noviembre'), pay('r1', 'p2', 350, '2026-11-20T15:00:00.000Z', 'Cuota - Enero 2027')];
    equal('un adelanto que queda a favor no sale', planCorrections(adv, NO_MORA, { at: AT }), []);
    // Un abono que dice noviembre por menos de la cuota, aplicado a octubre: se dirige a noviembre
    const part = [fee('r1', '2026-10'), fee('r1', '2026-11'), pay('r1', 'p1', 100, '2026-11-20T15:00:00.000Z', 'Abono cuota noviembre 2026')];
    const pp = planCorrections(part, NO_MORA, { at: AT });
    equal('un abono "de noviembre" aplicado a octubre se dirige a noviembre', pp.map((r) => [r.status, r.alloc, r.allocTo]), [['corregir', { maintenance: 100 }, ['fee_r1_2026-11']]]);
}

console.log('\nLa opcion "cuota del mes" y lo que sobra de lo marcado (casa 25 de Delco II, 2026-12-11)');
{
    yes('"Cuota - Noviembre 2026" registrado en noviembre es la opcion de la lista; registrado en diciembre, no', isDefaultFeeConcept('Cuota - Noviembre 2026', '2026-11-28T16:03:07.000Z') && !isDefaultFeeConcept('Cuota - Noviembre 2026', '2026-12-02T16:03:07.000Z') && !isDefaultFeeConcept('Pago cuota noviembre 2026', '2026-11-28T16:03:07.000Z'));
    // Pago con la opcion de la lista el 28/11 que se aplico a octubre: no dice que mes pagaba, lo decide la oficina
    const def = [fee('r4', '2026-10'), fee('r4', '2026-11'), pay('r4', 'd1', 350, '2026-11-28T16:03:07.000Z', 'Cuota - Noviembre 2026')];
    equal('la opcion "cuota del mes" queda "revisar" (no se toca)', planCorrections(def, NO_MORA, { at: AT }).map((r) => [r.id, r.status, /cuota del mes/.test(r.why)]), [['d1', 'revisar', true]]);
    // Q350 marcados a noviembre, que debia Q310: los Q40 que sobraron cayeron en diciembre (el residente pagaba el marbete)
    const over = [fee('r5', '2026-11'), fee('r5', '2026-12'),
        pay('r5', 'a1', 40, '2026-11-20T15:00:00.000Z', 'Abono noviembre 2026', { alloc: { maintenance: 40 }, allocTo: ['fee_r5_2026-11'] }),
        { id: 'marb_r5', type: 'charge', kind: 'extra', resiId: 'r5', amount: 40, date: '2026-12-11T17:02:33.000Z', concept: 'Pago de marbetes' },
        pay('r5', 'ma0209', 350, '2026-12-11T17:10:18.000Z', 'Pago de cuota de mantenimiento correspondiente a noviembre de 2026', { alloc: { fee: 40, maintenance: 310 }, allocTo: ['fee_r5_2026-11'] })];
    equal('ASI ESTA: diciembre con Q40 abonados y el marbete sin pagar', capitals(over, 'r5').filter(([, c]) => c > 0), [['fee_r5_2026-12', 310], ['marb_r5', 40]]);
    equal('el pago cuyo sobrante cayo en otra cosa queda "revisar" con lo que sobro', planCorrections(over, NO_MORA, { at: AT }).map((r) => [r.id, r.status, r.why]), [['ma0209', 'revisar', 'sobraron Q40.00 de lo marcado y se aplicaron a otra cosa: la oficina decide a qué van']]);
}

console.log('\nCon mora (como La Perla): el pago va a la cuota nombrada y a su mora');
{
    const RULES = { moraRules: [{ from: '2026-01-01', percent: 3, graceDays: 5, payFirst: 'fee' }] };
    const lp = [fee('r1', '2026-08', 380), fee('r1', '2026-09', 380), pay('r1', 'p1', 391.4, '2026-10-20T15:00:00.000Z', 'Cuota de septiembre 2026 y mora')];
    const p = planCorrections(lp, RULES, { at: AT });
    equal('se corrige a septiembre', p.map((r) => [r.status, r.allocTo]), [['corregir', ['fee_r1_2026-09']]]);
    const fixedL = lp.map((t) => (t.id === 'p1' ? { ...t, alloc: p[0].alloc, allocTo: p[0].allocTo } : t));
    const st = M.stateOf('r1', fixedL, RULES, '2026-10-20');
    equal('septiembre queda pagado y agosto sigue debiendose', st.items.map((x) => [x.id, x.capital]), [['fee_r1_2026-08', 380], ['fee_r1_2026-09', 0]]);
}

console.log('\nLa regla de la administracion (2026-12-13): pago de marbetes al marbete; lo demas, a las cuotas mas antiguas');
{
    const cargo = (rid, id, amount, date) => ({ id, type: 'charge', kind: 'extra', resiId: rid, amount, date, concept: 'Pago de marbetes' });
    const apply = (txs, plan) => txs.map((t) => {
        const r = plan.find((x) => x.id === t.id && ['corregir', 'marcar'].includes(x.status));
        if (!r) return t;
        const n = { ...t, allocFix: r.allocFix };
        if (r.status === 'corregir') { if (r.alloc) { n.alloc = r.alloc; n.allocTo = r.allocTo; } else { delete n.alloc; delete n.allocTo; } }
        return n;
    });
    // Tres residentes: uno que pago el marbete y cayo en la cuota; uno que dijo "septiembre" y se aplico a lo mas antiguo; uno sin cargo de marbete
    const txs = [
        fee('a', '2026-10'), fee('a', '2026-11'), fee('a', '2026-12'), cargo('a', 'marb_a', 40, '2026-12-04T02:00:00.000Z'),
        pay('a', 'a1', 350, '2026-12-02T16:00:00.000Z', 'Pago de cuota de octubre 2026'),
        pay('a', 'a2', 40, '2026-12-04T02:01:00.000Z', 'Pago de marbetes'),
        fee('b', '2026-08'), fee('b', '2026-09'), fee('b', '2026-10'),
        pay('b', 'b1', 350, '2026-10-20T15:00:00.000Z', 'Cuota de mantenimiento correspondiente a septiembre 2026'),
        fee('c', '2026-12'), pay('c', 'c1', 20, '2026-12-03T15:00:00.000Z', 'Pago de marbetes')
    ];
    const plan = planByRule(txs, NO_MORA, { at: AT });
    equal('el de a: el pago de marbetes se corrige; el de la cuota de octubre ya estaba a lo mas antiguo (solo se anota)', plan.filter((r) => r.resiId === 'a').map((r) => [r.id, r.kind, r.status, r.alloc, r.allocTo]), [['a2', 'marbete', 'corregir', { extra: 40 }, ['marb_a']]]);
    equal('el de b: "septiembre" aplicado a agosto (lo mas antiguo) ya cumple la regla: se anota la revision y no se mueve nada', plan.filter((r) => r.resiId === 'b').map((r) => [r.id, r.kind, r.status, r.alloc, r.allocTo]), [['b1', 'cuotas', 'marcar', null, null]]);
    equal('el de c: pago de marbetes y no habia cargo de marbete: lo decide la oficina, no se toca', plan.filter((r) => r.resiId === 'c').map((r) => [r.id, r.status, /no había ningún cargo de marbete pendiente/.test(r.why)]), [['c1', 'revisar', true]]);
    const after = apply(txs, plan);
    const owed = (list, rid) => M.stateOf(rid, list, NO_MORA, '2026-12-11').items.filter((x) => x.capital > 0).map((x) => [x.id, x.capital]);
    equal('a: antes debia noviembre (con Q40 abonados), diciembre y el marbete; despues el marbete esta pagado y noviembre completa', [owed(txs, 'a'), owed(after, 'a')], [[['fee_a_2026-11', 310], ['fee_a_2026-12', 350], ['marb_a', 40]], [['fee_a_2026-11', 350], ['fee_a_2026-12', 350]]]);
    equal('el total que debe cada residente no cambia', ['a', 'b', 'c'].map((rid) => M.stateOf(rid, txs, NO_MORA, '2026-12-11').capital === M.stateOf(rid, after, NO_MORA, '2026-12-11').capital), [true, true, true]);
    equal('volver a correr sobre lo corregido solo deja lo que no se pudo decidir', planByRule(after, NO_MORA, { at: AT }).map((r) => [r.id, r.status]), [['c1', 'revisar']]);
    equal('el rastro de un corregido: Revision de SISDEL, el motivo dice a donde va y como estaba', (() => { const e = plan.find((r) => r.id === 'a2').allocFix[0]; return [e.by, e.byName, /Se aplica al pago de marbetes/.test(e.reason), /Estaba aplicado a: Abono a cuota de mantenimiento - octubre 2026 Q40\.00|Estaba aplicado a: .+/.test(e.reason), e.after]; })(), ['sistema', 'Revisión de SISDEL', true, true, { alloc: { extra: 40 }, allocTo: ['marb_a'] }]);
    // En la pantalla (boton "Corregir todos con la regla" de OIKOS): las reglas de Firestore solo dejan guardar un reparto
    // DIRIGIDO, asi que las cuotas se dirigen a las cuotas que el motor ya cubria; el rastro dice quien lo hizo
    const screen = A.planByRule(txs, NO_MORA, { M, R: require('../finanzas/sisdel-recibo.js'), P: require('../finanzas/sisdel-pago.js'), at: AT, directOnly: true, by: 'u-admin', byName: 'Administradora' });
    equal('en la pantalla: el marbete igual; "septiembre" aplicado a agosto queda dirigido a agosto (cubre lo mismo) y c1 para la oficina', screen.map((r) => [r.id, r.status, r.same, r.allocTo]), [['a2', 'corregir', false, ['marb_a']], ['b1', 'corregir', true, ['fee_b_2026-08']], ['c1', 'revisar', undefined, null]]);
    yes('en la pantalla el rastro lleva al usuario y dice que ya cubria lo mismo', screen[1].allocFix[0].by === 'u-admin' && screen[1].allocFix[0].byName === 'Administradora' && /Ya cubría lo mismo/.test(screen[1].allocFix[0].reason));
    const afterScreen = apply(txs, screen);
    equal('en la pantalla tampoco cambia lo que debe nadie, ni el detalle', ['a', 'b', 'c'].map((rid) => JSON.stringify(owed(after, rid)) === JSON.stringify(owed(afterScreen, rid))), [true, true, true]);
    yes('todo lo que se corrige en la pantalla lleva alloc y allocTo (las reglas no dejan guardar un reparto vacio)', screen.filter((r) => r.status !== 'revisar').every((r) => r.alloc && Object.keys(r.alloc).length && r.allocTo.length));
    equal('un marcado dice que se deja como esta y su allocFix queda igual (null)', (() => { const e = plan.find((r) => r.id === 'b1').allocFix[0]; return [/Se aplica a las cuotas de los meses más antiguos/.test(e.reason), /se deja como está/.test(e.reason), e.after]; })(), [true, true, { alloc: null, allocTo: null }]);
}
{
    // Un pago de cuotas que el motor aplicaria a un CARGO mas antiguo (un marbete cargado antes que las cuotas): se dirige a las cuotas
    const old = [{ id: 'marb_d', type: 'charge', kind: 'extra', resiId: 'd', amount: 40, date: '2026-09-01T12:00:00.000Z', concept: 'Pago de marbetes' }, fee('d', '2026-10'), fee('d', '2026-11'),
        pay('d', 'd1', 350, '2026-11-20T15:00:00.000Z', 'Cuota de mantenimiento correspondiente a noviembre 2026')];
    const p = planByRule(old, NO_MORA, { at: AT });
    equal('un pago de cuotas no paga un cargo: se dirige a las cuotas mas antiguas y el marbete queda debiendose', p.map((r) => [r.id, r.kind, r.status, r.allocTo]), [['d1', 'cuotas', 'corregir', ['fee_d_2026-10', 'fee_d_2026-11']]]);
    const fx = old.map((t) => (t.id === 'd1' ? { ...t, alloc: p[0].alloc, allocTo: p[0].allocTo, allocFix: p[0].allocFix } : t));
    equal('queda pagada la de octubre (la mas antigua) y siguen debiendose noviembre y el marbete', M.stateOf('d', fx, NO_MORA, '2026-12-11').items.filter((x) => x.capital > 0).map((x) => [x.id, x.capital]).sort(), [['fee_d_2026-11', 350], ['marb_d', 40]]);
    // Un pago de marbetes mayor que el marbete: si lo que sobra caeria en una cuota, lo decide la oficina; si no debe ninguna, queda a favor
    const more = [{ id: 'marb_e', type: 'charge', kind: 'extra', resiId: 'e', amount: 40, date: '2026-12-03T20:00:00.000Z', concept: 'Pago de marbetes' }, fee('e', '2026-12'),
        pay('e', 'e1', 60, '2026-12-04T15:00:00.000Z', 'Pago de marbetes', { alloc: { fee: 60 }, allocTo: ['fee_e_2026-12'] })];
    equal('Q60 de marbete con Q40 de marbete y una cuota abierta: el resto caeria en la cuota, queda "revisar"', planByRule(more, NO_MORA, { at: AT }).map((r) => [r.id, r.status, /el resto caería en una cuota/.test(r.why)]), [['e1', 'revisar', true]]);
    const credit = [{ id: 'marb_g', type: 'charge', kind: 'extra', resiId: 'g', amount: 40, date: '2026-12-03T20:00:00.000Z', concept: 'Pago de marbetes' }, fee('g', '2026-11'),
        pay('g', 'pg0', 350, '2026-11-10T15:00:00.000Z', 'Cuota noviembre 2026'),
        pay('g', 'g1', 60, '2026-12-04T15:00:00.000Z', 'Pago de marbetes', { alloc: { fee: 60 }, allocTo: ['fee_g_2026-11'] })];
    const pg = planByRule(credit, NO_MORA, { at: AT });
    equal('Q60 de marbete con Q40 de marbete y sin cuotas abiertas: Q40 al marbete y Q20 quedan a favor; cubria lo mismo pero guardaba otra direccion: se corrige (no solo se anota)', pg.map((r) => [r.id, r.status, r.allocTo, r.after]), [['g1', 'corregir', ['marb_g'], 'Pago de marbetes Q40.00 + Saldo a favor para las próximas cuotas Q20.00']]);
    yes('su motivo dice que ya cubria lo mismo y que queda guardado segun la regla', /Ya cubría lo mismo: queda guardado según la regla\./.test(pg[0].allocFix[0].reason));
    const already = credit.map((t) => (t.id === 'g1' ? { ...t, alloc: pg[0].alloc, allocTo: pg[0].allocTo } : t));
    equal('con la direccion que da la regla el aviso ya no lo marca y no se toca', planByRule(already, NO_MORA, { at: AT }), []);
    yes('sameDirection: sin direccion es igual a null, y no importa el orden de las llaves ni de los ids', sameDirection({}, { alloc: null, allocTo: null }) && sameDirection({ alloc: { fee: 10, extra: 5 }, allocTo: ['b', 'a'] }, { alloc: { extra: 5, fee: 10.001 }, allocTo: ['a', 'b'] }) && !sameDirection({ alloc: { fee: 60 }, allocTo: ['x'] }, { alloc: { extra: 40 }, allocTo: ['m'] }) && !sameDirection({}, { alloc: { fee: 1 }, allocTo: ['x'] }));
    // Un pago que no marca el aviso (los de una carga que van a un cargo a proposito) no se toca
    const arrears = [{ id: 'atrasado2025_f', type: 'charge', kind: 'extra', resiId: 'f', amount: 500, date: '2026-01-01T12:00:00.000Z', concept: 'Cuotas atrasadas de 2025' }, pay('f', 'pago2025_f', 500, '2026-01-15T18:00:00.000Z', 'Pago de cuotas atrasadas de 2025')];
    equal('un pago de una carga que paga un cargo a proposito y no marca el aviso no se toca', planByRule(arrears, NO_MORA, { at: AT }), []);
    yes('sameCoverage compara lo cubierto por cuota, mora y saldo a favor', sameCoverage({ rows: [{ id: 'x', capitalPaid: 5, moraPaid: 0 }], credit: 0 }, { rows: [{ id: 'x', capitalPaid: 5, moraPaid: 0 }], credit: 0 }) && !sameCoverage({ rows: [{ id: 'x', capitalPaid: 5, moraPaid: 0 }], credit: 0 }, { rows: [{ id: 'y', capitalPaid: 5, moraPaid: 0 }], credit: 0 }));
}

console.log('\nLo que debe tener el programa');
{
    const prog = read('scripts/corregir-aplicacion-pagos.mjs');
    yes('es simulacro por defecto, en la nube pide la frase y guarda el respaldo y la lista fuera del repositorio', /const apply = !!args\.aplicar;/.test(prog) && /args\.confirmo !== CONFIRM/.test(prog) && /insideGit\(folder\)/.test(prog) && /respaldo-\$\{target\}/.test(prog) && /mode: 0o600/.test(prog));
    yes('corregir reemplaza el reparto (alloc, allocTo y allocFix; sin direccion se quitan los campos) y marcar solo anota la revision; los dos anotan updated_at', /\? \{ allocFix: r\.allocFix, updated_at: at \}/.test(prog) && /: \{ alloc: r\.alloc \|\| FieldValue\.delete\(\), allocTo: r\.allocTo \|\| FieldValue\.delete\(\), allocFix: r\.allocFix, updated_at: at \}/.test(prog));
    yes('la regla de la administracion es la de por defecto y --solo-concepto trae la anterior', /const plan = args\['solo-concepto'\] \? planCorrections : planByRule;/.test(prog) && /import \{ planCorrections, planByRule \}/.test(prog));
    yes('comprueba por residente que el total que debe no cambia', /TOTAL CAMBIA/.test(prog) && /Comprobacion: \$\{touched\.size\} residentes tocados/.test(prog));
    yes('un saldo a favor inicial o un pago anulado no son pagos en dinero', !isCashPayment({ type: 'income', resiId: 'x', openingCredit: true }) && !isCashPayment({ type: 'income', resiId: 'x', deleted: true }) && isCashPayment({ type: 'income', resiId: 'x' }));
}

console.log(`\n${passed} pruebas pasaron, ${failures.length} fallaron`);
if (failures.length) { console.log('Fallaron:\n  - ' + failures.join('\n  - ')); process.exit(1); }
