// Corrige a que se aplicaron los pagos YA registrados cuyo concepto nombra un mes o un cargo que el residente debia y que el
// pago no cubrio (2026-12-11, casa 25 de Delco II: "Cuota - Noviembre 2026" se aplico a octubre y "Pago de marbetes" a
// noviembre). Hace lo mismo que la oficina con "Corregir a que se aplico" en el detalle del pago: el pago queda DIRIGIDO
// (alloc + allocTo) a lo que dice su concepto y guarda el rastro (allocFix: cuando, motivo y como estaba). El monto, el
// residente, la fecha y el comprobante no cambian; el servidor vuelve a calcular quien es moroso y la bitacora anota el cambio.
// Los que no se pueden decidir solos ("revisar": no debia lo nombrado al pagar) se listan para la oficina (el aviso del
// tablero de OIKOS los muestra con su boton Corregir).
//
// Uso (simulacro por defecto: no escribe nada):
//   cd scripts && node corregir-aplicacion-pagos.mjs                                    emulador, todos los condominios
//   GOOGLE_CLOUD_QUOTA_PROJECT=sisdel-datacenter node corregir-aplicacion-pagos.mjs --target=prod [--condo=<id>]
//   ... --aplicar --confirmo="CORREGIR PAGOS"   escribe (en la nube pide la frase). Antes guarda un respaldo FUERA del
//                                               repositorio (~/Desktop/CORRECCION PAGOS <fecha>, o --carpeta=)
// La consola solo muestra lote, recibo, fecha, monto y concepto (sin nombres); la lista completa va al CSV de la carpeta.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, parseArgs } from './admin.mjs';
import { planCorrections } from './lib-aplicacion-pagos.mjs';

const CONFIRM = 'CORREGIR PAGOS';
const args = parseArgs();
const target = args.target === 'prod' ? 'prod' : 'emulator';
const apply = !!args.aplicar;
if (apply && target === 'prod' && args.confirmo !== CONFIRM) {
    console.error(`Para escribir en la nube agregue --confirmo="${CONFIRM}"`);
    process.exit(1);
}
const db = connect(target);
const at = new Date().toISOString();

function insideGit(folder) {
    let dir = path.resolve(folder);
    for (;;) {
        if (fs.existsSync(path.join(dir, '.git'))) return true;
        const parent = path.dirname(dir);
        if (parent === dir) return false;
        dir = parent;
    }
}
const csvCell = (v) => { const s = String(v == null ? '' : v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

const condos = (await db.collection('condominios').get()).docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((c) => !args.condo || String(args.condo).split(',').includes(c.id))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
if (!condos.length) { console.error('No hay condominios que revisar.'); process.exit(1); }

const all = [];
for (const c of condos) {
    const base = `condominios/${c.id}`;
    const [snap, settingsDoc, users] = await Promise.all([
        db.collection(`${base}/finanzas_movimientos`).get(),
        db.doc(`${base}/finanzas_config/oikos_settings`).get(),
        db.collection(`${base}/usuarios`).where('role', '==', 'vecino').get()
    ]);
    const txs = snap.docs.map((d) => { const t = { ...d.data(), id: d.data().id !== undefined ? d.data().id : d.id, _doc: d.id }; delete t.receiptImg; return t; });
    const docOf = new Map(txs.map((t) => [String(t.id), t._doc]));
    const casa = new Map(users.docs.map((d) => [d.id, d.data().casa || '']));
    const name = new Map(users.docs.map((d) => [d.id, d.data().name || '']));
    const rows = planCorrections(txs, settingsDoc.data() || {}, { at });
    const fix = rows.filter((r) => r.status === 'corregir');
    console.log(`\n== ${c.name} (${c.id}): ${rows.length} pagos aplicados a otra cosa · se corrigen solos ${fix.length} · para la oficina ${rows.length - fix.length}`);
    rows.forEach((r) => console.log(`   ${r.status === 'corregir' ? 'CORREGIR' : 'REVISAR '} ${String(casa.get(r.resiId) || r.resiId).padEnd(8)} ${String(r.ref || '(carga)').padEnd(8)} ${r.date} Q${Number(r.amount).toFixed(2).padStart(9)}  «${r.concept.slice(0, 60)}»\n            antes: ${r.before}${r.status === 'corregir' ? `\n            despues: ${r.after}` : `\n            (${r.why})`}`));
    all.push({ condo: c, rows, docOf, casa, name });
}

const total = all.reduce((a, x) => a + x.rows.filter((r) => r.status === 'corregir').length, 0);
const folder = args.carpeta ? path.resolve(String(args.carpeta)) : path.join(os.homedir(), 'Desktop', `CORRECCION PAGOS ${at.slice(0, 10)}`);
if (insideGit(folder)) { console.error(`\nNo se guarda la lista en ${folder}: esta dentro de un repositorio (es publico y trae nombres). Use --carpeta=...`); process.exit(1); }
fs.mkdirSync(folder, { recursive: true });
const csv = [['condominio', 'lote', 'residente', 'recibo', 'fecha', 'monto', 'concepto', 'estado', 'antes', 'despues', 'nota'].join(',')];
all.forEach(({ condo, rows, casa, name }) => rows.forEach((r) => csv.push([condo.name, casa.get(r.resiId) || '', name.get(r.resiId) || '', r.ref, r.date, r.amount, r.concept, r.status, r.before, r.after, r.why].map(csvCell).join(','))));
fs.writeFileSync(path.join(folder, `pagos-aplicados-${target}.csv`), csv.join('\n') + '\n', { mode: 0o600 });
console.log(`\nLista completa (con nombres): ${path.join(folder, `pagos-aplicados-${target}.csv`)}`);

if (!apply) {
    console.log(`\nSIMULACRO: no se escribio nada. ${total} pagos se corregirian. Para hacerlo: --aplicar${target === 'prod' ? ` --confirmo="${CONFIRM}"` : ''}`);
    process.exit(0);
}

// Respaldo de lo que se cambia (como estaba cada pago), antes de escribir
const backup = [];
all.forEach(({ condo, rows, docOf }) => rows.filter((r) => r.status === 'corregir').forEach((r) => backup.push({ condo: condo.id, doc: docOf.get(r.id), id: r.id })));
for (const b of backup) {
    const d = await db.doc(`condominios/${b.condo}/finanzas_movimientos/${b.doc}`).get();
    const data = d.data() || {};
    b.before = { alloc: data.alloc === undefined ? null : data.alloc, allocTo: data.allocTo === undefined ? null : data.allocTo, allocFix: data.allocFix === undefined ? null : data.allocFix };
}
fs.writeFileSync(path.join(folder, `respaldo-${target}-${at.replace(/[:.]/g, '-')}.json`), JSON.stringify(backup, null, 1), { mode: 0o600 });

let done = 0;
for (const { condo, rows, docOf } of all) {
    const list = rows.filter((r) => r.status === 'corregir');
    for (let i = 0; i < list.length; i += 300) {
        const batch = db.batch();
        list.slice(i, i + 300).forEach((r) => batch.update(db.doc(`condominios/${condo.id}/finanzas_movimientos/${docOf.get(r.id)}`), {
            alloc: r.alloc, allocTo: r.allocTo, allocFix: r.allocFix, updated_at: at
        }));
        await batch.commit();
        done += Math.min(300, list.length - i);
    }
}
console.log(`\nListo: ${done} pagos corregidos. Respaldo en ${folder}. El servidor vuelve a calcular a cada residente.`);
