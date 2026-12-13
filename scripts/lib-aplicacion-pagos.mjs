// Que pagos YA registrados se aplicaron a otra cosa que la que dice su concepto, y como quedarian dirigidos a ella
// (2026-12-11, pedido del usuario con la casa 25 de Delco II: "Cuota - Noviembre 2026" se aplico a octubre y
// "Pago de marbetes" a noviembre; "eso no debe suceder en ningun condominio"). Logica pura, sin base de datos: la usa
// corregir-aplicacion-pagos.mjs y la prueba test-aplicacion-pagos.mjs. Es el mismo calculo que el aviso del tablero de
// OIKOS (appliedAuditNow) y que "Corregir a que se aplico" en el detalle de un pago.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const M = require('../finanzas/sisdel-mora.js');
const R = require('../finanzas/sisdel-recibo.js');
const P = require('../finanzas/sisdel-pago.js');

// Los conceptos fijos de un cargo que ofrece el Ingreso de OIKOS (fixedIncomeConcepts)
export const KNOWN_CARGOS = ['Pago de marbetes'];
const cents = (v) => Math.round((parseFloat(v) || 0) * 100);
const MONTHS_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
// La opcion "cuota del mes" de la lista del Ingreso ("Cuota - Noviembre 2026", la del mes en que se registra): no dice que mes
// pagaba el residente (2026-12-11: la casa 25 de Delco II pago con ella el 28/11 y la oficina lo tenia como octubre)
export function isDefaultFeeConcept(concept, date) {
    const m = /^Cuota - ([A-Za-zÁÉÍÓÚáéíóúñÑ]+) (\d{4})$/.exec(String(concept || '').replace(/\s+/g, ' ').trim());
    if (!m) return false;
    const month = MONTHS_ES.indexOf(m[1].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
    const d = new Date(date);
    return month >= 0 && !Number.isNaN(d.getTime()) && d.getMonth() === month && d.getFullYear() === Number(m[2]);
}
// SisdelRecibo.applied da los montos en quetzales
const appliedText = (paid) => {
    const lines = R.applied(paid);
    return lines.length ? lines.map((a) => `${a.label} Q${Number(a.amount).toFixed(2)}`).join(' + ') : 'saldo a favor';
};

// Un pago en dinero de un residente (no un saldo a favor inicial ni una actualizacion de saldo), vigente
export function isCashPayment(t) {
    return !!t && t.type === 'income' && !t.deleted && t.openingCredit !== true && t.saldoAjuste !== true
        && t.resiId !== undefined && t.resiId !== null && t.resiId !== '';
}

// txs: los movimientos de UN condominio (los anulados se ignoran). Devuelve una fila por pago aplicado a otra cosa:
//   { id, resiId, ref, date, amount, concept, named, status: 'corregir' | 'revisar', why, before, after, alloc, allocTo, allocFix }
// 'corregir': el residente debia lo que nombra el concepto al pagar; dirigido a eso, el pago ya coincide (alloc, allocTo y
// la entrada de allocFix son lo que se escribe). 'revisar': no se puede decidir solo (no debia lo nombrado, ya estaba pagado
// o dirigido tampoco coincide): lo decide la oficina con "Corregir a que se aplico".
// Los pagos se recorren por residente y en orden: lo que se corrige cuenta para los pagos que siguen.
export function planCorrections(txs, settings, opts = {}) {
    const at = opts.at || new Date().toISOString();
    const day = String(at).slice(0, 10);
    const byRes = new Map();
    (txs || []).forEach((t) => {
        if (!t || t.deleted || t.resiId === undefined || t.resiId === null || t.resiId === '') return;
        const k = String(t.resiId);
        if (!byRes.has(k)) byRes.set(k, []);
        byRes.get(k).push({ ...t });
    });
    const out = [];
    byRes.forEach((list, rid) => {
        list.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
        list.forEach((p, index) => {
            if (!isCashPayment(p) || (Array.isArray(p.allocFix) && p.allocFix.length)) return;
            const concept = String(p.concept || '');
            if (!concept.trim()) return;
            let paid;
            try { paid = R.paidBy(p, list, settings || {}, M, { withBefore: true }); } catch (e) { return; }
            if (!paid || !paid.before) return;
            const base = { id: String(p.id), resiId: rid, ref: p.receiptNum || '', date: String(p.date || '').slice(0, 10), amount: p.amount, concept: concept.replace(/\s+/g, ' ').trim(), before: appliedText(paid), status: 'revisar', why: '', after: '', alloc: null, allocTo: null, allocFix: null };
            // Un pago dirigido cuyo sobrante cayo en otra cosa (las cuentas no se cruzan): a donde va el resto lo decide la oficina
            const crossCents = Array.isArray(p.allocTo) && p.allocTo.length ? P.crossed(paid, p.allocTo).reduce((a, r) => a + (r.capitalPaid || 0) + (r.moraPaid || 0), 0) : 0;
            if (crossCents > 0) { out.push({ ...base, named: 'lo marcado', why: `sobraron Q${(crossCents / 100).toFixed(2)} de lo marcado y se aplicaron a otra cosa: la oficina decide a qué van` }); return; }
            const items = P.pendingItems(paid.before, list, M);
            const problem = P.conceptCheck(concept, items, paid, { known: KNOWN_CARGOS });
            if (!problem) return;
            const row = { ...base, named: problem.named };
            if (isDefaultFeeConcept(concept, p.date)) {
                row.why = 'es la opción «cuota del mes» de la lista (el mes en que se registró): no dice qué mes pagaba; la oficina decide';
                out.push(row);
                return;
            }
            if (!problem.pending) {
                row.why = `no debía ${problem.named} al pagar`;
                out.push(row);
                return;
            }
            // Nombra varios meses o cargos y no alcanza para todos ("Complemento julio Q200 - agosto Q100"): como repartirlo lo
            // decide la oficina (lo que dice el concepto no siempre es lo que el residente debia de cada uno)
            const named = items.filter((x) => problem.ids.includes(String(x.id)));
            if (named.length > 1 && cents(p.amount) < named.reduce((sum, x) => sum + x.capital, 0)) { row.why = 'nombra varios meses y no alcanza para todos: la oficina decide el reparto'; out.push(row); return; }
            const d = P.direct(items, problem.ids, cents(p.amount), {});
            if (!d) { row.why = 'no se pudo dirigir'; out.push(row); return; }
            const next = { ...p, alloc: d.alloc, allocTo: d.allocTo };
            const trial = list.slice(); trial[index] = next;
            const paid2 = R.paidBy(next, trial, settings || {}, M, { withBefore: true });
            const still = paid2 && paid2.before ? P.conceptCheck(concept, P.pendingItems(paid2.before, trial, M), paid2, { known: KNOWN_CARGOS }) : true;
            if (!paid2 || still) { row.why = 'dirigido tampoco coincide'; out.push(row); return; }
            // Lo que sobre de lo nombrado no puede caer en otra cosa
            if (P.crossed(paid2, d.allocTo).length) { row.why = 'el pago es mayor que lo que nombra el concepto y el resto iría a otra cosa: la oficina decide'; out.push(row); return; }
            row.status = 'corregir';
            row.after = appliedText(paid2);
            row.alloc = d.alloc;
            row.allocTo = d.allocTo;
            const reason = `El concepto dice «${problem.named}» y el pago se había aplicado a: ${row.before}. Se aplica a lo que dice su concepto (revisión de SISDEL del ${day}).`;
            row.allocFix = (Array.isArray(p.allocFix) ? p.allocFix : []).concat([{
                at, by: 'sistema', byName: 'Revisión de SISDEL', reason: reason.slice(0, 300),
                before: { alloc: p.alloc || null, allocTo: p.allocTo || null }, after: { alloc: d.alloc, allocTo: d.allocTo }
            }]);
            // Lo corregido cuenta para los pagos que siguen de este residente
            list[index] = { ...next, allocFix: row.allocFix };
            out.push(row);
        });
    });
    return out.sort((a, b) => String(a.resiId).localeCompare(String(b.resiId), 'es', { numeric: true }) || a.date.localeCompare(b.date));
}


// ═══ LA REGLA DE LA ADMINISTRACION (2026-12-13) ═══════════════════════════════════════════════════════════════════════════
// "Si se selecciono pago de marbetes, aplicar a pago de marbetes; de lo contrario, aplicar a las cuotas de los meses mas
// antiguos". El calculo vive en finanzas/sisdel-aplicacion.js (UMD), que tambien usa el boton "Corregir todos con la regla"
// de la ventana "Pagos aplicados a otra cosa que su concepto" de OIKOS: el programa y la pantalla deciden igual.
const A = require('../finanzas/sisdel-aplicacion.js');
export const sameCoverage = A.sameCoverage;
export const sameDirection = A.sameDirection;
export function planByRule(txs, settings, opts = {}) {
    return A.planByRule(txs, settings, { M, R, P, known: KNOWN_CARGOS, ...opts });
}
