// Reemplazo de los SALDOS de un condominio con una CARTERA "Saldos por Antiguedad" (el reporte del sistema de prestamos de la
// administradora, retocado a mano). Se hizo para La Perla (2026-12-01, "CARTERA ACTUALIZA AL 09 AL 30 DEL NOVIEMBRE 2026":
// "subir base de datos la cual va sustituir la base de datos de condominio La Perla ... solo sirve para actualizar los saldos;
// el nombre, telefono, NIT, etc. deben ser los mismos que ya tiene la base"; plan aprobado con "Si, lo recomendado").
// Logica pura (sin base de datos): la usa reemplazar-cartera.mjs y la prueba test-cartera-saldos.mjs con datos inventados.
//
// La cartera (una hoja de Excel) trae un BLOQUE por cuenta:
//   fila del codigo:  columna 1 = codigo LOTE-TIPOAA (A002-M26: lote A002, M = mantenimiento, A = agua, ano 2026),
//                     columna 2 = nombre (no se usa: los datos de las personas son los de la base)
//   "Cuotas Vencidas" y el encabezado "Cuota | Fecha Esperada | Capital | Interes | Mora | Total"
//   una fila por cuota: columna 2 numero de cuota, 3 fecha esperada (d/m/aa), 4 capital, 5 interes, 6 mora, 7 total
//   fila "Total" (cierra el bloque)
// Arriba dice "A la Fecha: dd/mm/aa": la mora de las filas esta calculada a ese dia.
//
// Como se lee (decidido con el usuario el 2026-12-01):
//   - Capital de la cuota en 0 = pagada. Lo que queda en Capital es lo que se debe de esa cuota (aunque la columna Total
//     diga 0: en octubre hay filas tecleadas a mano con la mora en cero).
//   - Las cuotas de los meses anteriores al del corte que deben algo entran como cuota de su mes (mantenimiento y agua
//     juntos, con su desglose) con la mora que trae la hoja (moraOpening / moraOpeningAt = "A la Fecha"); desde ahi sigue
//     la regla del sistema (3 % el dia 6). Si la carga anterior le habia exonerado la mora a esa cuota, sigue exonerada.
//   - La mora que queda de una cuota ya pagada (capital 0, mora > 0) entra como mora fija (moraFixed: no crece).
//   - El mes del corte (noviembre): con fila en 0 ya lo pago; con capital, debe eso; sin fila lo debe completo, salvo que
//     ya haya pagado el mes siguiente o que el saldo a favor de la carga anterior ya lo cubriera. Un concepto sin fila
//     (agua) sigue lo que digan las demas filas de ese mes.
//   - Los meses despues del corte (diciembre): en 0 = pagado por adelantado (saldo a favor por esa cuota); sin fila, lo
//     que ya cubria el saldo a favor de la carga anterior.
//   - El saldo a favor que la carga anterior dejaba DESPUES de esos meses (pagos de 2027) se conserva.
//   - Todo entra como saldo a favor inicial (openingCredit: no es dinero de la caja de OIKOS: se cobro en otro sistema).
//   - Todos cobran desde el mes siguiente al corte (feeFrom): el mes del corte y los anteriores sin cuota cuentan como
//     pagados en la Tabla general; la cuota de los meses siguientes la tiene cada lote (se repone la que falte o cambie).
//   - Tipo: el lote con cuenta de agua del ano del corte es "Casa con lote" (el agua solo se cobra a los lotes con casa);
//     sin ella, "Solo lote". Si tiene cuenta de agua y en la base no paga agua, pasa a media paja.
//   - Lo de cargas anteriores (importedFrom distinto) se ANULA con su motivo, igual que los movimientos que se pidan
//     (--anular: una Actualizacion de saldo que corregia la carga anterior). Nada se borra.
//   - No se tocan nombres, telefonos, NIT, DPI, correos, claves, placas ni nada de la persona.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Cuotas = require('../finanzas/sisdel-cuotas.js');
const Mora = require('../finanzas/sisdel-mora.js');
const Server = require('../functions/src/finanzas/mora.js');   // quien es moroso para la garita (la misma funcion del servidor)

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const cents = (n) => Math.round((Number(n) || 0) * 100);
export const fromCents = (c) => Math.round(c) / 100;
export const money = (n) => 'Q ' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const monthLong = (period) => `${MONTHS[Number(period.slice(5, 7)) - 1]} de ${period.slice(0, 4)}`;
export const sectorOf = (lot) => (String(lot).match(/^[A-Za-z]+/) || [''])[0].toUpperCase();
export const nextPeriod = (p) => { const [y, m] = p.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };
const lastDayIso = (period) => { const [y, m] = period.split('-').map(Number); return new Date(Date.UTC(y, m, 0, 18)).toISOString(); };
const dayText = (key) => key.split('-').reverse().join('/');
const cellText = (row, col) => { const c = row && row.cells ? row.cells[col] : null; const v = c && typeof c === 'object' && 'v' in c ? c.v : c; return v === null || v === undefined ? '' : String(v).trim(); };
const cellNum = (row, col) => { const n = parseFloat(cellText(row, col).replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };

// Fecha de la cartera -> 'AAAA-MM-DD' (d/m/aa con los descuidos que trae: "30//11/26", "30-11-26"; o numero de serie de Excel)
export function carteraDay(value) {
    const s = String(value || '').trim();
    if (/^\d{5}(\.\d+)?$/.test(s)) {
        const n = Math.floor(Number(s));
        return new Date(Date.UTC(1899, 11, 30) + n * 86400000).toISOString().slice(0, 10);
    }
    const m = s.replace(/\/+/g, '/').replace(/-/g, '/').match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
    if (!m) return null;
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const mo = Number(m[2]), d = Number(m[1]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Codigo de cuenta -> { lot: 'A002', type: 'M' | 'A' | '', year: 26 } o null
export function parseCode(text) {
    const m = String(text || '').trim().toUpperCase().match(/^([A-Z]{1,3})\s*0*(\d{1,4})\s*-\s*([A-Z]?)\s*(\d{2})$/);
    if (!m) return null;
    return { lot: `${m[1]}${m[2].padStart(3, '0')}`, type: m[3], year: Number(m[4]) };
}

// Lee la cartera (resultado de readXlsx). Devuelve { asOf, lots: Map(lote -> { lot, names, accounts, waterYears, rows }),
// warnings, problems, stats }. Cada fila: { lot, code, concept: 'maintenance' | 'water', day, period, capital, interest, mora,
// total } en centavos.
export function readCartera(wb) {
    const problems = [];
    const warnings = [];
    const sheet = (wb.sheets || []).find((s) => (s.rows || []).slice(0, 8).some((r) => /saldos por antig/i.test(Object.values(r.cells || {}).map((c) => (c && c.v) || '').join(' '))));
    if (!sheet) { problems.push('El libro no trae una hoja "Saldos por Antiguedad".'); return { asOf: null, lots: new Map(), warnings, problems, stats: {} }; }
    let asOf = null;
    sheet.rows.slice(0, 8).forEach((r) => {
        const t = Object.values(r.cells || {}).map((c) => (c && c.v) || '').join(' ');
        const m = t.match(/a la fecha:?\s*([0-9/\-]+)/i);
        if (m) asOf = carteraDay(m[1]);
    });
    if (!asOf) problems.push('La cartera no dice "A la Fecha" (el dia al que esta calculada la mora).');

    const lots = new Map();
    const accounts = [];
    let cur = null;
    const stats = { accounts: 0, rows: 0, noTotal: 0, untyped: 0, looseRows: 0 };
    sheet.rows.forEach((row) => {
        const c1 = cellText(row, '1'), c2 = cellText(row, '2'), c3 = cellText(row, '3');
        const code = parseCode(c1);
        if (code) {
            if (cur && !cur.closed) { stats.noTotal++; warnings.push(`La cuenta ${cur.code} no tiene fila Total (se lee igual).`); }
            cur = { code: c1.toUpperCase().replace(/\s+/g, ''), ...code, name: c2, rows: [], closed: false, r: row.r };
            accounts.push(cur);
            stats.accounts++;
            return;
        }
        if (/^cuotas vencidas/i.test(c1) || /^cuota$/i.test(c2)) return;
        const hasData = Object.values(row.cells || {}).some((x) => x && x.v !== null && x.v !== undefined && String(x.v).trim() !== '');
        if (!hasData) return;
        if (/^total$/i.test(c2)) { if (cur) cur.closed = true; return; }
        if (/totales/i.test(Object.values(row.cells).map((x) => (x && x.v) || '').join(' '))) return;
        if (!cur || cur.closed) {
            const amount = cellNum(row, '4') + cellNum(row, '6');
            if (amount) warnings.push(`Fila ${row.r}: datos fuera de una cuenta (no se cargan).`);
            return;
        }
        const day = carteraDay(c3);
        const vals = { capital: cents(cellNum(row, '4')), interest: cents(cellNum(row, '5')), mora: cents(cellNum(row, '6')), total: cents(cellNum(row, '7')) };
        if (!day) {
            stats.looseRows++;
            if (vals.capital || vals.mora) warnings.push(`Fila ${row.r} (${cur.code}): ${money(fromCents(vals.capital))} sin fecha esperada (no se carga).`);
            return;
        }
        cur.rows.push({ r: row.r, day, period: day.slice(0, 7), ...vals });
        stats.rows++;
    });
    if (cur && !cur.closed) { stats.noTotal++; warnings.push(`La cuenta ${cur.code} no tiene fila Total (se lee igual).`); }

    // Concepto de cada cuenta; una sin tipo (A083-26) es el agua si el lote ya tiene la de mantenimiento de ese ano
    accounts.forEach((a) => {
        let type = a.type;
        if (!type) {
            stats.untyped++;
            const hasM = accounts.some((b) => b !== a && b.lot === a.lot && b.year === a.year && b.type === 'M');
            type = hasM ? 'A' : 'M';
            warnings.push(`La cuenta ${a.code} no dice si es mantenimiento o agua: se toma como ${type === 'A' ? 'agua' : 'mantenimiento'}.`);
        }
        const concept = type === 'A' ? 'water' : 'maintenance';
        if (type !== 'A' && type !== 'M') problems.push(`La cuenta ${a.code} es de un tipo desconocido ("${type}").`);
        const lot = lots.get(a.lot) || { lot: a.lot, names: new Set(), accounts: [], waterYears: new Set(), rows: [] };
        if (a.name) lot.names.add(a.name);
        lot.accounts.push(a.code);
        if (concept === 'water') lot.waterYears.add(2000 + a.year);
        a.rows.forEach((r) => {
            if (r.capital < 0 || r.mora < 0) problems.push(`${a.code} (fila ${r.r}): montos negativos.`);
            lot.rows.push({ lot: a.lot, code: a.code, concept, ...r });
        });
        lots.set(a.lot, lot);
    });
    return { asOf, lots, warnings, problems, stats };
}

// Arma el reemplazo.
// opts: { cartera (readCartera), existing: { users, fichas, movements }, settings, prefix ('perla-'), cut ('AAAA-MM-DD':
//   ultimo dia que cubre la cartera), source (texto), nowIso, currentPeriod ('AAAA-MM'), annulIds ([ids] a anular ademas) }
// Devuelve { creates, annuls, fichas, users, problems, notes, perLot, stats, source, reason }.
// Lo que ya esta hecho (una carga a medias) no se repite.
export function buildCarteraReplacement(opts) {
    const { cartera, existing, settings, prefix, cut, source, nowIso, currentPeriod } = opts;
    const problems = [];
    const notes = [];
    const users = new Map((existing.users || []).map((u) => [String(u.id), u]));
    const fichas = new Map((existing.fichas || []).map((f) => [String(f.id), f]));
    const movements = existing.movements || [];
    const byId = new Map(movements.map((m) => [String(m.id), m]));
    const ids = new Set(byId.keys());
    const live = movements.filter((m) => m && !m.deleted);
    const reason = `Reemplazado por la carga de ${source}`;
    const cutPeriod = cut.slice(0, 7);
    const firstNext = nextPeriod(cutPeriod);
    const cutYear = Number(cut.slice(0, 4));
    const moraAt = cartera.asOf || cut;
    const cutIso = `${cut}T18:00:00.000Z`;
    const exists = (id) => byId.has(id);
    const freeId = (base) => { if (!ids.has(base)) { ids.add(base); return base; } for (let n = 1; ; n++) { const id = `${base}_r${n}`; if (!ids.has(id)) { ids.add(id); return id; } } };
    const creates = [], annuls = [], fichaUpdates = [], userUpdates = [], perLot = [];
    const stats = { lots: 0, cuotas: 0, cuotasAmount: 0, mora: 0, exempt: 0, fixedMora: 0, fixedMoraAmount: 0, cutOwed: 0, cutOwedAmount: 0, cutPaid: 0,
        advancePaid: 0, advanceAmount: 0, carried: 0, carriedAmount: 0, credits: 0, creditAmount: 0, newFees: 0, newFeesAmount: 0,
        annulled: 0, annulledAmount: 0, types: 0, toCasa: 0, toLote: 0, waters: 0, fases: 0, feeFrom: 0, skippedExisting: 0 };

    // Movimientos pedidos a mano (--anular): deben existir, estar vivos y ser de un lote de la cartera
    const extraAnnul = new Map();
    (opts.annulIds || []).forEach((id) => {
        const m = byId.get(String(id));
        if (!m) { problems.push(`--anular: no existe el movimiento ${id}.`); return; }
        if (m.deleted) { notes.push(`--anular: ${id} ya estaba anulado.`); return; }
        const lot = String(m.resiId || '').startsWith(prefix) ? String(m.resiId).slice(prefix.length) : null;
        if (!lot || !cartera.lots.has(lot)) { problems.push(`--anular: ${id} no es de un lote de la cartera.`); return; }
        extraAnnul.set(String(id), m);
    });

    const lotsInOrder = [...cartera.lots.keys()].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
    lotsInOrder.forEach((lot) => {
        const L = cartera.lots.get(lot);
        const id = `${prefix}${lot}`;
        const user = users.get(id);
        if (!user) { problems.push(`El lote ${lot} no tiene vecino en el sistema (${id}): esta carga no crea vecinos.`); return; }
        stats.lots++;
        const ficha = fichas.get(id) || { id };
        const mine = movements.filter((m) => String(m.resiId) === id);
        const mineLive = mine.filter((m) => !m.deleted);

        // Tipo y agua (la cuenta de agua del ano del corte)
        const hasWater = L.waterYears.has(cutYear);
        const unitType = hasWater ? 'casa' : 'lote';
        let waterUnits = Cuotas.waterUnits(ficha);
        if (hasWater && waterUnits === 0) waterUnits = 0.5;
        const resident = { ...ficha, waterUnits };
        const fee = cents(Cuotas.residentFee(settings, resident));
        const feeMaint = cents(Cuotas.residentFee(settings, { waterUnits: 0 }));
        const feeWater = fee - feeMaint;
        const component = { maintenance: feeMaint, water: feeWater };

        // Lo que la base decia ANTES de esta carga de los meses del corte en adelante y el saldo a favor que quedaba despues
        // (sin los pagos en efectivo registrados en OIKOS, que se quedan como estan, ni lo de esta misma carga). Lo que esta
        // carga ya anulo cuenta como vivo: asi, al volver a correr, cada lote se decide igual que la primera vez.
        const annulledHere = (m) => m.deleted && String(m.deleted_reason || '').startsWith(reason);
        const carrySet = mine.filter((m) => (!m.deleted || annulledHere(m)) && m.importedFrom !== source && !(m.type === 'income' && !m.openingCredit && !m.importedFrom))
            .map((m) => (m.deleted ? { ...m, deleted: false } : m));
        const before = Mora.stateOf(id, carrySet, settings, '2099-12-31');
        const coveredOf = (period) => before.items.filter((it) => it.kind === 'fee' && it.period === period).reduce((a, it) => ({ amount: a.amount + cents(it.amount), covered: a.covered + cents(it.amount) - cents(it.capital) }), { amount: 0, covered: 0 });
        const carried = cents(before.credit);

        // Filas por mes
        const byPeriod = new Map();
        L.rows.forEach((r) => { if (!byPeriod.has(r.period)) byPeriod.set(r.period, []); byPeriod.get(r.period).push(r); });
        const lotCreates = [];
        const row = { lot, id, unitType, waterUnits, fee: fromCents(fee), sheetPend: 0, sheetMora: 0, cutOwed: 0, cutHow: '', advance: 0, carried: fromCents(carried), credit: 0, warnings: [] };

        // 1. Cuotas vencidas (meses antes del corte) que deben algo, con su mora; y la mora de las ya pagadas
        const oldExempt = new Set(mine.filter((m) => m.moraExempt === true && Mora.feePeriod(m)).map((m) => Mora.feePeriod(m)));
        [...byPeriod.keys()].filter((p) => p < cutPeriod).sort().forEach((period) => {
            const rows = byPeriod.get(period);
            const pend = { maintenance: 0, water: 0 };
            let mora = 0, paidMora = 0;
            rows.forEach((r) => {
                if (r.capital > 0) { pend[r.concept] += r.capital; mora += r.mora; }
                else if (r.mora > 0) paidMora += r.mora;
                if (r.interest > 0) notes.push(`${lot} ${period}: la fila trae interes ${money(fromCents(r.interest))} (no se carga).`);
            });
            const amount = pend.maintenance + pend.water;
            row.sheetPend += amount; row.sheetMora += mora + paidMora;
            if (amount > 0) {
                const exempt = oldExempt.has(period);
                const docId = `c30_${id}_${period}`;
                const breakdown = {};
                if (pend.maintenance) breakdown.maintenance = fromCents(pend.maintenance);
                if (pend.water) breakdown.water = fromCents(pend.water);
                const parts = [pend.maintenance ? `mantenimiento ${money(fromCents(pend.maintenance))}` : '', pend.water ? `agua ${money(fromCents(pend.water))}` : ''].filter(Boolean).join(' y ');
                stats.cuotas++; stats.cuotasAmount += amount; stats.mora += mora; if (exempt) stats.exempt++;
                if (exists(docId)) stats.skippedExisting++;
                else {
                    ids.add(docId);
                    lotCreates.push({
                        id: docId, type: 'charge', kind: 'fee', period, amount: fromCents(amount), resiId: id, date: lastDayIso(period),
                        concept: `Cuota de ${monthLong(period)} pendiente al ${dayText(cut)}: ${parts}`,
                        breakdown, moraOpening: fromCents(mora), moraOpeningAt: moraAt, ...(exempt ? { moraExempt: true } : {}),
                        manual: true, auto: false, retro: true, importedFrom: source, created_at: nowIso, updated_at: nowIso
                    });
                }
            }
            if (paidMora > 0) {
                const docId = `c30m_${id}_${period}`;
                stats.fixedMora++; stats.fixedMoraAmount += paidMora;
                if (exists(docId)) stats.skippedExisting++;
                else {
                    ids.add(docId);
                    lotCreates.push({
                        id: docId, type: 'charge', kind: 'extra', amount: fromCents(paidMora), resiId: id, date: lastDayIso(period),
                        concept: `Mora pendiente de la cuota de ${monthLong(period)} (cuota ya pagada; ${source})`, moraFixed: true, moraPeriod: period,
                        manual: true, auto: false, retro: true, importedFrom: source, created_at: nowIso, updated_at: nowIso
                    });
                }
            }
        });

        // 2. Meses despues del corte: lo pagado por adelantado (en 0) es saldo a favor
        const nextRows = byPeriod.get(firstNext) || [];
        const nextAllPaid = nextRows.length > 0 && nextRows.every((r) => r.capital === 0);
        let advance = 0;
        const advPeriods = new Set([firstNext, ...[...byPeriod.keys()].filter((p) => p > cutPeriod)]);
        [...advPeriods].sort().forEach((period) => {
            const rows = byPeriod.get(period) || [];
            if (rows.some((r) => r.mora > 0)) row.warnings.push(`${monthLong(period)} trae mora (no se carga: aun no vence)`);
            if (!rows.length) {
                // Sin fila: lo que ya cubria el saldo a favor de la carga anterior (solo el mes siguiente al corte)
                if (period === firstNext) { const cov = coveredOf(period); advance += Math.min(fee, cov.covered); }
                return;
            }
            const allPaid = rows.every((r) => r.capital === 0);
            ['maintenance', 'water'].forEach((concept) => {
                if (!component[concept]) return;
                const own = rows.filter((r) => r.concept === concept);
                if (!own.length) { if (allPaid) advance += component[concept]; return; }   // sin fila de ese concepto: sigue a las demas
                const owed = own.reduce((a, r) => a + r.capital, 0);
                advance += Math.max(0, component[concept] - owed);
            });
        });

        // 3. El mes del corte (noviembre)
        const cutRows = byPeriod.get(cutPeriod) || [];
        if (cutRows.some((r) => r.mora > 0)) row.warnings.push(`${monthLong(cutPeriod)} trae mora (no se carga: aun no vence)`);
        const cutOwed = { maintenance: 0, water: 0 };
        if (cutRows.length) {
            const allPaid = cutRows.every((r) => r.capital === 0);
            ['maintenance', 'water'].forEach((concept) => {
                if (!component[concept]) return;
                const own = cutRows.filter((r) => r.concept === concept);
                if (!own.length) { if (!allPaid) cutOwed[concept] = component[concept]; return; }
                cutOwed[concept] = own.reduce((a, r) => a + r.capital, 0);
            });
            row.cutHow = cutOwed.maintenance + cutOwed.water ? 'debe (fila)' : 'pagado (fila en 0)';
        } else if (nextAllPaid) {
            row.cutHow = 'pagado (ya pago el mes siguiente)';
        } else {
            const cov = coveredOf(cutPeriod);
            if (cov.amount > 0 && cov.covered >= cov.amount) row.cutHow = 'pagado (lo cubria el saldo a favor anterior)';
            else { cutOwed.maintenance = component.maintenance; cutOwed.water = component.water; row.cutHow = 'debe (sin fila)'; }
        }
        const cutAmount = cutOwed.maintenance + cutOwed.water;
        row.cutOwed = fromCents(cutAmount);
        if (cutAmount > 0) {
            stats.cutOwed++; stats.cutOwedAmount += cutAmount;
            const docId = `c30_${id}_${cutPeriod}`;
            const breakdown = {};
            if (cutOwed.maintenance) breakdown.maintenance = fromCents(cutOwed.maintenance);
            if (cutOwed.water) breakdown.water = fromCents(cutOwed.water);
            const full = cutAmount === fee;
            const info = full ? Cuotas.residentFeeInfo(settings, resident, fromCents(fee), cutPeriod) : null;
            if (exists(docId)) stats.skippedExisting++;
            else {
                ids.add(docId);
                lotCreates.push({
                    id: docId, type: 'charge', kind: 'fee', period: cutPeriod, amount: fromCents(cutAmount), resiId: id, date: lastDayIso(cutPeriod),
                    concept: info ? info.concept : `Cuota de ${monthLong(cutPeriod)} pendiente al ${dayText(cut)}: ${Object.entries(breakdown).map(([k, v]) => `${k === 'water' ? 'agua' : 'mantenimiento'} ${money(v)}`).join(' y ')}`,
                    breakdown, manual: true, auto: false, importedFrom: source, created_at: nowIso, updated_at: nowIso
                });
            }
        } else stats.cutPaid++;

        // 4. Saldo a favor: lo adelantado mas lo que quedaba despues de esos meses
        row.advance = fromCents(advance);
        if (advance > 0) { stats.advancePaid++; stats.advanceAmount += advance; }
        if (carried > 0) { stats.carried++; stats.carriedAmount += carried; }
        const credit = advance + carried;
        row.credit = fromCents(credit);
        if (credit > 0) {
            const docId = `c30sf_${id}`;
            stats.credits++; stats.creditAmount += credit;
            if (exists(docId)) stats.skippedExisting++;
            else {
                ids.add(docId);
                const what = [advance ? `pagado por adelantado ${money(fromCents(advance))}` : '', carried ? `saldo a favor que ya tenia ${money(fromCents(carried))}` : ''].filter(Boolean).join(' y ');
                lotCreates.push({
                    id: docId, type: 'income', amount: fromCents(credit), resiId: id, date: cutIso,
                    concept: `Saldo a favor al ${dayText(cut)} (${what}; ${source})`,
                    openingCredit: true, importedFrom: source, created_at: nowIso, updated_at: nowIso
                });
            }
        }

        // 5. Lo que se anula: cargas anteriores, lo pedido y las cuotas del corte o antes que no son de esta carga
        const lotAnnuls = [];
        mineLive.forEach((m) => {
            if (m.importedFrom === source) return;
            const p = Mora.feePeriod(m);
            if (m.importedFrom) lotAnnuls.push({ m, why: reason });
            else if (extraAnnul.has(String(m.id))) lotAnnuls.push({ m, why: `${reason} (la cartera ya trae su saldo)` });
            else if (m.type === 'charge' && p && p <= cutPeriod) lotAnnuls.push({ m, why: `${reason}: la cartera ya dice lo que se debe de ${monthLong(p)}` });
        });
        // Cuotas de los meses siguientes: deben existir (vivas) con la cuota del lote; la que no coincide se cambia
        const annulledIds = new Set(lotAnnuls.map((a) => String(a.m.id)));
        const feePeriods = new Set();
        for (let p = firstNext; p <= currentPeriod; p = nextPeriod(p)) feePeriods.add(p);
        lotAnnuls.forEach((a) => { const p = Mora.feePeriod(a.m); if (p && p > cutPeriod) feePeriods.add(p); });
        [...feePeriods].sort().forEach((period) => {
            const liveFees = mineLive.filter((m) => Mora.feePeriod(m) === period && !annulledIds.has(String(m.id)));
            const ok = liveFees.filter((m) => cents(m.amount) === fee);
            liveFees.filter((m) => cents(m.amount) !== fee && m.importedFrom !== source).forEach((m) => { lotAnnuls.push({ m, why: `${reason}: la cuota del lote es ${money(fromCents(fee))}` }); annulledIds.add(String(m.id)); });
            if (ok.length) return;
            const info = Cuotas.residentFeeInfo(settings, resident, fromCents(fee), period);
            const [y, mo] = period.split('-').map(Number);
            const docId = freeId(`c30_${id}_${period}`);
            stats.newFees++; stats.newFeesAmount += fee;
            lotCreates.push({
                id: docId, type: 'charge', kind: 'fee', period, amount: fromCents(fee), resiId: id,
                date: new Date(Date.UTC(y, mo - 1, Math.min(28, Math.max(1, parseInt(settings.chargeDay, 10) || 1)), 12)).toISOString(),
                concept: info ? info.concept : `Cuota - ${monthLong(period)}`, ...(info && info.breakdown ? { breakdown: info.breakdown } : {}),
                auto: true, importedFrom: source, created_at: nowIso, updated_at: nowIso
            });
        });
        lotAnnuls.forEach(({ m, why }) => { annuls.push({ id: String(m.id), resiId: id, amount: m.amount, reason: why }); stats.annulled++; stats.annulledAmount += cents(m.amount); });

        // Todos llevan serverGenerated (el servidor no recalcula uno por uno) salvo el ultimo de un lote que no anula nada:
        // ese dispara el recalculo de su vecino (las anulaciones ya lo disparan)
        lotCreates.forEach((t, i) => { if (lotAnnuls.length || i < lotCreates.length - 1) t.serverGenerated = true; });
        creates.push(...lotCreates);

        // Ficha: cobra desde el mes siguiente al corte, tipo y agua (nada de la persona)
        const fichaData = {};
        if (ficha.feeFrom !== firstNext) { fichaData.feeFrom = firstNext; stats.feeFrom++; }
        if (ficha.unitType !== unitType) { fichaData.unitType = unitType; stats.types++; if (unitType === 'casa') stats.toCasa++; else stats.toLote++; }
        if (Cuotas.waterUnits(ficha) !== waterUnits) { fichaData.waterUnits = waterUnits; stats.waters++; row.warnings.push(`agua: de ${Cuotas.waterUnits(ficha)} a ${waterUnits} paja (tiene cuenta de agua)`); }
        if (Object.keys(fichaData).length) fichaUpdates.push({ id, data: { ...fichaData, updated_at: nowIso } });
        const fase = sectorOf(lot);
        if (String(user.fase || '') !== fase) { userUpdates.push({ id, data: { fase, updatedAt: nowIso } }); stats.fases++; }
        row.sheetPend = fromCents(row.sheetPend); row.sheetMora = fromCents(row.sheetMora);
        row.typeBefore = ficha.unitType || ''; row.waterBefore = Cuotas.waterUnits(ficha);
        perLot.push(row);
    });
    return { creates, annuls, fichas: fichaUpdates, users: userUpdates, problems, notes, perLot, stats, source, reason, cutPeriod, firstNext };
}

// Como quedaria cada lote: aplica el plan sobre los movimientos que hay (en memoria).
//   al corte: solo las cuotas vencidas y la mora fija de esta carga (sin el mes del corte, el adelanto ni el saldo a favor):
//            debe dar EXACTO lo de la cartera (capital y mora de los meses antes del corte) lote por lote.
//   hoy:     a la fecha `asOf` con todo: lo que debe, lo vencido, la mora, el saldo a favor y si es moroso para la garita.
export function simulateCartera(plan, existingMovements, settings, opts) {
    const { cut, asOf, prefix } = opts;
    const fichaOf = typeof opts.fichaOf === 'function' ? opts.fichaOf : () => null;
    const annulled = new Set(plan.annuls.map((a) => a.id));
    const after = existingMovements.map((m) => (annulled.has(String(m.id)) ? { ...m, deleted: true } : m)).concat(plan.creates);
    const byResident = new Map();
    after.forEach((m) => { if (!m || m.deleted) return; const id = String(m.resiId || ''); if (!byResident.has(id)) byResident.set(id, []); byResident.get(id).push(m); });
    const rows = [];
    let mismatches = 0;
    plan.perLot.forEach((l) => {
        const id = `${prefix}${l.lot}`;
        const txs = byResident.get(id) || [];
        const sheetOnly = txs.filter((t) => t.importedFrom === plan.source && t.type === 'charge' && (String(t.id).startsWith('c30m_') || (String(t.id).startsWith('c30_') && Mora.feePeriod(t) && Mora.feePeriod(t) < plan.cutPeriod)));
        const atCut = Mora.stateOf(id, sheetOnly, settings, cut);
        const same = cents(atCut.capital) === cents(l.sheetPend) && cents(atCut.mora) === cents(l.sheetMora);
        if (!same) mismatches++;
        const now = Mora.stateOf(id, txs, settings, asOf);
        const moroso = Server.moraOf(id, txs, settings, new Date(`${asOf}T18:00:00.000Z`), fichaOf(id)).moroso;
        rows.push({ ...l, cutCapital: atCut.capital, cutMora: atCut.mora, same, capital: now.capital, overdue: now.overdueCapital, mora: now.mora, creditNow: now.credit, balance: now.balance, moroso });
    });
    return { rows, mismatches };
}
