/* ═══════════════════════════════════════════════════════════════
   SISDEL - Meses pendientes en el pago (Sistema Financiero)
   ───────────────────────────────────────────────────────────────
   En el Ingreso de OIKOS, quien cobra marca HASTA QUE MES paga el residente y el sistema llena el concepto y el monto
   (pedido del dueno el 2026-12-04: "que seleccione los meses pendientes que tiene y que llene la descripcion").

   Desde el 2026-12-11 los meses se marcan UNO POR UNO (pedido del usuario con Delco II: un "Cuota - Noviembre 2026" se
   aplico a octubre porque un pago sin marcar cubre primero lo mas antiguo; "todos los ingresos deben ser operados
   correctamente y actualizar su estado de cuenta"). Lo marcado se convierte en un pago DIRIGIDO (movimiento.alloc, por
   concepto, y movimiento.allocTo, los ids de lo marcado) que el motor aplica primero a esas cuotas y cargos, por cualquier
   monto (direct): si alcanza, lo marcado completo y lo que sobra a lo mas antiguo (o a favor); si no, se abona a lo marcado.
   conceptCheck dice si el pago NO se aplicaria a lo que nombra su concepto (un mes o un cargo): el Ingreso no lo deja
   registrar hasta que quien cobra elija a que se aplica.

   Los CARGOS que no son cuota (marbetes, multas, una actualizacion de saldo) se marcan uno por uno, sin los meses
   (pedido del usuario el 2026-12-09, con Delco II: "se selecciono pago de marbete pero lo desconto de la cuota del mes...
   si lo que pague fue marbete el sistema debe descontar marbete"). Un cargo marcado va al concepto "extra" del reparto y el
   pago lleva movimiento.allocTo (los ids de lo marcado), para que el motor lo aplique a ESE cargo aunque haya otro mas
   antiguo. cargoMismatch avisa cuando el concepto nombra un cargo y el pago se aplicaria a otra cosa.

   Aqui solo hay calculo (sin pantalla ni base de datos): lo usa finanzas/index.html y se prueba en
   scripts/test-finanzas-pago.mjs.
     pendingItems(state, txs, engine)  lo que falta pagar, en el orden en que el motor lo paga
     chips(items, opts)                las casillas: una por cuota (por ano cuando son muchas) y una por cargo
     select(items, count, opts)        lo marcado (opts.months o los `count` meses mas antiguos + opts.picked cargos)
     direct(items, ids, cents, opts)   el reparto dirigido a lo marcado para un monto cualquiera (alloc y allocTo)
     conceptCheck(concept, items, paid, opts)  el concepto nombra meses o cargos y el pago no se les aplica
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
        // Meses marcados uno por uno (opts.months: sus ids); sin ellos, los `count` mas antiguos (como antes)
        const one = opts && Array.isArray(opts.months) ? new Set(opts.months.map(String)) : null;
        const marked = new Set(one ? months.filter((item) => one.has(String(item.id))) : months.slice(0, Math.max(0, Math.min(months.length, Math.floor(count) || 0))));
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
            upTo: null, pick: String(item.id), ids: [String(item.id)], cargo: true, count: 1, year: null, kind: item.kind, period: null,
            label: item.concept || 'Cargo', partial: item.capital > 0 && item.capital < item.amount, moraOnly: false,
            capital: money(item.capital), mora: money(item.mora), total: money(item.capital + item.mora), overdue: item.overdue, dueDate: item.dueDate
        }));
        return monthChips((items || []).filter((item) => !isCargo(item)), opts).concat(cargoChips);
    }
    function monthChips(list, opts) {
        const max = (opts && opts.max) || 14;
        const recent = (opts && opts.recent) || 12;
        const one = (item, i) => ({
            upTo: i + 1, ids: [String(item.id)], count: 1, year: null, kind: item.kind, period: item.period,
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
                group = { upTo: i + 1, ids: [], count: 0, year, kind: 'year', period: null, label: year ? String(year) : 'Anteriores', partial: false, moraOnly: false, capitalC: 0, moraC: 0, overdue: false, dueDate: null };
                out.push(group);
            }
            group.upTo = i + 1; group.ids.push(String(item.id)); group.count++; group.capitalC += item.capital; group.moraC += item.mora; group.overdue = group.overdue || item.overdue;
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

    // Los conceptos que acepta un pago dirigido (los de sisdel-mora.js, ALLOC_KEYS), en su orden
    const ALLOC_KEYS = PART_PHRASES.map(([key]) => key).concat(['fee', 'extra', 'mora']);
    // Para lo que sobra de lo marcado, el primero de estos que no deba nadie (fee: cuotas sin desglose, lo mas comun)
    const OVERFLOW_KEYS = ['fee', 'other', 'electricity', 'garbage', 'water', 'maintenance', 'extra', 'mora'].filter((key) => ALLOC_KEYS.indexOf(key) >= 0);

    // El reparto DIRIGIDO a lo marcado (ids) para un pago de `amountCents`, del mas antiguo al mas nuevo de lo marcado: de
    // cada uno sus conceptos y, con su mora (opts.withMora, por defecto si), su mora. Si alcanza, lo marcado queda completo y
    // lo que sobra va a un concepto que nadie mas debe: el motor lo reparte como un pago normal (lo mas antiguo, o a favor).
    // Si no alcanza, se abona a lo marcado. El motor aplica cada concepto primero a lo marcado (allocTo), asi que el pago
    // queda en lo marcado aunque haya algo mas antiguo.
    // { alloc (en unidades, suma el pago), allocTo (ids), covered (lo marcado, en centavos), partial, extra (lo que sobra) } o null
    function direct(items, ids, amountCents, opts) {
        const withMora = !(opts && opts.withMora === false);
        const want = new Set((ids || []).map(String));
        const all = items || [];
        const list = all.filter((item) => want.has(String(item.id)));
        const amount = Math.round(Number(amountCents) || 0);
        if (!list.length || !(amount > 0)) return null;
        const alloc = {};
        const add = (key, c) => { if (c > 0) alloc[key] = (alloc[key] || 0) + c; };
        let rest = amount;
        let covered = 0;
        list.forEach((item) => {
            let inParts = 0;
            Object.keys(item.parts || {}).forEach((key) => {
                const have = item.parts[key];
                inParts += have;
                covered += have;
                const take = Math.min(rest, have);
                add(key, take); rest -= take;
            });
            const loose = item.capital - inParts;
            if (loose > 0) { covered += loose; const take = Math.min(rest, loose); add(item.kind === 'fee' ? 'fee' : 'extra', take); rest -= take; }
            if (withMora && item.mora > 0) { covered += item.mora; const take = Math.min(rest, item.mora); add('mora', take); rest -= take; }
        });
        if (rest > 0) {
            // Lo que sobra, a un concepto que no debe nadie (despues de lo marcado): el motor lo reparte como un pago normal
            const owed = new Set();
            all.forEach((item) => {
                const mine = want.has(String(item.id));
                if (!mine) {
                    let inParts = 0;
                    Object.keys(item.parts || {}).forEach((key) => { if (item.parts[key] > 0) owed.add(key); inParts += item.parts[key]; });
                    if (item.capital - inParts > 0) owed.add(item.kind === 'fee' ? 'fee' : 'extra');
                }
                if (item.mora > 0 && (!mine || !withMora)) owed.add('mora');
            });
            add(OVERFLOW_KEYS.find((key) => !owed.has(key)) || 'fee', rest);
        }
        const out = {};
        Object.keys(alloc).forEach((key) => { if (alloc[key] > 0) out[key] = money(alloc[key]); });
        return { alloc: out, allocTo: list.map((item) => String(item.id)), covered, partial: amount < covered, extra: Math.max(0, amount - covered) };
    }

    // Los meses que nombra un texto ("Cuota - Noviembre 2026", "mantenimiento mes de octubre"): [{ m (0 a 11), y (o null) }]
    // (lo mismo que SisdelRecibo.monthsNamed)
    function monthsNamed(text) {
        const plain = String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
        const out = [];
        const re = new RegExp('(?:^|[^a-z])(' + MONTHS.join('|') + '|setiembre)(?![a-z])(?:\\s+(?:de\\s+|del\\s+)?(?:ano\\s+)?(\\d{4}))?', 'g');
        let m;
        while ((m = re.exec(plain))) {
            out.push({ m: m[1] === 'setiembre' ? 8 : MONTHS.indexOf(m[1]), y: m[2] ? parseInt(m[2], 10) : null, start: m.index + m[0].indexOf(m[1]), end: re.lastIndex });
        }
        // "enero a diciembre de 2025", "septiembre, octubre y noviembre de 2026": un mes sin ano toma el del siguiente que lo dice
        let carry = null;
        for (let i = out.length - 1; i >= 0; i--) {
            if (out[i].y !== null) carry = out[i].y;
            else if (carry !== null) out[i].y = carry;
        }
        // "octubre a diciembre de 2026", "agosto hasta noviembre": tambien los meses de en medio
        const full = [];
        out.forEach((cur, i) => {
            full.push({ m: cur.m, y: cur.y });
            const next = out[i + 1];
            if (!next || !/^\s*,?\s*(?:a|al|hasta)\s+(?:el\s+)?(?:mes\s+de\s+)?$/.test(plain.slice(cur.end, next.start))) return;
            const from = (cur.y === null ? 0 : cur.y) * 12 + cur.m;
            let to = (next.y === null ? 0 : next.y) * 12 + next.m;
            if (cur.y === null && next.y === null && to < from) to += 12;   // "noviembre a febrero", sin anos
            for (let k = from + 1; k < to && k - from < 24; k++) full.push({ m: k % 12, y: cur.y === null && next.y === null ? null : Math.floor(k / 12) });
        });
        return full;
    }
    // El nombre corto de un cargo para buscarlo dentro de un concepto ("marbetes" -> "marbete"): '' si es muy corto
    function cargoStem(text) {
        const key = cargoKey(text).replace(/s$/, '');
        return key.length >= 4 ? key : '';
    }

    // ¿El pago se aplica a lo que dice su concepto? (2026-12-11, pedido del usuario: en Delco II un pago "Cuota - Noviembre 2026"
    // se aplico a octubre y un "Pago de marbetes" a una cuota). El concepto nombra MESES (monthsNamed) o CARGOS (el nombre de
    // un cargo que el residente debe esta en el concepto, o es un concepto fijo de un cargo: opts.known).
    //   items -> pendingItems (lo que debe el residente antes del pago)
    //   paid  -> SisdelRecibo.paidBy del pago como quedaria (rows con id, capitalPaid y moraPaid, en centavos)
    // Lo nombrado que se debe tiene que recibir el pago: si alcanza, completo; si no, todo el pago. Lo nombrado que NO se debe
    // (ya pagado, o un cargo que no tiene) solo avisa si el pago se aplicaria a otra cosa (un adelanto que queda a favor, no).
    // null si esta bien o si el concepto no nombra nada; si no:
    //   { named (lo que dice el concepto, en palabras), pending (debe lo nombrado), ids (lo nombrado que debe), months, cargos,
    //     missing (lo nombrado que no debe, en palabras), goes (los ids a los que se aplicaria) }
    function conceptCheck(concept, items, paid, opts) {
        const text = String(concept == null ? '' : concept);
        if (!text.trim() || !paid) return null;
        const all = items || [];
        const plain = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
        // Los meses nombrados que debe (sin ano: el mas reciente de ese mes)
        const named = monthsNamed(text);
        const monthItems = [];
        const cargoByMonth = [];
        const missingMonths = [];
        named.forEach((n) => {
            const fit = all.filter((item) => !isCargo(item) && item.kind === 'fee' && item.period && (item.capital > 0 || item.mora > 0)
                && periodParts(item.period).m === n.m && (n.y === null || periodParts(item.period).y === n.y));
            const pick = n.y === null ? fit.slice(-1) : fit;
            if (pick.length) { pick.forEach((item) => { if (monthItems.indexOf(item) < 0) monthItems.push(item); }); return; }
            // Un cargo que nombra ese mes ("Cuota de Agua - Noviembre y Diciembre 2026") tambien es lo nombrado
            const cargo = all.filter((item) => isCargo(item) && item.capital > 0 && monthsNamed(item.concept).some((c) => c.m === n.m && (c.y === null || n.y === null || c.y === n.y)));
            if (cargo.length) cargo.forEach((item) => { if (cargoByMonth.indexOf(item) < 0) cargoByMonth.push(item); });
            else missingMonths.push(MONTHS[n.m] + (n.y ? ' ' + n.y : ''));
        });
        // Los cargos nombrados que debe (por su nombre o por los meses que nombran)
        const cargoItems = all.filter((item) => isCargo(item) && item.capital > 0 && ((cargoStem(item.concept) && plain.indexOf(cargoStem(item.concept)) >= 0) || cargoByMonth.indexOf(item) >= 0));
        const knownKey = cargoKey(text);
        const knownCargo = !cargoItems.length && ((opts && opts.known) || []).some((k) => cargoKey(k) === knownKey) ? cargoName(text) : '';
        if (!named.length && !cargoItems.length && !knownCargo) return null;
        const ids = new Set(monthItems.concat(cargoItems).map((item) => String(item.id)));
        const rows = paid.rows || [];
        let toNamed = 0;
        let toOther = 0;
        const goes = [];
        rows.forEach((row) => {
            const got = (row.capitalPaid || 0) + (row.moraPaid || 0);
            if (got <= 0) return;
            if (ids.has(String(row.id))) toNamed += row.capitalPaid || 0; else { toOther += got; goes.push(String(row.id)); }
        });
        const owedNamed = monthItems.concat(cargoItems).reduce((sum, item) => sum + item.capital, 0);
        const words = [];
        if (monthItems.length) words.push(monthsText(monthItems.map((item) => item.period)));
        cargoItems.forEach((item) => { const name = cargoName(item.concept); if (words.indexOf(name) < 0) words.push(name); });
        const missing = missingMonths.concat(knownCargo ? [knownCargo] : []);
        if (ids.size) {
            // Lo que debe de lo nombrado recibe el pago: todo, o completo si alcanza
            if (!toOther || toNamed >= owedNamed) return null;
            return { named: joinList(words), pending: true, ids: [...ids], months: monthItems.map((item) => String(item.id)), cargos: cargoItems.map((item) => String(item.id)), missing: joinList(missing), goes };
        }
        // No debe nada de lo nombrado: solo avisa si el pago se aplicaria a otra cosa que no sea saldo a favor
        if (!toOther) return null;
        return { named: joinList(missing), pending: false, ids: [], months: [], cargos: [], missing: joinList(missing), goes };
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

    // SISDEL (2026-12-11, segunda vez, casa 25 de Delco II: un pago de Q350 marcado a noviembre, que debia Q310, dejo los Q40
    // del marbete en la cuota de diciembre; pedido del usuario: "si se selecciona pago de marbete operar el pago del marbete,
    // si se selecciona pago de cuota operar pago de cuota y cuando es pago personalizado mostrar un cuadro para seleccionar
    // lo que queremos pagar... asi no se cruzan las cuentas"). A QUE SE APLICA UN PAGO SIN NADA MARCADO, segun su concepto:
    //   concept    -> el concepto elegido o escrito
    //   opts.fee   -> es la opcion "cuota del mes" de la lista
    //   opts.custom-> lo escribio quien cobra (Personalizar)
    //   opts.known -> conceptos que siempre son de un cargo (los fijos de OIKOS, como "Pago de marbetes")
    // { kind: 'cargo' (solo a los cargos de ese concepto que debe; ids vacio si no debe ninguno), 'cuota' (solo a sus cuotas)
    //   o 'libre' (Personalizar u otro concepto: hay que marcar a que se aplica), ids } o null sin concepto
    function conceptTarget(items, concept, opts) {
        const o = opts || {};
        const text = String(concept == null ? '' : concept).replace(/\s+/g, ' ').trim();
        if (!text && !o.fee) return null;
        const open = (items || []).filter((item) => item.capital > 0 || item.mora > 0);
        const key = cargoKey(text);
        if (!o.fee && key) {
            const cargos = open.filter((item) => isCargo(item) && cargoKey(item.concept) === key);
            if (cargos.length) return { kind: 'cargo', ids: cargos.map((item) => String(item.id)) };
            if ((o.known || []).some((k) => cargoKey(k) === key)) return { kind: 'cargo', ids: [] };
        }
        const plain = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
        if (o.fee || (!o.custom && /\b(cuotas?|mantenimiento)\b/.test(plain))) return { kind: 'cuota', ids: open.filter((item) => !isCargo(item)).map((item) => String(item.id)) };
        return { kind: 'libre', ids: [] };
    }

    // Lo que un pago dejaria FUERA de lo que debe recibirlo (las cuentas no se cruzan): las filas de SisdelRecibo.paidBy (en
    // centavos) que reciben algo y no son de los ids. [] si todo va a esos ids (o queda a favor).
    function crossed(paid, ids) {
        const want = new Set((ids || []).map(String));
        return ((paid && paid.rows) || []).filter((row) => ((row.capitalPaid || 0) + (row.moraPaid || 0)) > 0 && !want.has(String(row.id)));
    }

    return { pendingItems, chips, select, direct, conceptCheck, conceptTarget, crossed, monthsNamed, monthsText, concept, covers, cargoMismatch, cargoKey, isCargo, shortLabel, CONCEPT_MAX };
});
