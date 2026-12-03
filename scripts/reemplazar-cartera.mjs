// Reemplaza los SALDOS de un condominio con una cartera "Saldos por Antiguedad" (ver lib-cartera-saldos.mjs). Se hizo para
// La Perla con la cartera al 30/11/2026 (2026-12-01): solo saldos; nombres, telefonos, NIT y demas datos se quedan como estan.
//
//   node reemplazar-cartera.mjs --archivo=RUTA.xlsx --condo=ID --prefijo=perla- --corte=2026-11-30 --fuente="cartera al 30/11/2026"
//        [--anular=ID1,ID2] [--target=emulator|prod] [--carpeta=DIR] [--hoy=AAAA-MM-DD] [--aplicar] [--confirmo="REEMPLAZAR SALDOS <NOMBRE>"]
//
// Sin --aplicar es un SIMULACRO: lee la cartera y la base, arma el reemplazo, lo cuadra lote por lote contra la cartera y deja
// el informe, sin escribir nada. La cartera (nombres de personas) y el informe van FUERA de cualquier repositorio (el repo es
// publico). --anular: movimientos que tambien se anulan (p. ej. una Actualizacion de saldo que corregia la carga anterior).
// Con --aplicar: primero guarda un RESPALDO de lo que hay (movimientos, fichas, vecinos y configuracion) en la carpeta del
// informe; despues escribe fichas (cobra desde, tipo, agua) y fases, y lote por lote las cuotas pendientes, la mora de cuotas
// pagadas, la cuota del mes del corte que se debe, el saldo a favor y las cuotas de los meses siguientes que falten, y ANULA
// (nunca borra) lo de la carga anterior con su motivo. Al final vuelve a leer la base y comprueba que cada lote diga lo mismo
// que la cartera. En la nube pide --confirmo con el nombre del condominio. Se puede volver a correr: lo hecho no se repite.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readXlsx } from './lib-xlsx.mjs';
import { readCartera, buildCarteraReplacement, simulateCartera, cents, fromCents } from './lib-cartera-saldos.mjs';
import { connect, parseArgs } from './admin.mjs';

const args = parseArgs();
const target = args.target === 'prod' ? 'prod' : 'emulator';
const apply = args.aplicar === true;
const need = ['archivo', 'condo', 'prefijo', 'corte', 'fuente'];
if (need.some((k) => !args[k] || args[k] === true) || !/^\d{4}-\d{2}-\d{2}$/.test(String(args.corte))) {
    console.error('Uso: node reemplazar-cartera.mjs --archivo=RUTA.xlsx --condo=ID --prefijo=perla- --corte=AAAA-MM-DD --fuente="texto" [--anular=ID,...] [--target=emulator|prod] [--aplicar] [--confirmo="REEMPLAZAR SALDOS <NOMBRE>"]');
    process.exit(1);
}
const condoId = String(args.condo);
const prefix = String(args.prefijo);
const cut = String(args.corte);
const source = String(args.fuente);
const annulIds = args.anular && args.anular !== true ? String(args.anular).split(',').map((s) => s.trim()).filter(Boolean) : [];

function insideGit(folder) {
    let dir = path.resolve(folder);
    for (;;) {
        if (fs.existsSync(path.join(dir, '.git'))) return true;
        const parent = path.dirname(dir);
        if (parent === dir) return false;
        dir = parent;
    }
}
const money = (n) => 'Q' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const gtNow = () => new Date(Date.now() - 6 * 3600 * 1000);
const csvCell = (v) => { const s = String(v == null ? '' : v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const writeCsv = (file, header, rows) => fs.writeFileSync(file, '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n', { mode: 0o600 });
const plainName = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
// Las anulaciones por clase (para el informe): de cargas anteriores (por carga y tipo), cuotas del corte o antes, pedidas, cuota que cambia
function annulGroups(p) {
    const byIdMov = new Map(existing.movements.map((m) => [String(m.id), m]));
    const groups = new Map();
    p.annuls.forEach((a) => {
        const m = byIdMov.get(a.id) || {};
        const what = m.type === 'income' ? (m.openingCredit ? 'saldo a favor inicial' : 'pago') : m.type === 'charge' ? (m.moraFixed ? 'mora fija' : m.kind === 'fee' ? `cuota ${m.period || ''}`.trim() : 'cargo') : m.type;
        const label = m.importedFrom ? `de "${m.importedFrom}": ${what}` : annulIds.includes(a.id) ? `pedido (--anular): ${what}` : a.reason.includes('la cuota del lote es') ? `cuota que cambia por el agua: ${what}` : `${what} (sin carga; la cartera ya dice ese mes)`;
        const key = label.replace(/cuota \d{4}-\d{2}/, (x) => (x.slice(6) < p.cutPeriod ? 'cuota anterior al corte' : x));
        const g = groups.get(key) || { label: key, n: 0, amount: 0 };
        g.n++; g.amount += cents(a.amount);
        groups.set(key, g);
    });
    return [...groups.values()].sort((x, y) => y.n - x.n);
}

if (insideGit(path.dirname(path.resolve(args.archivo)))) { console.error('La cartera trae nombres de personas: no debe estar dentro de un repositorio.'); process.exit(1); }

// ── 1. La cartera ──
const cartera = readCartera(readXlsx(path.resolve(args.archivo)));
if (cartera.problems.length) { console.error('La cartera tiene problemas:\n - ' + cartera.problems.join('\n - ')); process.exit(1); }
if (cartera.asOf && cartera.asOf > cut) { console.error(`La mora de la cartera esta al ${cartera.asOf}, despues del corte ${cut}.`); process.exit(1); }

// ── 2. La base (solo lectura) ──
const db = connect(target);
const condoRef = db.doc(`condominios/${condoId}`);
const condoSnap = await condoRef.get();
if (!condoSnap.exists) { console.error(`No existe el condominio ${condoId} en ${target}.`); process.exit(1); }
const condoName = condoSnap.get('name') || condoId;
const docsOf = async (col) => (await condoRef.collection(col).get()).docs.map((d) => ({ ...d.data(), id: d.id }));
const readAll = async () => ({
    users: (await docsOf('usuarios')).filter((u) => u.role === 'vecino'),
    fichas: await docsOf('finanzas_residentes'),
    movements: await docsOf('finanzas_movimientos'),
    settings: ((await condoRef.collection('finanzas_config').doc('oikos_settings').get()).data()) || {}
});
let existing = await readAll();
const today = /^\d{4}-\d{2}-\d{2}$/.test(String(args.hoy || '')) ? String(args.hoy) : gtNow().toISOString().slice(0, 10);
const currentPeriod = today.slice(0, 7);
if (today < cut) { console.error(`Hoy (${today}) es antes del corte (${cut}).`); process.exit(1); }
const nowIso = new Date().toISOString();
const buildPlan = (ex) => buildCarteraReplacement({ cartera, existing: ex, settings: ex.settings, prefix, cut, source, nowIso, currentPeriod, annulIds });
let plan = buildPlan(existing);
if (plan.problems.length) { console.error('No se puede armar el reemplazo:\n - ' + plan.problems.join('\n - ')); process.exit(1); }
const fichaAfter = (ex, p) => { const m = new Map(ex.fichas.map((f) => [f.id, f])); p.fichas.forEach((u) => m.set(u.id, { ...(m.get(u.id) || {}), ...u.data })); return m; };
let after = fichaAfter(existing, plan);
const sim = simulateCartera(plan, existing.movements, existing.settings, { cut, asOf: today, prefix, fichaOf: (id) => after.get(id) });

// Lo que hoy esta en la base (para comparar)
const nowBefore = simulateCartera({ ...plan, creates: [], annuls: [] }, existing.movements, existing.settings, { cut, asOf: today, prefix, fichaOf: (id) => fichaAfter(existing, { fichas: [] }).get(id) });
const beforeBy = new Map(nowBefore.rows.map((r) => [r.lot, r]));
// Nombres: solo se avisa (no se cambia ningun nombre)
const usersById = new Map(existing.users.map((u) => [u.id, u]));
const otherName = [...cartera.lots.values()].filter((l) => usersById.has(prefix + l.lot) && ![...l.names].some((n) => plainName(n) === plainName(usersById.get(prefix + l.lot).name))).map((l) => l.lot);
// Vecinos de la base que la cartera no trae (no se tocan)
const notInCartera = existing.users.filter((u) => String(u.id).startsWith(prefix) && !cartera.lots.has(String(u.id).slice(prefix.length))).map((u) => u.id.slice(prefix.length));
// Movimientos hechos a mano despues de la ultima carga (se informan; solo se anulan los de --anular)
const lastLoad = existing.movements.filter((m) => m.importedFrom && m.importedFrom !== source).reduce((a, m) => (String(m.created_at || '') > a ? String(m.created_at) : a), '');
const manual = existing.movements.filter((m) => !m.deleted && !m.importedFrom && String(m.created_at || '') > lastLoad && !(m.type === 'charge' && (m.auto === true || m.serverGenerated === true) && m.kind === 'fee'));

// ── 3. Informe (fuera del repositorio) ──
const stamp = gtNow().toISOString().slice(0, 16).replace('T', ' ').replace(':', 'h');
const folder = path.resolve(args.carpeta || path.join(os.homedir(), 'Desktop', `CARTERA ${condoName} ${stamp}`));
if (insideGit(folder)) { console.error(`No se guarda el informe en ${folder}: esta dentro de un repositorio y trae datos personales. Use --carpeta=...`); process.exit(1); }
fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
const st = plan.stats;
const sum = (rows, k) => fromCents(rows.reduce((a, r) => a + cents(r[k]), 0));
const q = (c) => money(fromCents(c));
const morosos = (rows) => rows.filter((r) => r.moroso).length;
const summary = [
    `Reemplazo de saldos de ${condoName} con la cartera (${apply ? 'APLICADO en ' + target : 'SIMULACRO en ' + target + ', nada escrito'}) - ${new Date().toLocaleString('es-GT')}`,
    `Cartera: ${path.basename(args.archivo)} | corte ${cut} | mora de la cartera al ${cartera.asOf} | fuente "${source}" | hoy ${today}`,
    'Solo saldos: no se cambia ningun nombre, telefono, NIT, DPI, correo, clave ni placa.',
    '',
    `CARTERA: ${cartera.lots.size} lotes, ${cartera.stats.accounts} cuentas, ${cartera.stats.rows} filas de cuota`,
    `  Vencido antes de ${plan.cutPeriod}: cuotas ${money(sum(plan.perLot, 'sheetPend'))} | mora ${money(sum(plan.perLot, 'sheetMora'))} (incluye la mora de cuotas ya pagadas)`,
    '',
    'LO QUE SE ESCRIBE',
    `  Cuotas vencidas (una por lote y mes, con su mora de la cartera): ${st.cuotas} (${q(st.cuotasAmount)}, mora ${q(st.mora)}; ${st.exempt} con la mora exonerada desde la carga anterior)`,
    `  Mora de cuotas ya pagadas (mora fija, no crece): ${st.fixedMora} (${q(st.fixedMoraAmount)})`,
    `  Cuota de ${plan.cutPeriod} que se debe (vence el dia 5 del mes siguiente): ${st.cutOwed} lotes (${q(st.cutOwedAmount)}) | ya la pagaron: ${st.cutPaid}`,
    `  Saldo a favor (no es dinero de la caja): ${st.credits} lotes (${q(st.creditAmount)}) = pagado por adelantado ${st.advancePaid} lotes (${q(st.advanceAmount)}) + saldo a favor que ya tenian despues de esos meses ${st.carried} lotes (${q(st.carriedAmount)})`,
    `  Cuotas de los meses siguientes que faltaban o cambian por el agua: ${st.newFees} (${q(st.newFeesAmount)})`,
    `  Se ANULAN (con motivo, nada se borra): ${st.annulled} movimientos (${q(st.annulledAmount)})`,
    ...annulGroups(plan).map((g) => `    ${g.label}: ${g.n} (${q(g.amount)})`),
    `  Fichas: ${plan.fichas.length} (cobran desde ${plan.firstNext}: ${st.feeFrom}; tipo: ${st.types} [a casa con lote ${st.toCasa}, a solo lote ${st.toLote}]; agua: ${st.waters}) | fases: ${st.fases}`,
    `  Ya hecho antes (no se repite): ${st.skippedExisting}`,
    '',
    'CUADRE CONTRA LA CARTERA (al corte, solo lo vencido antes del mes del corte)',
    `  Cuotas ${money(sum(sim.rows, 'cutCapital'))} | mora ${money(sum(sim.rows, 'cutMora'))} | lotes que no dan lo de la cartera: ${sim.mismatches} ${sim.mismatches ? '(REVISAR antes de cargar)' : '(CUADRA lote por lote)'}`,
    '',
    `COMO QUEDA EL SISTEMA HOY (${today})                antes de la carga  ->  despues`,
    `  Cuotas y cargos que deben                     ${money(sum(nowBefore.rows, 'capital'))}  ->  ${money(sum(sim.rows, 'capital'))}`,
    `  De eso, ya vencido                            ${money(sum(nowBefore.rows, 'overdue'))}  ->  ${money(sum(sim.rows, 'overdue'))}`,
    `  Mora                                          ${money(sum(nowBefore.rows, 'mora'))}  ->  ${money(sum(sim.rows, 'mora'))}`,
    `  Saldo a favor                                 ${money(sum(nowBefore.rows, 'creditNow'))}  ->  ${money(sum(sim.rows, 'creditNow'))}`,
    `  Morosos para la garita (vencido > una cuota)  ${morosos(nowBefore.rows)}  ->  ${morosos(sim.rows)}`,
    `  Lotes que deben algo                          ${nowBefore.rows.filter((r) => r.balance < -0.004).length}  ->  ${sim.rows.filter((r) => r.balance < -0.004).length}`,
    '',
    `HECHO A MANO DESPUES DE LA ULTIMA CARGA (${manual.length}): ${manual.map((m) => `${m.id} ${m.type}${m.kind ? '/' + m.kind : ''} ${money(m.amount)}${annulIds.includes(m.id) ? ' -> SE ANULA' : ' -> se deja'}`).join(' | ') || 'nada'}`,
    ...(notInCartera.length ? [`Vecinos que la cartera no trae (no se tocan): ${notInCartera.join(' ')}`] : []),
    ...(otherName.length ? [`AVISO: ${otherName.length} lotes tienen otro nombre en la cartera (no se cambia ningun nombre; ver lotes.csv)`] : []),
    ...(cartera.warnings.length ? ['', 'AVISOS DE LA CARTERA:', ...cartera.warnings.map((w) => `  - ${w}`)] : []),
    ...(plan.notes.length ? ['', 'NOTAS:', ...plan.notes.map((w) => `  - ${w}`)] : []),
    ''
];
fs.writeFileSync(path.join(folder, 'resumen.txt'), summary.join('\n'), { mode: 0o600 });
writeCsv(path.join(folder, 'lotes.csv'),
    ['Lote', 'Tipo antes', 'Tipo despues', 'Agua antes', 'Agua despues', 'Cuota del lote', 'Cartera: vencido', 'Cartera: mora', 'Al corte: vencido', 'Al corte: mora', 'Igual a la cartera',
        `Cuota ${plan.cutPeriod} que debe`, `Como se leyo ${plan.cutPeriod}`, 'Pagado por adelantado', 'Saldo a favor que ya tenia', 'Saldo a favor que se carga',
        'Antes: debia', 'Antes: mora', 'Antes: saldo a favor', 'Antes: moroso', 'Despues: debe', 'Despues: vencido', 'Despues: mora', 'Despues: saldo a favor', 'Despues: moroso', 'Otro nombre en la cartera', 'Avisos'],
    sim.rows.map((r) => { const b = beforeBy.get(r.lot) || {}; return [r.lot, r.typeBefore, r.unitType, r.waterBefore, r.waterUnits, r.fee, r.sheetPend, r.sheetMora, r.cutCapital, r.cutMora, r.same ? 'si' : 'NO',
        r.cutOwed, r.cutHow, r.advance, r.carried, r.credit, b.capital, b.mora, b.creditNow, b.moroso ? 'si' : 'no', r.capital, r.overdue, r.mora, r.creditNow, r.moroso ? 'si' : 'no', otherName.includes(r.lot) ? 'si' : '', r.warnings.join('; ')]; }));
console.log(summary.join('\n'));
console.log(`Informe: ${folder}`);
if (!apply) { console.log('SIMULACRO: no se escribio nada. Para escribir: --aplicar' + (target === 'prod' ? ` --confirmo="REEMPLAZAR SALDOS ${condoName}"` : '')); process.exit(0); }
if (sim.mismatches) { console.error('No se aplica: hay lotes que no dan lo de la cartera.'); process.exit(1); }
if (target === 'prod' && args.confirmo !== `REEMPLAZAR SALDOS ${condoName}`) { console.error(`En la nube hay que confirmar con --confirmo="REEMPLAZAR SALDOS ${condoName}".`); process.exit(1); }

// ── 4. Respaldo de lo que hay (antes de tocar nada) ──
const backupFile = path.join(folder, `respaldo-${condoId}-antes.json`);
fs.writeFileSync(backupFile, JSON.stringify({ condo: condoId, name: condoName, at: nowIso, target, ...existing }), { mode: 0o600 });
console.log(`Respaldo: ${backupFile}`);

// ── 5. Escribir ──
const movRef = (id) => condoRef.collection('finanzas_movimientos').doc(id);
async function commitAll(ops, label) {
    for (let i = 0; i < ops.length; i += 450) {
        const batch = db.batch();
        ops.slice(i, i + 450).forEach((op) => op(batch));
        await batch.commit();
    }
    if (label) console.log(label);
}
// 5.1 Fichas y fases primero: el recalculo del servidor lee la ficha del lote (su agua y desde cuando cobra)
await commitAll(plan.fichas.map((f) => (b) => b.set(condoRef.collection('finanzas_residentes').doc(f.id), f.data, { merge: true })), `Fichas: ${plan.fichas.length}`);
await commitAll(plan.users.map((u) => (b) => b.update(condoRef.collection('usuarios').doc(u.id), u.data)), `Fases: ${plan.users.length}`);
// 5.2 Lote por lote: primero lo nuevo y despues las anulaciones (que disparan el recalculo de ese vecino con todo ya escrito)
const lots = [...new Set([...plan.creates.map((t) => t.resiId), ...plan.annuls.map((a) => a.resiId)])];
let done = 0;
for (const id of lots) {
    const ops = plan.creates.filter((t) => t.resiId === id).map((t) => (b) => b.create(movRef(t.id), t))
        .concat(plan.annuls.filter((a) => a.resiId === id).map((a) => (b) => b.update(movRef(a.id), { deleted: true, deleted_at: nowIso, deleted_reason: a.reason, updated_at: nowIso })));
    await commitAll(ops);
    if (++done % 50 === 0) console.log(`  ${done} de ${lots.length} lotes`);
}
console.log(`Movimientos: ${plan.creates.length} creados y ${plan.annuls.length} anulados en ${lots.length} lotes.`);

// ── 6. Comprobar con lo que quedo en la base ──
existing = await readAll();
plan = buildPlan(existing);
after = fichaAfter(existing, plan);
const check = simulateCartera({ ...plan, creates: [], annuls: [] }, existing.movements, existing.settings, { cut, asOf: today, prefix, fichaOf: (id) => after.get(id) });
const pendingWork = plan.creates.length + plan.annuls.length + plan.fichas.length + plan.users.length;
const result = [
    '',
    `COMPROBADO EN LA BASE (${target}): lotes que no dan lo de la cartera: ${check.mismatches} | trabajo pendiente: ${pendingWork}`,
    `  Al corte: cuotas ${money(sum(check.rows, 'cutCapital'))} | mora ${money(sum(check.rows, 'cutMora'))}`,
    `  Hoy: deben ${money(sum(check.rows, 'capital'))} (vencido ${money(sum(check.rows, 'overdue'))}) + mora ${money(sum(check.rows, 'mora'))} | saldo a favor ${money(sum(check.rows, 'creditNow'))} | morosos ${morosos(check.rows)}`,
    '  (el servidor recalcula a cada vecino en unos minutos; quien es moroso lo escribe el servidor)'
];
fs.appendFileSync(path.join(folder, 'resumen.txt'), result.join('\n') + '\n');
console.log(result.join('\n'));
process.exit(check.mismatches || pendingWork ? 1 : 0);
