// Control de recibos de TODOS los condominios (o de uno): numeros de recibo que el contador ya paso y que no tienen ningun
// pago ni gasto en la nube, e intentos de registro que nunca llegaron a ser un movimiento. Solo lee.
//
// Asi se encontraron, el 2026-12-09, los dos pagos que se perdieron a medianoche (Delco II, recibo 187; La Perla, recibo 74):
// el recibo se numero, el vecino recibio su comprobante y el pago nunca llego a la nube. El mismo cruce lo hace OIKOS cada
// vez que se abre (Contabilidad > Control de recibos, y el aviso del tablero): finanzas/sisdel-reportes.js, receiptControl.
//
// Uso:
//   cd scripts && node auditar-recibos.mjs                                   emulador, todos los condominios
//   GOOGLE_CLOUD_QUOTA_PROJECT=sisdel-datacenter node auditar-recibos.mjs --target=prod
//   node auditar-recibos.mjs --target=prod --condo=<id>                      uno solo
//   node auditar-recibos.mjs --target=prod --quien                           de cada numero que falta, quien movio el contador (bitacora)
// No muestra nombres de vecinos ni montos de terceros: el numero, las fechas y el lote de los recibos vecinos.
import { createRequire } from 'node:module';
import { connect, parseArgs } from './admin.mjs';

const require = createRequire(import.meta.url);
const R = require('../finanzas/sisdel-reportes.js');
const args = parseArgs();
const db = connect(args.target === 'prod' ? 'prod' : 'emulator');
const when = (v) => { const d = v && v.toDate ? v.toDate() : new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('es-GT', { timeZone: 'America/Guatemala', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }); };
const side = (t) => (t ? `${t.ref} (${t.type === 'expense' ? 'gasto' : t.resiId || 'pago'}, ${when(t.at)})` : 'ninguno');

const condos = (await db.collection('condominios').get()).docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((c) => !args.condo || c.id === String(args.condo))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
if (!condos.length) { console.error('No hay condominios que revisar.'); process.exit(1); }

let alerts = 0;
for (const c of condos) {
    const base = `condominios/${c.id}`;
    const col = db.collection(`${base}/finanzas_movimientos`);
    const [inc, exp, settings, tries] = await Promise.all([
        col.where('type', '==', 'income').get(), col.where('type', '==', 'expense').get(),
        db.doc(`${base}/finanzas_config/oikos_settings`).get(), db.collection(`${base}/finanzas_intentos`).get()
    ]);
    const txs = [...inc.docs, ...exp.docs].map((d) => ({ id: d.id, ...d.data() }));
    const notes = tries.docs.map((d) => ({ id: d.id, ...d.data() }));
    const control = R.receiptControl(txs, {
        counter: (settings.data() || {}).receiptCounter,
        attempts: notes.filter((n) => n.kind !== 'revision'), reviews: notes.filter((n) => n.kind === 'revision')
    });
    const k = control.counts;
    console.log(`\n== ${c.name} (${c.id})`);
    if (!k.issued) { console.log('   sin recibos numerados'); continue; }
    console.log(`   recibos emitidos ${k.issued}: ${k.registered} registrados, ${k.annulled} anulados, ${k.missing} SIN MOVIMIENTO, ${k.reviewed} ya revisados, ${k.fixed || 0} corregidos solos, ${k.repeated} numeros repetidos; intentos sin movimiento: ${control.lostAttempts.length}`);
    alerts += control.alert;
    let moves = null;
    if (control.missing.length && args.quien) {
        const log = await db.collection(`${base}/bitacora`).where('docId', '==', 'oikos_settings').get();
        moves = log.docs.map((d) => d.data()).filter((e) => e.changes && e.changes.receiptCounter);
    }
    for (const m of control.missing) {
        const hit = moves ? moves.filter((e) => Number(e.changes.receiptCounter.to) === m.n).sort((a, b) => a.at.toMillis() - b.at.toMillis())[0] : null;
        console.log(`   FALTA el recibo ${m.n}: entre ${side(m.before)} y ${side(m.after)}`
            + (m.attempt ? ` | intento anotado ${when(m.attempt.at)} (${m.attempt.type === 'expense' ? 'gasto' : m.attempt.resiId || 'pago'})` : ' | sin intento anotado')
            + (hit ? ` | el contador paso ${when(hit.at)} (${hit.actorRole || hit.actorType || ''})` : ''));
    }
    for (const f of control.fixed || []) console.log(`   corregido solo: ${f.n ? 'el ' + f.n : 'un intento sin numero'} se registro como ${f.fix.tx.ref} (${f.fix.how})`);
    for (const a of control.lostAttempts) console.log(`   INTENTO sin movimiento: ${a.receiptNum || 'sin numero'} del ${when(a.at)} (${a.type === 'expense' ? 'gasto' : a.resiId || 'pago'})`);
    for (const j of control.jumps) console.log(`   salto de numeracion: del ${j.from} al ${j.to} (${j.count} numeros sin usar; no se cuentan como perdidos)`);
    for (const r of control.repeated) console.log(`   numero repetido ${r.n}: ${r.items.map((t) => t.ref + (t.deleted ? ' anulado' : '')).join(', ')}`);
}
console.log(`\n${condos.length} condominio(s) revisados. Por atender: ${alerts}.`);
process.exit(0);
