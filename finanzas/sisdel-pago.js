/* ═══════════════════════════════════════════════════════════════
   SISDEL - Meses pendientes en el pago (Sistema Financiero)
   ───────────────────────────────────────────────────────────────
   En el Ingreso de OIKOS, quien cobra marca HASTA QUE MES paga el residente y el sistema llena el concepto y el monto
   (pedido del dueno el 2026-12-04: "que seleccione los meses pendientes que tiene y que llene la descripcion").

   Los pagos cubren siempre primero lo mas antiguo (asi reparte el motor de mora, sisdel-mora.js), por eso no se marcan
   meses sueltos: marcar un mes marca ese y todos los anteriores. Lo marcado se convierte en un pago DIRIGIDO
   (movimiento.alloc, por concepto) que el motor aplica exactamente a esas cuotas y a su mora.

   Los CARGOS que no son cuota (marbetes, multas, una actualizacion de saldo) se marcan uno por uno, sin los meses
   (pedido del usuario el 2026-12-09, con Delco II: "se selecciono pago de marbete pero lo desconto de la cuota del mes...
   si lo que pague fue marbete el sistema debe descontar marbete"). Un cargo marcado va al concepto "extra" del reparto y el
   pago lleva movimiento.allocTo (los ids de lo marcado), para que el motor lo aplique a ESE cargo aunque haya otro mas
   antiguo. cargoMismatch avisa cuando el concepto nombra un cargo y el pago se aplicaria a otra cosa.

   Aqui solo hay calculo (sin pantalla ni base de datos): lo usa finanzas/index.html y se prueba en
   scripts/test-finanzas-pago.mjs.
     pendingItems(state, txs, engine)  lo que falta pagar, en el orden en que el motor lo paga
     chips(items, opts)                las casillas: una por cuota (por ano cuando son muchas) y una por cargo
     select(items, count, opts)        lo marcado (count meses + opts.picked cargos): monto, mora, reparto, meses e ids
     cargoMismatch(concept, items, paid, opts)  el concepto nombra un cargo y el pago no lo cubre
     monthsText(periods)               "septiembre, octubre y noviembre de 2026"
     concept(sel, opts)                la descripcion del pago
     covers(before, after, sel)        comprueba que un pago asi deja pagado exactamente lo marcado
   ═══════════════════════════════════════════════════════════════ */

(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) module.exports = factory();
    else root.SisdelPago = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const MONTHS_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    // Los conceptos de una cuota, en el orden de siempre, y como se nombran en la descripcion
    const PART_PHRASES = [['maintenance', 'mantenimiento'], ['water', 'servicio de agua'], ['garbage', 'recolección de basura'], ['electricity', 'servicio de electricidad'], ['other', 'otros conceptos']];
    const CONCEPT_MAX = 200;

    const cents = (v) => Math.round((parseFloat(v) || 0) * 100);
    const money = (c) => c / 100;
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
    const shortLabel = (period) => { const p = periodParts(period); return p ? `${MONTHS_SHORT[p.m]} ${p.y}` : String(period || ''); };
    // Un cargo que no es cuota mensual (marbete, multa...): se marca solo, sin arrastrar los meses
    const isCargo = (item) => !!item && item.kind === 'extra';
    // El nombre de un cargo para comparar conceptos: sin acentos, mayusculas ni espacios de mas, y sin el "Pago de" del principio
    // ("Pago de marbetes" y "marbetes" son el mismo cargo)
    function cargoKey(text) {
        const plain = String(text == null ? '' : text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
        return plain.replace(/^pago\s+(?:de|del)\s+/, '').trim();
    }
    // El cargo en la descripcion de un pago: "Pago de marbetes" se nombra "marbetes" (la descripcion ya empieza con "Pago de")
    function cargoName(text) {
        const raw = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
        const cut = raw.replace(/^pago\s+(?:de|del)\s+/i, '').trim();
        return cut || raw;
    }

    // Lo que falta pagar (capital o mora) de un residente, EN EL ORDEN EN QUE EL MOTOR LO PAGA: del mas antiguo al mas nuevo
    // (una cuota cuenta desde el dia 1 de su mes; un cargo, desde su fecha); el mismo dia, la cuota antes que el cargo.
    // Los montos de cada fila van en CENTAVOS (capital, mora, amount y parts); select y chips los devuelven en unidades.
    //   state  -> SisdelMora.stateOf(...) del residente
    //   txs    -> los movimientos del residente (la MISMA lista que se le dio al motor: da la fecha y el concepto de cada cargo)
    //   engine -> SisdelMora (dayOf y periodDays)
    function pendingItems(state, txs, engine) {
        const byId = new Map();
        (txs || []).forEach((t, index) => { if (t && t.id !== undefined && !byId.has(String(t.id))) byId.set(String(t.id), { t, index }); });
        const rows = [];
        ((state && state.items) || []).forEach((item, position) => {
            const capital = Math.max(0, cents(item.capital));
            const mora = Math.max(0, cents(item.mora));
            if (capital <= 0 && mora <= 0) return;
            const found = byId.get(String(item.id)) || { t: {}, index: position };
            const days = item.kind === 'fee' && item.period ? engine.periodDays(item.period) : null;
            const day = days ? days.first : engine.dayOf(found.t.date);
            const parts = {};
            Object.keys(item.parts || {}).forEach((k) => { const c = cents(item.parts[k]); if (c > 0) parts[k] = c; });
            rows.push({
                id: item.id, kind: item.kind, period: item.kind === 'fee' ? (item.period || null) : null,
                concept: String(found.t.concept == null ? '' : found.t.concept).replace(/\s+/g, ' ').trim(),
                amount: Math.max(0, cents(item.amount)), capital, mora, parts,
                overdue: !!item.overdue, dueDate: item.dueDate || null,
                sortDay: day === null || day === undefined ? 0 : day, index: found.index
            });
        });
        rows.sort((a, b) => a.sortDay - b.sortDay || (a.kind === 'fee' ? 0 : 1) - (b.kind === 'fee' ? 0 : 1) || a.index - b.index);
        return rows;
    }

    // Lo marcado: las `count` primeras CUOTAS (las mas antiguas; los cargos no cuentan) y los cargos de opts.picked (ids).
    // opts.withMora === false deja fuera la mora.
    // Devuelve montos en unidades (no centavos): { count, cargos, capital, mora, amount, alloc, periods, extras, moraOnly, ids, items }
    //   ids      -> los ids de todo lo marcado (movimiento.allocTo: el motor aplica el reparto primero a ellos)
    //   alloc    -> { maintenance: 900, water: 240, mora: 18.3 }: a que conceptos va el pago (movimiento.alloc)
    //   periods  -> los meses de las cuotas a las que se les paga capital, en orden
    //   extras   -> los conceptos de los cargos que no son cuota
    //   moraOnly -> cuantas de las marcadas ya tenian la cuota pagada y solo debian mora
    function select(items, count, opts) {
        const withMora = !(opts && opts.withMora === false);
        const all = items || [];
        const months = all.filter((item) => !isCargo(item));
        const marked = new Set(months.slice(0, Math.max(0, Math.min(months.length, Math.floor(count) || 0))));
        const picked = new Set(((opts && opts.picked) || []).map(String));
        const list = all.filter((item) => (isCargo(item) ? picked.has(String(item.id)) : marked.has(item)));
        const alloc = {};
        const periods = [];
        const extras = [];
        const partKeys = {};
        let capital = 0;
        let mora = 0;
        let moraOnly = 0;
        list.forEach((item) => {
            capital += item.capital;
            let inParts = 0;
            Object.keys(item.parts).forEach((k) => { alloc[k] = (alloc[k] || 0) + item.parts[k]; inParts += item.parts[k]; if (item.kind === 'fee') partKeys[k] = true; });
            // Lo que falta de una cuota siempre esta repartido en sus conceptos; si no (datos viejos), va como cuota sin desglose
            const loose = item.capital - inParts;
            if (loose > 0) { const k = item.kind === 'fee' ? 'fee' : 'extra'; alloc[k] = (alloc[k] || 0) + loose; if (item.kind === 'fee') partKeys[k] = true; }
            if (withMora) mora += item.mora;
            if (item.capital > 0 && item.kind === 'fee' && item.period) periods.push(item.period);
            else if (item.capital > 0 && item.kind !== 'fee') extras.push(cargoName(item.concept) || 'cargo');
            else if (item.capital <= 0 && withMora) moraOnly++;
        });
        if (mora > 0) alloc.mora = mora;
        const out = {};
        Object.keys(alloc).forEach((k) => { if (alloc[k] > 0) out[k] = money(alloc[k]); });
        return {
            count: marked.size, cargos: list.length - marked.size, capital: money(capital), mora: money(mora), amount: money(capital + mora), alloc: out,
            periods, extras, moraOnly, partKeys: Object.keys(partKeys), ids: list.map((item) => String(item.id)), items: list
        };
    }

    // Las casillas. Una por cuota; con mas de `opts.max` (14) cuotas, las mas antiguas van juntas por ano y solo las ultimas
    // `opts.recent` (12) una por una. Cada casilla de cuota dice hasta donde marca (`upTo`: cuantas cuotas, contando desde la
    // mas antigua). Despues, una casilla por cargo (marbete, multa...), que se marca sola: `pick` es su id y `cargo` es true.
    // [{ upTo, pick, cargo, label, capital, mora, total, overdue, count, year }]
    function chips(items, opts) {
        const cargoChips = (items || []).filter(isCargo).map((item) => ({
            upTo: null, pick: String(item.id), cargo: true, count: 1, year: null, kind: item.kind, period: null,
            label: item.concept || 'Cargo', partial: item.capital > 0 && item.capital < item.amount, moraOnly: false,
            capital: money(item.capital), mora: money(item.mora), total: money(item.capital + item.mora), overdue: item.overdue, dueDate: item.dueDate
        }));
        return monthChips((items || []).filter((item) => !isCargo(item)), opts).concat(cargoChips);
    }
    function monthChips(list, opts) {
        const max = (opts && opts.max) || 14;
        const recent = (opts && opts.recent) || 12;
        const one = (item, i) => ({
            upTo: i + 1, count: 1, year: null, kind: item.kind, period: item.period,
            label: item.kind === 'fee' && item.period ? shortLabel(item.period) : (item.kind === 'mora' ? 'Mora: ' : '') + (item.concept || 'Cargo'),
            partial: item.capital > 0 && item.capital < item.amount, moraOnly: item.capital <= 0,
            capital: money(item.capital), mora: money(item.mora), total: money(item.capital + item.mora), overdue: item.overdue, dueDate: item.dueDate
        });
        if (list.length <= max) return list.map(one);
        const out = [];
        const cut = list.length - recent;
        let group = null;
        list.slice(0, cut).forEach((item, i) => {
            const p = item.kind === 'fee' ? periodParts(item.period) : null;
            const year = p ? p.y : (group ? group.year : null);
            if (!group || group.year !== year) {
                group = { upTo: i + 1, count: 0, year, kind: 'year', period: null, label: year ? String(year) : 'Anteriores', partial: false, moraOnly: false, capitalC: 0, moraC: 0, overdue: false, dueDate: null };
                out.push(group);
            }
            group.upTo = i + 1; group.count++; group.capitalC += item.capital; group.moraC += item.mora; group.overdue = group.overdue || item.overdue;
        });
        out.forEach((g) => { g.capital = money(g.capitalC); g.mora = money(g.moraC); g.total = money(g.capitalC + g.moraC); delete g.capitalC; delete g.moraC; });
        list.slice(cut).forEach((item, i) => out.push(one(item, cut + i)));
        return out;
    }

    // Los meses en palabras: { text, range }.
    //   "septiembre de 2026", "septiembre y octubre de 2026", "septiembre, octubre y noviembre de 2026" (se nombran)
    //   "marzo a noviembre de 2026" (cuatro o mas seguidos) y "noviembre de 2025 a febrero de 2026": un tramo (range: true),
    //   que se dice "de marzo a noviembre de 2026" (pedido del dueno el 2026-12-04: no "a septiembre a diciembre")
    //   con huecos, cada tramo aparte: "marzo de 2026 y de septiembre a noviembre de 2026"
    function monthsInfo(periods) {
        const seen = {};
        const list = (periods || []).map(periodParts).filter((p) => p && !seen[p.n] && (seen[p.n] = true)).sort((a, b) => a.n - b.n);
        if (!list.length) return { text: '', range: false };
        const runs = [];
        list.forEach((p) => {
            const last = runs[runs.length - 1];
            if (last && p.n === last[last.length - 1].n + 1) last.push(p); else runs.push([p]);
        });
        const name = (p) => MONTHS[p.m];
        const range = (run) => {
            const a = run[0];
            const b = run[run.length - 1];
            if (run.length === 1) return `${name(a)} de ${a.y}`;
            return a.y === b.y ? `${name(a)} a ${name(b)} de ${b.y}` : `${name(a)} de ${a.y} a ${name(b)} de ${b.y}`;
        };
        if (runs.length === 1) {
            const run = runs[0];
            const sameYear = run[0].y === run[run.length - 1].y;
            if (run.length <= 3 && sameYear) return { text: `${joinList(run.map(name))} de ${run[0].y}`, range: false };
            return { text: range(run), range: true };
        }
        return { text: joinList(runs.map((run) => (run.length > 1 ? 'de ' : '') + range(run))), range: false };
    }
    const monthsText = (periods) => monthsInfo(periods).text;

    // La descripcion del pago de lo marcado:
    //   "Pago de cuotas de mantenimiento y servicio de agua correspondientes a septiembre, octubre y noviembre de 2026 y mora"
    //   "Pago de cuotas de mantenimiento y servicio de agua de septiembre a diciembre de 2026 y mora" (cuatro o mas seguidos)
    // Una cuota sin desglose es "cuota" a secas. Los cargos que no son cuota se nombran por su concepto.
    function concept(sel, opts) {
        if (!sel || !(sel.items ? sel.items.length : sel.count)) return '';
        const parts = [];
        if (sel.periods.length) {
            const many = sel.periods.length > 1;
            const named = PART_PHRASES.filter(([key]) => sel.partKeys.indexOf(key) >= 0).map(([, phrase]) => phrase);
            const months = monthsInfo(sel.periods);
            // Un tramo se dice "de septiembre a diciembre de 2026"; los meses nombrados, "correspondientes a septiembre y octubre de 2026"
            parts.push(`${many ? 'cuotas' : 'cuota'}${named.length ? ' de ' + joinList(named) : ''} ${months.range ? 'de' : (many ? 'correspondientes a' : 'correspondiente a')} ${months.text}`);
        }
        // Cada cargo se nombra una vez (cuatro "Pago de marbetes" son uno en la descripcion)
        const stripped = sel.extras.map(cargoName);
        const names = stripped.filter((text, i) => stripped.indexOf(text) === i);
        const extras = names.slice(0, 3).map((text) => (text.length > 40 ? text.slice(0, 39) + '...' : text));
        if (names.length > 3) extras.push('otros cargos');
        extras.forEach((text) => parts.push(text));
        if (sel.mora > 0) parts.push((opts && opts.moraWord) || 'mora');
        const text = 'Pago de ' + joinList(parts);
        return text.length > CONCEPT_MAX ? text.slice(0, CONCEPT_MAX - 3) + '...' : text;
    }

    // Comprueba, con el estado del motor antes y despues de un pago simulado, que el pago deja pagado EXACTAMENTE lo marcado:
    // lo marcado queda sin capital (y sin mora, si se paga con mora), lo demas queda como estaba y no sobra saldo a favor.
    function covers(before, after, sel, opts) {
        const withMora = !(opts && opts.withMora === false);
        const marked = {};
        (sel.items || []).forEach((item) => { marked[String(item.id)] = true; });
        const prev = {};
        ((before && before.items) || []).forEach((item) => { prev[String(item.id)] = item; });
        if (cents(after && after.credit) !== cents(before && before.credit)) return false;
        return ((after && after.items) || []).every((item) => {
            const was = prev[String(item.id)];
            if (!was) return false;
            if (marked[String(item.id)]) return cents(item.capital) === 0 && (withMora ? cents(item.mora) === 0 : cents(item.mora) === cents(was.mora));
            return cents(item.capital) === cents(was.capital) && cents(item.mora) === cents(was.mora);
        });
    }

    // El concepto del pago nombra un cargo (marbetes, multa...) y el pago NO se aplicaria a el (pedido del usuario el 2026-12-09:
    // un "Pago de marbetes" se aplico a la cuota de diciembre). null si no hay nada que avisar.
    //   concept -> el concepto del pago
    //   items   -> pendingItems (lo que debe el residente)
    //   paid    -> SisdelRecibo.paidBy del pago como quedaria (rows con id y capitalPaid)
    //   opts.known -> conceptos que siempre son de un cargo (los fijos de OIKOS, como "Pago de marbetes"): si el residente no
    //                 tiene ese cargo pendiente, tambien se avisa (el pago iria a sus cuotas o quedaria a favor)
    // { named (el concepto del cargo), pending (true si debe ese cargo), ids (sus cargos pendientes) }
    function cargoMismatch(concept, items, paid, opts) {
        const key = cargoKey(concept);
        if (!key || !paid) return null;
        const matching = (items || []).filter((item) => isCargo(item) && item.capital > 0 && cargoKey(item.concept) === key);
        if (matching.length) {
            const ids = new Set(matching.map((item) => String(item.id)));
            const covered = (paid.rows || []).some((row) => ids.has(String(row.id)) && row.capitalPaid > 0);
            return covered ? null : { named: matching[0].concept || String(concept), pending: true, ids: [...ids] };
        }
        const known = ((opts && opts.known) || []).some((text) => cargoKey(text) === key);
        if (!known) return null;
        const goesElsewhere = (paid.rows || []).some((row) => row.capitalPaid > 0 || row.moraPaid > 0) || paid.credit > 0;
        return goesElsewhere ? { named: String(concept).replace(/\s+/g, ' ').trim(), pending: false, ids: [] } : null;
    }

    return { pendingItems, chips, select, monthsText, concept, covers, cargoMismatch, cargoKey, isCargo, shortLabel, CONCEPT_MAX };
});
