/* ══════════════════════════════════════════════════════════════
   SISDEL - Presupuesto del Sistema Financiero (OIKOS): calculos
   ──────────────────────────────────────────────────────────────
   Funciones puras (navegador y Node; se prueban en scripts/test-finanzas-presupuesto.mjs). Los datos viven en Firestore:
   finanzas_presupuestos, UNA LINEA POR CATEGORIA Y ANO con sus 12 meses (id `AAAA_clave`). Ver finanzas-presupuesto.js.

   Pedido del usuario el 2026-11-30: el modulo de Presupuesto de MULTISYS (que es mensual por categoria con semaforo) pero
   ANUAL Y MENSUAL: el presupuesto del ano es la suma de sus 12 meses; se puede repartir parejo (total / 12) o escribir cada
   mes. Asi el mes, el acumulado a la fecha y el ano salen de los mismos numeros.

   - Gasto real = los egresos vivos de OIKOS (type 'expense', sin anular) por su dia, agrupados por categoria (el campo
     `concept` del egreso, comparado sin acentos ni mayusculas): el mismo criterio del reporte "Gastos por categoria".
   - Semaforo de MULTISYS: verde hasta 70 % de lo presupuestado, amarillo hasta 100 %, rojo si se pasa; y "sin presupuesto"
     cuando hay gasto en una categoria que no tiene tope.
   - Nada se borra: una linea que ya no se usa queda `active: false`.
   ══════════════════════════════════════════════════════════════ */

(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) module.exports = factory();
    else root.SisdelPresupuesto = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    const MONTHS_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    const YELLOW_FROM = 70;   // % usado desde el que pasa a amarillo (se pasa de 70)
    const RED_FROM = 100;     // % usado desde el que pasa a rojo (se pasa de 100)
    const NO_CATEGORY = 'Sin categoría';

    const money = (value) => Math.max(0, Math.round((parseFloat(value) || 0) * 100) / 100);
    const signed = (value) => Math.round((parseFloat(value) || 0) * 100) / 100;

    // Clave de una categoria: sin acentos, mayusculas ni signos ("Sueldos / Planilla" -> "sueldos_planilla"), de 1 a 40 letras
    function categoryKey(name) {
        const key = String(name == null ? '' : name).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
            .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40).replace(/_+$/g, '');
        return key;
    }
    const lineId = (year, key) => `${year}_${key}`;

    // Los 12 montos de un ano (siempre 12 numeros, de cero para arriba, con centavos)
    function cleanMonths(months) {
        const list = Array.isArray(months) ? months : [];
        return Array.from({ length: 12 }, (_, i) => money(list[i]));
    }
    // Reparte un total anual en 12 partes que suman EXACTO (los centavos que sobran van a los primeros meses)
    function splitYear(total) {
        const cents = Math.round(money(total) * 100);
        const base = Math.floor(cents / 12);
        const extra = cents - base * 12;
        return Array.from({ length: 12 }, (_, i) => (base + (i < extra ? 1 : 0)) / 100);
    }
    const sum = (list) => Math.round(list.reduce((a, v) => a + (parseFloat(v) || 0), 0) * 100) / 100;
    const annualOf = (line) => sum(cleanMonths(line && line.months));

    // Documento de una linea nueva (sin campos vacios: Firestore no admite undefined y las reglas piden esta forma)
    function lineDoc(year, name, months, who, now) {
        const text = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 80);
        const key = categoryKey(text);
        const stamp = now || new Date().toISOString();
        const doc = {
            id: lineId(year, key), year: Number(year), key, name: text, months: cleanMonths(months), active: true,
            created_at: stamp, updated_at: stamp, created_by: (who && who.uid) || '', created_by_name: String((who && who.name) || '').replace(/\s+/g, ' ').trim().slice(0, 80),
            updated_by: (who && who.uid) || '', updated_by_name: String((who && who.name) || '').replace(/\s+/g, ' ').trim().slice(0, 80)
        };
        return doc;
    }

    // Semaforo de lo gastado contra lo presupuestado
    function statusOf(budget, spent) {
        const b = money(budget), s = money(spent);
        if (b === 0) return s > 0 ? 'no_budget' : 'empty';
        const pct = (s / b) * 100;
        if (pct > RED_FROM) return 'red';
        if (pct > YELLOW_FROM) return 'yellow';
        return 'green';
    }
    const percentOf = (budget, spent) => (money(budget) > 0 ? (money(spent) / money(budget)) * 100 : 0);
    const STATUS_LABELS = { green: 'Bajo control', yellow: 'Atención', red: 'Excedido', no_budget: 'Sin presupuesto', empty: 'Sin movimiento' };

    // Lineas activas de un ano, por nombre
    function yearLines(lines, year) {
        return (lines || []).filter((l) => l && Number(l.year) === Number(year) && l.active !== false)
            .sort((a, b) => String(a.name).localeCompare(String(b.name), 'es', { sensitivity: 'base' }));
    }
    // Todas las lineas de un ano, activas o no (para escribir de nuevo una que se habia quitado)
    const allYearLines = (lines, year) => (lines || []).filter((l) => l && Number(l.year) === Number(year));

    const defaultDay = (date) => String(date || '').slice(0, 10);
    // Un gasto de una carga inicial (loadedFrom / importedFrom: la hoja del condominio, Delco II 2026-11-20) no es un gasto
    // registrado en el sistema y no cuenta contra el presupuesto (pedido de la junta de Delco II el 2026-12-15)
    const isLiveExpense = (t) => !!t && t.type === 'expense' && t.deleted !== true && !t.loadedFrom && !t.importedFrom;

    // Lo gastado en el ano por categoria y por mes: Map clave -> { key, name, months[12], total }
    function spendByCategory(txs, year, opts) {
        const dayOf = (opts && opts.dayKey) || defaultDay;
        const out = new Map();
        (txs || []).forEach((t) => {
            if (!isLiveExpense(t)) return;
            const day = dayOf(t.date);
            if (!day || Number(String(day).slice(0, 4)) !== Number(year)) return;
            const month = Number(String(day).slice(5, 7));
            if (!(month >= 1 && month <= 12)) return;
            const name = String(t.concept || '').replace(/\s+/g, ' ').trim() || NO_CATEGORY;
            const key = categoryKey(name) || categoryKey(NO_CATEGORY);
            if (!out.has(key)) out.set(key, { key, name, months: Array(12).fill(0), total: 0 });
            const row = out.get(key);
            const amount = signed(t.amount);
            row.months[month - 1] = signed(row.months[month - 1] + amount);
            row.total = signed(row.total + amount);
        });
        return out;
    }

    // Cuantos meses del ano ya empezaron (el acumulado "a la fecha"): el ano en curso hasta el mes de hoy, uno pasado 12, uno futuro 0
    function monthsElapsed(year, today) {
        const now = today instanceof Date ? today : new Date();
        const y = Number(year);
        if (y < now.getFullYear()) return 12;
        if (y > now.getFullYear()) return 0;
        return now.getMonth() + 1;
    }

    const rowOf = (key, name, budget, spent) => {
        const b = money(budget), s = signed(spent);
        return { key, name, budget: b, spent: s, remaining: signed(b - s), over: s > b ? signed(s - b) : 0, pct: percentOf(b, s), status: statusOf(b, s) };
    };
    const SEVERITY = { red: 0, no_budget: 1, yellow: 2, green: 3, empty: 4 };
    function totalsOf(rows) {
        const budget = sum(rows.map((r) => r.budget)), spent = sum(rows.map((r) => r.spent));
        const count = (st) => rows.filter((r) => r.status === st).length;
        return { budget, spent, remaining: signed(budget - spent), over: spent > budget ? signed(spent - budget) : 0, pct: percentOf(budget, spent), status: statusOf(budget, spent), red: count('red'), yellow: count('yellow'), green: count('green'), noBudget: count('no_budget') };
    }
    // De mayor a menor presupuesto, y a igual presupuesto de mayor a menor gasto (el orden del tablero de MULTISYS)
    const byBudget = (a, b) => (b.budget - a.budget) || (b.spent - a.spent) || String(a.name).localeCompare(String(b.name), 'es', { sensitivity: 'base' });

    // PRESUPUESTO DE UN MES contra lo gastado ese mes: una fila por linea activa y una por cada categoria con gasto y sin linea
    function compareMonth(lines, txs, year, month, opts) {
        const m = Number(month);
        const spent = spendByCategory(txs, year, opts);
        const rows = [];
        const seen = new Set();
        yearLines(lines, year).forEach((line) => {
            seen.add(line.key);
            rows.push(rowOf(line.key, line.name, cleanMonths(line.months)[m - 1], spent.has(line.key) ? spent.get(line.key).months[m - 1] : 0));
        });
        spent.forEach((cat, key) => { if (!seen.has(key) && cat.months[m - 1] !== 0) rows.push(rowOf(key, cat.name, 0, cat.months[m - 1])); });
        const shown = rows.filter((r) => r.budget > 0 || r.spent !== 0).sort(byBudget);
        return { year: Number(year), month: m, rows: shown, totals: totalsOf(shown) };
    }

    // PRESUPUESTO DEL ANO contra lo gastado en el ano, con cada mes y el acumulado a la fecha (hasta `through`, por defecto hoy)
    function compareYear(lines, txs, year, opts) {
        const through = opts && opts.through != null ? Number(opts.through) : monthsElapsed(year, opts && opts.today);
        const spent = spendByCategory(txs, year, opts);
        const rows = [];
        const seen = new Set();
        const build = (key, name, months, spentMonths) => {
            const budgetMonths = cleanMonths(months);
            const spentList = spentMonths ? spentMonths.map(signed) : Array(12).fill(0);
            const budget = sum(budgetMonths), total = sum(spentList);
            const ytdBudget = sum(budgetMonths.slice(0, through)), ytdSpent = sum(spentList.slice(0, through));
            return { ...rowOf(key, name, budget, total), budgetMonths, spentMonths: spentList, ytdBudget, ytdSpent, ytdPct: percentOf(ytdBudget, ytdSpent), ytdStatus: statusOf(ytdBudget, ytdSpent), ytdRemaining: signed(ytdBudget - ytdSpent) };
        };
        yearLines(lines, year).forEach((line) => {
            seen.add(line.key);
            rows.push(build(line.key, line.name, line.months, spent.has(line.key) ? spent.get(line.key).months : null));
        });
        spent.forEach((cat, key) => { if (!seen.has(key) && cat.total !== 0) rows.push(build(key, cat.name, [], cat.months)); });
        const shown = rows.filter((r) => r.budget > 0 || r.spent !== 0).sort(byBudget);
        const monthBudget = Array.from({ length: 12 }, (_, i) => sum(shown.map((r) => r.budgetMonths[i])));
        const monthSpent = Array.from({ length: 12 }, (_, i) => sum(shown.map((r) => r.spentMonths[i])));
        const totals = totalsOf(shown);
        const ytdBudget = sum(monthBudget.slice(0, through)), ytdSpent = sum(monthSpent.slice(0, through));
        return { year: Number(year), through, rows: shown, monthBudget, monthSpent, totals: { ...totals, ytdBudget, ytdSpent, ytdRemaining: signed(ytdBudget - ytdSpent), ytdPct: percentOf(ytdBudget, ytdSpent), ytdStatus: statusOf(ytdBudget, ytdSpent) } };
    }

    // Lo del ano anterior para empezar un ano nuevo (con un aumento o una rebaja en %, 0 = igual)
    function copyYear(lines, fromYear, pct) {
        const factor = 1 + (parseFloat(pct) || 0) / 100;
        return yearLines(lines, fromYear).map((line) => ({ key: line.key, name: line.name, months: cleanMonths(line.months).map((v) => money(v * factor)) }));
    }

    // Los anos que se pueden elegir: los que tienen lineas o gastos, el ano en curso y el siguiente, del mas nuevo al mas viejo
    function yearsOf(lines, txs, opts) {
        const set = new Set();
        const current = ((opts && opts.today) instanceof Date ? opts.today : new Date()).getFullYear();
        const dayOf = (opts && opts.dayKey) || defaultDay;
        set.add(current); set.add(current + 1);
        (lines || []).forEach((l) => { if (l && Number(l.year)) set.add(Number(l.year)); });
        (txs || []).forEach((t) => { if (isLiveExpense(t)) { const y = Number(String(dayOf(t.date)).slice(0, 4)); if (y >= 2000 && y <= 2100) set.add(y); } });
        return Array.from(set).sort((a, b) => b - a);
    }

    return {
        MONTHS, MONTHS_SHORT, YELLOW_FROM, RED_FROM, NO_CATEGORY, STATUS_LABELS, SEVERITY,
        money, categoryKey, lineId, cleanMonths, splitYear, annualOf, lineDoc, statusOf, percentOf,
        yearLines, allYearLines, isLiveExpense, spendByCategory, monthsElapsed, compareMonth, compareYear, copyYear, yearsOf
    };
});
