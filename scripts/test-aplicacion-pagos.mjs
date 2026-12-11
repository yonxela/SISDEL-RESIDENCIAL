// Pruebas del plan para corregir a que se aplicaron los pagos ya registrados (lib-aplicacion-pagos.mjs): sin emuladores.
// Uso: node test-aplicacion-pagos.mjs (tambien corre con npm test). Datos inventados.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { planCorrections, isCashPayment, isDefaultFeeConcept } from './lib-aplicacion-pagos.mjs';

const require = createRequire(import.meta.url);
const M = require('../finanzas/sisdel-mora.js');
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

console.log('\nLo que debe tener el programa');
{
    const prog = read('scripts/corregir-aplicacion-pagos.mjs');
    yes('es simulacro por defecto, en la nube pide la frase y guarda el respaldo y la lista fuera del repositorio', /const apply = !!args\.aplicar;/.test(prog) && /args\.confirmo !== CONFIRM/.test(prog) && /insideGit\(folder\)/.test(prog) && /respaldo-\$\{target\}/.test(prog) && /mode: 0o600/.test(prog));
    yes('reemplaza el reparto entero (update) y anota updated_at', /batch\.update\(db\.doc\(`condominios\/\$\{condo\.id\}\/finanzas_movimientos\/\$\{docOf\.get\(r\.id\)\}`\), \{\s*alloc: r\.alloc, allocTo: r\.allocTo, allocFix: r\.allocFix, updated_at: at/.test(prog));
    yes('un saldo a favor inicial o un pago anulado no son pagos en dinero', !isCashPayment({ type: 'income', resiId: 'x', openingCredit: true }) && !isCashPayment({ type: 'income', resiId: 'x', deleted: true }) && isCashPayment({ type: 'income', resiId: 'x' }));
}

console.log(`\n${passed} pruebas pasaron, ${failures.length} fallaron`);
if (failures.length) { console.log('Fallaron:\n  - ' + failures.join('\n  - ')); process.exit(1); }
