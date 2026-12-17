/* ═══════════════════════════════════════════════════════════════
   SISDEL - Bancos del Sistema Financiero (OIKOS): calculos
   ───────────────────────────────────────────────────────────────
   Funciones puras (navegador y Node; se prueban en scripts/test-finanzas-bancos.mjs). Los datos viven en Firestore:
   finanzas_bancos (cuentas), finanzas_bancos_movs (movimientos hechos a mano) y finanzas_config/bancos (historial de la
   cuenta favorita, que solo escribe el servidor). Ver finanzas-bancos.js.

   - El saldo de una cuenta NUNCA se guarda: se calcula siempre (saldo de apertura + ingresos - egresos), como en MULTISYS.
   - Los pagos (type 'income') y gastos (type 'expense') de OIKOS no se copian: se leen. Cada uno va a la cuenta que era
     la favorita cuando se REGISTRO (created_at), si se registro despues de abrir esa cuenta ("los siguientes ingresos").
     Un pago o gasto anulado deja de contar solo. Las cuotas y cargos no son dinero: no van al banco.
   - La favorita: la primera cuenta que se abrio, hasta que el administrador la cambia (cada cambio vale desde su fecha;
     lo de antes se queda en la cuenta donde entro).
   - Movimientos ANTERIORES a la cuenta (pedido del usuario el 2026-12-15 con Delco II, que abrio su cuenta en diciembre y
     tenia todo el ano registrado): una cuenta con `historyFrom` ('AAAA-MM-DD') recibe tambien los pagos y gastos que se
     registraron ANTES de abrirla y que no entraron a ninguna cuenta, si su fecha (`date`) es de ese dia o despues. Asi un
     movimiento nunca cuenta en dos cuentas. Lo de despues sigue entrando solo a la favorita. `historyRule` dice QUE entra de
     lo anterior (pedido del usuario el mismo dia: en Delco II el banco debe llevar solo los pagos que la oficina registro con
     la foto de la boleta, no lo que vino del Excel): { income, expense } (pagos, gastos; sin la regla, los dos),
     manualOnly (solo lo registrado en Finanzas, no lo de una carga: loadedFrom / importedFrom) y withPhoto (solo con la
     foto del comprobante, receiptImg).
   - Cada linea del libro dice su No. de documento (`doc`: la boleta de un pago o la factura de un gasto; la referencia de un
     movimiento hecho a mano), su comprobante de OIKOS (`receipt`) y su detalle (`detail`: concepto y residente de un pago,
     concepto y observaciones de un gasto).
   ═══════════════════════════════════════════════════════════════ */

(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) module.exports = factory();
    else root.SisdelBancos = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    // Tipos de cuenta (los de MULTISYS) y de movimiento hecho a mano, con su sentido
    const ACCOUNT_TYPES = [
        { id: 'monetaria', label: 'Monetaria' },
        { id: 'ahorros', label: 'Ahorros' },
        { id: 'corriente', label: 'Corriente / Cheques' },
        { id: 'plazo_fijo', label: 'Plazo fijo' },
        { id: 'dolares', label: 'Dólares (USD)' },
        { id: 'tarjeta_credito', label: 'Tarjeta de crédito' },
        { id: 'otro', label: 'Otro' }
    ];
    const MOVEMENT_TYPES = [
        { id: 'deposito', label: 'Depósito', direction: 'in' },
        { id: 'cheque_depositado', label: 'Cheque depositado', direction: 'in' },
        { id: 'intereses', label: 'Intereses', direction: 'in' },
        { id: 'ajuste_entrada', label: 'Ajuste (entra)', direction: 'in' },
        { id: 'retiro', label: 'Retiro', direction: 'out' },
        { id: 'cheque_emitido', label: 'Cheque emitido', direction: 'out' },
        { id: 'comision', label: 'Comisión bancaria', direction: 'out' },
        { id: 'ajuste_salida', label: 'Ajuste (sale)', direction: 'out' },
        { id: 'transferencia_entrada', label: 'Transferencia recibida', direction: 'in', transfer: true },
        { id: 'transferencia_salida', label: 'Transferencia enviada', direction: 'out', transfer: true }
    ];
    const typeLabel = (list, id, custom) => (id === 'otro' && custom ? custom : (list.find((t) => t.id === id) || {}).label || String(id || ''));
    const accountTypeLabel = (id, custom) => typeLabel(ACCOUNT_TYPES, id, custom);
    const movementTypeLabel = (id) => typeLabel(MOVEMENT_TYPES, id);
    const directionOf = (type) => (MOVEMENT_TYPES.find((t) => t.id === type) || {}).direction || null;

    const cents = (amount) => Math.round((parseFloat(amount) || 0) * 100);
    const fromCents = (value) => value / 100;
    const iso = (value) => String(value || '');

    // Cuentas en el orden en que se abrieron
    function byOpening(accounts) {
        return (accounts || []).filter((a) => a && a.id).slice()
            .sort((a, b) => iso(a.openedAt).localeCompare(iso(b.openedAt)) || String(a.id).localeCompare(String(b.id)));
    }

    // Historial de favoritas en orden (el del servidor); sin historial, la primera cuenta desde que se abrio
    function favoriteTimeline(accounts, favorites) {
        const list = (Array.isArray(favorites) ? favorites : []).filter((f) => f && f.accountId && f.from)
            .slice().sort((a, b) => iso(a.from).localeCompare(iso(b.from)));
        if (list.length) return list;
        const first = byOpening(accounts)[0];
        return first ? [{ accountId: first.id, from: iso(first.openedAt) }] : [];
    }

    // La cuenta favorita en un momento (texto ISO); null si todavia no habia cuentas
    function favoriteAt(accounts, favorites, when) {
        let found = null;
        favoriteTimeline(accounts, favorites).forEach((f) => { if (iso(f.from) <= iso(when)) found = f.accountId; });
        return found;
    }
    const currentFavorite = (accounts, favorites) => {
        const timeline = favoriteTimeline(accounts, favorites);
        return timeline.length ? timeline[timeline.length - 1].accountId : null;
    };

    // Fecha de inicio de los movimientos anteriores de una cuenta ('' si no tiene)
    const HISTORY_DAY = /^\d{4}-\d{2}-\d{2}$/;
    const historyFromOf = (account) => (account && HISTORY_DAY.test(String(account.historyFrom || '')) ? String(account.historyFrom) : '');
    // Un pago o gasto de OIKOS que es dinero: el saldo a favor inicial de una carga de saldos (openingCredit) y un ajuste de
    // saldo que baja lo que debe un residente (saldoAjuste, "Actualizar saldo") no son dinero que entro: no van al banco
    const isBankTx = (t) => !!t && !t.deleted && (t.type === 'income' || t.type === 'expense') && !!t.created_at
        && t.openingCredit !== true && t.saldoAjuste !== true;
    const dayOf = (opts) => (opts && typeof opts.dayKey === 'function' ? opts.dayKey : (v) => iso(v).slice(0, 10));
    // Que entra de lo registrado antes de abrir la cuenta (sin regla: pagos y gastos, cargados o no, con o sin foto)
    function historyRuleOf(account) {
        const r = (account && account.historyRule && typeof account.historyRule === 'object') ? account.historyRule : {};
        return { income: r.income !== false, expense: r.expense !== false, manualOnly: r.manualOnly === true, withPhoto: r.withPhoto === true };
    }
    const isLoaded = (t) => !!(t && (t.loadedFrom || t.importedFrom));
    const hasPhoto = (t) => !!t && typeof t.receiptImg === 'string' && t.receiptImg.trim().length > 0;
    function historyMatches(account, t) {
        const rule = historyRuleOf(account);
        if (t.type === 'income' ? !rule.income : !rule.expense) return false;
        if (rule.manualOnly && isLoaded(t)) return false;
        if (rule.withPhoto && !hasPhoto(t)) return false;
        return true;
    }

    // Los pagos y gastos de OIKOS que le tocan a cada cuenta: Map(accountId -> [movimiento]).
    // opts: { dayKey } (el dia local de la fecha de un movimiento; sin el, el dia del texto ISO)
    function automaticByAccount(accounts, favorites, txs, opts) {
        const sorted = byOpening(accounts);
        const opened = new Map(sorted.map((a) => [a.id, iso(a.openedAt)]));
        const history = sorted.filter((a) => historyFromOf(a));
        const timeline = favoriteTimeline(accounts, favorites);
        const dayKey = dayOf(opts);
        const out = new Map();
        if (!timeline.length) return out;
        const add = (id, t) => { if (!out.has(id)) out.set(id, []); out.get(id).push(t); };
        (txs || []).forEach((t) => {
            if (!isBankTx(t)) return;
            const when = iso(t.created_at);
            let accountId = null;
            for (let i = 0; i < timeline.length && iso(timeline[i].from) <= when; i++) accountId = timeline[i].accountId;
            // Lo que se registro despues de abrir la cuenta que lo recibe
            if (accountId && opened.has(accountId) && when >= opened.get(accountId)) { add(accountId, t); return; }
            // Lo que se registro antes y no entro a ninguna cuenta: a la primera cuenta con movimientos anteriores que lo cubra
            if (!history.length) return;
            const day = dayKey(t.date || t.created_at);
            const target = history.find((a) => when < opened.get(a.id) && day >= historyFromOf(a) && historyMatches(a, t));
            if (target) add(target.id, t);
        });
        return out;
    }

    // Los pagos y gastos que no estan en ninguna cuenta (registrados antes de abrirlas, sin movimientos anteriores que los
    // cubran): { incomes, expenses, totalIn, totalOut, first, last } (first y last: el primer y el ultimo dia)
    function unassigned(accounts, favorites, txs, opts) {
        const inside = new Set();
        automaticByAccount(accounts, favorites, txs, opts).forEach((list) => list.forEach((t) => inside.add(t)));
        const dayKey = dayOf(opts);
        const res = { incomes: 0, expenses: 0, totalIn: 0, totalOut: 0, first: '', last: '' };
        (txs || []).forEach((t) => {
            if (!isBankTx(t) || inside.has(t)) return;
            const day = dayKey(t.date || t.created_at);
            if (t.type === 'income') { res.incomes += 1; res.totalIn += cents(t.amount); } else { res.expenses += 1; res.totalOut += cents(t.amount); }
            if (!res.first || day < res.first) res.first = day;
            if (!res.last || day > res.last) res.last = day;
        });
        res.totalIn = fromCents(res.totalIn);
        res.totalOut = fromCents(res.totalOut);
        return res;
    }

    // El dia desde el que cuenta el libro de una cuenta: el de sus movimientos anteriores, o el dia en que se abrio
    function startDay(account, opts) {
        const opened = dayOf(opts)(account && account.openedAt);
        const from = historyFromOf(account);
        return from && from < opened ? from : opened;
    }

    // Texto corto de las observaciones de un gasto (una linea, hasta 100 letras)
    const noteLine = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 100);

    // Libro de una cuenta: saldo de apertura y cada movimiento (automatico o a mano) con su saldo despues.
    // opts: { from, to } ('AAAA-MM-DD', opcionales: el saldo anterior al rango se acumula en "Saldo anterior"),
    // dayKey(fecha ISO) -> dia local, residentName(id) -> nombre para el concepto de un pago.
    function ledger(account, data, opts) {
        const options = opts || {};
        const dayKey = typeof options.dayKey === 'function' ? options.dayKey : (v) => iso(v).slice(0, 10);
        const from = options.from || '';
        const to = options.to || '';
        const auto = (data.automatic || automaticByAccount(data.accounts, data.favorites, data.txs, { dayKey })).get(account.id) || [];
        const openedAt = iso(account.openedAt);
        const entries = [];
        auto.forEach((t) => {
            const isIn = t.type === 'income';
            const who = isIn && typeof options.residentName === 'function' ? options.residentName(t.resiId) : '';
            const concept = [t.concept || (isIn ? 'Pago' : 'Gasto'), who].filter(Boolean).join(' · ');
            entries.push({
                source: 'oikos', id: t.id, date: t.date || t.created_at, created_at: t.created_at, resiId: t.resiId == null ? '' : String(t.resiId),
                type: isIn ? 'pago' : 'gasto', typeLabel: isIn ? 'Pago registrado' : 'Gasto registrado',
                concept, detail: isIn ? concept : [concept, noteLine(t.notes)].filter(Boolean).join(' · '),
                reference: t.receiptNum ? String(t.receiptNum) : '', receipt: t.receiptNum ? String(t.receiptNum) : '',
                doc: String(t.docNum || '').trim(), previous: iso(t.created_at) < openedAt,
                in: isIn ? cents(t.amount) : 0, out: isIn ? 0 : cents(t.amount)
            });
        });
        (data.manual || []).forEach((m) => {
            if (!m || m.deleted || m.accountId !== account.id) return;
            const amount = cents(m.amount);
            if (amount <= 0) return;
            const label = movementTypeLabel(m.type);
            const concept = m.concept || label;
            entries.push({
                source: 'banco', id: m.id, date: m.date, created_at: m.created_at, type: m.type, typeLabel: label,
                concept, detail: concept === label ? label : label + ': ' + concept,
                reference: m.reference || '', receipt: '', doc: String(m.reference || '').trim(), transferId: m.transferId || '', previous: false,
                in: m.direction === 'in' ? amount : 0, out: m.direction === 'out' ? amount : 0
            });
        });
        entries.sort((a, b) => dayKey(a.date).localeCompare(dayKey(b.date)) || iso(a.created_at).localeCompare(iso(b.created_at)) || String(a.id).localeCompare(String(b.id)));
        let balance = cents(account.openingBalance);
        let before = balance;
        let totalIn = 0;
        let totalOut = 0;
        const rows = [];
        entries.forEach((e) => {
            balance += e.in - e.out;
            const day = dayKey(e.date);
            if (from && day < from) { before = balance; return; }
            if (to && day > to) return;
            totalIn += e.in;
            totalOut += e.out;
            rows.push({ ...e, day, in: fromCents(e.in), out: fromCents(e.out), balance: fromCents(balance) });
        });
        // Saldo al final del rango (con 'to', lo que vino despues no cuenta)
        const closing = rows.length ? rows[rows.length - 1].balance : fromCents(before);
        return {
            opening: fromCents(cents(account.openingBalance)), previous: fromCents(before), rows,
            totalIn: fromCents(totalIn), totalOut: fromCents(totalOut), closing,
            balance: fromCents(balance)
        };
    }

    // Saldo de hoy de cada cuenta: Map(accountId -> saldo)
    function balances(accounts, favorites, txs, manual, opts) {
        const automatic = automaticByAccount(accounts, favorites, txs, opts);
        const out = new Map();
        byOpening(accounts).forEach((a) => { out.set(a.id, ledger(a, { automatic, manual }).balance); });
        return out;
    }

    // Saldo de inicio a partir del saldo que tiene HOY el banco (pedido del usuario el 2026-12-02): lo que entro y salio desde que
    // se abrio la cuenta (pagos y gastos automaticos y movimientos a mano) ya esta en el libro, asi que el de inicio es el de hoy
    // menos eso: inicio = hoy - (saldo actual del libro - inicio actual). En centavos, para no arrastrar errores de redondeo.
    function openingFromToday(todayBalance, account, data, opts) {
        const book = ledger(account, data || {}, opts && opts.dayKey ? { dayKey: opts.dayKey } : undefined);
        return fromCents(cents(todayBalance) - (cents(book.balance) - cents(account.openingBalance)));
    }

    // ── Busqueda inteligente en el libro de una cuenta (pedido del usuario el 2026-12-16: "buscador inteligente por numero de
    // boleta, nombre, lote, cantidad depositada etc") ──
    // parseAmount: lo escrito como un monto o un rango de montos, en centavos. null si no es un numero.
    //   "350", "Q350", "350.00", "Q 1,200.50"          -> { min, max } iguales (exacto)
    //   "300-500", "300 a 500", "Q300 al Q500"          -> rango (en cualquier orden)
    //   ">1000", ">= 1000", "mas de 1000", "mayor a 1000", "<200", "menos de 200", "menor a 200"
    // `strict` = no puede ser otra cosa que un monto (lleva Q, decimales, comas, un rango o un signo); un entero solo ("350")
    // tambien puede ser un lote o parte de una boleta. `digits` = el entero tal cual se escribio (para lote y boleta).
    function parseAmount(text) {
        const raw = String(text == null ? '' : text).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
        if (!raw) return null;
        const num = String.raw`q?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?`;
        const toCents = (int, dec) => Number(String(int).replace(/,/g, '')) * 100 + (dec ? Number(String(dec).padEnd(2, '0')) : 0);
        let m = new RegExp(`^${num}$`).exec(raw);
        if (m) {
            const c = toCents(m[1], m[2]);
            const plain = /^\d+$/.test(raw);
            return { min: c, max: c, strict: !plain, digits: plain ? raw : '' };
        }
        m = new RegExp(`^${num}\\s*(?:-|a|al|hasta)\\s*${num}$`).exec(raw);
        if (m) {
            const a = toCents(m[1], m[2]);
            const b = toCents(m[3], m[4]);
            return { min: Math.min(a, b), max: Math.max(a, b), strict: true, digits: '' };
        }
        m = new RegExp(`^(>=|<=|>|<|mas de|mayor a|mayor de|desde|menos de|menor a|menor de|hasta)\\s*${num}$`).exec(raw);
        if (m) {
            const c = toCents(m[2], m[3]);
            const up = /^(>|mas|mayor|desde)/.test(m[1]);
            const inclusive = m[1] === '>=' || m[1] === '<=' || m[1] === 'desde' || m[1] === 'hasta';
            return up ? { min: inclusive ? c : c + 1, max: Infinity, strict: true, digits: '' }
                : { min: 0, max: inclusive ? c : c - 1, strict: true, digits: '' };
        }
        return null;
    }
    const alnum = (v) => String(v == null ? '' : v).toLowerCase().replace(/[^0-9a-z]/g, '');
    const noZeros = (v) => alnum(v).replace(/^0+(?=\d)/, '');
    // searchRows(rows, text, opts): las lineas del libro que coinciden, EN SU ORDEN (el libro va por fecha con su saldo).
    // opts: { score(q, fields, loose) de SisdelBusqueda, query(text) de SisdelBusqueda, fields(row) -> textos de la linea
    // (detalle, boleta, recibo, fecha, montos, lote...), unitOf(row) -> lote o casa del residente de un pago }.
    //   - un monto escrito como monto ("Q350", "350.00", "300-500", ">1000"): las lineas de ese monto (depositado o gastado);
    //   - un entero solo: hasta 6 cifras, las de ese monto, las del lote con ese numero y la boleta o recibo que lo es
    //     (sin ceros a la izquierda) o lo contiene (desde 4 cifras); con 7 cifras o mas es una boleta: las que la contienen;
    //   - lo demas (nombres, conceptos, "roberto 700", "dic"...): la busqueda inteligente de siempre en todos los textos
    //     (sin acentos ni mayusculas, cada palabra el principio de una palabra; si nada coincide, en cualquier parte).
    // Devuelve { rows, mode ('' | 'monto' | 'numero' | 'boleta' | 'texto'), amount, count, totalIn, totalOut }.
    function searchRows(rows, text, opts) {
        const options = opts || {};
        const list = Array.isArray(rows) ? rows : [];
        const t = String(text == null ? '' : text).trim();
        const done = (found, mode, amount) => {
            let inC = 0;
            let outC = 0;
            found.forEach((r) => { inC += cents(r.in); outC += cents(r.out); });
            return { rows: found, mode, amount: amount || null, count: found.length, totalIn: fromCents(inC), totalOut: fromCents(outC) };
        };
        if (!t) return done(list.slice(), '', null);
        const amountOf = (r) => cents(r.in) || cents(r.out);
        const amount = parseAmount(t);
        if (amount && amount.strict) return done(list.filter((r) => { const a = amountOf(r); return a >= amount.min && a <= amount.max; }), 'monto', amount);
        if (amount && amount.digits.length >= 7) {
            const d = amount.digits;
            return done(list.filter((r) => alnum(r.doc).includes(d) || alnum(r.receipt).includes(d)), 'boleta', null);
        }
        if (amount) {
            const d = amount.digits;
            const n = noZeros(d);
            const unitOf = typeof options.unitOf === 'function' ? options.unitOf : () => '';
            return done(list.filter((r) => {
                if (amountOf(r) === amount.min) return true;
                const unit = unitOf(r);
                if (unit && (noZeros(unit) === n || noZeros(String(unit).replace(/^\D+/, '')) === n)) return true;
                if (noZeros(r.doc) === n || noZeros(r.receipt) === n) return true;
                return d.length >= 4 && (alnum(r.doc).includes(d) || alnum(r.receipt).includes(d));
            }), 'numero', amount);
        }
        const score = typeof options.score === 'function' ? options.score : null;
        const fields = typeof options.fields === 'function' ? options.fields : (r) => [r.detail || r.concept, r.doc, r.receipt, r.typeLabel];
        if (!score) {
            const low = t.toLowerCase();
            return done(list.filter((r) => fields(r).some((f) => String(f || '').toLowerCase().includes(low))), 'texto', null);
        }
        const q = typeof options.query === 'function' ? options.query(t) : t;
        let found = list.filter((r) => score(q, fields(r), false) > 0);
        if (!found.length) found = list.filter((r) => score(q, fields(r), true) > 0);
        return done(found, 'texto', null);
    }

    return {
        ACCOUNT_TYPES, MOVEMENT_TYPES, accountTypeLabel, movementTypeLabel, directionOf,
        byOpening, favoriteTimeline, favoriteAt, currentFavorite, automaticByAccount, ledger, balances, openingFromToday,
        historyFromOf, historyRuleOf, historyMatches, unassigned, startDay, parseAmount, searchRows
    };
});
