/* ═══════════════════════════════════════════════════════════════
   SISDEL - Reportes de OIKOS: calculos y salidas (Sistema Financiero)
   ───────────────────────────────────────────────────────────────
   Funciones puras que usa la pantalla Reportes de OIKOS (finanzas/index.html). Se prueban en
   scripts/test-finanzas-reportes.mjs.

   - monthBalance: ingresos, egresos y saldo de cada mes, con el total de cada ano y el total general.
     Ingresos = pagos (type 'income'); egresos = gastos (type 'expense'). Los cargos y cuotas ('charge') no
     son dinero que entro: son lo que se cobra. Saldo = ingresos menos egresos del mes. El saldo a favor inicial de una
     carga de saldos (un pago con openingCredit: true, La Perla 2026-11-20) tampoco: se pago antes, fuera de OIKOS; si
     cuenta como pago del residente (lo que debe y por cobrar).
     Aparte (sin mezclarlo con la caja): cuotas y cargos emitidos en el mes y lo que queda por cobrar al cierre.
   - cashMonths: ingresos, gastos y saldo de unos meses seguidos (las tres graficas del tablero de OIKOS), con los
     mismos criterios de monthBalance, mas el primer y el ultimo mes con pagos o gastos (para navegar).
   - periodSummary: lo mismo para un periodo (la ventana "Reporte financiero").
   - monthCollection, debtAging y expenseCategories: las tarjetas del tablero (cobranza del mes, morosidad por antiguedad y
     gastos por categoria), con las mismas cifras de la Tabla general, el Listado de vecinos con morosidad y Gastos por categoria.
   - Por cobrar al cierre = de cada vecino, sus cuotas y cargos menos sus pagos hasta ese dia (si pago de mas, cuenta
     cero, no resta lo de otros), sumado. Es el mismo total del reporte de Morosos (sin la mora, que no se guarda
     como movimiento). Con opts.residents (ids de los vecinos vigentes) solo cuentan ellos, como en Morosos.
   - exportModel: convierte un reporte de OIKOS (encabezados, filas con texto ya formateado y totales) en el
     modelo de reportes-export.js (SisdelReportExport), que arma el Excel (.xlsx) y el mensaje de WhatsApp.
     Para el Excel las columnas de montos pasan a numero (se pueden sumar); para WhatsApp quedan con su formato.
   ═══════════════════════════════════════════════════════════════ */

(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) module.exports = factory();
    else root.SisdelReportesOikos = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    // Mas de esto (20 anos) solo pasa con una fecha "Desde" mal escrita: se arranca en el primer mes con movimientos
    const MAX_MONTHS = 240;

    const cents = (amount) => Math.round((parseFloat(amount) || 0) * 100);
    const fromCents = (value) => value / 100;
    const monthOf = (dayKey) => String(dayKey || '').slice(0, 7);
    const validMonth = (key) => /^\d{4}-(0[1-9]|1[0-2])$/.test(key);
    function nextMonth(key) {
        const year = Number(key.slice(0, 4));
        const month = Number(key.slice(5, 7));
        return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
    }

    // Saldo a favor inicial de una carga de saldos de otro sistema: es un pago del residente (baja lo que debe) pero no es
    // dinero que entro a la caja de OIKOS (lo pago antes, fuera del sistema). Solo lo pone una carga por script (reglas).
    // Lo mismo un ajuste de saldo que baja lo que debe un residente (saldoAjuste, "Actualizar saldo", 2026-11-27): no es dinero.
    // Un ajuste que SUBE lo que debe es un cargo (charge) y cuenta como cualquier cargo.
    const isOpeningCredit = (t) => !!t && t.type === 'income' && (t.openingCredit === true || t.saldoAjuste === true);
    // Un pago o un gasto de una CARGA INICIAL (la hoja del condominio subida por script: loadedFrom o importedFrom; Delco II,
    // 2026-11-19 y 20) dejo el saldo de cada vecino: cuenta como pago del residente (por cobrar, morosos, kardex), pero no es
    // un ingreso ni un egreso registrado en el sistema (pedido de la junta de Delco II el 2026-12-15): no entra en la caja.
    const isLoaded = (t) => !!t && (t.type === 'income' || t.type === 'expense') && !!(t.loadedFrom || t.importedFrom);
    const notCash = (t) => isOpeningCredit(t) || isLoaded(t);

    const dayKeyOf = (options) => (typeof options.dayKey === 'function' ? options.dayKey : (iso) => String(iso || '').slice(0, 10));
    const zeroSums = () => ({ income: 0, expense: 0, charge: 0 });
    const totalsOf = (s, receivable) => ({
        income: fromCents(s.income), expense: fromCents(s.expense), balance: fromCents(s.income - s.expense),
        charges: fromCents(s.charge), receivable: fromCents(receivable)
    });

    // Lo que se debe al cierre de cada dia, avanzando en orden: advanceTo(dia) devuelve el total por cobrar (centavos)
    // con todas las cuotas, cargos y pagos de los vecinos hasta ese dia (de cualquier fecha anterior, aunque quede
    // antes del rango del reporte).
    function receivableTracker(txs, options) {
        const dayKey = dayKeyOf(options);
        const only = options.residents ? new Set(Array.from(options.residents, String)) : null;
        const ledger = [];
        (txs || []).forEach((t) => {
            if (!t || t.deleted || !t.date || (t.type !== 'income' && t.type !== 'charge')) return;
            if (t.resiId === undefined || t.resiId === null || t.resiId === '') return;
            const id = String(t.resiId);
            if (only && !only.has(id)) return;
            ledger.push({ day: dayKey(t.date), id, delta: t.type === 'charge' ? cents(t.amount) : -cents(t.amount) });
        });
        ledger.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
        const owed = new Map();
        let total = 0;
        let next = 0;
        return function advanceTo(cutoff) {
            while (next < ledger.length && (!cutoff || ledger[next].day <= cutoff)) {
                const e = ledger[next++];
                const before = owed.get(e.id) || 0;
                const after = before + e.delta;
                owed.set(e.id, after);
                total += Math.max(0, after) - Math.max(0, before);
            }
            return total;
        };
    }

    // Movimientos del rango sumados por mes (pagos, gastos y cargos)
    function sumsByMonth(txs, options) {
        const dayKey = dayKeyOf(options);
        const from = options.from || '';
        const to = options.to || '';
        const sums = new Map();
        (txs || []).forEach((t) => {
            if (!t || t.deleted || (t.type !== 'income' && t.type !== 'expense' && t.type !== 'charge') || !t.date || notCash(t)) return;
            const day = dayKey(t.date);
            if (from && day < from) return;
            if (to && day > to) return;
            const key = monthOf(day);
            if (!validMonth(key)) return;
            if (!sums.has(key)) sums.set(key, zeroSums());
            sums.get(key)[t.type] += cents(t.amount);
        });
        return sums;
    }

    // Un periodo (dias 'AAAA-MM-DD', opcionales): { income, expense, balance, charges, receivable }. Por cobrar es al
    // cierre del periodo (sin 'to', con todo lo registrado).
    function periodSummary(txs, opts) {
        const options = opts || {};
        const s = zeroSums();
        if (!(options.from && options.to && options.from > options.to)) {
            sumsByMonth(txs, options).forEach((m) => { s.income += m.income; s.expense += m.expense; s.charge += m.charge; });
        }
        return totalsOf(s, receivableTracker(txs, options)(options.to || ''));
    }

    // txs: movimientos vivos de OIKOS. opts: { from, to } ('AAAA-MM-DD', opcionales), dayKey(fecha ISO) -> dia local
    // 'AAAA-MM-DD' (el mismo criterio de los demas reportes de OIKOS) y residents (ids de los vecinos vigentes).
    // Cada mes, ano y el total traen income, expense, balance, charges y receivable (por cobrar al cierre: el del
    // ultimo dia del mes, o el dia 'to' si el rango termina antes).
    function monthBalance(txs, opts) {
        const options = opts || {};
        const from = options.from || '';
        const to = options.to || '';
        const empty = { months: [], years: [], total: totalsOf(zeroSums(), 0) };
        if (from && to && from > to) return empty;
        const sums = sumsByMonth(txs, options);
        const keys = Array.from(sums.keys()).sort();
        let start = from ? monthOf(from) : keys[0];
        const end = to ? monthOf(to) : keys[keys.length - 1];
        if (!start || !end || !validMonth(start) || !validMonth(end) || start > end) return empty;
        // Todos los meses del rango, tambien los que no tuvieron movimientos (se ven en cero)
        let span = 0;
        for (let key = start; key <= end && span <= MAX_MONTHS; key = nextMonth(key)) span++;
        if (span > MAX_MONTHS) {
            if (!keys.length) return empty;
            start = keys[0];
        }
        const advanceTo = receivableTracker(txs, options);
        const months = [];
        const years = new Map();
        const total = zeroSums();
        let receivable = 0;
        for (let key = start; key <= end; key = nextMonth(key)) {
            const s = sums.get(key) || zeroSums();
            const year = Number(key.slice(0, 4));
            // Cierre del mes: su ultimo dia ('-31' compara bien con cualquier dia del mes) o 'to' si cae antes
            receivable = advanceTo(to && monthOf(to) === key ? to : `${key}-31`);
            months.push({ key, year, month: Number(key.slice(5, 7)), ...totalsOf(s, receivable) });
            if (!years.has(year)) years.set(year, { s: zeroSums(), receivable: 0 });
            const y = years.get(year);
            ['income', 'expense', 'charge'].forEach((k) => { y.s[k] += s[k]; total[k] += s[k]; });
            y.receivable = receivable;
        }
        return {
            months,
            years: Array.from(years.entries()).map(([year, y]) => ({ year, ...totalsOf(y.s, y.receivable) })),
            total: totalsOf(total, receivable)
        };
    }

    // ───────── Tablero: ingresos, gastos y saldo de unos meses ─────────
    // Los `count` meses (1 a 24, 3 por defecto) que terminan en `end` ('AAAA-MM'), con los MISMOS criterios de
    // monthBalance (asi el tablero dice lo mismo que el reporte por mes): ingresos = pagos, gastos = egresos y saldo =
    // ingresos menos gastos del mes; las cuotas, los cargos y los descuentos de mora no son dinero, y lo anulado no cuenta.
    // Una sola pasada (sin "por cobrar", que no se muestra en el tablero). Tambien el primer y el ultimo mes con pagos o
    // gastos (first / last, null si no hay ninguno: hasta donde tiene sentido navegar) y si la ventana tiene alguno.
    function cashMonths(txs, opts) {
        const options = opts || {};
        const count = Math.max(1, Math.min(24, Math.floor(Number(options.count) || 3)));
        const end = validMonth(String(options.end || '')) ? String(options.end) : null;
        const dayKey = dayKeyOf(options);
        const sums = new Map();
        let first = null;
        let last = null;
        (txs || []).forEach((t) => {
            if (!t || t.deleted || (t.type !== 'income' && t.type !== 'expense') || !t.date || notCash(t)) return;
            const key = monthOf(dayKey(t.date));
            if (!validMonth(key)) return;
            if (!first || key < first) first = key;
            if (!last || key > last) last = key;
            if (!sums.has(key)) sums.set(key, zeroSums());
            sums.get(key)[t.type] += cents(t.amount);
        });
        const months = [];
        const total = zeroSums();
        if (end) {
            for (let i = count - 1; i >= 0; i--) {
                const key = addMonths(end, -i);
                const s = sums.get(key) || zeroSums();
                total.income += s.income;
                total.expense += s.expense;
                months.push({ key, year: Number(key.slice(0, 4)), month: Number(key.slice(5, 7)), label: periodLabel(key), income: fromCents(s.income), expense: fromCents(s.expense), balance: fromCents(s.income - s.expense) });
            }
        }
        return {
            months,
            total: { income: fromCents(total.income), expense: fromCents(total.expense), balance: fromCents(total.income - total.expense) },
            first,
            last,
            hasCash: months.some((m) => m.income !== 0 || m.expense !== 0)
        };
    }

    // ───────── Mapa de pagos por residente ─────────
    // Por cada residente, cada ano anterior y cada mes del ano en curso (hasta hoy):
    //   'owed'    = debe algo de ese periodo y ya vencio (rojo)
    //   'pending' = debe algo de ese periodo pero aun esta en su plazo (en blanco; no es mora)
    //   'paid'    = tuvo cuotas o cargos y estan pagados (verde)
    //   'none'    = no tuvo cuotas ni cargos (gris)
    // Los pagos de cada residente cubren sus cuotas y cargos del mas antiguo al mas nuevo (el mismo reparto del reporte
    // de Morosos de OIKOS): una cuota por su mes (period) y un cargo suelto por el mes de su fecha.
    // opts: { today 'AAAA-MM-DD', dayKey, feePeriodOf(t) -> 'AAAA-MM' o null, dueOf(period) -> ultimo dia 'AAAA-MM-DD'
    // para pagar sin estar en mora, maxYears (columnas de anos; los anteriores se juntan en "Antes de ..."),
    // totalOf(r) -> lo que debe en total (con la mora a hoy: el saldo de Residentes), moraOf(r) -> la mora a hoy,
    // paidBefore(r) -> 'AAAA-MM' o null: los meses anteriores sin cuota cuentan como pagados (un condominio cargado
    // desde una cartera que solo traia lo que se debe: lo que no aparece, estaba pagado),
    // coverageOf(r) -> creditCoverage del residente o null (su saldo a favor y a que meses llega),
    // moraByPeriodOf(r) -> Map('AAAA-MM' -> mora que debe hoy de la cuota de ese mes) o null,
    // monthsFrom 'AAAA-MM' (Listado de vecinos con morosidad por periodo, 2026-12-03): una columna por MES desde ese mes (o desde el
    // primer mes con movimientos, si es despues) en lugar de un ano por columna; lo anterior va junto en "Antes de ...",
    // order: 'debt' (por defecto), 'unit' (por lote o casa, como una hoja: A001, A002... B053, BA001) o 'name' }.
    // Orden por defecto: de mayor a menor total que debe (con totalOf, el saldo con mora; si no, lo vencido mas lo por
    // vencer); a igual, mas meses en mora; al final los que estan al dia, en su orden.
    // Una linea por vecino (pedido del usuario el 2026-11-20, La Perla: "que una linea muestre todo lo del vecino"):
    //   - Meses ADELANTADOS: con coverageOf, el saldo a favor se aplica solo a las cuotas que vienen; esos meses salen en
    //     verde ("Adelantado"): los que quedan del ano en curso, cada uno en su columna, y los de los anos siguientes juntos
    //     en "Año 2027" (cuantos meses). Solo hay columnas despues de hoy si alguien las adelanto. Un mes ya llegado sin
    //     cuota que el saldo a favor cubre tambien sale pagado. Cada fila trae credit (saldo a favor) y paidUntil.
    //   - Mora POR MES: con moraByPeriodOf, cada celda trae `mora` (la de las cuotas de ese periodo) y moraTotals la suma
    //     por columna (para ver cuota + mora de cada mes en la misma linea).
    const MONTHS_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    const periodLabel = (period) => `${MONTHS_SHORT[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

    // Cuotas y cargos de UN residente repartidos con sus pagos, del mas antiguo al mas nuevo (el mismo reparto del reporte de
    // Morosos): Map(periodo 'AAAA-MM' -> { charged, owed }) en centavos. Una cuota cae en su mes (period) y un cargo suelto en
    // el mes de su fecha. `list` trae los movimientos vivos del residente (cargos y pagos).
    // Un pago DIRIGIDO (alloc que suma el pago y allocTo: los meses o cargos que se marcaron en el Ingreso): lo que va a la
    // cuota o al cargo (sin su mora), en centavos, o null si es un pago normal
    function directedCapital(t) {
        if (!t || !t.alloc || typeof t.alloc !== 'object' || !Array.isArray(t.allocTo) || !t.allocTo.length) return null;
        let sum = 0;
        Object.keys(t.alloc).forEach((k) => { const v = cents(t.alloc[k]); if (v > 0) sum += v; });
        if (!sum || sum !== cents(t.amount)) return null;
        return Math.max(0, sum - Math.max(0, cents(t.alloc.mora)));
    }

    function periodsOf(list, feePeriodOf, dayKey) {
        let credit = 0;
        const charges = [];
        const directed = [];
        (list || []).forEach((t) => {
            if (t.type === 'income') {
                const capital = directedCapital(t);
                if (capital !== null) directed.push({ to: t.allocTo.map(String), capital, rest: cents(t.amount) - capital, sort: t.date ? dayKey(t.date) : '' });
                else credit += cents(t.amount);
                return;
            }
            const fee = feePeriodOf(t);
            const day = t.date ? dayKey(t.date) : '';
            const period = fee || monthOf(day);
            if (!validMonth(period)) return;
            charges.push({ id: String(t.id), period, sort: fee ? `${period}-00` : day, amount: cents(t.amount), left: cents(t.amount) });
        });
        // Del mas antiguo al mas nuevo (sort es estable: a igual fecha, en su orden)
        charges.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
        // SISDEL (2026-12-11): un pago dirigido paga primero lo que se marco (como el motor de pagos, sisdel-mora.js); lo que
        // sobra va con los demas pagos, de lo mas antiguo a lo mas nuevo. Sin pagos dirigidos, todo como siempre.
        directed.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0)).forEach((d) => {
            let capital = d.capital;
            const marked = new Set(d.to);
            charges.forEach((c) => {
                if (capital <= 0 || !marked.has(c.id) || c.left <= 0) return;
                const take = Math.min(capital, c.left);
                c.left -= take; capital -= take;
            });
            credit += capital + d.rest;
        });
        const periods = new Map();
        charges.forEach((c) => {
            const paid = Math.min(Math.max(credit, 0), c.left);
            credit -= paid;
            const p = periods.get(c.period) || { charged: 0, owed: 0 };
            p.charged += c.amount;
            p.owed += c.left - paid;
            periods.set(c.period, p);
        });
        return periods;
    }

    function paymentMap(residents, txs, opts) {
        const options = opts || {};
        const dayKey = dayKeyOf(options);
        const today = options.today || dayKey(new Date().toISOString());
        const curMonth = monthOf(today);
        const curYear = Number(today.slice(0, 4));
        const maxYears = options.maxYears || 6;
        const feePeriodOf = typeof options.feePeriodOf === 'function' ? options.feePeriodOf : (t) => (t.kind === 'fee' && validMonth(String(t.period || '')) ? t.period : null);
        const dueOf = typeof options.dueOf === 'function' ? options.dueOf : (period) => `${period}-31`;
        const statusOf = (period, owed) => (owed > 0 ? (today > dueOf(period) ? 'owed' : 'pending') : 'paid');

        const byResident = new Map();
        (txs || []).forEach((t) => {
            if (!t || t.deleted || (t.type !== 'charge' && t.type !== 'income')) return;
            if (t.resiId === undefined || t.resiId === null || t.resiId === '') return;
            const id = String(t.resiId);
            if (!byResident.has(id)) byResident.set(id, []);
            byResident.get(id).push(t);
        });

        let firstYear = curYear;
        const computed = (residents || []).map((r, index) => {
            const periods = periodsOf(byResident.get(String(r.id)) || [], feePeriodOf, dayKey);
            let lateMonths = 0;
            let lateTotal = 0;
            let pendingTotal = 0;
            let since = null;
            // Mes por mes, lo vencido y lo cargado (centavos): el resumen del Listado de vecinos con morosidad (moraMonthSummary)
            const lateBy = new Map();
            const chargedBy = new Map();
            periods.forEach((p, period) => {
                // Cuotas de meses que aun no llegan: no se muestran, pero lo que deben va con lo por vencer
                if (period > curMonth) { pendingTotal += p.owed; return; }
                firstYear = Math.min(firstYear, Number(period.slice(0, 4)));
                if (p.charged > 0) chargedBy.set(period, p.charged);
                const status = statusOf(period, p.owed);
                if (status === 'owed') {
                    lateMonths++;
                    lateTotal += p.owed;
                    lateBy.set(period, p.owed);
                    if (!since || period < since) since = period;
                } else if (status === 'pending') pendingTotal += p.owed;
            });
            // Meses que cubre el saldo a favor (cuotas que todavia no se cargan): { 'AAAA-MM': { full, amount } }
            const cov = typeof options.coverageOf === 'function' ? options.coverageOf(r) : null;
            const advance = new Map();
            ((cov && cov.months) || []).forEach((m) => { if (m && validMonth(String(m.period || ''))) advance.set(m.period, { full: !!m.full, amount: cents(m.amount) }); });
            const moraRaw = typeof options.moraByPeriodOf === 'function' ? options.moraByPeriodOf(r) : null;
            const moraBy = new Map();
            if (moraRaw && typeof moraRaw.forEach === 'function') moraRaw.forEach((v, k) => { if (validMonth(String(k)) && cents(v) > 0) moraBy.set(String(k), cents(v)); });
            moraBy.forEach((v, k) => { if (k <= curMonth) firstYear = Math.min(firstYear, Number(k.slice(0, 4))); });
            return { resident: r, index, periods, lateMonths, lateTotal, pendingTotal, since, cov, advance, moraBy, lateBy, chargedBy };
        });

        // Columnas: los anos anteriores (los mas viejos juntos) y los meses del ano en curso hasta hoy
        const columns = [];
        const monthsFrom = validMonth(String(options.monthsFrom || '')) && options.monthsFrom < `${curYear}-01` ? String(options.monthsFrom) : '';
        if (monthsFrom) {
            // Mes por mes desde monthsFrom (nunca antes del primer ano con movimientos); lo anterior, junto
            const start = monthsFrom > `${firstYear}-01` ? monthsFrom : `${firstYear}-01`;
            if (`${firstYear}-01` < start) columns.push({ key: 'older', kind: 'span', label: `Antes de ${periodLabel(start)}`, from: `${firstYear}-01`, to: addMonths(start, -1) });
            for (let key = start; key <= curMonth; key = nextMonth(key)) columns.push({ key, kind: 'month', label: periodLabel(key) });
        } else {
            const lastYear = curYear - 1;
            const fromYear = Math.max(firstYear, lastYear - maxYears + 1);
            if (firstYear < fromYear) columns.push({ key: 'older', kind: 'years', label: `Antes de ${fromYear}`, years: [firstYear, fromYear - 1] });
            for (let y = fromYear; y <= lastYear; y++) columns.push({ key: String(y), kind: 'years', label: `Año ${y}`, years: [y, y] });
            for (let key = `${curYear}-01`; key <= curMonth; key = nextMonth(key)) columns.push({ key, kind: 'month', label: periodLabel(key) });
        }
        // Si un periodo 'AAAA-MM' cae en una columna (un mes, unos meses seguidos o unos anos)
        const inColumn = (c, period) => {
            if (c.kind === 'month') return period === c.key;
            if (c.kind === 'span') return period >= c.from && period <= c.to;
            const y = Number(period.slice(0, 4));
            return y >= c.years[0] && y <= c.years[1];
        };
        // Despues de hoy, solo lo que alguien adelanto: los meses que quedan del ano, uno por uno; los anos siguientes, juntos
        const ahead = new Set();
        computed.forEach((x) => x.advance.forEach((v, period) => { if (period > curMonth) ahead.add(period); }));
        const aheadMonths = [...ahead].filter((p) => Number(p.slice(0, 4)) === curYear).sort();
        const aheadYears = [...new Set([...ahead].filter((p) => Number(p.slice(0, 4)) > curYear).map((p) => Number(p.slice(0, 4))))].sort();
        if (aheadMonths.length) for (let key = nextMonth(curMonth); key <= aheadMonths[aheadMonths.length - 1]; key = nextMonth(key)) columns.push({ key, kind: 'ahead', label: periodLabel(key) });
        aheadYears.forEach((y) => columns.push({ key: `ahead-${y}`, kind: 'aheadYear', label: `Año ${y}`, years: [y, y] }));

        const totals = {};
        const moraTotals = {};
        columns.forEach((c) => { totals[c.key] = 0; moraTotals[c.key] = 0; });
        let anyAssumed = false;
        let anyAdvance = false;
        computed.forEach((x) => {
            const raw = typeof options.paidBefore === 'function' ? String(options.paidBefore(x.resident) || '').slice(0, 7) : '';
            x.paidBefore = validMonth(raw) ? raw : null;
        });
        const rows = computed.map((x) => {
            const cells = {};
            columns.forEach((c) => {
                // Despues de hoy: solo los meses que el saldo a favor ya cubre (verde "Adelantado"; una parte, en blanco)
                if (c.kind === 'ahead' || c.kind === 'aheadYear') {
                    const inCol = [...x.advance.entries()].filter(([p]) => (c.kind === 'ahead' ? p === c.key : Number(p.slice(0, 4)) === c.years[0]));
                    const full = inCol.filter(([, v]) => v.full).length;
                    const amount = inCol.reduce((a, [, v]) => a + v.amount, 0);
                    const status = full > 0 ? 'paid' : amount > 0 ? 'pending' : 'none';
                    cells[c.key] = { status, owed: 0, late: 0, assumed: false, advance: amount > 0, advanceMonths: full, advanceAmount: fromCents(amount), mora: 0 };
                    if (amount > 0) anyAdvance = true;
                    return;
                }
                let charged = 0;
                let late = 0;
                let pending = 0;
                x.periods.forEach((p, period) => {
                    if (period > curMonth) return;
                    if (!inColumn(c, period)) return;
                    charged += p.charged;
                    const status = statusOf(period, p.owed);
                    if (status === 'owed') late += p.owed;
                    else if (status === 'pending') pending += p.owed;
                });
                // Meses dados por pagados: anteriores a paidBefore, ya llegados y sin ninguna cuota ni cargo
                let assumed = 0;
                if (x.paidBefore) {
                    const fromKey = c.kind === 'month' ? c.key : c.kind === 'span' ? c.from : `${c.years[0]}-01`;
                    const toKey = c.kind === 'month' ? c.key : c.kind === 'span' ? c.to : `${c.years[1]}-12`;
                    for (let key = fromKey; key <= toKey && key <= curMonth && key < x.paidBefore; key = nextMonth(key)) {
                        if (!x.periods.has(key)) assumed++;
                    }
                }
                // La mora que se debe hoy de las cuotas de este periodo
                let mora = 0;
                x.moraBy.forEach((v, period) => {
                    if (period > curMonth) return;
                    if (inColumn(c, period)) mora += v;
                });
                // Un mes ya llegado sin cuota que el saldo a favor cubre (la cuota del mes aun no se carga): pagado por adelantado
                const advanced = c.kind === 'month' && charged === 0 && assumed === 0 && x.advance.has(c.key) && x.advance.get(c.key).full;
                const status = late > 0 ? 'owed' : pending > 0 ? 'pending' : (charged > 0 || assumed > 0 || advanced) ? 'paid' : 'none';
                cells[c.key] = { status, owed: fromCents(late + pending), late: fromCents(late), assumed: status === 'paid' && charged === 0 && !advanced, mora: fromCents(mora), charged: fromCents(charged) };
                if (advanced) { cells[c.key].advance = true; cells[c.key].advanceMonths = 1; anyAdvance = true; }
                if (assumed > 0) anyAssumed = true;
                totals[c.key] += late;
                moraTotals[c.key] += mora;
            });
            const fallback = fromCents(x.lateTotal + x.pendingTotal);
            const total = typeof options.totalOf === 'function' ? Number(options.totalOf(x.resident)) : fallback;
            const mora = typeof options.moraOf === 'function' ? Number(options.moraOf(x.resident)) : 0;
            const out = {
                resident: x.resident, cells, lateMonths: x.lateMonths, lateTotal: fromCents(x.lateTotal),
                pendingTotal: fromCents(x.pendingTotal), since: x.since, sinceLabel: x.since ? periodLabel(x.since) : '', index: x.index,
                credit: x.cov && x.cov.credit > 0 ? fromCents(cents(x.cov.credit)) : 0, paidUntil: (x.cov && x.cov.until) || '',
                mora: Number.isFinite(mora) && mora > 0 ? fromCents(cents(mora)) : 0,
                totalOwed: Number.isFinite(total) && total > 0 ? fromCents(cents(total)) : 0
            };
            // Lo vencido y lo cargado de cada mes (centavos), sin que salga en las copias ni en las comparaciones de la fila
            Object.defineProperty(out, 'lateBy', { value: x.lateBy, enumerable: false });
            Object.defineProperty(out, 'chargedBy', { value: x.chargedBy, enumerable: false });
            return out;
        });
        // De mayor a menor lo que debe en total; a igual, mas meses en mora y mas vencido; despues, en su orden
        const natural = (a, b) => String(a || '').localeCompare(String(b || ''), 'es', { sensitivity: 'base', numeric: true });
        if (options.order === 'unit') rows.sort((a, b) => natural(a.resident.unit, b.resident.unit) || natural(a.resident.name, b.resident.name) || (a.index - b.index));
        else if (options.order === 'name') rows.sort((a, b) => natural(a.resident.name, b.resident.name) || natural(a.resident.unit, b.resident.unit) || (a.index - b.index));
        else rows.sort((a, b) => (b.totalOwed - a.totalOwed) || (b.lateMonths - a.lateMonths) || (b.lateTotal - a.lateTotal) || (a.index - b.index));
        Object.keys(totals).forEach((k) => { totals[k] = fromCents(totals[k]); moraTotals[k] = fromCents(moraTotals[k]); });
        return {
            columns,
            rows,
            totals,
            moraTotals,
            advancePaid: anyAdvance,
            assumedPaid: anyAssumed,
            late: rows.filter((r) => r.lateMonths > 0).length,
            pending: rows.filter((r) => r.lateMonths === 0 && r.pendingTotal > 0).length,
            upToDate: rows.filter((r) => r.lateMonths === 0 && r.pendingTotal === 0).length
        };
    }

    // ── Listado de vecinos con morosidad (pedido del usuario el 2026-11-20) ──
    // De un mapa de pagos (paymentMap, con los campos que OIKOS le agrega a cada fila: `late` = cuotas y cargos ya vencidos y
    // `owed.mora` = la mora a hoy) deja SOLO a los vecinos con algo vencido (o mora) y SOLO las columnas de los periodos que
    // alguien debe (los meses del ano en curso y los anos anteriores que ya trae el mapa). Una cuota que sigue en su plazo no
    // cuenta. opts.minMonths: solo quienes deben ese numero de meses o mas (1 = todos, tambien quien solo debe mora).
    // opts.order ('unit' | 'name' | 'months' | 'debt') y opts.dir ('asc' | 'desc') ordenan a los vecinos (ver abajo).
    // Devuelve { columns, rows: [{ row, amounts, months, late, mora, total }], totals, hasMora, residents }: `amounts` va
    // paralelo a `columns` (0 = no debe ese periodo); total = cuotas vencidas + mora, que es lo que dicen Morosos y la Tabla general.
    // POR PERIODO (pedido del usuario el 2026-12-03, "listado de vecinos con morosidad por periodo"): opts.from y/o opts.to
    // ('AAAA-MM') dejan solo los MESES de ese rango; cuotas, meses y mora salen solo de esos meses (la mora de cada mes es la de
    // las celdas: el mapa se arma con moraByPeriodOf) y quien no debe nada de ese rango no sale. El mapa debe traer esos meses
    // uno por uno (paymentMap con monthsFrom <= from); una columna de anos o de "Antes de" no entra en un periodo.
    function moraList(map, opts) {
        const options = opts || {};
        const minMonths = Math.max(1, Math.floor(Number(options.minMonths) || 1));
        const all = (map && map.rows) || [];
        let from = validMonth(String(options.from || '')) ? String(options.from) : '';
        let to = validMonth(String(options.to || '')) ? String(options.to) : '';
        if (from && to && from > to) { const t = from; from = to; to = t; }
        const ranged = !!(from || to);
        const inRange = (key) => (!from || key >= from) && (!to || key <= to);
        const cellOf = (x, col) => { const c = x.cells && x.cells[col.key]; return c && c.status === 'owed' ? cents(c.late) : 0; };
        const rangeCols = ranged ? ((map && map.columns) || []).filter((col) => col.kind === 'month' && inRange(col.key)) : [];
        const rangeLate = (x) => rangeCols.reduce((a, col) => a + cellOf(x, col), 0);
        const rangeMora = (x) => rangeCols.reduce((a, col) => { const c = x.cells && x.cells[col.key]; return a + (c ? cents(c.mora) : 0); }, 0);
        const rangeMonths = (x) => rangeCols.filter((col) => cellOf(x, col) > 0).length;
        const lateOf = ranged ? rangeLate : (x) => cents(x.late !== undefined && x.late !== null ? x.late : x.lateTotal);
        const moraOf = ranged ? rangeMora : (x) => cents(x.owed && x.owed.mora !== undefined ? x.owed.mora : (x.mora || 0));
        const monthsOf = ranged ? rangeMonths : (x) => x.lateMonths || 0;
        const kept = all.filter((x) => (lateOf(x) > 0 || moraOf(x) > 0) && (minMonths <= 1 || monthsOf(x) >= minMonths));
        const candidates = ranged ? rangeCols : ((map && map.columns) || []).filter((col) => col.kind === 'month' || col.kind === 'years' || col.kind === 'span');
        const columns = candidates.filter((col) => kept.some((x) => cellOf(x, col) > 0));
        const rows = kept.map((x) => {
            const amounts = columns.map((col) => cellOf(x, col));
            return { row: x, amounts: amounts.map(fromCents), months: monthsOf(x), late: fromCents(lateOf(x)), mora: fromCents(moraOf(x)), total: fromCents(lateOf(x) + moraOf(x)) };
        });
        // Orden (opts.order + opts.dir): 'unit' (numero de lote o casa, natural: A2 antes que A10), 'name' (alfabetico), 'months'
        // (morosidad: meses adeudados) o 'debt' (total adeudado); dir 'asc' o 'desc'. Los empates se resuelven siempre igual,
        // sin importar el sentido: en 'months' por el total (el mayor primero), en 'debt' por los meses (el mayor primero), y al
        // final por lote y por nombre de menor a mayor. Sin opts.order queda el orden del mapa.
        const order = ['unit', 'name', 'months', 'debt'].includes(options.order) ? options.order : '';
        if (order) {
            const sign = options.dir === 'desc' ? -1 : 1;
            const natural = (a, b) => String(a || '').localeCompare(String(b || ''), 'es', { sensitivity: 'base', numeric: true });
            const unitOf = (x) => x.row.resident.unit;
            const nameOf = (x) => x.row.resident.name;
            rows.sort((a, b) => {
                let primary = 0;
                if (order === 'unit') primary = natural(unitOf(a), unitOf(b));
                else if (order === 'name') primary = natural(nameOf(a), nameOf(b));
                else if (order === 'months') primary = a.months - b.months;
                else primary = cents(a.total) - cents(b.total);
                if (primary) return primary * sign;
                if (order === 'months') { const t = cents(b.total) - cents(a.total); if (t) return t; }
                if (order === 'debt') { const m = b.months - a.months; if (m) return m; }
                return natural(unitOf(a), unitOf(b)) || natural(nameOf(a), nameOf(b));
            });
        }
        const sumOf = (get) => kept.reduce((a, x) => a + get(x), 0);
        const totals = {
            byColumn: columns.map((col) => fromCents(sumOf((x) => cellOf(x, col)))),
            months: sumOf(monthsOf),
            late: fromCents(sumOf(lateOf)),
            mora: fromCents(sumOf(moraOf)),
            total: fromCents(sumOf((x) => lateOf(x) + moraOf(x)))
        };
        return { columns, rows, totals, hasMora: totals.mora > 0, residents: all.length, from, to };
    }

    // ── Resumen del Listado de vecinos con morosidad: cuantos vecinos deben cada mes (pedido del usuario el 2026-12-22: "al final
    // de ese reporte mostrar una tabla con resumen de cantidad de vecinos que deben de cada mes, enero 2026 deben 40 vecinos,
    // febrero 2026 deben 20, etc., cuando menos meses del ultimo año") ──
    // De la lista ya filtrada (moraList) y su mapa de pagos: los ULTIMOS 12 MESES YA VENCIDOS uno por uno (hasta opts.lastDue, el
    // ultimo mes cuyo plazo ya paso, o hasta el "hasta" del periodo) y lo anterior por año (un año a medias dice sus meses: "Ene a
    // Feb 2026"); sin periodo, los años de hace mas de 6 juntos ("Antes de 2020" en 2026), como las columnas del listado. Por fila:
    // cuantos vecinos del listado DEBEN algo vencido de ese mes, cuantos no, el % y lo que deben de esas cuotas.
    // EL % ES DE TODOS LOS VECINOS DEL LISTADO (`base`: los del mapa, con la fase y la busqueda), el mismo numero en todas las filas
    // (corregido el mismo dia, pedido del usuario: "octubre dice 69.3 % y noviembre, con muchos mas, 68 %"). Antes se dividia entre
    // los vecinos con cuota CARGADA ese mes, y en un condominio cargado desde una cartera (La Perla) solo tienen cuota cargada los
    // meses que se debian: enero tenia 98 "con cuota" de 717 y el % no se podia comparar de un mes a otro.
    // Un vecino que debe varios meses cuenta en cada mes; el total cuenta a cada vecino una vez. Los años sin cuotas ni deudas no
    // salen; los 12 meses siempre (en cero si nadie debe).
    // opts: { today: 'AAAA-MM-DD', lastDue: 'AAAA-MM' (sin el, este mes), months: 12, maxYears: 6 }. Devuelve { rows: [{ key,
    //   kind: 'month' | 'year' | 'span', label, from, to, owing, notOwing, pct, late, withFee }], totals: { owing, late, rows, pct },
    //   base, firstMonth, lastMonth }
    function moraMonthSummary(map, list, opts) {
        const options = opts || {};
        const today = validDay(options.today) ? options.today : new Date().toISOString().slice(0, 10);
        const curMonth = monthOf(today);
        const curYear = Number(curMonth.slice(0, 4));
        const span = Math.max(1, Math.floor(Number(options.months) || 12));
        const maxYears = Math.max(1, Math.floor(Number(options.maxYears) || 6));
        const from = list && validMonth(String(list.from || '')) ? String(list.from) : '';
        let last = list && validMonth(String(list.to || '')) ? String(list.to) : curMonth;
        if (last > curMonth) last = curMonth;
        if (validMonth(String(options.lastDue || '')) && last > options.lastDue) last = String(options.lastDue);
        let first = addMonths(last, -(span - 1));
        if (from && first < from) first = from;
        const listed = ((list && list.rows) || []).map((x) => x.row).filter(Boolean);
        const everyone = (map && map.rows) || [];
        const base = Number.isFinite(Number(list && list.residents)) && Number(list.residents) > 0 ? Number(list.residents) : everyone.length;
        const pctOf = (n) => (base ? Math.round(n * 1000 / base) / 10 : 0);
        const sumIn = (m, a, b) => { let t = 0; if (m) m.forEach((v, k) => { if (k >= a && k <= b) t += v; }); return t; };
        const bucket = (key, kind, label, a, b) => {
            let withFee = 0, owing = 0, late = 0;
            everyone.forEach((x) => { if (sumIn(x.chargedBy, a, b) > 0) withFee++; });
            listed.forEach((x) => { const v = sumIn(x.lateBy, a, b); if (v > 0) { owing++; late += v; } });
            return { key, kind, label, from: a, to: b, withFee, owing, notOwing: Math.max(0, base - owing), pct: pctOf(owing), late: fromCents(late) };
        };
        const rows = [];
        // Lo anterior a los 12 meses: desde el primer mes con algo (o el "desde" del periodo), por año
        let oldest = first;
        const seen = (m) => { if (m) m.forEach((v, k) => { if (k < oldest && v > 0) oldest = k; }); };
        everyone.forEach((x) => seen(x.chargedBy));
        listed.forEach((x) => seen(x.lateBy));
        if (from && oldest < from) oldest = from;
        if (oldest < first) {
            const lumpUntil = from ? 0 : curYear - 1 - maxYears;   // sin periodo: como las columnas del listado (6 años sueltos; lo anterior, junto)
            const startYear = Number(oldest.slice(0, 4));
            const endYear = Number(addMonths(first, -1).slice(0, 4));
            if (lumpUntil && startYear <= lumpUntil) {
                const b = `${Math.min(lumpUntil, endYear)}-12` < addMonths(first, -1) ? `${Math.min(lumpUntil, endYear)}-12` : addMonths(first, -1);
                rows.push(bucket('older', 'span', `Antes de ${lumpUntil + 1}`, oldest, b));
            }
            for (let y = Math.max(startYear, lumpUntil ? lumpUntil + 1 : startYear); y <= endYear; y++) {
                const a = `${y}-01` < oldest ? oldest : `${y}-01`;
                const b = `${y}-12` < first ? `${y}-12` : addMonths(first, -1);
                const whole = a.slice(5) === '01' && b.slice(5) === '12';
                const label = whole ? `Año ${y}` : (a === b ? periodLabel(a) : `${MONTHS_SHORT[Number(a.slice(5)) - 1]} a ${MONTHS_SHORT[Number(b.slice(5)) - 1]} ${y}`);
                rows.push(bucket(String(y), 'year', label, a, b));
            }
        }
        const older = rows.filter((r) => r.withFee > 0 || r.owing > 0);
        const months = [];
        for (let key = first; key <= last; key = nextMonth(key)) months.push(bucket(key, 'month', periodLabel(key), key, key));
        const all = older.concat(months);
        // El total: cada vecino una vez (el que debe algo vencido de lo que cubre el resumen) y lo que deben de esas cuotas
        const a = all.length ? all[0].from : first;
        let owing = 0, late = 0;
        listed.forEach((x) => { const v = sumIn(x.lateBy, a, last); if (v > 0) { owing++; late += v; } });
        return { rows: all, totals: { owing, late: fromCents(late), rows: all.length, pct: pctOf(owing) }, base, firstMonth: first, lastMonth: last };
    }

    // ── Tablero de OIKOS: cobranza del mes, morosidad por antiguedad y gastos por categoria (pedido del usuario, 2026-12-14) ──
    // monthCollection: de las cuotas y cargos de UN mes (las celdas de esa columna del mapa de pagos, paymentMap), cuanto se
    // cargo, cuanto ya esta cubierto con pagos y cuanto falta. Es el mismo reparto de la Tabla general: los pagos cubren
    // primero lo mas antiguo, asi que un residente que pago este mes pero debia octubre tiene octubre pagado y este mes no.
    // Devuelve { period, charged, paid, owed, pct (0 a 100, hacia abajo: 100 solo si todo esta cubierto), residents (con
    // cuota o cargo ese mes), covered (de ellos, los que ya no deben nada de ese mes) }.
    function monthCollection(map, period) {
        let charged = 0;
        let owed = 0;
        let residents = 0;
        let covered = 0;
        ((map && map.rows) || []).forEach((x) => {
            const c = x && x.cells && x.cells[period];
            if (!c || !(cents(c.charged) > 0)) return;
            charged += cents(c.charged);
            owed += cents(c.owed);
            residents++;
            if (!(cents(c.owed) > 0)) covered++;
        });
        const paid = Math.max(0, charged - owed);
        return {
            period, charged: fromCents(charged), paid: fromCents(paid), owed: fromCents(Math.max(0, owed)),
            pct: charged > 0 ? Math.min(100, Math.floor((paid * 100) / charged)) : 0, residents, covered
        };
    }

    // Grupos de la morosidad por antiguedad: cuantos meses vencidos debe cada vecino (moraList: months). "Solo mora" son los
    // que ya pagaron las cuotas y solo deben la mora
    const AGING_GROUPS = [
        { key: 'mora', label: 'Solo mora', min: 0, max: 0 },
        { key: '1', label: '1 mes', min: 1, max: 1 },
        { key: '2-3', label: '2 a 3 meses', min: 2, max: 3 },
        { key: '4-6', label: '4 a 6 meses', min: 4, max: 6 },
        { key: '7-12', label: '7 a 12 meses', min: 7, max: 12 },
        { key: '13+', label: 'Más de 12 meses', min: 13, max: Infinity }
    ];
    // debtAging: de un listado de vecinos con morosidad (moraList, que ya trae solo a quien debe algo vencido o mora), los
    // grupos por antiguedad con cuantos vecinos y cuanto deben (cuotas vencidas + mora: la misma cifra del listado) y los
    // `top` que mas deben (10 por defecto). "Solo mora" sale solo si alguien esta en ese caso.
    // Devuelve { groups: [{ key, label, count, amount }], top: [{ id, name, unit, months, total }], count, total }.
    function debtAging(list, opts) {
        const options = opts || {};
        const top = Math.max(0, Math.floor(Number(options.top === undefined ? 10 : options.top) || 0));
        const rows = (list && list.rows) || [];
        const sums = AGING_GROUPS.map(() => ({ count: 0, amount: 0 }));
        let total = 0;
        rows.forEach((x) => {
            const months = Math.max(0, Math.floor(Number(x.months) || 0));
            const i = AGING_GROUPS.findIndex((g) => months >= g.min && months <= g.max);
            if (i < 0) return;
            sums[i].count++;
            sums[i].amount += cents(x.total);
            total += cents(x.total);
        });
        const groups = AGING_GROUPS.map((g, i) => ({ key: g.key, label: g.label, count: sums[i].count, amount: fromCents(sums[i].amount) }))
            .filter((g) => g.key !== 'mora' || g.count > 0);
        const ranked = rows.slice().sort((a, b) => (cents(b.total) - cents(a.total)) || ((b.months || 0) - (a.months || 0)));
        return {
            groups,
            top: ranked.slice(0, top).map((x) => {
                const r = (x.row && x.row.resident) || {};
                return { id: r.id, name: String(r.name || ''), unit: String(r.unit || ''), months: x.months || 0, total: fromCents(cents(x.total)) };
            }),
            count: rows.length,
            total: fromCents(total)
        };
    }

    // expenseCategories: los gastos (egresos vivos) entre opts.from y opts.to ('AAAA-MM-DD', por el dia local: opts.dayKey)
    // por categoria, con la MISMA agrupacion del reporte "Gastos por categoria" (el concepto del gasto, sin espacios a los
    // lados; sin concepto, "Sin categoria"), de mayor a menor. Con opts.max (6 por defecto) las que pasan de ese numero se
    // juntan en "Otras categorias" (la ultima). pct es el % del total con un decimal.
    // Devuelve { rows: [{ name, count, total, pct, other }], count, total }.
    function expenseCategories(txs, opts) {
        const options = opts || {};
        const dayKey = dayKeyOf(options);
        const from = options.from || '';
        const to = options.to || '';
        const max = Math.max(1, Math.floor(Number(options.max) || 6));
        const byName = new Map();
        let total = 0;
        let count = 0;
        (txs || []).forEach((t) => {
            if (!t || t.deleted || t.type !== 'expense' || !t.date || isLoaded(t)) return;
            const day = dayKey(t.date);
            if (from && day < from) return;
            if (to && day > to) return;
            const name = String(t.concept || '').trim() || 'Sin categoría';
            const cur = byName.get(name) || { name, count: 0, total: 0 };
            cur.count++;
            cur.total += cents(t.amount);
            byName.set(name, cur);
            total += cents(t.amount);
            count++;
        });
        let list = Array.from(byName.values()).sort((a, b) => (b.total - a.total) || a.name.localeCompare(b.name, 'es'));
        if (list.length > max) {
            const rest = list.slice(max - 1);
            list = list.slice(0, max - 1).concat([{ name: 'Otras categorías', count: rest.reduce((a, r) => a + r.count, 0), total: rest.reduce((a, r) => a + r.total, 0), other: rest.length }]);
        }
        return {
            rows: list.map((r) => ({ name: r.name, count: r.count, total: fromCents(r.total), pct: total > 0 ? Math.round((r.total * 1000) / total) / 10 : 0, other: r.other || 0 })),
            count,
            total: fromCents(total)
        };
    }

    // ── Estado de cuenta de un residente: lo que debe hoy ──
    // accountDebt: tres cifras que SIEMPRE suman: cuotas y cargos pendientes + mora = total que debe.
    // `ms` es el estado de mora a hoy con el saldo del libro (sisdelMoraOf(id, r.balance) de OIKOS): `total` es el
    // libro menos la mora calculada (negativo = debe: el MISMO saldo con mora de la lista de Residentes y de la Tabla
    // general), `mora` la mora que se debe hoy (la cargada cada mes y la fija, ya descontado lo pagado de ella) y `overdueCapital`
    // lo de las cuotas que ya vencio. Lo pendiente es el total menos la mora: asi suma aunque el residente haya pagado
    // parte de la mora o haya movimientos fechados despues de hoy. De lo pendiente, `overdue` ya vencio y `upcoming`
    // todavia no (una cuota del mes en curso no es mora). Sin saldo en contra todo es cero y `credit` es el saldo a favor.
    function accountDebt(ms) {
        if (!ms) return null;
        const balance = cents(ms.total);
        const owed = Math.max(0, -balance);
        const mora = Math.min(owed, Math.max(0, cents(ms.mora)));
        const pending = owed - mora;
        const overdue = Math.min(pending, Math.max(0, cents(ms.overdueCapital)));
        return {
            pending: fromCents(pending), overdue: fromCents(overdue), upcoming: fromCents(pending - overdue),
            mora: fromCents(mora), total: fromCents(owed), credit: fromCents(Math.max(0, balance))
        };
    }

    // pendingRows: las cuotas y cargos que faltan pagar, cada uno con su vencimiento y su mora. Sale de los items del
    // estado de mora (SisdelMora.stateOf(...).items): solo los que deben capital o mora, del mas antiguo al mas nuevo.
    //   opts.label(item) -> el texto de la fila (el mes de la cuota o el concepto del cargo)
    //   opts.total       -> lo que debe en total (accountDebt.total): el estado de mora solo ve lo fechado hasta hoy y el
    //                       libro lo ve todo; si las filas no suman eso, una fila de ajuste cierra la diferencia (para que
    //                       la tabla y el total que debe nunca se contradigan)
    //   opts.adjustLabel -> el texto de esa fila de ajuste
    // Devuelve { rows: [{ id, kind, label, capital, dueDate, overdue, mora, total }], capital, mora, total }
    function pendingRows(state, opts) {
        const options = opts || {};
        const label = typeof options.label === 'function' ? options.label : (item) => String(item.period || '');
        const rows = [];
        let capital = 0;
        let mora = 0;
        ((state && state.items) || []).forEach((item) => {
            const c = Math.max(0, cents(item.capital));
            const m = Math.max(0, cents(item.mora));
            if (c <= 0 && m <= 0) return;
            capital += c;
            mora += m;
            // amount: lo que se cargo (si es mas que capital, ya se abono una parte)
            rows.push({
                id: item.id, kind: item.kind, period: item.period || null, label: label(item), amount: fromCents(Math.max(0, cents(item.amount))),
                capital: fromCents(c), dueDate: item.dueDate || null, overdue: !!item.overdue, mora: fromCents(m), total: fromCents(c + m)
            });
        });
        if (options.total !== undefined && options.total !== null) {
            const diff = cents(options.total) - (capital + mora);
            if (diff !== 0) {
                rows.push({
                    id: null, kind: 'ajuste', label: options.adjustLabel || 'Otros movimientos', capital: fromCents(diff), dueDate: null,
                    overdue: false, mora: 0, total: fromCents(diff)
                });
                capital += diff;
            }
        }
        return { rows, capital: fromCents(capital), mora: fromCents(mora), total: fromCents(capital + mora) };
    }

    // withDueDates: el estado de un residente (SisdelMora.stateOf) con el vencimiento de cada cuota que diga `dueOf(period)`
    // ('AAAA-MM-DD', el ultimo dia para pagar sin atraso). Para los condominios SIN regla de mora: el motor reparte los
    // pagos (lo mas antiguo primero) pero, sin regla, da por vencida la cuota al terminar su mes; el plazo de todos los
    // condominios es el mes y hasta el dia 5 del siguiente (SisdelCuotas.dueKey). Una cuota vence el dia siguiente a
    // dueOf; un cargo que no es cuota mensual sigue vencido de una vez. Recalcula overdueCapital. No cambia `state`.
    function withDueDates(state, dueOf, today) {
        if (!state) return state;
        const day = String(today || '').slice(0, 10);
        let overdue = 0;
        const items = (state.items || []).map((item) => {
            const out = Object.assign({}, item);
            if (item.kind === 'fee' && item.period && typeof dueOf === 'function') {
                const due = String(dueOf(item.period) || '');
                if (/^\d{4}-\d{2}-\d{2}$/.test(due)) {
                    out.dueDate = due;
                    out.overdue = cents(item.capital) > 0 && day > due;
                }
            }
            if (out.overdue) overdue += Math.max(0, cents(item.capital));
            return out;
        });
        return Object.assign({}, state, { items, overdueCapital: fromCents(overdue) });
    }

    // pendingByYear: las filas de pendingRows juntas por ano ("Cuotas de 2019 (12)"), para un resumen corto (WhatsApp)
    // cuando son muchas. Las filas sin mes (cargos y el ajuste) quedan aparte, cada una como venia. Suma en centavos.
    // opts.max: como mucho tantos grupos; si hay mas, los anos mas antiguos van juntos ("Cuotas de 2008 a 2016 (108)")
    function pendingByYear(list, opts) {
        const groups = pendingYears(list);
        const max = Math.max(2, parseInt((opts || {}).max, 10) || 0);
        if (!(opts && opts.max) || groups.length <= max) return groups;
        const years = groups.filter((g) => g.kind === 'year');
        const extra = groups.length - max + 1; // cuantos anos se juntan en uno
        if (extra < 2 || years.length < extra) return groups;
        const old = years.slice(0, extra);
        let count = 0; let capitalC = 0; let moraC = 0;
        old.forEach((g) => { count += g.count; capitalC += cents(g.capital); moraC += cents(g.mora); });
        const merged = {
            year: old[0].year, kind: 'year', count, overdue: old.some((g) => g.overdue),
            label: `Cuotas de ${old[0].year} a ${old[old.length - 1].year} (${count})`,
            capital: fromCents(capitalC), mora: fromCents(moraC), total: fromCents(capitalC + moraC)
        };
        const first = groups.indexOf(old[0]);
        return groups.filter((g) => !old.includes(g)).slice(0, first).concat([merged], groups.filter((g) => !old.includes(g)).slice(first));
    }
    function pendingYears(list) {
        const groups = [];
        const byYear = new Map();
        ((list && list.rows) || []).forEach((row) => {
            const year = /^\d{4}-\d{2}$/.test(String(row.period || '')) ? String(row.period).slice(0, 4) : null;
            if (!year) { groups.push(Object.assign({ count: 1 }, row)); return; }
            let g = byYear.get(year);
            if (!g) {
                g = { year, kind: 'year', label: '', count: 0, capitalC: 0, moraC: 0, overdue: false };
                byYear.set(year, g);
                groups.push(g);
            }
            g.count += 1;
            g.capitalC += cents(row.capital);
            g.moraC += cents(row.mora);
            g.overdue = g.overdue || !!row.overdue;
        });
        return groups.map((g) => {
            if (g.kind !== 'year') return g;
            return {
                year: g.year, kind: 'year', count: g.count, overdue: g.overdue,
                label: `${g.count === 1 ? 'Cuota' : 'Cuotas'} de ${g.year} (${g.count})`,
                capital: fromCents(g.capitalC), mora: fromCents(g.moraC), total: fromCents(g.capitalC + g.moraC)
            };
        });
    }

    // ───────── Listado general de propietarios ─────────
    // Una fila por residente con su numero de lote, nombre, telefono y lo que debe: deuda por cuotas (cuotas y cargos sin
    // pagar), deuda por mora y saldo total (cuotas + mora, siempre en centavos: la suma cuadra).
    // Por defecto (sin periodo) cada cifra es la de `owedOf(r)` -> { pending, mora, total }: lo mismo que Residentes y los
    // demas reportes. Con periodo (from / to, meses 'AAAA-MM', cualquiera de los dos o ambos) es la deuda de las cuotas y
    // cargos de esos meses: lo que falta pagar de ellos (los pagos cubren primero lo mas antiguo, periodsOf) y la mora que
    // esos meses generaron (moraItemsOf(r) -> los renglones del estado de mora; id, period y mora de cada uno).
    // opts: { dayKey, feePeriodOf(t), from, to, fase ('' = todas, '__none__' = sin fase, o una fase), order ('name' =
    // alfabetico, por defecto, o 'debt' = de mayor a menor deuda), onlyDebt (solo los que deben), owedOf, moraItemsOf,
    // phoneOf(r) }.
    // Devuelve { rows, totals: { count, owing, pending, mora, total }, fases (las fases que existen), withoutFase, byPeriod }.
    const NO_FASE = '__none__';
    const collator = (a, b) => String(a).localeCompare(String(b), 'es', { sensitivity: 'base', numeric: true });

    function ownersList(residents, txs, opts) {
        const options = opts || {};
        const dayKey = dayKeyOf(options);
        const feePeriodOf = typeof options.feePeriodOf === 'function' ? options.feePeriodOf : (t) => (t.kind === 'fee' && validMonth(String(t.period || '')) ? t.period : null);
        const from = validMonth(String(options.from || '')) ? options.from : '';
        const to = validMonth(String(options.to || '')) ? options.to : '';
        const byPeriod = !!(from || to);
        const inRange = (month) => validMonth(month) && (!from || month >= from) && (!to || month <= to);
        const faseOf = (r) => String(r.fase || '').trim();
        const wantFase = String(options.fase || '');

        const all = (residents || []).filter((r) => r && r.id !== undefined && r.id !== null);
        const fases = Array.from(new Set(all.map(faseOf).filter(Boolean))).sort(collator);
        const withoutFase = all.filter((r) => !faseOf(r)).length;

        // Movimientos de cada residente (solo hacen falta con periodo)
        const byResident = new Map();
        if (byPeriod) {
            (txs || []).forEach((t) => {
                if (!t || t.deleted || (t.type !== 'charge' && t.type !== 'income')) return;
                if (t.resiId === undefined || t.resiId === null || t.resiId === '') return;
                const id = String(t.resiId);
                if (!byResident.has(id)) byResident.set(id, []);
                byResident.get(id).push(t);
            });
        }

        const rows = [];
        all.forEach((r) => {
            if (wantFase === NO_FASE ? faseOf(r) : (wantFase && faseOf(r) !== wantFase)) return;
            let pending = 0;
            let mora = 0;
            if (!byPeriod) {
                const o = typeof options.owedOf === 'function' ? (options.owedOf(r) || {}) : {};
                pending = Math.max(0, cents(o.pending));
                mora = Math.max(0, cents(o.mora));
            } else {
                const list = byResident.get(String(r.id)) || [];
                periodsOf(list, feePeriodOf, dayKey).forEach((p, month) => { if (inRange(month)) pending += Math.max(0, p.owed); });
                const items = typeof options.moraItemsOf === 'function' ? options.moraItemsOf(r) : null;
                if (Array.isArray(items) && items.length) {
                    const dates = new Map(list.map((t) => [String(t.id), t.date]));
                    items.forEach((item) => {
                        const owed = cents(item.mora);
                        if (owed <= 0) return;
                        const month = validMonth(String(item.period || '')) ? item.period : (dates.has(String(item.id)) ? monthOf(dayKey(dates.get(String(item.id)))) : '');
                        if (inRange(month)) mora += owed;
                    });
                }
            }
            const total = pending + mora;
            if (options.onlyDebt && total <= 0) return;
            rows.push({
                resident: r, unit: String(r.unit || r.lot || ''), name: String(r.name || ''),
                phone: String(typeof options.phoneOf === 'function' ? options.phoneOf(r) || '' : r.contact || ''), fase: faseOf(r),
                pending: fromCents(pending), mora: fromCents(mora), total: fromCents(total), cents: total
            });
        });

        const byName = (a, b) => collator(a.name, b.name) || collator(a.unit, b.unit);
        rows.sort(options.order === 'debt' ? (a, b) => (b.cents - a.cents) || byName(a, b) : byName);

        let sumPending = 0;
        let sumMora = 0;
        let sumTotal = 0;
        rows.forEach((x) => { sumPending += cents(x.pending); sumMora += cents(x.mora); sumTotal += x.cents; delete x.cents; });
        return {
            rows,
            totals: { count: rows.length, owing: rows.filter((x) => x.total > 0).length, pending: fromCents(sumPending), mora: fromCents(sumMora), total: fromCents(sumTotal) },
            fases, withoutFase, byPeriod
        };
    }

    // ── Vecinos con pagos adelantados (pedido del usuario el 2026-12-01: "un reporte VECINOS CON PAGOS ADELANTADOS: nombre,
    // telefono, lote y saldo a favor") ──
    // Quien pago de mas o por adelantado tiene saldo a favor: se descuenta SOLO de las cuotas que se carguen despues. Una fila
    // por vecino con saldo a favor: lote, nombre, telefono, fase, el saldo, la cuota de su lote, a que meses le alcanza
    // (creditCoverage, la misma frase del Ingreso y del Estado de cuenta) y su ultimo pago. A un finiquitado ya no se le cargan
    // cuotas: su saldo no se aplica solo (closed) y se cuenta aparte, para devolverlo o aplicarlo a mano.
    // opts: { creditOf(r) -> saldo a favor (lo de Residentes; 0 o menos = no tiene), feeOf(r) -> cuota mensual de su lote,
    // firstPeriodOf(r) -> 'AAAA-MM' primer mes al que llega, activeOf(r) -> false si esta finiquitado, lastPaymentOf(r) ->
    // { date, amount } | null, phoneOf(r), fase ('' = todas, NO_FASE = sin fase, o una), order ('credit' = de mayor a menor
    // saldo, por defecto; 'unit' = por lote o casa, natural; 'name' = alfabetico), money }.
    // Devuelve { rows, totals: { count, credit, months (cuotas enteras que cubren entre todos), closed, closedCredit }, fases,
    // withoutFase, residents (cuantos vecinos se miraron) }.
    function advancedList(residents, opts) {
        const options = opts || {};
        const faseOf = (r) => String(r.fase || '').trim();
        const wantFase = String(options.fase || '');
        const all = (residents || []).filter((r) => r && r.id !== undefined && r.id !== null);
        const fases = Array.from(new Set(all.map(faseOf).filter(Boolean))).sort(collator);
        const withoutFase = all.filter((r) => !faseOf(r)).length;
        const fn = (name, fallback) => (typeof options[name] === 'function' ? options[name] : fallback);
        const creditOf = fn('creditOf', () => 0);
        const feeOf = fn('feeOf', () => 0);
        const firstPeriodOf = fn('firstPeriodOf', () => '');
        const activeOf = fn('activeOf', () => true);
        const lastPaymentOf = fn('lastPaymentOf', () => null);
        const phoneOf = fn('phoneOf', (r) => r.contact || '');

        const rows = [];
        all.forEach((r) => {
            if (wantFase === NO_FASE ? faseOf(r) : (wantFase && faseOf(r) !== wantFase)) return;
            const c = cents(creditOf(r));
            if (c <= 0) return;
            const credit = fromCents(c);
            const active = activeOf(r) !== false;
            const fee = Math.max(0, cents(feeOf(r)));
            const coverage = active
                ? creditCoverage(credit, fromCents(fee), firstPeriodOf(r), { money: options.money })
                : { closed: true, credit, monthlyFee: fromCents(fee), fullMonths: 0, partial: null, months: [], text: 'finiquitado: ya no se le cargan cuotas, el saldo no se aplica solo', until: 'finiquitado' };
            const last = lastPaymentOf(r);
            rows.push({
                resident: r, unit: String(r.unit || r.lot || ''), name: String(r.name || ''), phone: String(phoneOf(r) || ''), fase: faseOf(r),
                active, credit, fee: fromCents(fee), coverage, fullMonths: coverage.fullMonths || 0,
                lastPayment: last && last.date ? { date: last.date, amount: fromCents(cents(last.amount)) } : null, cents: c
            });
        });

        const byName = (a, b) => collator(a.name, b.name) || collator(a.unit, b.unit);
        const byUnit = (a, b) => collator(a.unit, b.unit) || collator(a.name, b.name);
        const order = options.order === 'unit' || options.order === 'name' ? options.order : 'credit';
        rows.sort(order === 'unit' ? byUnit : order === 'name' ? byName : (a, b) => (b.cents - a.cents) || byName(a, b));

        let sum = 0, months = 0, closed = 0, closedSum = 0;
        rows.forEach((x) => {
            sum += x.cents;
            months += x.fullMonths;
            if (!x.active) { closed++; closedSum += x.cents; }
            delete x.cents;
        });
        return {
            rows,
            totals: { count: rows.length, credit: fromCents(sum), months, closed, closedCredit: fromCents(closedSum) },
            fases, withoutFase, residents: all.length
        };
    }

    // ── Impresion de marbetes por fase (pedido del usuario el 2026-11-20) ──
    // Un marbete es la calcomania del vehiculo de un vecino (vehiculos/{id} de SISDEL: placa, marca, modelo, color y
    // marbeteCode, el codigo del QR con que la garita reconoce al vehiculo). Agrupa a los residentes por FASE (en orden
    // natural: 1, 2, 2A...; "Sin fase" al final) y, dentro de cada fase, por lote o casa (natural: A2 antes que A10) o por
    // nombre. Una fila por vehiculo; un residente sin vehiculo registrado sale en una fila sin placa (para anotarla a mano y
    // para saber a quien le falta registrarlo). Los vehiculos de alguien que no esta en `residents` (un vecino finiquitado o
    // eliminado) no se listan: se cuentan en `orphans`.
    // residents: [{ id, name, unit, fase }]; vehicles: [{ id, userId, plate, brand, model, color, marbeteCode }].
    // opts: { fase ('' = todas, NO_FASE = sin fase, o una fase), show ('all' = todos, 'with' = solo con vehiculo, 'without' =
    //   solo sin vehiculo), order ('unit' | 'name') }.
    // Devuelve { groups: [{ fase, rows: [{ resident, vehicle (o null), n }], residents, withVehicle, vehicles, without, withCode }],
    //   totals: { groups, residents, withVehicle, vehicles, without, withCode }, fases (las que existen), withoutFase, orphans }.
    // `n` es el numero de la fila dentro de su fase (1, 2, 3...).
    function marbetesList(residents, vehicles, opts) {
        const options = opts || {};
        const text = (v) => String(v == null ? '' : v).trim();
        const faseOf = (r) => text(r.fase);
        const wantFase = String(options.fase || '');
        const show = options.show === 'with' || options.show === 'without' ? options.show : 'all';
        const all = (residents || []).filter((r) => r && r.id !== undefined && r.id !== null && r.id !== '');
        const fases = Array.from(new Set(all.map(faseOf).filter(Boolean))).sort(collator);
        const withoutFase = all.filter((r) => !faseOf(r)).length;

        const known = new Set(all.map((r) => String(r.id)));
        const byOwner = new Map();
        let orphans = 0;
        (vehicles || []).forEach((v) => {
            if (!v || v.userId === undefined || v.userId === null || v.userId === '') return;
            const owner = String(v.userId);
            if (!known.has(owner)) { orphans++; return; }
            if (!byOwner.has(owner)) byOwner.set(owner, []);
            byOwner.get(owner).push({
                id: text(v.id), plate: text(v.plate).toUpperCase(), brand: text(v.brand), model: text(v.model),
                color: text(v.color), code: text(v.marbeteCode)
            });
        });
        byOwner.forEach((list) => list.sort((a, b) => collator(a.plate, b.plate) || collator(a.id, b.id)));

        const byUnit = (a, b) => collator(text(a.unit), text(b.unit)) || collator(text(a.name), text(b.name));
        const byName = (a, b) => collator(text(a.name), text(b.name)) || collator(text(a.unit), text(b.unit));
        const groupsMap = new Map();
        all.forEach((r) => {
            const f = faseOf(r);
            if (wantFase === NO_FASE ? f : (wantFase && f !== wantFase)) return;
            const own = byOwner.get(String(r.id)) || [];
            if (show === 'with' && !own.length) return;
            if (show === 'without' && own.length) return;
            if (!groupsMap.has(f)) groupsMap.set(f, []);
            groupsMap.get(f).push(r);
        });
        // Las fases en orden natural y "Sin fase" (la clave vacia) al final
        const keys = Array.from(groupsMap.keys()).sort((a, b) => (a === '' ? 1 : 0) - (b === '' ? 1 : 0) || collator(a, b));
        const groups = keys.map((f) => {
            const list = groupsMap.get(f).sort(options.order === 'name' ? byName : byUnit);
            const rows = [];
            let withVehicle = 0;
            let withCode = 0;
            list.forEach((r) => {
                const own = byOwner.get(String(r.id)) || [];
                if (!own.length) { rows.push({ resident: r, vehicle: null, n: rows.length + 1 }); return; }
                withVehicle++;
                own.forEach((v) => { if (v.code) withCode++; rows.push({ resident: r, vehicle: v, n: rows.length + 1 }); });
            });
            const vehiclesCount = rows.filter((x) => x.vehicle).length;
            return { fase: f, rows, residents: list.length, withVehicle, vehicles: vehiclesCount, without: list.length - withVehicle, withCode };
        });
        const sum = (key) => groups.reduce((a, g) => a + g[key], 0);
        return {
            groups,
            totals: { groups: groups.length, residents: sum('residents'), withVehicle: sum('withVehicle'), vehicles: sum('vehicles'), without: sum('without'), withCode: sum('withCode') },
            fases, withoutFase, orphans
        };
    }

    // ─── Visitas autorizadas por residente (pedido del usuario el 2026-11-24) ───
    // Cada pase de visita de SISDEL (coleccion visitas) que vale algun dia del rango [from, to]: un pase de un dia, su dia
    // (visitDate); un acceso temporal, de visitDate a endDate. Va con el vecino que lo autorizo (userId; si ya no esta en
    // Residentes, con la casa del pase). El estado sale de lo que anoto la garita: ingreso (enteredAt) y salida (exitedAt, solo si
    // es despues del ingreso; un acceso temporal guarda el ultimo ingreso y la ultima salida). Las horas van en hora de Guatemala.
    const GT_OFFSET_MS = -6 * 3600 * 1000; // Guatemala no cambia de horario
    const pad2 = (n) => String(n).padStart(2, '0');
    const validDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
    const dayLabel = (ymd) => (validDay(ymd) ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : '');
    function hourLabel(hm) {
        const m = /^(\d{1,2}):(\d{2})/.exec(String(hm || ''));
        if (!m || Number(m[1]) > 23) return '';
        const h = Number(m[1]);
        return `${h % 12 || 12}:${m[2]} ${h >= 12 ? 'p. m.' : 'a. m.'}`;
    }
    // Un instante (ISO, milisegundos o un Timestamp de Firestore) en hora de Guatemala: { day, time, ms }
    function localStamp(value) {
        let ms = NaN;
        if (value && typeof value.toDate === 'function') ms = value.toDate().getTime();
        else if (typeof value === 'number') ms = value;
        else if (value) ms = Date.parse(value);
        if (!Number.isFinite(ms)) return null;
        const d = new Date(ms + GT_OFFSET_MS);
        return { day: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`, time: `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`, ms };
    }
    const stampLabel = (st) => (st ? `${dayLabel(st.day)} ${hourLabel(st.time)}` : '');
    const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
    function stayLabel(minutes) {
        if (!(minutes >= 0)) return '';
        if (minutes < 60) return `${minutes} min`;
        const h = Math.floor(minutes / 60);
        const m = minutes % 60;
        if (h < 48) return m ? `${h} h ${m} min` : `${h} h`;
        const d = Math.floor(h / 24);
        return `${d} días${h % 24 ? ` ${h % 24} h` : ''}`;
    }
    const VISIT_STATUS = { dentro: 'Dentro', salio: 'Salió', por_llegar: 'Por llegar', no_llego: 'No llegó' };
    const VISIT_ORDERS = ['unit', 'name', 'date', 'visitor'];
    const VISIT_SHOW = { all: null, entered: ['dentro', 'salio'], inside: ['dentro'], pending: ['por_llegar'], noshow: ['no_llego'] };

    // visits: los pases tal como los entrega finanzas.html; residents: los de OIKOS (id, name, unit, fase).
    // opts: { from, to, today ('AAAA-MM-DD'), order: 'unit' | 'name' | 'date' | 'visitor', recent (las fechas mas nuevas primero),
    // show: 'all' | 'entered' | 'inside' | 'pending' | 'noshow' }. Con order 'unit' o 'name' van agrupados por vecino (groups).
    function visitsReport(visits, residents, opts) {
        const o = opts || {};
        const text = (v) => String(v == null ? '' : v).trim();
        const from = validDay(o.from) ? o.from : '0000-01-01';
        const to = validDay(o.to) ? o.to : '9999-12-31';
        const today = validDay(o.today) ? o.today : to;
        const order = VISIT_ORDERS.includes(o.order) ? o.order : 'unit';
        const recent = o.recent !== false;
        const wanted = VISIT_SHOW[o.show] || null;
        const known = new Map((residents || []).filter((r) => r && r.id !== undefined && r.id !== null && r.id !== '').map((r) => [String(r.id), r]));

        const items = [];
        (visits || []).forEach((v) => {
            if (!v || !validDay(v.visitDate)) return;
            const temporal = v.visitType === 'temporal' && validDay(v.endDate) && v.endDate >= v.visitDate;
            const day = v.visitDate;
            const endDay = temporal ? v.endDate : day;
            if (endDay < from || day > to) return;
            const entered = localStamp(v.enteredAt);
            let exited = localStamp(v.exitedAt);
            if (exited && (!entered || exited.ms < entered.ms)) exited = null;
            const status = entered ? (exited ? 'salio' : 'dentro') : (today <= endDay ? 'por_llegar' : 'no_llego');
            const owner = String(v.userId || '');
            const r = known.get(owner);
            const resident = r
                ? { id: owner, name: text(r.name), unit: text(r.unit), fase: text(r.fase), known: true }
                : { id: owner, name: 'Vecino que ya no está en Residentes', unit: text(v.casa), fase: '', known: false };
            const days = daysBetween(day, endDay) + 1;
            items.push({
                id: text(v.id), resident, visitor: text(v.visitorName), plate: text(v.vehiclePlate).toUpperCase(), day, endDay,
                // Desde el 2026-12-02 el vecino anota el color del vehiculo, si viene a pie y cuantas personas lo acompanan (null en los de antes)
                color: text(v.vehicleColor), onFoot: v.aPie === true, companions: Number.isInteger(v.acompanantes) && v.acompanantes >= 0 ? v.acompanantes : null,
                time: /^\d{1,2}:\d{2}/.test(text(v.visitTime)) ? text(v.visitTime).slice(0, 5) : '', temporal, days,
                authorized: temporal ? `${days} días (${dayLabel(day).slice(0, 5)} al ${dayLabel(endDay)})` : 'Un día (una entrada)',
                entered, exited, stay: entered && exited ? Math.round((exited.ms - entered.ms) / 60000) : null, status,
                created: localStamp(v.createdAt)
            });
        });
        const all = items;
        const shown = wanted ? all.filter((x) => wanted.includes(x.status)) : all;
        const dateKey = (x) => `${x.day} ${x.time || '99:99'} ${x.created ? x.created.ms : 0}`;
        const byDate = (a, b) => (recent ? -1 : 1) * (dateKey(a) < dateKey(b) ? -1 : dateKey(a) > dateKey(b) ? 1 : 0) || collator(a.visitor, b.visitor) || collator(a.id, b.id);
        const residentCmp = order === 'name'
            ? (a, b) => collator(a.name, b.name) || collator(a.unit, b.unit) || collator(a.id, b.id)
            : (a, b) => collator(a.unit, b.unit) || collator(a.name, b.name) || collator(a.id, b.id);
        let rows;
        const groups = [];
        if (order === 'unit' || order === 'name') {
            const map = new Map();
            shown.forEach((x) => { if (!map.has(x.resident.id)) map.set(x.resident.id, { resident: x.resident, rows: [] }); map.get(x.resident.id).rows.push(x); });
            [...map.values()].sort((a, b) => residentCmp(a.resident, b.resident)).forEach((g) => {
                g.rows.sort(byDate);
                g.entered = g.rows.filter((x) => x.entered).length;
                g.inside = g.rows.filter((x) => x.status === 'dentro').length;
                g.noShow = g.rows.filter((x) => x.status === 'no_llego').length;
                groups.push(g);
            });
            rows = groups.flatMap((g) => g.rows);
        } else if (order === 'visitor') {
            rows = shown.slice().sort((a, b) => collator(a.visitor, b.visitor) || byDate(a, b));
        } else {
            rows = shown.slice().sort(byDate);
        }
        const count = (list, st) => list.filter((x) => x.status === st).length;
        return {
            rows, groups, grouped: groups.length > 0 || order === 'unit' || order === 'name',
            totals: {
                visits: rows.length, residents: new Set(rows.map((x) => x.resident.id)).size,
                entered: rows.filter((x) => x.entered).length, inside: count(rows, 'dentro'), out: count(rows, 'salio'),
                pending: count(rows, 'por_llegar'), noShow: count(rows, 'no_llego'), temporal: rows.filter((x) => x.temporal).length
            },
            all: all.length
        };
    }

    // Texto de una celda que puede traer HTML (p. ej. el boton del No. de documento)
    function plain(value) {
        if (value === null || value === undefined) return '';
        const text = String(value);
        if (text.indexOf('<') < 0 && text.indexOf('&') < 0) return text.trim();
        return text.replace(/<[^>]*>/g, '')
            .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
            .trim();
    }

    // Monto con formato de OIKOS ('Q1,234.50', 'Q-50.00', '$0.00') o cantidad ('12') -> numero; null si no es un monto
    // (un texto como 'Lote 5' no lo es: el simbolo de la moneda tiene a lo mas tres letras)
    function moneyValue(value) {
        if (typeof value === 'number') return Number.isFinite(value) ? value : null;
        const match = /^(-?)\s*[^\d\s.,-]{0,3}\s*(-?)(\d[\d,]*(?:\.\d+)?)$/.exec(plain(value));
        if (!match) return null;
        const number = Number(match[3].replace(/,/g, ''));
        if (!Number.isFinite(number)) return null;
        return match[1] === '-' || match[2] === '-' ? -number : number;
    }

    // Totales por hoja de un reporte en PDF (pedido del usuario el 2026-12-13 con el Estado de cuenta general de Delco II: "todas
    // las hojas tienen el mismo total y no debe ser asi, tiene que mostrar solo el total de esa hoja y en la ultima hoja el total de
    // todo el reporte"). pageTotalModes dice que hace cada columna de montos con el total del reporte, comprobandolo con sus filas:
    // 'sum' si el total es la suma de las filas (ingresos, egresos, lo que deben) y 'last' si es el ultimo valor (un saldo que se
    // acumula); las demas columnas no llevan total por hoja. Las filas de subtotal (kind 'subtotal', el total de un ano) no se suman.
    function pageTotalModes(d) {
        const modes = {};
        const totals = (d && d.totals) || [];
        const meta = (d && d.rowsMeta) || [];
        const rows = ((d && d.rows) || []).filter((row, r) => !(meta[r] && meta[r].kind === 'subtotal'));
        ((d && d.numericCols) || []).forEach((i) => {
            const total = moneyValue(totals[i]);
            if (total === null) return;
            const values = rows.map((row) => moneyValue(row[i])).filter((v) => v !== null);
            if (!values.length) return;
            const cents = (v) => Math.round(v * 100);
            if (cents(values.reduce((a, v) => a + v, 0)) === cents(total)) modes[i] = 'sum';
            else if (cents(values[values.length - 1]) === cents(total)) modes[i] = 'last';
        });
        return modes;
    }
    // rowPage[r] = la hoja en que quedo la fila r. Devuelve una entrada por hoja que tiene filas: { page, values: { columna: numero } }
    // (la suma de sus filas, 0 si no tiene ninguna, o, en una columna 'last', el ultimo valor de esa hoja)
    function pageTotals(d, rowPage, modes) {
        const m = modes || pageTotalModes(d);
        const meta = (d && d.rowsMeta) || [];
        const byPage = new Map();
        ((d && d.rows) || []).forEach((row, r) => {
            const page = rowPage && rowPage[r];
            if (!page) return;
            if (!byPage.has(page)) {
                const start = {};
                Object.keys(m).forEach((key) => { if (m[key] === 'sum') start[key] = 0; });
                byPage.set(page, start);
            }
            const values = byPage.get(page);
            if (meta[r] && meta[r].kind === 'subtotal') return;
            Object.keys(m).forEach((key) => {
                const v = moneyValue(row[key]);
                if (v === null) return;
                if (m[key] === 'sum') values[key] = Math.round(((values[key] || 0) + v) * 100) / 100;
                else values[key] = v;
            });
        });
        // Un saldo que no cambia en una hoja (sin filas con saldo) sigue siendo el de la hoja anterior
        const prev = {};
        return [...byPage.keys()].sort((a, b) => a - b).map((page) => {
            const values = byPage.get(page);
            Object.keys(m).forEach((key) => { if (m[key] === 'last' && values[key] === undefined && prev[key] !== undefined) values[key] = prev[key]; });
            Object.assign(prev, values);
            return { page, values };
        });
    }

    function slug(text) {
        return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    }

    // Estilos del Excel de reportes-export.js para las celdas de color del mapa de pagos
    const STATUS_STYLE = { owed: 4, paid: 5, warn: 6 };   // 'pending' (cuota en su plazo) va sin relleno; 'warn' es el amarillo del semaforo del presupuesto

    // report: { title, summary, notice, headers, rows, rowsMeta, totals, numericCols, cellStatus, compact }.
    // cellStatus[fila][columna] = 'owed' | 'paid' | 'pending' | 'none' pinta la celda en el Excel (rojo, verde, amarillo).
    // compact = { headers, rows, numericCols }: version corta para WhatsApp (el mapa de pagos tiene demasiadas columnas).
    // opts: { condoName, at, excel }
    function exportModel(fullReport, opts) {
        const options = opts || {};
        const report = !options.excel && fullReport.compact ? { ...fullReport, ...fullReport.compact, rowsMeta: [], cellStatus: null } : fullReport;
        const numeric = new Set(report.numericCols || []);
        const meta = report.rowsMeta || [];
        const status = report.cellStatus || [];
        const at = options.at || new Date();
        const cell = (value, index, bold, fill) => {
            const text = plain(value);
            let out = text;
            if (options.excel && numeric.has(index)) {
                const number = moneyValue(text);
                if (number !== null) out = number;
            }
            if (options.excel && fill) return { v: out, s: fill };
            // La negrita solo existe en el Excel: en WhatsApp una celda con estilo salia "[object Object]" (2026-11-24: el nombre del
            // vecino del Listado de morosidad y de la Impresion de marbetes)
            return bold && options.excel ? { v: out, s: 1 } : out;
        };
        // emphasisCols (p. ej. el nombre del vecino): en negrita en el Excel
        const bold = new Set(report.emphasisCols || []);
        const rows = (report.rows || []).map((row, r) => row.map((value, i) => cell(value, i, !!(meta[r] && meta[r].kind === 'subtotal') || bold.has(i), STATUS_STYLE[(status[r] || [])[i]])));
        const totals = report.totals ? report.totals.map((value, i) => cell(value, i, true)) : null;
        if (totals && options.excel) rows.push(totals);
        // Las cifras grandes del reporte (highlights: en mora, lo que deben, la mora...) van primero como indicadores
        const kpis = [];
        (report.highlights || []).forEach((h) => {
            const text = plain(h.label);
            const number = moneyValue(h.value);
            kpis.push({ label: text.charAt(0).toUpperCase() + text.slice(1), value: options.excel && number !== null ? number : plain(h.value) });
        });
        // Los totales van tambien como cifras de resumen: en WhatsApp se ven aunque la tabla se recorte (salvo que las
        // cifras grandes ya los digan: kpisFromTotals false)
        if (report.totals && report.kpisFromTotals !== false) {
            report.totals.forEach((value, i) => {
                if (i === 0 || !numeric.has(i) || plain(value) === '') return;
                const header = plain((report.headers || [])[i]);
                const label = /^total\b/i.test(header) ? header : `Total ${header.toLowerCase()}`;
                const number = moneyValue(value);
                kpis.push({ label, value: options.excel && number !== null ? number : plain(value) });
            });
        }
        const day = at instanceof Date && !Number.isNaN(at.getTime())
            ? `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
            : '';
        return {
            title: plain(report.title) || 'Reporte',
            // El aviso (p. ej. que no hay pagos ni gastos en el periodo) tambien va al Excel y a WhatsApp
            subtitle: [plain(report.summary), plain(report.notice)].filter(Boolean).join(' · '),
            condoName: options.condoName || '',
            at,
            kpis,
            // SISDEL (2026-12-22): las tablas de resumen al final del reporte (extraTables; p. ej. cuantos vecinos deben cada mes):
            // en el Excel, una hoja cada una (montos como numeros); en WhatsApp, despues de la tabla, con su fila de total
            tables: [{ title: '', headers: (report.headers || []).map(plain), rows, numeric: [] }].concat((fullReport.extraTables || []).map((t) => {
                const num = new Set(t.numericCols || []);
                const conv = (value, i, strong) => {
                    const text = plain(value);
                    let out = text;
                    if (options.excel && num.has(i)) { const n = moneyValue(text); if (n !== null) out = n; }
                    return strong && options.excel ? { v: out, s: 1 } : out;
                };
                const body = (t.rows || []).map((r) => r.map((v, i) => conv(v, i)));
                if (t.totals) body.push(t.totals.map((v, i) => conv(v, i, true)));
                return { title: plain(t.title), headers: (t.headers || []).map(plain), rows: body, numeric: [] };
            })),
            fileName: slug([report.title, options.condoName, day].filter(Boolean).join(' ')) || 'reporte'
        };
    }

    // ── Saldo a favor: a que cuotas se aplica (pedido del usuario el 2026-11-18) ──
    // Un pago de mas no se devuelve ni se pierde: queda como saldo a favor del residente y el sistema lo aplica SOLO a las
    // cuotas que se carguen despues (el saldo del libro de OIKOS, el motor de mora y el servidor lo descuentan en cuanto la
    // cuota existe: esa cuota no queda pendiente, no genera mora y el residente no sale moroso). creditCoverage solo dice a
    // que meses llega, para que quien cobra y el residente lo vean: desde `firstPeriod` (el primer mes que todavia no tiene su
    // cuota cargada), una cuota de `monthlyFee` por mes, en centavos.
    // { credit, monthlyFee, firstPeriod, fullMonths, lastFull, partial: { period, amount } | null,
    //   months: [{ period, amount, full }] (a lo mas MAX_MONTHS), text, until }
    //   text  'cubre las cuotas de diciembre de 2026 y enero de 2027' (o 'se aplica solo a sus próximas cuotas y cargos'
    //         sin cuota mensual o sin mes de inicio)
    //   until 'hasta Ene 2027' / 'parte de Dic 2026': la version corta para la lista de Residentes
    // opts: { money: (monto) => texto } (formatMoney de OIKOS; por defecto 'Q1,234.50')
    const MONTHS_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const monthLong = (period) => `${MONTHS_LONG[Number(period.slice(5, 7)) - 1]} de ${period.slice(0, 4)}`;
    // El mes que queda `n` meses despues de `key` ('AAAA-MM')
    function addMonths(key, n) {
        const index = Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1 + n;
        return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
    }
    const defaultMoney = (value) => `Q${value.toFixed(2).replace(/\d(?=(\d{3})+\.)/g, '$&,')}`;
    function creditCoverage(credit, monthlyFee, firstPeriod, opts) {
        const options = opts || {};
        const money = typeof options.money === 'function' ? options.money : defaultMoney;
        const c = Math.max(0, cents(credit));
        const fee = Math.max(0, cents(monthlyFee));
        const first = validMonth(String(firstPeriod || '')) ? String(firstPeriod) : null;
        const out = { credit: fromCents(c), monthlyFee: fromCents(fee), firstPeriod: first, fullMonths: 0, lastFull: null, partial: null, months: [], text: '', until: '' };
        if (!c) return out;
        if (!fee || !first) {
            out.text = 'se aplica solo a sus próximas cuotas y cargos';
            return out;
        }
        const full = Math.floor(c / fee);
        const rest = c - full * fee;
        out.fullMonths = full;
        for (let i = 0; i < full && out.months.length < MAX_MONTHS; i++) out.months.push({ period: addMonths(first, i), amount: fromCents(fee), full: true });
        if (full) out.lastFull = addMonths(first, full - 1);
        if (rest > 0) {
            out.partial = { period: addMonths(first, full), amount: fromCents(rest) };
            if (out.months.length < MAX_MONTHS) out.months.push({ period: out.partial.period, amount: out.partial.amount, full: false });
        }
        if (full === 0) out.text = `cubre ${money(fromCents(rest))} de la cuota de ${monthLong(first)} (${money(fromCents(fee))})`;
        else if (full === 1) out.text = `cubre la cuota de ${monthLong(first)}`;
        else if (full === 2) out.text = `cubre las cuotas de ${monthLong(first)} y ${monthLong(out.lastFull)}`;
        else out.text = `cubre las cuotas de ${monthLong(first)} a ${monthLong(out.lastFull)} (${full} meses)`;
        if (full > 0 && rest > 0) out.text += `${full === 1 ? ' y' : ', y'} ${money(fromCents(rest))} de la de ${monthLong(out.partial.period)}`;
        out.until = full > 0 ? `hasta ${periodLabel(out.lastFull)}` : `parte de ${periodLabel(first)}`;
        return out;
    }

    // ─── Historial de pagos de un residente: su KARDEX (pedido del usuario el 2026-12-04: "un reporte historial de pagos, es decir
    // un kardex de todos sus cargos y pagos en algun periodo, eso por residente") ───
    // Cada movimiento del residente del periodo, del mas viejo al mas nuevo, con lo que suma (cargo) o resta (abono) y el SALDO que
    // debe despues de cada uno (positivo = debe; negativo = saldo a favor). Empieza con el saldo anterior al periodo (lo de antes
    // de `from`) y termina con el saldo al cierre: asi cuadra con el libro de su estado de cuenta. Cuenta lo mismo que ese libro:
    // pagos (tambien el saldo a favor inicial y una actualizacion de saldo que baja lo que debe), cuotas y cargos (tambien la mora
    // fija de una carga y una actualizacion que sube lo que debe) y un egreso a su nombre; un descuento de mora no es un movimiento
    // del libro (baja la mora, que se calcula a la fecha) y no entra. Un movimiento ANULADO no suma: sale solo con includeDeleted,
    // marcado, con su motivo y sin saldo.
    // opts: { from, to (AAAA-MM-DD; en blanco = sin limite), dayKey (iso -> AAAA-MM-DD, el dia local de OIKOS), includeDeleted }
    function paymentHistory(txs, residentId, opts) {
        const options = opts || {};
        const dayOf = dayKeyOf(options);
        const from = validDay(options.from) ? options.from : '';
        const to = validDay(options.to) ? options.to : '';
        const id = String(residentId == null ? '' : residentId);
        const mine = (txs || []).filter((t) => t && String(t.resiId == null ? '' : t.resiId) === id && id !== ''
            && (t.type === 'income' || t.type === 'charge' || t.type === 'expense'));
        const effect = (t) => (t.type === 'income' ? -cents(t.amount) : cents(t.amount));   // en centavos: + sube lo que debe
        const kindOf = (t) => {
            if (t.saldoAjuste === true) return t.type === 'income' ? 'ajuste_baja' : 'ajuste_sube';
            if (t.type === 'income') return t.openingCredit === true ? 'saldo_inicial' : 'pago';
            if (t.type === 'expense') return 'egreso';
            if (t.moraFixed) return 'mora';
            return t.kind === 'fee' || t.period ? 'cuota' : 'cargo';
        };
        let opening = 0;
        const inRange = [];
        mine.forEach((t) => {
            const day = dayOf(t.date);
            if (from && day < from) { if (!t.deleted) opening += effect(t); return; }
            if (to && day > to) return;
            if (t.deleted && !options.includeDeleted) return;
            inRange.push({ t, day });
        });
        // Del mas viejo al mas nuevo; el mismo dia, en el orden en que se registraron
        inRange.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)
            || String(a.t.date || '').localeCompare(String(b.t.date || ''))
            || String(a.t.created_at || '').localeCompare(String(b.t.created_at || '')));
        let running = opening;
        let charges = 0;
        let payments = 0;
        let annulled = 0;
        const months = new Map();
        const rows = inRange.map(({ t, day }) => {
            const value = effect(t);
            const dead = !!t.deleted;
            if (dead) annulled++;
            else {
                running += value;
                if (value >= 0) charges += value; else payments -= value;
                const m = monthOf(day);
                const sums = months.get(m) || { charges: 0, payments: 0 };
                if (value >= 0) sums.charges += value; else sums.payments -= value;
                months.set(m, sums);
            }
            return {
                id: t.id, day, kind: kindOf(t), concept: String(t.concept || ''), receiptNum: String(t.receiptNum || ''), docNum: String(t.docNum || ''),
                charge: value >= 0 ? fromCents(value) : 0, payment: value < 0 ? fromCents(-value) : 0,
                balance: dead ? null : fromCents(running), deleted: dead, deletedReason: String(t.deleted_reason || ''), deletedBy: String(t.deleted_by_name || '')
            };
        });
        return {
            residentId: id, from, to,
            opening: fromCents(opening), rows,
            totals: { charges: fromCents(charges), payments: fromCents(payments), closing: fromCents(running), count: rows.length - annulled, annulled },
            months: Array.from(months.keys()).sort().map((key) => ({ key, label: periodLabel(key), charges: fromCents(months.get(key).charges), payments: fromCents(months.get(key).payments) }))
        };
    }
    // ── Control de recibos (2026-12-09) ──
    // Cada pago y cada gasto de OIKOS lleva un numero de recibo correlativo (ER0187: las letras son del nombre, el numero es
    // el correlativo del condominio; lo lleva settings.receiptCounter). Un numero que el contador ya paso y que no tiene
    // ningun movimiento es un pago o un gasto que se numero y NO se guardo (asi se detectaron los dos que se perdieron a
    // medianoche). Aqui se cruzan los numeros con los movimientos (tambien los anulados), con el registro de intentos de la
    // nube (finanzas_intentos: lo que se intento guardar, quien y cuando) y con las revisiones (un numero ya revisado, con
    // su nota, deja de avisar). No modifica nada.
    //   txs: movimientos crudos (con anulados); opts: { counter, attempts, reviews, now (ms), graceMs }
    function receiptNumber(ref) {
        const m = /(\d{4,})$/.exec(String(ref || ''));
        return m ? parseInt(m[1], 10) : 0;
    }
    function receiptControl(txs, opts) {
        const o = opts || {};
        const now = Number.isFinite(o.now) ? o.now : Date.now();
        const grace = Number.isFinite(o.graceMs) ? o.graceMs : 15 * 60 * 1000;   // (2026-12-10: antes 3 minutos)
        const byNumber = new Map();
        const ids = new Set();
        (txs || []).forEach((t) => {
            if (!t) return;
            if (t.id !== undefined && t.id !== null) ids.add(String(t.id));
            if (t.type !== 'income' && t.type !== 'expense') return;
            const n = receiptNumber(t.receiptNum);
            if (!n) return;
            if (!byNumber.has(n)) byNumber.set(n, []);
            byNumber.get(n).push(t);
        });
        const stampOf = (t) => String((t && (t.created_at || t.date)) || '');
        const brief = (t) => (t ? { id: String(t.id), ref: String(t.receiptNum || ''), type: t.type, amount: Number(t.amount) || 0, resiId: t.resiId ? String(t.resiId) : '', concept: String(t.concept || ''), docNum: String(t.docNum || ''), at: stampOf(t), deleted: !!t.deleted } : null);
        const attemptsByNumber = new Map();
        const attempts = (o.attempts || []).filter((a) => a && a.kind !== 'revision' && a.id !== undefined && a.id !== null);
        attempts.forEach((a) => { const n = receiptNumber(a.receiptNum); if (n && !attemptsByNumber.has(n)) attemptsByNumber.set(n, a); });
        const reviews = new Map();
        (o.reviews || []).forEach((r) => { const n = parseInt(r && r.n, 10); if (n > 0) reviews.set(n, r); });
        // SE CORRIGE SOLO (2026-12-10, pedido del usuario: "esos errores se deben corregir en automatico, no mostrarlos"): un
        // intento que no llego a ser movimiento, pero cuyo dinero SI quedo registrado en otro pago o gasto, no es un recibo
        // perdido: el numero se gasto en un intento y el mismo pago entro con otro numero (asi fueron el 187 de Delco II y el
        // 74 de La Perla). Cuenta como corregido (no avisa) si hay otro movimiento vivo del mismo tipo (de un pago, del mismo
        // residente) con la MISMA boleta (en cualquier momento: ya estaba registrada), o con una boleta parecida (una le
        // agrega cifras a la otra: la costumbre de cambiar el numero para que el sistema la acepte) o el mismo monto, sin que
        // las dos boletas digan cosas distintas, registrado desde un minuto antes hasta 7 dias despues del intento (de un
        // gasto, ademas con la misma categoria si no es la misma boleta). Cada movimiento explica un solo intento, el mas viejo.
        const docKey = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
        const money = (txs || []).filter((t) => t && !t.deleted && (t.type === 'income' || t.type === 'expense'));
        const used = new Set();
        function redoneOf(a) {
            if (!a || (a.type !== 'income' && a.type !== 'expense')) return null;
            const at = Date.parse(a.at || a.date || '');
            const doc = docKey(a.docNum);
            const amount = cents(a.amount);
            let best = null, bestRank = 0, bestAt = Infinity;
            money.forEach((t) => {
                const id = String(t.id);
                if (used.has(id) || id === String(a.id) || t.type !== a.type) return;
                if (a.type === 'income' && String(t.resiId || '') !== String(a.resiId || '')) return;
                const tDoc = docKey(t.docKey || t.docNum);
                const tAt = Date.parse(t.created_at || t.date || '');
                const inWindow = !Number.isFinite(at) || (Number.isFinite(tAt) && tAt >= at - 60000 && tAt <= at + 7 * 86400000);
                let rank = 0;
                if (doc && tDoc && doc === tDoc) rank = 3;
                else if (inWindow && doc.length >= 4 && tDoc.length >= 4 && (tDoc.startsWith(doc) || doc.startsWith(tDoc))) rank = 2;
                else if (inWindow && cents(t.amount) === amount && !(doc && tDoc) && (a.type === 'income' || String(t.concept || '').trim().toLowerCase() === String(a.concept || '').trim().toLowerCase())) rank = 1;
                if (!rank) return;
                const when = Number.isFinite(tAt) ? Math.abs(tAt - (Number.isFinite(at) ? at : tAt)) : Infinity;
                if (rank > bestRank || (rank === bestRank && when < bestAt)) { best = t; bestRank = rank; bestAt = when; }
            });
            if (best) used.add(String(best.id));
            return best ? { tx: brief(best), how: bestRank === 3 ? 'misma-boleta' : bestRank === 2 ? 'boleta-parecida' : 'mismo-monto' } : null;
        }
        const redone = new Map();
        attempts.slice().sort((x, y) => String(x.at || '').localeCompare(String(y.at || ''))).forEach((a) => {
            if (ids.has(String(a.id))) return;
            const fix = redoneOf(a);
            if (fix) redone.set(String(a.id), fix);
        });
        const numbers = Array.from(byNumber.keys());
        const top = Math.max(parseInt(o.counter, 10) || 0, numbers.length ? Math.max.apply(null, numbers) : 0);
        const rows = [];
        const missing = [];
        const repeated = [];
        const jumps = [];
        const counts = { issued: top, registered: 0, annulled: 0, missing: 0, reviewed: 0, fixed: 0, repeated: 0, skipped: 0 };
        const fixed = [];
        // Mas de `maxRun` numeros SEGUIDOS sin movimiento no son recibos perdidos: la numeracion salto (una carga con sus
        // propias referencias, un numero escrito a mano). Se cuentan aparte y no avisan; los que tengan un intento anotado
        // o una revision si salen uno por uno.
        const maxRun = Number.isFinite(o.maxRun) ? o.maxRun : 25;
        let n = 1;
        while (n <= top) {
            const list = byNumber.get(n);
            if (list) {
                const alive = list.filter((t) => !t.deleted);
                if (list.length > 1) { counts.repeated++; repeated.push({ n, items: list.map(brief) }); }
                if (alive.length) counts.registered++; else counts.annulled++;
                rows.push({ n, state: alive.length ? 'registrado' : 'anulado', tx: brief(alive[0] || list[0]), count: list.length });
                n++;
                continue;
            }
            // Un tramo de numeros seguidos sin movimiento: entre que recibos esta (el anterior y el siguiente con movimiento)
            let end = n;
            while (end + 1 <= top && !byNumber.has(end + 1)) end++;
            const before = n > 1 ? brief(byNumber.get(n - 1)[0]) : null;
            const after = end < top ? brief(byNumber.get(end + 1)[0]) : null;
            const jump = end - n + 1 > maxRun;
            let folded = 0;
            for (let k = n; k <= end; k++) {
                const review = reviews.get(k) || null;
                const attempt = attemptsByNumber.get(k) || null;
                if (jump && !review && !attempt) { folded++; continue; }
                const fix = !review && attempt ? redone.get(String(attempt.id)) || null : null;
                const row = { n: k, state: review ? 'revisado' : fix ? 'corregido' : 'falta', attempt, review, before, after };
                if (fix) row.fix = fix;
                if (review) counts.reviewed++;
                else if (fix) { counts.fixed++; fixed.push(row); }
                else { counts.missing++; missing.push(row); }
                rows.push(row);
            }
            if (folded) { jumps.push({ from: n, to: end, count: folded }); rows.push({ n, to: end, state: 'salto', count: folded }); counts.skipped += folded; }
            n = end + 1;
        }
        counts.issued = top - counts.skipped;
        rows.sort((a, b) => a.n - b.n || (a.state === 'salto' ? -1 : b.state === 'salto' ? 1 : 0));
        // Intentos que nunca llegaron a ser un movimiento y cuyo numero SI existe (lo tomo otro pago) o no tienen numero
        const lost = attempts.filter((a) => {
            if (ids.has(String(a.id))) return false;
            const n = receiptNumber(a.receiptNum);
            if (n && !byNumber.has(n) && n <= top) return false;          // el que falta ya esta en `missing` (o corregido)
            if (n && reviews.has(n)) return false;
            const fix = redone.get(String(a.id));
            if (fix) { counts.fixed++; fixed.push({ n: n || null, state: 'corregido', attempt: a, fix }); return false; }
            const at = Date.parse(a.at || '');
            return !(Number.isFinite(at) && now - at < grace);            // recien hecho: todavia puede estar subiendo
        });
        return { top, rows, missing, fixed, repeated, jumps, lostAttempts: lost, counts, alert: counts.missing + lost.length };
    }

    const HISTORY_KINDS = {
        pago: 'Pago', saldo_inicial: 'Saldo a favor inicial', ajuste_baja: 'Actualización de saldo (baja)', ajuste_sube: 'Actualización de saldo (sube)',
        cuota: 'Cuota', cargo: 'Cargo', mora: 'Mora', egreso: 'Egreso'
    };

    // ─── Ingresos y egresos anulados (pedido del usuario el 2026-12-04: "crear opcion para anular un ingreso o egreso..."; el
    // reporte es la mejora para control: quien anulo que, cuando y por que) ───
    // Cada pago o gasto de dinero ANULADO (no el saldo a favor inicial ni una actualizacion de saldo, que no son dinero) cuya
    // ANULACION cae en el periodo, de la mas reciente a la mas vieja. De cada uno: cuando y quien lo anulo, el tipo, la fecha del
    // movimiento, su comprobante y documento, el residente (de un pago) o la categoria (de un gasto), el monto, el motivo y cuantos
    // dias pasaron entre registrarlo y anularlo (anular mucho despues es lo que conviene revisar).
    // opts: { from, to (AAAA-MM-DD, sobre el dia de la anulacion), dayKey (iso -> dia local), residentName(id) -> texto, type ('income' | 'expense') }
    function annulledList(txs, opts) {
        const options = opts || {};
        const dayOf = dayKeyOf(options);
        const from = validDay(options.from) ? options.from : '';
        const to = validDay(options.to) ? options.to : '';
        const nameOf = typeof options.residentName === 'function' ? options.residentName : () => '';
        const rows = [];
        const totals = { income: { count: 0, amount: 0 }, expense: { count: 0, amount: 0 }, count: 0, amount: 0 };
        const people = new Map();
        const months = new Map();
        (txs || []).forEach((t) => {
            if (!t || t.deleted !== true || (t.type !== 'income' && t.type !== 'expense') || notCash(t) || t.saldoAjuste === true) return;
            if (options.type && t.type !== options.type) return;
            const at = String(t.deleted_at || t.updated_at || t.date || '');
            const day = dayOf(at);
            if (from && day < from) return;
            if (to && day > to) return;
            const amount = cents(t.amount);
            const created = Date.parse(t.created_at || t.date || '');
            const annulled = Date.parse(at);
            const days = Number.isFinite(created) && Number.isFinite(annulled) ? Math.max(0, Math.floor((annulled - created) / 86400000)) : null;
            const by = String(t.deleted_by_name || t.deleted_by || '');
            rows.push({
                id: t.id, type: t.type, at, day, by, movementDay: dayOf(t.date), receiptNum: String(t.receiptNum || ''), docNum: String(t.docNum || ''),
                who: t.type === 'income' ? String(nameOf(t.resiId) || (t.resiId ? 'Residente ' + t.resiId : '')) : String(t.concept || 'Sin categoría'),
                concept: String(t.concept || ''), amount: fromCents(amount), reason: String(t.deleted_reason || ''), days
            });
            const bucket = totals[t.type];
            bucket.count++; bucket.amount += amount;
            totals.count++; totals.amount += amount;
            const key = by || 'Sin dato';
            people.set(key, (people.get(key) || 0) + 1);
            const m = monthOf(day);
            const sums = months.get(m) || { income: 0, expense: 0 };
            sums[t.type] += amount;
            months.set(m, sums);
        });
        rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
        totals.income.amount = fromCents(totals.income.amount);
        totals.expense.amount = fromCents(totals.expense.amount);
        totals.amount = fromCents(totals.amount);
        return {
            from, to, rows, totals,
            people: Array.from(people.entries()).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
            months: Array.from(months.keys()).sort().map((key) => ({ key, label: periodLabel(key), income: fromCents(months.get(key).income), expense: fromCents(months.get(key).expense) }))
        };
    }
    // "el mismo día" / "1 día" / "12 días" (lo que paso entre registrar el movimiento y anularlo)
    const daysLabel = (days) => (days == null ? '' : days === 0 ? 'el mismo día' : days === 1 ? '1 día' : `${days} días`);

    // Reporte gerencial: correccion de saldos (pedido del usuario el 2026-12-22: "reporte gerencial ... correccion de saldos, con
    // columnas fecha, usuario, lote, monto anterior y monto ajustado, por periodo"). Cada Actualizacion de saldo (saldoAjuste) y, si
    // se pide, cada Descuento de mora: quien la hizo, el monto anterior (lo que debia el residente), el ajustado (lo que quedo
    // debiendo) y la diferencia. Los montos son lo que DEBE (con signo menos, saldo a favor), como el kardex. El periodo es el dia
    // de la correccion. Las anuladas se listan con quien, cuando y por que, pero no suman.
    // opts: { from, to, dayKey, kind: 'saldo' (por defecto) | 'mora' | 'all', annulled (true por defecto), user, residentOf(id)
    //         -> { unit, name }, keep(row) -> bool (la busqueda), order: 'recent' (por defecto) | 'old' | 'unit' | 'amount' }
    const CORRECTION_KINDS = { saldo: 'Actualización de saldo', mora: 'Descuento de mora' };
    // ─── MARBETE GENERAL (del propietario, sin placas; pedido del usuario el 2026-12-31: "el marbete se genera sin numero de placas de
    // vehiculos y al escanear el sistema mostrara solo un nombre y un apellido del propietario y numero de lote") ───
    // El codigo del QR: PRO y 9 letras o numeros al azar, sin los que se confunden (0/O, 1/I/L): mas de 26 billones de codigos
    var OWNER_CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    var OWNER_CODE_RE = /^PRO[A-HJKMNP-Z2-9]{9}$/;
    // Los nombres de pila mas comunes: con tres palabras ("Juan Carlos Pérez" o "Juan Pérez López") dice si la segunda es otro nombre
    var GIVEN_NAMES = ('ABEL ABRAHAM ADOLFO ADRIAN ADELA AIDA AMELIA ARACELY ARLETTE ASTRID AXEL AGUSTIN ALBERTO ALEJANDRA ALEJANDRO ALEXANDER ALFONSO ALFREDO ALICIA ALVARO AMALIA AMANDA ANA ANDREA ANDRES ANGEL ANGELA ANGELICA ANIBAL ANTONIA ANTONIO ARMANDO ARNOLDO ARTURO AUGUSTO AURA AURORA BEATRIZ BENJAMIN BERTA BLANCA BRENDA BRYAN CAMILA CARLOS CARMEN CAROLINA CATALINA CECILIA CELIA CESAR CLAUDIA CRISTIAN CRISTINA DANIEL DANIELA DARIO DAVID DIANA DIEGO DOLORES DORA EDGAR EDUARDO ELENA ELIAS ELISA ELIZABETH EMILIO ENRIQUE ERICK ERNESTO ESTEBAN ESTELA ESTUARDO EUGENIA EVA FABIOLA FEDERICO FELIPE FERNANDA FERNANDO FLOR FRANCISCO GABRIEL GABRIELA GERARDO GILBERTO GLADYS GLORIA GONZALO GRACIELA GUADALUPE GUILLERMO GUSTAVO HECTOR HELEN HERBERT HERNAN HILDA HUGO IGNACIO INES IRMA ISABEL ISMAEL IVAN JACQUELINE JAIME JAVIER JENNIFER JESSICA JESUS JOAQUIN JORGE JOSE JOSEFA JUAN JUANA JULIA JULIO KAREN KARLA LAURA LEONEL LETICIA LIDIA LILIAN LORENA LOURDES LUCIA LUIS LUISA LUZ MANUEL MANUELA MARCO MARCOS MARGARITA MARIA MARIANA MARIO MARLENE MARTA MARTHA MARTIN MAYRA MELVIN MIGUEL MILDRED MIRIAM MONICA NANCY NELSON NOEMI NORMA OLGA OMAR OSCAR OTTO PABLO PAOLA PATRICIA PAULA PEDRO RAFAEL RAMIRO RAMON RAQUEL RAUL REBECA REGINA RENE RICARDO ROBERTO RODRIGO ROLANDO ROSA ROSARIO RUBEN RUTH SALVADOR SANDRA SANTIAGO SARA SERGIO SILVIA SOFIA SONIA SUSANA TERESA TOMAS VALERIA VANESSA VERONICA VICENTE VICTOR VICTORIA VILMA VIRGINIA WALTER WENDY WILLIAM YESENIA YOLANDA ZOILA ELVIA ILEANA KARINA MARISOL HEIDY SHIRLEY GLENDA EVELYN ESTHER EMMA NOE OTONIEL ROMEO SAMUEL ULISES').split(' ');
    var NAME_PARTICLES = ['DE', 'DEL', 'LA', 'LAS', 'LOS'];
    var COMPANY_RE = /\b(S\.?\s?A\.?|SOCIEDAD|EMPRESA|EMPRESARIAL|UNION|ASOCIACION|CORPORACION|INVERSIONES|COMERCIAL|INMOBILIARIA|IGLESIA|LTDA|COOPERATIVA|FUNDACION|GRUPO|CONDOMINIO|INDUSTRIA|COMPAÑIA|CIA)\b/;
    function nameKey(v) { return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase(); }
    // "PÉREZ" -> "Pérez"; las particulas en minuscula salvo al principio ("de León")
    function titleWord(w, first) {
        var low = String(w).toLocaleLowerCase('es');
        if (!first && NAME_PARTICLES.indexOf(nameKey(w)) >= 0) return low;
        return low.replace(/(^|[-'])(\S)/g, function (_, a, b) { return a + b.toLocaleUpperCase('es'); });
    }
    // Un nombre y un apellido: "JUAN CARLOS PÉREZ LÓPEZ" -> "Juan Pérez". Con dos personas ("Juan Pérez y María López") la primera;
    // "Ana López de García" -> "Ana López" (el apellido de casada se deja fuera); "Juan de León Pérez" -> "Juan de León"; una empresa
    // ("Unión Empresarial, S.A.") queda con su nombre (hasta 4 palabras). Sin nombre, ''. Es un calculo: la administracion lo corrige
    // en la ventana del marbete si no sale bien
    function ownerShortName(full) {
        var text = String(full || '').replace(/\([^)]*\)/g, ' ').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (!text) return '';
        var cut = function (v) { return v.length > 40 ? v.slice(0, 40).trim() : v; };
        // Una empresa: como se escribio (en mayusculas, cada palabra con su inicial; las siglas como S.A. quedan igual)
        if (COMPANY_RE.test(nameKey(text))) {
            var caps = text === text.toLocaleUpperCase('es');
            return cut(text.split(' ').slice(0, 4).map(function (w) { return !caps || /\./.test(w) || /^(SA|CIA)$/.test(w) ? w : titleWord(w, true); }).join(' ').replace(/[,;]+$/, ''));
        }
        // Dos personas en el mismo nombre: la primera (si tiene nombre y apellido)
        var people = text.split(/\s+(?:y|e)\s+|\s*[\/,;&]\s*/i).map(function (v) { return v.trim(); }).filter(Boolean);
        if (people.length > 1 && people[0].split(' ').length >= 2) text = people[0];
        var words = text.split(' ').filter(function (w) { return /[A-Za-zÀ-ÿÑñ]/.test(w); });
        // El apellido de casada ("de García", "vda. de García", "viuda de García") al final: fuera
        var keys = words.map(nameKey);
        for (var i = 2; i < keys.length; i++) {
            if ((keys[i] === 'DE' || keys[i] === 'VDA' || keys[i] === 'VDA.' || keys[i] === 'VIUDA') && i >= keys.length - 3 && i > 1) {
                var rest = keys.slice(i + 1).filter(function (k) { return k !== 'DE' && NAME_PARTICLES.indexOf(k) < 0; });
                if (rest.length === 1 && (keys[i] !== 'DE' || NAME_PARTICLES.indexOf(keys[i + 1]) < 0)) { words = words.slice(0, i); keys = keys.slice(0, i); break; }
            }
        }
        // Las particulas van pegadas a la palabra que sigue ("de León", "de la Cruz")
        var groups = [];
        var prefix = [];
        words.forEach(function (w) {
            if (NAME_PARTICLES.indexOf(nameKey(w)) >= 0 && groups.length) { prefix.push(w); return; }
            groups.push(prefix.concat([w]));
            prefix = [];
        });
        if (!groups.length) return cut(text);
        var g = function (n) { return groups[n].map(function (w, k) { return titleWord(w, k === 0 && n === 0); }).join(' '); };
        if (groups.length === 1) return cut(g(0));
        if (groups.length === 2) return cut(g(0) + ' ' + g(1));
        if (groups.length === 3) {
            // "Juan Carlos Pérez" (la segunda es otro nombre) o "Juan Pérez López" (dos apellidos)
            var second = groups[1].length === 1 && GIVEN_NAMES.indexOf(nameKey(groups[1][0])) >= 0;
            return cut(g(0) + ' ' + g(second ? 2 : 1));
        }
        // Cuatro o mas: los dos ultimos son los apellidos; el primero de ellos
        return cut(g(0) + ' ' + g(groups.length - 2));
    }
    // Un codigo nuevo (random: una funcion que da un numero de 0 a 1; en el navegador, con crypto)
    function newOwnerCode(random) {
        var rnd = typeof random === 'function' ? random : Math.random;
        var out = 'PRO';
        for (var i = 0; i < 9; i++) out += OWNER_CODE_CHARS.charAt(Math.floor(rnd() * OWNER_CODE_CHARS.length) % OWNER_CODE_CHARS.length);
        return out;
    }

    function balanceCorrections(txs, opts) {
        const options = opts || {};
        const dayOf = dayKeyOf(options);
        const from = validDay(options.from) ? options.from : '';
        const to = validDay(options.to) ? options.to : '';
        const kind = ['saldo', 'mora', 'all'].includes(options.kind) ? options.kind : 'saldo';
        const withAnnulled = options.annulled !== false;
        const user = String(options.user || '');
        const residentOf = typeof options.residentOf === 'function' ? options.residentOf : () => null;
        const keep = typeof options.keep === 'function' ? options.keep : () => true;
        const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100));
        const all = [];
        (txs || []).forEach((t) => {
            if (!t || !t.date) return;
            const isSaldo = t.saldoAjuste === true && (t.type === 'income' || t.type === 'charge');
            const isMora = t.type === 'mora_discount';
            if (!isSaldo && !isMora) return;
            if ((kind === 'saldo' && !isSaldo) || (kind === 'mora' && !isMora)) return;
            const day = dayOf(t.date);
            if (from && day < from) return;
            if (to && day > to) return;
            if (t.deleted === true && !withAnnulled) return;
            const amount = cents(t.amount);
            // Lo que sube (+) o baja (-) lo que debe: una actualizacion que sube es un cargo; la que baja, un pago que no es dinero
            const diff = isSaldo && t.type === 'charge' ? amount : -amount;
            // Antes y despues: la actualizacion guarda el neto (negativo = debe); el descuento, lo que debia (positivo = debe)
            let before = isSaldo ? (t.before ? num(t.before.net) : null) : (t.before ? num(t.before.total) : null);
            let after = isSaldo ? (t.after ? num(t.after.net) : null) : (t.after ? num(t.after.total) : null);
            if (isSaldo) { before = before === null ? null : -before; after = after === null ? null : -after; }
            if (before === null && after !== null) before = after - diff;
            if (after === null && before !== null) after = before + diff;
            const r = residentOf(t.resiId) || {};
            all.push({
                id: t.id, kind: isSaldo ? 'saldo' : 'mora', kindLabel: CORRECTION_KINDS[isSaldo ? 'saldo' : 'mora'],
                at: String(t.created_at || t.date), date: String(t.date), day,
                by: String(t.byName || t.byId || ''), resiId: String(t.resiId || ''), unit: String(r.unit || ''), name: String(r.name || (t.resiId ? 'Residente ' + t.resiId : '')),
                before: before === null ? null : fromCents(before), after: after === null ? null : fromCents(after),
                diff: fromCents(diff), amount: fromCents(amount), up: diff > 0,
                reason: String(t.reason || ''), proofs: Array.isArray(t.respaldoIds) ? t.respaldoIds.length : 0, mode: String(t.mode || ''),
                deleted: t.deleted === true, deletedAt: String(t.deleted_at || ''), deletedBy: String(t.deleted_by_name || t.deleted_by || ''), deletedReason: String(t.deleted_reason || '')
            });
        });
        // Quienes corrigieron en el periodo, con cuantas (tambien las anuladas, si se listan: un gerente busca por usuario lo que hizo
        // aunque despues se anulara). Es la lista para elegir usuario: no depende del usuario elegido ni de la busqueda
        const byUser = new Map();
        all.forEach((x) => { const k = x.by || 'Sin dato'; byUser.set(k, (byUser.get(k) || 0) + 1); });
        const users = Array.from(byUser.entries()).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'es'));
        const rows = all.filter((x) => (!user || (x.by || 'Sin dato') === user) && keep(x));
        const natural = (a, b) => String(a || '').localeCompare(String(b || ''), 'es', { sensitivity: 'base', numeric: true });
        const recent = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
        const order = options.order;
        rows.sort(order === 'old' ? (a, b) => -recent(a, b)
            : order === 'unit' ? (a, b) => (!a.unit - !b.unit) || natural(a.unit, b.unit) || natural(a.name, b.name) || recent(a, b)
            : order === 'amount' ? (a, b) => Math.abs(b.diff) - Math.abs(a.diff) || recent(a, b)
            : recent);
        const totals = { count: 0, up: { count: 0, amount: 0 }, down: { count: 0, amount: 0 }, net: 0, annulled: 0, residents: 0, proofs: 0 };
        const residents = new Set();
        const months = new Map();
        rows.forEach((x) => {
            if (x.deleted) { totals.annulled++; return; }
            const c = cents(x.diff);
            totals.count++;
            totals.net += c;
            const side = c > 0 ? totals.up : totals.down;
            side.count++; side.amount += Math.abs(c);
            if (x.resiId) residents.add(x.resiId);
            if (x.proofs) totals.proofs++;
            const m = monthOf(x.day);
            const sums = months.get(m) || { up: 0, down: 0 };
            if (c > 0) sums.up += c; else sums.down += -c;
            months.set(m, sums);
        });
        totals.residents = residents.size;
        totals.net = fromCents(totals.net);
        totals.up.amount = fromCents(totals.up.amount);
        totals.down.amount = fromCents(totals.down.amount);
        return {
            from, to, kind, rows, totals, users,
            months: Array.from(months.keys()).sort().map((key) => ({ key, label: periodLabel(key), up: fromCents(months.get(key).up), down: fromCents(months.get(key).down) }))
        };
    }

    return { MAX_MONTHS, NO_FASE, ownerShortName, newOwnerCode, OWNER_CODE_RE, OWNER_CODE_CHARS, moraMonthSummary, balanceCorrections, CORRECTION_KINDS, monthBalance, cashMonths, periodSummary, paymentMap, moraList, ownersList, advancedList, marbetesList, visitsReport, VISIT_STATUS, dayLabel, hourLabel, localStamp, stampLabel, stayLabel, periodLabel, accountDebt, pendingRows, withDueDates, monthCollection, debtAging, expenseCategories, AGING_GROUPS, pendingByYear, plain, moneyValue, pageTotalModes, pageTotals, slug, exportModel, addMonths, monthLong, creditCoverage, isOpeningCredit, isLoaded, paymentHistory, HISTORY_KINDS, receiptControl, receiptNumber, annulledList, daysLabel };
});
