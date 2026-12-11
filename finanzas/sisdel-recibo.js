/* ═══════════════════════════════════════════════════════════════
   SISDEL - El recibo de la SAT de un pago (Sistema Financiero)
   ───────────────────────────────────────────────────────────────
   Pedido del dueno el 2026-12-04: desde el pago de un residente se emite de una vez el recibo (o el recibo por donacion)
   de Digifact, con las lineas ya armadas. La contadora de La Perla pidio que la mora NO se nombre en el documento
   ("no podemos describir en los recibos que estamos cobrando mora"): va como "Gastos administrativos".

   Aqui solo hay calculo (sin pantalla ni base de datos): lo usa finanzas/index.html y se prueba en
   scripts/test-finanzas-recibo.mjs con el motor de mora de verdad.
     paidBy(payment, txs, settings, engine)  lo que cubrio ESE pago: cuanto de cada cuota o cargo, cuanta mora y cuanto quedo a favor
     lines(paid, opts)                       las lineas del documento (descripcion, cantidad y precio)
     monthsLabel(periods)                    "octubre a diciembre 2026"
     buyerFrom(resident)                     el receptor: su NIT, si no su DPI y, si no, consumidor final
     buyerProblem(buyer, total)              por que no se puede emitir a ese receptor ('' si se puede)
     recentBuyers(docs, opts)                los NIT o DPI con que ya se le emitio a un residente, el mas reciente primero
     requestId(txId, attempt)                el identificador del documento de un pago: un pago, un documento
     observations(payment, resident)         la observacion del documento (propiedad, comprobante y boleta)
   ═══════════════════════════════════════════════════════════════ */

(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) module.exports = factory();
    else root.SisdelRecibo = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    // Los conceptos de una cuota como se nombran en el documento: "Cuota de mantenimiento y agua"
    const PART_NAMES = [['maintenance', 'mantenimiento'], ['water', 'agua'], ['garbage', 'recolección de basura'], ['electricity', 'electricidad'], ['other', 'otros servicios']];
    // La mora no se nombra en el documento (pedido de la contadora de La Perla)
    const MORA_TEXT = 'Gastos administrativos';
    const CREDIT_TEXT = 'Anticipo de cuotas de mantenimiento';
    // La SAT no admite consumidor final desde este monto (el servidor lo vuelve a comprobar: functions/src/fel/digifact.js)
    const CF_LIMIT = 2500;
    const MAX_LINES = 50;
    const DESCRIPTION_MAX = 500;

    const cents = (v) => Math.round((parseFloat(v) || 0) * 100);
    const money = (c) => c / 100;
    const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || DESCRIPTION_MAX);
    function joinList(items) {
        if (items.length <= 1) return items.join('');
        return items.slice(0, -1).join(', ') + ' y ' + items[items.length - 1];
    }
    function periodParts(period) {
        const m = /^(\d{4})-(\d{2})$/.exec(String(period || ''));
        if (!m) return null;
        const month = parseInt(m[2], 10) - 1;
        return month >= 0 && month <= 11 ? { y: parseInt(m[1], 10), m: month, n: parseInt(m[1], 10) * 12 + month } : null;
    }

    // Los meses como van en el documento: "octubre 2026", "octubre y noviembre 2026", "octubre a diciembre 2026",
    // "noviembre 2025 a febrero 2026"; con huecos, cada tramo aparte: "marzo 2026 y septiembre a noviembre 2026"
    function monthsLabel(periods) {
        const seen = {};
        const list = (periods || []).map(periodParts).filter((p) => p && !seen[p.n] && (seen[p.n] = true)).sort((a, b) => a.n - b.n);
        if (!list.length) return '';
        const runs = [];
        list.forEach((p) => {
            const last = runs[runs.length - 1];
            if (last && p.n === last[last.length - 1].n + 1) last.push(p); else runs.push([p]);
        });
        return joinList(runs.map((run) => {
            const a = run[0];
            const b = run[run.length - 1];
            if (run.length === 1) return `${MONTHS[a.m]} ${a.y}`;
            if (a.y !== b.y) return `${MONTHS[a.m]} ${a.y} a ${MONTHS[b.m]} ${b.y}`;
            return run.length === 2 ? `${MONTHS[a.m]} y ${MONTHS[b.m]} ${b.y}` : `${MONTHS[a.m]} a ${MONTHS[b.m]} ${b.y}`;
        }));
    }

    // Lo que cubrio UN pago, con la misma cuenta del motor de mora: el estado del residente justo antes y justo despues de ese
    // pago (los movimientos hasta su dia; el mismo dia, los cargos y descuentos van antes y los demas pagos en su orden).
    //   payment  -> el pago (movimiento income del residente, vivo)
    //   txs      -> los movimientos del residente (o todos: se filtran por su resiId), en el orden de la lista de OIKOS
    //   engine   -> SisdelMora (stateOf y dayOf)
    // Devuelve montos en CENTAVOS: { amount, capital, mora, credit, rows: [{ id, kind, period, concept, amount, capitalPaid,
    // capitalLeft, moraPaid, partKeys }], exact } (exact: lo cubierto suma el pago al centavo). null si no es un pago de un residente.
    // opts.withBefore: tambien `before`, el estado del residente justo antes del pago (lo que debia: SisdelPago.pendingItems)
    function paidBy(payment, txs, settings, engine, opts) {
        if (!payment || payment.type !== 'income' || payment.deleted) return null;
        const rid = payment.resiId;
        if (rid === undefined || rid === null || rid === '') return null;
        const own = (txs || []).filter((t) => t && String(t.resiId) === String(rid));
        const at = own.findIndex((t) => t === payment || String(t.id) === String(payment.id));
        const day = engine.dayOf(payment.date);
        if (day === null) return null;
        // Lo que el motor aplica ANTES que este pago: todo lo de dias anteriores; de su mismo dia, los cargos y descuentos y los
        // pagos que estan antes en la lista (si el pago todavia no esta en la lista, va al final)
        const prior = own.filter((t, index) => {
            if (index === at) return false;
            const d = engine.dayOf(t.date);
            if (d === null || d < day) return true;
            if (d > day) return false;
            return t.type !== 'income' || at < 0 || index < at;
        });
        const before = engine.stateOf(rid, prior, settings, payment.date);
        const after = engine.stateOf(rid, prior.concat([payment]), settings, payment.date);
        const byId = new Map();
        own.forEach((t) => { if (t && t.id !== undefined && !byId.has(String(t.id))) byId.set(String(t.id), t); });
        const left = {};
        (after.items || []).forEach((item) => { left[String(item.id)] = item; });
        const rows = [];
        let capital = 0;
        let mora = 0;
        (before.items || []).forEach((item) => {
            const now = left[String(item.id)] || { capital: 0, mora: 0 };
            const capitalPaid = Math.max(0, cents(item.capital) - cents(now.capital));
            const moraPaid = Math.max(0, cents(item.mora) - cents(now.mora));
            if (capitalPaid <= 0 && moraPaid <= 0) return;
            const tx = byId.get(String(item.id)) || {};
            // Los conceptos de la cuota completa (su desglose), no solo los que le faltaban
            const breakdown = tx.breakdown && typeof tx.breakdown === 'object' ? tx.breakdown : null;
            let partKeys = breakdown ? PART_NAMES.map(([k]) => k).filter((k) => parseFloat(breakdown[k]) > 0) : [];
            if (!partKeys.length) partKeys = Object.keys(item.parts || {}).filter((k) => PART_NAMES.some(([name]) => name === k));
            rows.push({
                id: item.id, kind: item.kind, period: item.kind === 'fee' ? (item.period || null) : null,
                concept: clean(tx.concept, 200), amount: cents(item.amount),
                capitalPaid, capitalLeft: Math.max(0, cents(now.capital)), moraPaid, partKeys
            });
            capital += capitalPaid;
            mora += moraPaid;
        });
        const credit = Math.max(0, cents(after.credit) - cents(before.credit));
        const amount = cents(payment.amount);
        const out = { amount, capital, mora, credit, rows, exact: capital + mora + credit === amount };
        if (opts && opts.withBefore) out.before = before;
        return out;
    }

    const feeName = (partKeys) => {
        const named = PART_NAMES.filter(([key]) => (partKeys || []).indexOf(key) >= 0).map(([, name]) => name);
        return 'Cuota de ' + (named.length ? joinList(named) : 'mantenimiento');
    };

    // Las lineas del documento a partir de lo que cubrio el pago (paidBy). Precio en unidades (no centavos):
    //   [{ description, qty, price, type: 'Servicio' }]
    //   "Cuota de mantenimiento y agua - octubre a diciembre 2026" x 3   las cuotas pagadas completas con este pago, juntas
    //                                                                    por monto y conceptos (como el recibo de La Perla)
    //   "Abono a cuota de mantenimiento y agua - octubre 2026"           una cuota que no quedo pagada
    //   "Complemento de cuota de mantenimiento y agua - octubre 2026"    lo que le faltaba a una cuota ya abonada
    //   el concepto de cada cargo que no es cuota (juntos si son iguales)
    //   "Gastos administrativos"                                         la mora (opts.moraText), en una sola linea
    //   "Anticipo de cuotas de mantenimiento"                            lo que quedo como saldo a favor (opts.creditText)
    // Si lo cubierto no suma el pago (no deberia pasar) o no hay nada que desglosar, una sola linea con el concepto del pago.
    function lines(paid, opts) {
        const o = opts || {};
        const fallback = (amount) => (amount > 0 ? [{ description: clean(o.concept) || 'Pago', qty: 1, price: money(amount), type: 'Servicio' }] : []);
        if (!paid) return fallback(cents(o.amount));
        return detail(paid, o) || fallback(paid.amount);
    }
    // El desglose de lo que cubrio el pago, o null si no se puede desglosar (lo cubierto no suma el pago, o son demasiadas lineas)
    function detail(paid, o) {
        if (!paid || !paid.exact || (!paid.rows.length && paid.credit <= 0)) return null;
        const out = [];
        const groups = [];
        const push = (description, price, period) => {
            let group = groups.find((g) => g.description === description && g.price === price);
            if (!group) { group = { description, price, qty: 0, periods: [] }; groups.push(group); out.push(group); }
            group.qty++;
            if (period) group.periods.push(period);
        };
        paid.rows.forEach((row) => {
            if (row.capitalPaid <= 0) return;
            if (row.kind === 'fee') {
                const name = feeName(row.partKeys);
                const whole = row.capitalLeft <= 0 && row.capitalPaid === row.amount;
                if (whole) push(name, row.capitalPaid, row.period);
                else out.push({ description: `${row.capitalLeft > 0 ? 'Abono a ' : 'Complemento de '}${name.charAt(0).toLowerCase()}${name.slice(1)}`, price: row.capitalPaid, qty: 1, periods: row.period ? [row.period] : [] });
            } else {
                const name = row.concept || 'Cargo';
                if (row.capitalLeft > 0) out.push({ description: 'Abono a ' + name.charAt(0).toLowerCase() + name.slice(1), price: row.capitalPaid, qty: 1, periods: [] });
                else push(name, row.capitalPaid, null);
            }
        });
        if (paid.mora > 0) out.push({ description: clean(o.moraText) || MORA_TEXT, price: paid.mora, qty: 1, periods: [] });
        if (paid.credit > 0) out.push({ description: clean(o.creditText) || CREDIT_TEXT, price: paid.credit, qty: 1, periods: [] });
        const result = out.map((line) => {
            const months = monthsLabel(line.periods);
            return { description: clean(line.description + (months ? ' - ' + months : '')), qty: line.qty, price: money(line.price), type: 'Servicio' };
        });
        if (result.length > MAX_LINES || total(result) !== money(paid.amount)) return null;
        return result;
    }

    // ── "Aplicado a" (2026-12-09): lo que cubrio un pago, en palabras para el comprobante de OIKOS, el detalle del movimiento
    // y el aviso del Ingreso. Un pago cubre primero lo mas antiguo: uno registrado como "cuota de noviembre" puede haber
    // cubierto octubre (paso en Delco II: el pago estaba, pero el vecino lo buscaba en otro mes). No es el documento de la
    // SAT: aqui la mora se llama mora. [{ label, amount }] en unidades; [] si no se puede desglosar.
    const APPLIED_MORA = 'Mora';
    const APPLIED_CREDIT = 'Saldo a favor para las próximas cuotas';
    function applied(paid) {
        const list = detail(paid, { moraText: APPLIED_MORA, creditText: APPLIED_CREDIT });
        return (list || []).map((line) => ({ label: line.description + (line.qty > 1 ? ` (x${line.qty})` : ''), amount: money(Math.round(line.qty * line.price * 100)) }));
    }
    // Los periodos (AAAA-MM) de las cuotas a las que les llego algo de este pago (capital o mora), del mas antiguo al mas nuevo
    function coveredPeriods(paid) {
        const seen = {};
        return ((paid && paid.rows) || []).filter((r) => r.kind === 'fee' && r.period && (r.capitalPaid > 0 || r.moraPaid > 0) && !seen[r.period] && (seen[r.period] = true)).map((r) => r.period).sort();
    }
    // Los meses que nombra un texto ("Cuota - Noviembre 2026", "pago de octubre y noviembre de 2026"): [{ m (0 a 11), y (o null) }]
    function monthsNamed(text) {
        const plain = String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const out = [];
        const re = new RegExp('(?:^|[^a-z])(' + MONTHS.join('|') + '|setiembre)(?![a-z])(?:\\s+(?:de\\s+|del\\s+)?(\\d{4}))?', 'g');
        let m;
        while ((m = re.exec(plain))) out.push({ m: m[1] === 'setiembre' ? 8 : MONTHS.indexOf(m[1]), y: m[2] ? parseInt(m[2], 10) : null });
        return out;
    }
    // El concepto nombra un mes y el pago NO le llega a ninguno de los meses nombrados (cubre otros, mas antiguos):
    // { named: 'noviembre 2026', covers: 'octubre 2026' }; null si coincide, si el concepto no nombra meses o si el pago no
    // cubre ninguna cuota (un adelanto queda como saldo a favor y se aplica solo a la cuota que venga).
    function monthMismatch(concept, paid) {
        const named = monthsNamed(concept);
        const periods = coveredPeriods(paid);
        const parts = periods.map(periodParts).filter(Boolean);
        if (!named.length || !parts.length) return null;
        if (named.some((n) => parts.some((p) => p.m === n.m && (n.y === null || n.y === p.y)))) return null;
        return { named: joinList(named.map((n) => MONTHS[n.m] + (n.y ? ' ' + n.y : ''))), covers: monthsLabel(periods) };
    }

    // El total de unas lineas, al centavo (como lo suma el servidor: cada linea redondeada)
    function total(list) {
        return money((list || []).reduce((sum, line) => sum + Math.round((Number(line.qty) || 0) * (Number(line.price) || 0) * 100), 0));
    }

    // ── El receptor ──
    const cleanNit = (nit) => String(nit || '').toUpperCase().replace(/[^0-9K]/g, '');
    // Digito verificador del NIT (modulo 11; el 10 se escribe K): el mismo de functions/src/fel/digifact.js
    function validNit(nit) {
        const s = cleanNit(nit);
        if (!/^\d{1,11}[\dK]$/.test(s)) return false;
        const body = s.slice(0, -1);
        let sum = 0;
        for (let i = 0; i < body.length; i++) sum += Number(body[i]) * (body.length + 1 - i);
        const mod = (11 - (sum % 11)) % 11;
        return s.slice(-1) === (mod === 10 ? 'K' : String(mod));
    }
    const cleanCui = (cui) => String(cui || '').replace(/\D/g, '');
    const validCui = (cui) => /^\d{13}$/.test(cleanCui(cui));

    // El receptor de la ficha del residente: su NIT si es valido; si no, su DPI; si no, consumidor final (con su nombre)
    function buyerFrom(resident) {
        const r = resident || {};
        const name = clean(r.propietario || r.name, 200);
        const address = clean(r.direccion, 200);
        const nit = cleanNit(r.nit);
        if (nit.length > 1 && validNit(nit)) return { kind: 'NIT', taxId: nit, name, address };
        const dpi = cleanCui(r.dpi);
        if (validCui(dpi)) return { kind: 'CUI', taxId: dpi, name, address };
        return { kind: 'CF', taxId: 'CF', name, address };
    }
    // Por que no se puede emitir a ese receptor ('' si se puede). `amount` es el total del documento
    function buyerProblem(buyer, amount) {
        const b = buyer || {};
        if (b.kind === 'CF') {
            return cents(amount) >= CF_LIMIT * 100 ? `Desde Q${CF_LIMIT.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} la SAT no admite consumidor final: escriba el NIT o el DPI del receptor.` : '';
        }
        if (b.kind === 'NIT' && !validNit(b.taxId)) return 'El NIT del receptor no es válido: revise los números y el dígito verificador.';
        if (b.kind === 'CUI' && !validCui(b.taxId)) return 'El DPI del receptor debe tener 13 números.';
        if (!clean(b.name)) return b.kind === 'NIT' ? 'Falta el nombre del receptor: pulse Buscar.' : 'Escriba el nombre del receptor.';
        return '';
    }

    // Los receptores con NIT o DPI de los documentos anteriores de un residente, del mas reciente al mas viejo y sin repetir
    // (pedido del usuario el 2026-12-04: "que en NIT vaya recordando el ultimo utilizado para proximos poder seleccionarlo").
    // docs: sus documentos de condominios/{c}/facturas, en cualquier orden y con cualquier estado (tambien un intento que la SAT
    // rechazo: el NIT ya se habia escrito). Consumidor final no se recuerda, ni un NIT o DPI que no sea valido. opts.max: cuantos.
    function recentBuyers(docs, opts) {
        const max = Math.max(1, Math.floor(Number(opts && opts.max)) || 3);
        const seen = {};
        const out = [];
        (Array.isArray(docs) ? docs : []).filter((d) => d && d.buyer && typeof d.buyer === 'object')
            .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
            .forEach((d) => {
                if (out.length >= max) return;
                const b = d.buyer;
                const kind = b.kind === 'NIT' || b.kind === 'CUI' ? b.kind : '';
                const taxId = kind === 'NIT' ? cleanNit(b.taxId) : kind === 'CUI' ? cleanCui(b.taxId) : '';
                if (!kind || !(kind === 'NIT' ? taxId.length > 1 && validNit(taxId) : validCui(taxId))) return;
                if (seen[kind + taxId]) return;
                seen[kind + taxId] = true;
                // Sin direccion el servidor guarda "CIUDAD": no es un dato del receptor
                const address = clean(b.address, 200);
                out.push({ kind, taxId, name: clean(b.name, 200), address: /^ciudad$/i.test(address) ? '' : address, at: String(d.createdAt || '') });
            });
        return out;
    }

    // El identificador del documento de un pago (lo que el servidor usa de candado: repetir la llamada no emite dos veces).
    // Un pago, un documento; `attempt` 2, 3... solo cuando el anterior se ANULO ante la SAT y se emite otro.
    function requestId(txId, attempt) {
        const id = String(txId == null ? '' : txId);
        let base;
        if (/^[A-Za-z0-9_-]{1,50}$/.test(id)) base = 'recibo_' + id;
        else {
            // Un id con otros signos o muy largo: su huella (dos pasadas de FNV-1a de 32 bits)
            let a = 0x811c9dc5;
            let b = 0x01000193;
            for (let i = 0; i < id.length; i++) {
                a = Math.imul(a ^ id.charCodeAt(i), 0x01000193) >>> 0;
                b = Math.imul(b ^ id.charCodeAt(id.length - 1 - i), 0x85ebca6b) >>> 0;
            }
            base = 'recibo_h' + a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
        }
        const n = Math.floor(Number(attempt)) || 1;
        return n > 1 ? `${base}_${n}` : base;
    }

    // La observacion del documento: de que propiedad es y con que comprobante y boleta se pago
    function observations(payment, resident) {
        const p = payment || {};
        const r = resident || {};
        const parts = [];
        if (clean(r.unit)) parts.push('Propiedad ' + clean(r.unit, 40));
        if (clean(p.receiptNum)) parts.push('Comprobante No. ' + clean(p.receiptNum, 40));
        if (clean(p.docNum)) parts.push('Boleta ' + clean(p.docNum, 60));
        return clean(parts.join('. '), 500);
    }

    return {
        paidBy, lines, applied, coveredPeriods, monthsNamed, monthMismatch, total, monthsLabel, feeName, buyerFrom, buyerProblem, recentBuyers, validNit, validCui, cleanNit, cleanCui, requestId, observations,
        MORA_TEXT, CREDIT_TEXT, CF_LIMIT, MAX_LINES
    };
});
