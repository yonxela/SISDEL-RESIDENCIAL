/* ═══════════════════════════════════════════════════════════════
   SISDEL - La regla de la administracion para los pagos aplicados a otra cosa (Sistema Financiero)
   ───────────────────────────────────────────────────────────────
   Pedido del usuario el 2026-12-13 con la ventana "Pagos aplicados a otra cosa que su concepto" de Delco II (90 pagos):
   "corrige todo en automatico: si se selecciono pago de marbetes, aplicar a pago de marbetes; de lo contrario, aplicar a
   las cuotas de los meses mas antiguos". Dos caminos y nada mas (lo que nombre el concepto fuera de eso no decide):
     1. el concepto es un cargo que se paga aparte ("Pago de marbetes"): el pago va a ESE cargo (a los pendientes, del mas
        antiguo al mas nuevo) y a nada mas;
     2. cualquier otro concepto: va a las CUOTAS de los meses mas antiguos y a ningun cargo.
   Un pago que no se puede decidir (pago marbetes y no habia ningun cargo de marbete pendiente, o pago mas que el marbete y
   lo que sobra caeria en una cuota) queda "revisar" para la oficina (Corregir, uno por uno).

   Solo entran los pagos que marca el aviso del tablero de OIKOS (el concepto nombra un mes o un cargo y el pago no se aplico
   a eso, o un pago dirigido cuyo sobrante cayo en otra cosa) y que todavia no tienen su rastro (allocFix). Lo corregido
   cuenta para los pagos que siguen del mismo residente.

   Lo usan scripts/corregir-aplicacion-pagos.mjs (por scripts/lib-aplicacion-pagos.mjs) y el boton "Corregir todos con la
   regla" de esa ventana en finanzas/index.html. Calculo puro: el motor de mora (SisdelMora), los recibos (SisdelRecibo) y
   los pagos (SisdelPago) entran por parametro. Prueba: scripts/test-aplicacion-pagos.mjs.
     planByRule(txs, settings, opts)   una fila por pago: { id, resiId, ref, date, amount, concept, kind, status, why, before,
                                       after, alloc, allocTo, allocFix }
       status 'corregir': cambia a que se aplica (alloc y allocTo; null = sin direccion, el motor lo reparte a lo mas antiguo)
       status 'marcar':   ya guardaba lo que dice la regla; solo se anota la revision (allocFix) y deja de salir en el aviso
       status 'revisar':  no se puede decidir solo
       opts: { M, R, P, known (los conceptos fijos de un cargo), at, by, byName, directOnly }
       directOnly: el reparto siempre DIRIGIDO (en el navegador: las reglas de Firestore solo dejan escribir alloc y allocTo
       con algo; "sin direccion" no se puede guardar desde la pagina). Las cuotas se dirigen a las cuotas pendientes, del
       mismo modo en que el motor las cubriria.
   ═══════════════════════════════════════════════════════════════ */

(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) module.exports = factory();
    else root.SisdelAplicacion = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const KNOWN_CARGOS = ['Pago de marbetes'];
    const cents = (v) => Math.round((parseFloat(v) || 0) * 100);

    // Un pago en dinero de un residente (no un saldo a favor inicial ni una actualizacion de saldo), vigente
    function isCashPayment(t) {
        return !!t && t.type === 'income' && !t.deleted && t.openingCredit !== true && t.saldoAjuste !== true
            && t.resiId !== undefined && t.resiId !== null && t.resiId !== '';
    }

    // Lo que cubrio un pago, comparable: { id: [capital, mora] } y el saldo a favor, en centavos
    function coverage(paid) {
        const map = {};
        ((paid && paid.rows) || []).forEach((r) => { map[String(r.id)] = [r.capitalPaid || 0, r.moraPaid || 0]; });
        return { map, credit: (paid && paid.credit) || 0 };
    }
    function sameCoverage(a, b) {
        const x = coverage(a), y = coverage(b);
        const ids = new Set(Object.keys(x.map).concat(Object.keys(y.map)));
        for (const id of ids) {
            const u = x.map[id] || [0, 0], v = y.map[id] || [0, 0];
            if (u[0] !== v[0] || u[1] !== v[1]) return false;
        }
        return x.credit === y.credit;
    }
    // La misma direccion guardada (alloc y allocTo; null y vacio = sin direccion; sin importar el orden de las llaves ni de los ids)
    function dirKey(alloc, allocTo) {
        const a = {};
        Object.keys(alloc || {}).sort().forEach((k) => { const v = Math.round(Number(alloc[k] || 0) * 100); if (v) a[k] = v; });
        const ids = (Array.isArray(allocTo) ? allocTo : []).map(String).sort();
        return Object.keys(a).length ? JSON.stringify([a, ids]) : 'sin-direccion';
    }
    const sameDirection = (x, y) => dirKey(x && x.alloc, x && x.allocTo) === dirKey(y && y.alloc, y && y.allocTo);
    const paidSum = (r) => (r.capitalPaid || 0) + (r.moraPaid || 0);
    const touchesCargo = (paid) => ((paid && paid.rows) || []).some((r) => r.kind === 'extra' && paidSum(r) > 0);
    const touchesCuota = (paid) => ((paid && paid.rows) || []).some((r) => r.kind !== 'extra' && paidSum(r) > 0);

    function planByRule(txs, settings, opts) {
        const o = opts || {};
        const M = o.M, R = o.R, P = o.P;
        if (!M || !R || !P) throw new Error('planByRule necesita M (SisdelMora), R (SisdelRecibo) y P (SisdelPago)');
        const known = Array.isArray(o.known) && o.known.length ? o.known : KNOWN_CARGOS;
        const at = o.at || new Date().toISOString();
        const day = String(at).slice(0, 10);
        const by = o.by || 'sistema';
        const byName = String(o.byName || 'Revisión de SISDEL').slice(0, 120);
        const cfg = settings || {};
        // SisdelRecibo.applied da los montos en quetzales
        const appliedText = (paid) => {
            const lines = R.applied(paid);
            return lines.length ? lines.map((a) => `${a.label} Q${Number(a.amount).toFixed(2)}`).join(' + ') : 'saldo a favor';
        };
        const paidWith = (p, list, index, dir) => {
            const next = { ...p };
            if (dir && dir.alloc) { next.alloc = dir.alloc; next.allocTo = dir.allocTo; } else { delete next.alloc; delete next.allocTo; }
            const trial = list.slice(); trial[index] = next;
            return { next, paid: R.paidBy(next, trial, cfg, M, { withBefore: true }) };
        };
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
                const concept = String(p.concept || '').replace(/\s+/g, ' ').trim();
                const directedNow = Array.isArray(p.allocTo) && p.allocTo.length > 0;
                if (!concept && !directedNow) return;
                let paid;
                try { paid = R.paidBy(p, list, cfg, M, { withBefore: true }); } catch (e) { return; }
                if (!paid || !paid.before) return;
                const items = P.pendingItems(paid.before, list, M);
                const target = P.conceptTarget(items, concept, { known });
                const marbete = !!(target && target.kind === 'cargo');
                // Lo que el aviso del tablero marcaria
                const crossCents = directedNow ? P.crossed(paid, p.allocTo).reduce((a, r) => a + paidSum(r), 0) : 0;
                const flagged = crossCents > 0 || !!P.conceptCheck(concept, items, paid, { known });
                // Solo lo que marca el aviso del tablero (lo demas, como los pagos de una carga que van a un cargo a proposito, las
                // "cuotas atrasadas de 2025" de Delco II, no se toca)
                if (!flagged) return;
                const base = { id: String(p.id), resiId: rid, ref: p.receiptNum || '', date: String(p.date || '').slice(0, 10), amount: p.amount, concept, kind: marbete ? 'marbete' : 'cuotas', before: appliedText(paid), status: 'revisar', why: '', after: '', alloc: null, allocTo: null, allocFix: null };
                // Como quedaria segun la regla
                let want = null;     // { alloc, allocTo } (alloc null = sin direccion)
                if (marbete) {
                    if (!target.ids.length) { out.push({ ...base, why: 'pagó marbetes y no había ningún cargo de marbete pendiente: la oficina decide' }); return; }
                    const d = P.direct(items, target.ids, cents(p.amount), { withMora: false });
                    if (!d) { out.push({ ...base, why: 'no se pudo dirigir al marbete' }); return; }
                    // Si el pago es mayor que el marbete, lo que sobra queda a favor (unos centavos, como AD0178: Q60 por Q59.99); si
                    // caeria en una cuota, la comprobacion de abajo lo deja para la oficina
                    want = { alloc: d.alloc, allocTo: d.allocTo };
                } else {
                    // Cuotas de los meses mas antiguos: lo normal del motor (sin direccion); si asi tocaria un cargo, o si hay que
                    // guardarlo dirigido (directOnly), dirigido a las cuotas
                    const plain = paidWith(p, list, index, null).paid;
                    const cuotaIds = items.filter((x) => x.kind !== 'extra').map((x) => String(x.id));
                    if (plain && !touchesCargo(plain) && !o.directOnly) want = { alloc: null, allocTo: null };
                    else {
                        if (!cuotaIds.length) { out.push({ ...base, why: 'no debía ninguna cuota al pagar: la oficina decide' }); return; }
                        // Dirigido: primero lo que el motor ya cubria (asi no cambia nada si ya estaba bien), luego todas las cuotas
                        const options = [];
                        if (plain && !touchesCargo(plain)) {
                            const got = new Set(((plain.rows) || []).filter((r) => paidSum(r) > 0).map((r) => String(r.id)));
                            const ids = cuotaIds.filter((id) => got.has(id));
                            if (ids.length) { options.push([ids, {}]); options.push([ids, { withMora: false }]); }
                        }
                        options.push([cuotaIds, {}]);
                        options.push([cuotaIds, { withMora: false }]);
                        let pick = null;
                        for (const [ids, dopts] of options) {
                            const d = P.direct(items, ids, cents(p.amount), dopts);
                            if (!d) continue;
                            const got = paidWith(p, list, index, d).paid;
                            if (!got || touchesCargo(got)) continue;
                            if (!pick) pick = d;
                            if (plain && !touchesCargo(plain) && sameCoverage(plain, got)) { pick = d; break; }
                        }
                        if (!pick) { out.push({ ...base, why: 'el pago de cuotas también tocaría un cargo: la oficina decide' }); return; }
                        want = { alloc: pick.alloc, allocTo: pick.allocTo };
                    }
                }
                const { next, paid: paid2 } = paidWith(p, list, index, want);
                if (!paid2) return;
                // Debe quedar donde dice la regla: marbete solo a cargos; cuotas a ningun cargo
                if (marbete ? touchesCuota(paid2) : touchesCargo(paid2)) { out.push({ ...base, why: marbete ? 'pagó más que el marbete y el resto caería en una cuota: la oficina decide' : 'el pago de cuotas también tocaría un cargo: la oficina decide' }); return; }
                const same = sameCoverage(paid, paid2);
                // "marcar" (solo se anota la revision) solo si el pago ya GUARDA esa direccion; si cubre lo mismo con otra direccion
                // (un reparto dirigido que la regla deja sin direccion, o al reves) se corrige, para que lo guardado y su rastro digan lo mismo
                const sameDir = sameDirection(p, want);
                const row = { ...base, status: same && sameDir ? 'marcar' : 'corregir', same, after: appliedText(paid2), alloc: want.alloc, allocTo: want.allocTo };
                const reason = (marbete
                    ? `Se aplica al pago de marbetes (revisión de SISDEL del ${day}, por indicación de la administración).`
                    : `Se aplica a las cuotas de los meses más antiguos (revisión de SISDEL del ${day}, por indicación de la administración).`)
                    + (same && sameDir ? ' Ya estaba aplicado así: se deja como está.'
                        : same ? ' Ya cubría lo mismo: queda guardado según la regla.' : ` Estaba aplicado a: ${row.before}.`);
                row.allocFix = (Array.isArray(p.allocFix) ? p.allocFix : []).concat([{
                    at, by, byName, reason: reason.slice(0, 300),
                    before: { alloc: p.alloc || null, allocTo: p.allocTo || null }, after: { alloc: want.alloc || null, allocTo: want.allocTo || null }
                }]);
                list[index] = { ...next, allocFix: row.allocFix };
                out.push(row);
            });
        });
        return out.sort((a, b) => String(a.resiId).localeCompare(String(b.resiId), 'es', { numeric: true }) || a.date.localeCompare(b.date));
    }

    return { planByRule, sameCoverage, sameDirection, isCashPayment, KNOWN_CARGOS };
});
