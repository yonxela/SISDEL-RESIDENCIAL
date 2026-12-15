// Incluye en una cuenta de Bancos los pagos y gastos que se registraron ANTES de abrirla (pedido del usuario el 2026-12-15 con
// Delco II: abrio su cuenta en diciembre y tenia todo el ano registrado; quedaba en Q0.00). Es lo mismo que el boton
// "Movimientos anteriores" de la cuenta en OIKOS: guarda en la cuenta historyFrom ('AAAA-MM-DD') con su motivo, quien
// ("Revision de SISDEL") y cuando; el valor de antes queda en la bitacora. No copia ni cambia ningun pago ni gasto: Bancos
// los lee. Con --desactivar=<id> tambien desactiva una cuenta repetida que no tiene movimientos (se puede volver a activar
// en "Editar cuenta"). Con --libro=<carpeta> guarda el libro de la cuenta en Excel FUERA del repositorio.
//
// SIMULACRO por defecto (dice que entraria y como quedaria el saldo). Para aplicar: --aplicar y, en la nube,
// --confirmo="MOVIMIENTOS ANTERIORES <NOMBRE DEL CONDOMINIO>".
// Uso: cd scripts && GOOGLE_CLOUD_QUOTA_PROJECT=sisdel-datacenter node bancos-movimientos-anteriores.mjs --target=prod
//        --condo=<id> --cuenta=<id> --desde=2026-01-01 [--regla=ingresos,manual,foto] [--motivo="..."] [--desactivar=<id>]
//        [--libro=<carpeta>] [--aplicar --confirmo="..."]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { connect, parseArgs } from './admin.mjs';

const require = createRequire(import.meta.url);
const B = require('../finanzas/sisdel-bancos.js');
const X = require('../reportes-export.js');

const args = parseArgs();
const target = args.target === 'prod' ? 'prod' : 'emulator';
const condoId = String(args.condo || '');
const accountId = String(args.cuenta || '');
const from = String(args.desde || '');
const disableId = args.desactivar ? String(args.desactivar) : '';
const reason = String(args.motivo || 'Pagos y gastos del año registrados antes de abrir la cuenta (pedido de la administración)').slice(0, 200);
// --regla=ingresos,gastos,manual,foto: que entra (sin ingresos ni gastos, los dos); manual = solo lo registrado en Finanzas
// (no lo de una carga); foto = solo con la foto del comprobante. Sin --regla, todo.
const ruleWords = String(args.regla || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
const rule = {
    income: !ruleWords.includes('gastos') || ruleWords.includes('ingresos'),
    expense: !ruleWords.includes('ingresos') || ruleWords.includes('gastos'),
    manualOnly: ruleWords.includes('manual'), withPhoto: ruleWords.includes('foto')
};
if (!condoId || !accountId || !/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    console.error('Faltan --condo, --cuenta o --desde=AAAA-MM-DD.');
    process.exit(1);
}

// El dia en hora de Guatemala (UTC-6 fija), como la pantalla
const gtDay = (value) => {
    const t = Date.parse(String(value || ''));
    return Number.isFinite(t) ? new Date(t - 6 * 3600 * 1000).toISOString().slice(0, 10) : String(value || '').slice(0, 10);
};
const money = (v) => 'Q' + (Math.round(v * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const db = connect(target);
const base = db.collection('condominios').doc(condoId);
const condo = await base.get();
if (!condo.exists) { console.error('No existe el condominio.'); process.exit(1); }
const condoName = String(condo.data().name || condoId);
const [accSnap, favSnap, movSnap, txSnap, resSnap, userSnap] = await Promise.all([
    base.collection('finanzas_bancos').get(), base.collection('finanzas_config').doc('bancos').get(),
    base.collection('finanzas_bancos_movs').get(), base.collection('finanzas_movimientos').get(),
    base.collection('finanzas_residentes').get(), db.collection('usuarios').where('condominioId', '==', condoId).get()
]);
const accounts = accSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
const favorites = favSnap.exists ? (favSnap.data().favorites || []) : [];
const manual = movSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
const txs = txSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
const names = new Map(userSnap.docs.map((d) => [d.id, [d.data().casa, d.data().name].filter(Boolean).join(' - ')]));
resSnap.docs.forEach((d) => { if (!names.has(d.id)) names.set(d.id, ''); });
const account = accounts.find((a) => a.id === accountId);
if (!account) { console.error('No existe la cuenta ' + accountId); process.exit(1); }
const twin = disableId ? accounts.find((a) => a.id === disableId) : null;
if (disableId && !twin) { console.error('No existe la cuenta a desactivar ' + disableId); process.exit(1); }

const opts = { dayKey: gtDay };
const label = (a) => [a.bankName, a.accountName, a.accountNumber].filter(Boolean).join(' · ') + ' (' + a.id + ', abierta ' + a.openedAt + ')';
const sim = { ...account, historyFrom: from, historyRule: rule };
const after = accounts.map((a) => (a.id === account.id ? sim : a));
const data = (list) => ({ accounts: list, favorites, txs, manual });
const now = B.ledger(account, data(accounts), opts);
const book = B.ledger(sim, data(after), { ...opts, residentName: (id) => names.get(String(id)) || '' });
const prev = book.rows.filter((r) => r.previous);
const looseNow = B.unassigned(accounts, favorites, txs, opts);
const looseAfter = B.unassigned(after, favorites, txs, opts);

console.log(`\n${target === 'prod' ? 'NUBE' : 'EMULADOR'} · ${condoName}`);
console.log('Cuenta: ' + label(account));
console.log(`Ahora: saldo ${money(now.balance)}, ${now.rows.length} movimientos. Sin cuenta: ${looseNow.incomes} pagos (${money(looseNow.totalIn)}) y ${looseNow.expenses} gastos (${money(looseNow.totalOut)}) del ${looseNow.first} al ${looseNow.last}.`);
console.log('Regla: ' + JSON.stringify(rule));
console.log(`Con los movimientos desde el ${from}: entran ${prev.filter((r) => r.in).length} pagos (${money(prev.reduce((s, r) => s + r.in, 0))}) y ${prev.filter((r) => r.out).length} gastos (${money(prev.reduce((s, r) => s + r.out, 0))}).`);
console.log(`Saldo de hoy de la cuenta: ${money(book.balance)} (saldo de inicio ${money(book.opening)}). Seguirian sin cuenta: ${looseAfter.incomes} pagos y ${looseAfter.expenses} gastos.`);
console.log(`Con boleta: ${book.rows.filter((r) => r.in && r.doc).length} de ${book.rows.filter((r) => r.in).length} pagos · con factura: ${book.rows.filter((r) => r.out && r.doc).length} de ${book.rows.filter((r) => r.out).length} gastos.`);
if (twin) {
    const twinBook = B.ledger(twin, data(after), opts);
    console.log('Cuenta a desactivar: ' + label(twin) + ` · ${twinBook.rows.length} movimientos, saldo ${money(twinBook.balance)}`);
    if (twinBook.rows.length || Math.abs(twinBook.balance) > 0.004) { console.error('La cuenta a desactivar tiene movimientos o saldo: no se toca.'); process.exit(1); }
    if (B.currentFavorite(accounts, favorites) === twin.id) { console.error('La cuenta a desactivar es la favorita: no se toca.'); process.exit(1); }
}

// El libro en Excel, fuera del repositorio (trae nombres de residentes)
if (args.libro) {
    const dir = path.resolve(String(args.libro).replace(/^~(?=$|\/)/, os.homedir()));
    let inRepo = false;
    try { execSync('git rev-parse --is-inside-work-tree', { cwd: dir, stdio: 'ignore' }); inRepo = true; } catch (e) { inRepo = false; }
    if (inRepo) { console.error('La carpeta del libro esta dentro de un repositorio: elija otra (trae datos personales).'); process.exit(1); }
    fs.mkdirSync(dir, { recursive: true });
    const day = (r) => { const [y, m, d] = r.day.split('-'); return `${d}/${m}/${y}`; };
    const xlsx = X.buildXlsx({
        title: `Libro de banco · ${account.bankName}${account.accountNumber ? ' ' + account.accountNumber : ''}`,
        subtitle: `Movimientos desde el ${from} al ${gtDay(new Date().toISOString())}`,
        condoName, at: new Date().toISOString(),
        kpis: [{ label: 'Saldo de inicio', value: book.opening }, { label: 'Total depositado', value: book.totalIn }, { label: 'Total gastado', value: book.totalOut }, { label: 'Saldo al día de hoy', value: book.balance }],
        tables: [{
            title: 'Libro de banco',
            headers: ['Fecha', 'Recibo', 'Detalle', 'No. de boleta', 'Depositado', 'No. de factura', 'Gastado', 'Saldo'],
            rows: book.rows.map((r) => [day(r), r.receipt || '', r.detail || r.concept, r.in ? r.doc || '' : '', r.in || '', r.out ? r.doc || '' : '', r.out || '', r.balance]),
            numeric: [4, 6, 7]
        }]
    });
    const file = path.join(dir, `LIBRO DE BANCO ${condoName} ${gtDay(new Date().toISOString())}.xlsx`);
    fs.writeFileSync(file, Buffer.from(xlsx), { mode: 0o600 });
    console.log('Libro guardado: ' + file);
}

if (!args.aplicar) { console.log('\nSIMULACRO: no se cambio nada. Para aplicar: --aplicar' + (target === 'prod' ? ` --confirmo="MOVIMIENTOS ANTERIORES ${condoName}"` : '')); process.exit(0); }
if (target === 'prod' && args.confirmo !== `MOVIMIENTOS ANTERIORES ${condoName}`) { console.error(`Falta --confirmo="MOVIMIENTOS ANTERIORES ${condoName}"`); process.exit(1); }

const at = new Date().toISOString();
await base.collection('finanzas_bancos').doc(account.id).update({
    historyFrom: from, historyRule: rule, historyReason: reason, historyChangedAt: at, historyChangedBy: 'sistema', historyChangedByName: 'Revisión de SISDEL', updated_at: at
});
if (twin && twin.active !== false) await base.collection('finanzas_bancos').doc(twin.id).update({ active: false, updated_at: at });
console.log('\nAplicado.');
const check = (await base.collection('finanzas_bancos').doc(account.id).get()).data();
console.log('Comprobado: historyFrom = ' + check.historyFrom + (twin ? ' · cuenta repetida ' + ((await base.collection('finanzas_bancos').doc(twin.id).get()).data().active === false ? 'desactivada' : 'SIGUE ACTIVA') : ''));
process.exit(0);
