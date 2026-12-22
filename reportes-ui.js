/* ═══════════════════════════════════════════════════════════════
   SISDEL - Panel de Reportes del administrador (admin.html, boton "Reportes")
   ───────────────────────────────────────────────────────────────
   Catalogo en acordeon (como el modulo de Reportes de MULTISYS): las categorias arrancan cerradas, al pulsar una se
   ven sus reportes y al elegir uno se abre con "Volver al catalogo".
   - Garita y accesos: resumen por dia, ingresos y salidas de vecinos, visitas del periodo, horas pico, placas con mas
     ingresos, placas denegadas y visitas por casa (con datos de camera_logs, visitas y salidas).
   - Morosos: el listado de vecinos en mora a la fecha.
   - Finanzas (OIKOS): accesos directos a sus reportes (ingresos, gastos, ingresos y egresos por mes, morosos con meses
     adeudados, mapa de pagos por residente, estado de cuenta y reporte financiero). La contabilidad no se vuelve a calcular aqui: asi las cifras son siempre las de OIKOS, que ya
     trae sus propios botones de imprimir, PDF, WhatsApp y Excel.
   - Rondas (RONDIN): acceso directo al panel y al reporte semanal.
   - Seguridad: el QR de panico de cada vecino (una tarjeta con el QR, el icono del boton de panico, su lote y su nombre,
     para la puerta o el carro), por fase o elegidos, con Imprimir y PDF (panico-qr.js; al escanearlo se abre panico.html).

   Cada reporte propio ofrece Imprimir, Descargar PDF, Enviar por WhatsApp y Exportar a Excel (reportes-export.js) con el
   privilegio reportes.exportar. Cada categoria pide su privilegio (reportes.*) y los de lectura de los datos que muestra.
   Requiere privilegios.js, sisdel-core.js, reportes-export.js y styles.css.
   ═══════════════════════════════════════════════════════════════ */

const SisdelReportes = (() => {
    const MAX_LOGS = 5000;
    const MAX_DAYS = 366;
    const SHOWN_ROWS = 150;

    // Reportes de OIKOS a los que se llega desde aqui (la clave de cada uno es su privilegio en Finanzas)
    // Mismo orden que Finanzas > Reportes de OIKOS, que los agrupa por categoria (pedido del usuario el 2026-11-22): ingresos y gastos
    // (los siete primeros), cobranza y morosidad (los seis siguientes), residentes y vehiculos (los tres siguientes) y gerencial (el ultimo)
    const FIN_REPORTS = [
        { id: 'income', key: 'finanzas.reportes_ingresos', title: 'Ingresos por período', text: 'Lo cobrado cada mes (cuotas, cargos y otros ingresos) con el detalle de cada pago.' },
        { id: 'expense-cat', key: 'finanzas.reportes_gastos', title: 'Gastos por período y categoría', text: 'En qué se gasta el dinero del condominio en el período que elija.' },
        { id: 'budget', key: 'finanzas.reportes_presupuesto', title: 'Gastos contra el presupuesto', text: 'Lo gastado de cada categoría contra su presupuesto, por mes o por año, con semáforo: verde, amarillo y rojo si se pasa.' },
        { id: 'month-balance', key: 'finanzas.reportes_resumen', title: 'Ingresos, egresos y saldo por mes', text: 'Por cada mes: lo que entró, lo que salió y el saldo, con el total de cada año.' },
        { id: 'account-statement', key: 'finanzas.reportes_libro', title: 'Estado de cuenta general', text: 'El libro de ingresos y egresos con el saldo acumulado y el saldo anterior al período.' },
        { id: 'anulados', key: 'finanzas.reportes_libro', title: 'Ingresos y egresos anulados', text: 'Cada pago o gasto anulado: cuándo y quién lo anuló, el motivo, el monto y cuántos días después de registrarlo; con WhatsApp, Excel, PDF e impresión.' },
        { id: 'resumen', key: 'finanzas.reportes_resumen', title: 'Reporte financiero mensual o por período', text: 'Ingresos netos, gastos y balance, con el resumen listo para enviar por WhatsApp.' },
        { id: 'morosos', key: 'finanzas.reportes_morosos', title: 'Morosos y meses adeudados', text: 'Cada residente en mora con los meses que debe y el total; también la lista de los que están al día.' },
        { id: 'mora-list', key: 'finanzas.reportes_morosos', title: 'Listado de vecinos con morosidad', text: 'Solo los vecinos con morosidad, de todo lo que deben o de un período: lote, nombre, teléfono, una columna por cada mes que deben (en rojo), las cuotas, la mora y el total; con Excel, PDF, impresión, WhatsApp y el aviso a cada vecino por el WhatsApp oficial o desde el suyo.' },
        { id: 'pay-map', key: 'finanzas.reportes_morosos', title: 'Tabla general', text: 'Cada residente con sus años y meses: en rojo lo que debe, en verde lo que pagó; arriba los que más tiempo llevan en mora.' },
        { id: 'adelantados', key: 'finanzas.reportes_morosos', title: 'Vecinos con pagos adelantados', text: 'Los vecinos que pagaron de más o por adelantado: nombre, teléfono, lote, su saldo a favor, hasta qué mes les alcanza y su último pago; con WhatsApp, Excel, PDF e impresión.' },
        { id: 'historial', key: 'finanzas.reportes_morosos', title: 'Historial de pagos por residente', text: 'El kardex de un residente: cada cuota, cargo y pago de un período con su documento y el saldo después de cada uno; con WhatsApp, Excel, PDF e impresión.' },
        { id: 'mora-discounts', key: 'finanzas.reportes_descuentos', title: 'Descuentos de mora', text: 'Cada descuento de mora: fecha, residente, meses, mora descontada, saldo antes y después, motivo y quién lo hizo.' },
        { id: 'owners', key: 'finanzas.reportes_morosos', title: 'Listado general de propietarios', text: 'Número de lote, nombre y teléfono de cada propietario con su deuda por cuotas, su mora y su saldo total; por período, por fase, en orden alfabético o de mayor a menor deuda.' },
        { id: 'marbetes', key: 'finanzas.reportes_marbetes', title: 'Impresión de marbetes por fase', text: 'Los vehículos de los vecinos agrupados por fase, con su lote o casa, placa, marca, color y código del marbete, y un subtotal por fase; con Imprimir, PDF y Excel, y las calcomanías con su código QR.' },
        { id: 'visitas', key: 'finanzas.reportes_visitas', title: 'Visitas autorizadas por residente', text: 'Los pases de visita que autorizó cada vecino: fecha, hora, visitante, placa, tiempo autorizado, cuándo ingresó y cuándo salió; por vecino, fecha o visitante, con búsqueda por nombre o placa.' },
        { id: 'correcciones', key: 'finanzas.reportes_correcciones', title: 'Corrección de saldos (gerencial)', text: 'Cada corrección de saldo de un residente: fecha, usuario que la hizo, lote, monto anterior, monto ajustado, la diferencia, el motivo y si se anuló; por período, con Imprimir, PDF y Excel.' }
    ];

    // Reportes de garita: todos usan el mismo rango de fechas y los mismos datos
    const GARITA_REPORTS = [
        { id: 'garita-accesos', label: 'Registro de ingresos y salidas', text: 'Cada ingreso y salida de vecinos, vehículos y visitas, con su casa, placa, medio, resultado y el guardia que lo registró.' },
        { id: 'garita-resumen', label: 'Resumen de garita por día', text: 'Ingresos, salidas y denegados de vecinos y visitas, día por día.' },
        { id: 'garita-vecinos', label: 'Ingresos y salidas de vecinos', text: 'Cada ingreso, salida o acceso denegado de los vecinos, con su placa.' },
        { id: 'garita-visitas', label: 'Visitas del período', text: 'Las visitas del rango: quién las autorizó, cuándo entraron y salieron y cuánto estuvieron.' },
        { id: 'garita-horas', label: 'Horas con más ingresos', text: 'En qué horas del día entran más vecinos y visitas.' },
        { id: 'garita-placas', label: 'Placas con más ingresos', text: 'Las 10 placas que más entraron.' },
        { id: 'garita-denegadas', label: 'Placas denegadas', text: 'Las placas a las que más veces se les negó el paso y por qué.' },
        { id: 'garita-casas', label: 'Visitas por casa', text: 'Las casas que más visitas reciben.' }
    ];

    // Categorias del catalogo. `allowed` decide si el usuario la ve; `reports(can)` da lo que puede abrir en ella.
    // Los reportes con href se abren en OIKOS o en RONDIN; los demas se arman aqui.
    const SECTIONS = [
        { id: 'garita', label: 'Garita y accesos', icon: 'gate', allowed: (can) => can('reportes.garita') && can('usuarios.ver') && can('visitas.ver') && can('garita.camara'), reports: () => GARITA_REPORTS },
        { id: 'morosos', label: 'Morosos', icon: 'alert', allowed: (can) => can('reportes.morosos') && can('usuarios.ver') && can('usuarios.pagos_ver'),
            reports: () => [{ id: 'morosos-fecha', label: 'Morosos a la fecha', text: 'Los vecinos en mora hoy, con su casa y los días de atraso.' }] },
        { id: 'finanzas', label: 'Finanzas (OIKOS)', icon: 'money', allowed: (can) => can('reportes.finanzas') && can('finanzas.usar') && FIN_REPORTS.some((r) => can(r.key)),
            reports: (can) => FIN_REPORTS.filter((r) => can(r.key)).map((r) => ({ id: `fin-${r.id}`, label: r.title, text: r.text, href: `finanzas.html#reportes/${r.id}` })) },
        { id: 'rondas', label: 'Rondas (RONDIN)', icon: 'route', allowed: (can) => can('reportes.rondas') && can('rondas.panel_ver'),
            reports: () => [{ id: 'rondas-panel', label: 'Panel y reporte semanal de Rondas', text: 'Cumplimiento de rondas por guardia, incidentes, alertas y el reporte semanal del Director General.', href: 'rondin/' }] },
        { id: 'seguridad', label: 'Seguridad', icon: 'qr', allowed: (can) => can('reportes.panico_qr') && can('usuarios.ver'),
            reports: () => [{ id: 'panico-qr', label: 'QR de pánico por vecino', text: 'Una tarjeta por vecino con su QR de pánico, su lote y su nombre, para pegarla en la puerta de la casa o en el carro: al escanearla se abre el botón de pánico.' }] }
    ];

    const svg = (inner, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
    const ICONS = {
        gate: svg('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>'),
        alert: svg('<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>'),
        money: svg('<line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>'),
        route: svg('<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>'),
        qr: svg('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3"/>'),
        print: svg('<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>', 16),
        pdf: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><polyline points="9 15 12 18 15 15"/>', 16),
        down: svg('<polyline points="6 9 12 15 18 9"/>', 16),
        up: svg('<polyline points="18 15 12 9 6 15"/>', 16),
        back: svg('<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>', 15),
        open: svg('<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h11"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>', 15)
    };

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    const pad = (n) => String(n).padStart(2, '0');
    const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const parseYmd = (text) => { const [y, m, d] = String(text).split('-').map(Number); return new Date(y, m - 1, d); };
    const addDays = (d, n) => { const r = new Date(d); r.setDate(r.getDate() + n); return r; };
    // SISDEL es una constante global de sisdel-core.js (no cuelga de window)
    const sisdel = () => (typeof SISDEL !== 'undefined' ? SISDEL : window.SISDEL);
    const today = () => parseYmd(sisdel().localToday());
    const longDate = (text) => parseYmd(text).toLocaleDateString('es-GT', { day: 'numeric', month: 'long', year: 'numeric' });
    const dateTime = (iso) => (iso ? new Date(iso).toLocaleString('es-GT', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
    const hm = (iso) => (iso ? `${pad(new Date(iso).getHours())}:${pad(new Date(iso).getMinutes())}` : '');
    // Fecha y hora ordenable para los CSV
    const stamp = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    function stay(visit) {
        if (!visit.enteredAt || !visit.exitedAt || visit.exitedAt < visit.enteredAt) return '';
        const minutes = Math.round((new Date(visit.exitedAt) - new Date(visit.enteredAt)) / 60000);
        return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${pad(minutes % 60)} min` : `${minutes} min`;
    }

    // De donde viene cada lectura de la camara o de la garita: visita, vecino o placa que no esta registrada
    function logKind(log) {
        if (/^visita/i.test(log.reason || '')) return 'visita';
        if (log.status === 'Error' || /^placa no registrada/i.test(log.reason || '')) return 'desconocido';
        return 'vecino';
    }
    const isAllowed = (log) => log.status === 'Authorized' || log.status === 'Reminder';

    function countBy(items, keyOf) {
        const map = new Map();
        items.forEach((item) => { const key = keyOf(item); if (key) map.set(key, (map.get(key) || 0) + 1); });
        return map;
    }
    function table(headers, rows, numericCols = []) {
        if (!rows.length) return '<p class="text-sm text-muted">Sin datos en el período.</p>';
        const th = headers.map((h, i) => `<th class="${numericCols.includes(i) ? 'num' : ''}">${esc(h)}</th>`).join('');
        const body = rows.map((r) => `<tr>${r.map((c, i) => `<td class="${numericCols.includes(i) ? 'num' : ''}">${c}</td>`).join('')}</tr>`).join('');
        return `<div class="rp-wrap"><table class="rp-table"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
    }
    const kpi = (label, value, color) => `<div class="stat-card"><div class="stat-label">${esc(label)}</div><div class="stat-value" style="color:${color}">${esc(value)}</div></div>`;
    const note = (text, warn) => `<p class="rp-note${warn ? ' warn' : ''}">${esc(text)}</p>`;
    const emptyState = (text) => `<p class="text-center text-muted card" style="padding:2rem;">${esc(text)}</p>`;

    function injectStyles() {
        if (document.getElementById('rpStyles')) return;
        const style = document.createElement('style');
        style.id = 'rpStyles';
        style.textContent = `
        .rp-presets { display:flex; flex-wrap:wrap; gap:0.5rem; margin-bottom:1rem; }
        .rp-preset { padding:0.4rem 0.85rem; border-radius:var(--radius-full); border:1px solid var(--border-strong); background:var(--bg-surface); color:var(--text-secondary); font-size:0.8rem; font-weight:600; cursor:pointer; }
        .rp-preset.active { background:var(--primary); border-color:var(--primary); color:#fff; }
        .rp-filter { display:flex; flex-wrap:wrap; align-items:flex-end; gap:0.75rem; margin-bottom:1.25rem; }
        .rp-field { display:flex; flex-direction:column; gap:0.35rem; min-width:140px; }
        .rp-field label { font-size:0.75rem; font-weight:600; color:var(--text-muted); }
        .rp-head { display:flex; justify-content:space-between; align-items:flex-start; gap:1rem; flex-wrap:wrap; margin-bottom:1.25rem; }
        .rp-head h3 { font-size:1.15rem; margin:0; }
        .rp-actions { display:flex; flex-wrap:wrap; gap:0.5rem; }
        .rp-kpis { display:grid; grid-template-columns:repeat(auto-fit, minmax(170px, 1fr)); gap:0.75rem; margin-bottom:1.25rem; }
        .rp-kpis .stat-label { font-size:0.85rem; color:var(--text-muted); }
        .rp-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:1.25rem; margin-bottom:1.25rem; }
        .rp-card { padding:1.25rem; }
        .rp-card h4 { font-size:0.95rem; margin:0 0 0.75rem; }
        .rp-wrap { overflow-x:auto; }
        .rp-table { width:100%; border-collapse:collapse; font-size:0.85rem; }
        .rp-table th, .rp-table td { padding:0.55rem 0.6rem; text-align:left; border-bottom:1px solid var(--border-strong); }
        .rp-table th { color:var(--text-muted); font-weight:600; font-size:0.7rem; text-transform:uppercase; letter-spacing:0.04em; white-space:nowrap; }
        .rp-table td.num, .rp-table th.num { text-align:right; font-variant-numeric:tabular-nums; }
        .rp-table tr:last-child td { border-bottom:none; }
        .rp-plate { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-weight:700; letter-spacing:0.04em; }
        .rp-note { font-size:0.8rem; color:var(--text-muted); margin:0 0 0.75rem; }
        .rp-note.warn { color:var(--warning); }
        .rp-bar { display:inline-block; height:0.55rem; border-radius:3px; background:var(--primary-light); vertical-align:middle; min-width:2px; }
        .rp-links { display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:1.25rem; }
        .rp-link { padding:1.25rem; display:flex; flex-direction:column; gap:0.5rem; text-decoration:none; color:inherit; }
        .rp-link h4 { margin:0; font-size:1rem; }
        .rp-link p { margin:0; font-size:0.85rem; color:var(--text-muted); flex:1; }
        .rp-link .btn { align-self:flex-start; gap:0.4rem; }
        .rp-hint { color:var(--text-muted); font-size:0.9rem; margin:0 0 1rem; }
        .rp-acc { display:flex; flex-direction:column; gap:0.5rem; }
        .rp-acc-group { background:var(--bg-surface); border:1px solid var(--border-strong); border-radius:0.75rem; overflow:hidden; transition:border-color 0.15s; }
        .rp-acc-group.open { border-color:var(--primary); }
        .rp-acc-header { display:flex; align-items:center; gap:0.75rem; width:100%; padding:0.9rem 1rem; background:transparent; border:none; cursor:pointer; font:inherit; font-size:0.95rem; font-weight:700; color:var(--text-primary); text-align:left; }
        .rp-acc-header:hover, .rp-acc-group.open .rp-acc-header { background:rgba(148,163,184,0.12); }
        .rp-acc-group.open .rp-acc-header { border-bottom:1px solid var(--border-strong); }
        .rp-acc-title { flex:1; }
        .rp-acc-count { font-size:0.7rem; font-weight:700; color:var(--text-muted); border:1px solid var(--border-strong); border-radius:var(--radius-full); padding:0.1rem 0.55rem; min-width:1.5rem; text-align:center; }
        .rp-acc-group.open .rp-acc-count { color:var(--primary-light); border-color:var(--primary); }
        .rp-acc-items { list-style:none; margin:0; padding:0.4rem; }
        .rp-acc-item { display:flex; align-items:center; justify-content:space-between; width:100%; padding:0.6rem 0.75rem; background:transparent; border:none; border-radius:0.5rem; cursor:pointer; font:inherit; font-size:0.85rem; font-weight:500; color:var(--text-primary); text-align:left; text-decoration:none; }
        .rp-acc-item:hover { background:rgba(148,163,184,0.12); color:var(--primary-light); }
        .rp-acc-label { flex:1; }
        .rp-acc-arrow { color:var(--text-muted); font-size:1.15rem; line-height:1; }
        .rp-back { margin-bottom:1rem; }
        .pq-preview { display:flex; flex-wrap:wrap; gap:4mm; align-items:flex-start; padding:1rem; border-radius:0.75rem; background:#e2e8f0; }
        .pq-picklist { max-height:16rem; overflow-y:auto; border:1px solid var(--border-strong); border-radius:0.6rem; padding:0.35rem; margin-top:0.6rem; }
        .pq-pickrow { display:flex; align-items:center; gap:0.6rem; padding:0.4rem 0.5rem; border-radius:0.4rem; cursor:pointer; font-size:0.85rem; }
        .pq-pickrow:hover { background:rgba(148,163,184,0.12); }
        .pq-pickrow input { width:1.05rem; height:1.05rem; flex:none; }
        .pq-pickrow .u { font-weight:700; min-width:5.5rem; }
        .pq-pickbar { display:flex; flex-wrap:wrap; gap:0.5rem; align-items:center; }
        .pq-dlv { margin-bottom:1.25rem; border:1px solid rgba(245,158,11,0.5); }
        .pq-dlv.on { border-color:rgba(34,197,94,0.7); }
        .pq-dlv-head { display:flex; align-items:flex-start; gap:1rem; }
        .pq-dlv-head h4 { margin:0 0 0.3rem; font-size:1rem; color:var(--text-primary); }
        .pq-dlv-state { font-weight:800; letter-spacing:0.04em; }
        .pq-dlv.on .pq-dlv-state { color:#22c55e; }
        .pq-dlv-text { font-size:0.88rem; margin:0; color:var(--text-secondary); }
        .pq-switch { flex:none; position:relative; width:3.6rem; height:2rem; border-radius:999px; border:none; background:#64748b; cursor:pointer; transition:background .2s; }
        .pq-switch::after { content:''; position:absolute; top:0.2rem; left:0.2rem; width:1.6rem; height:1.6rem; border-radius:50%; background:#fff; transition:transform .2s; box-shadow:0 1px 3px rgba(0,0,0,0.4); }
        .pq-switch[aria-checked="true"] { background:#16a34a; }
        .pq-switch[aria-checked="true"]::after { transform:translateX(1.6rem); }
        .pq-switch:disabled { opacity:0.5; cursor:default; }
        .pq-dlv-opts { display:flex; flex-wrap:wrap; gap:0.75rem; margin-top:0.75rem; align-items:flex-end; }
        .pq-dlv-help { font-size:0.78rem; color:var(--text-muted); margin:0.6rem 0 0; }
        .rp-printonly { display:none; }
        @media (max-width:640px) {
            .rp-grid { grid-template-columns:1fr; }
            .rp-kpis { grid-template-columns:repeat(2, minmax(0, 1fr)); gap:0.5rem; }
        }
        /* Impresion (Guardar como PDF): solo el reporte, en claro */
        @media print {
            body, body.light-mode {
                --bg-app:#fff; --bg-surface:#fff; --bg-surface-solid:#fff; --bg-item:#eee;
                --text-primary:#000; --text-secondary:#222; --text-muted:#555;
                --border-strong:#ccc; --border-subtle:#ddd;
                background:#fff;
            }
            .bg-decor, .top-bar, .app-footer, #panelMain, .rp-noprint, .modal-overlay { display:none !important; }
            .page-content { padding:0; }
            .card, .stat-card { box-shadow:none !important; backdrop-filter:none !important; break-inside:avoid; }
            .rp-printonly { display:block !important; }
        }`;
        document.head.appendChild(style);
    }

    // Que categorias puede ver el usuario actual (el boton Reportes aparece solo si hay al menos una)
    function available() {
        const can = (key) => sisdel().can(key);
        if (!can('reportes.ver')) return [];
        return SECTIONS.filter((s) => s.allowed(can)).map((s) => s.id);
    }

    // Catalogo: categorias con los reportes que el usuario puede abrir (sin DOM: se prueba en Node)
    function catalogFor(can) {
        if (!can('reportes.ver')) return [];
        return SECTIONS.filter((s) => s.allowed(can))
            .map((s) => ({ id: s.id, label: s.label, icon: s.icon, items: s.reports(can) }))
            .filter((c) => c.items.length);
    }

    // Acciones comunes (reportes-export.js)
    const exporter = () => (typeof SisdelReportExport !== 'undefined' ? SisdelReportExport : window.SisdelReportExport);

    // Tabla del modelo -> HTML. Los datos van escapados; `plate` pone la placa en letra monoespaciada y `bar` dibuja una barra
    function tableHtml(t) {
        const rows = t.limit ? t.rows.slice(0, t.limit) : t.rows;
        const peak = t.bar !== undefined ? Math.max(1, ...t.rows.map((r) => Number(r[t.bar]) || 0)) : 1;
        const cell = (value, i) => {
            if (t.plate && t.plate.includes(i)) return `<span class="rp-plate">${esc(value)}</span>`;
            if (t.bar === i) { const n = Number(value) || 0; return `<span class="rp-bar" style="width:${Math.round((n / peak) * 100)}px"></span> ${n}`; }
            return esc(value);
        };
        return table(t.headers, rows.map((r) => r.map(cell)), t.numeric || []);
    }
    function modelHtml(m) {
        const kpis = (m.kpis || []).length ? `<div class="rp-kpis">${m.kpis.map((k) => kpi(k.label, k.value, k.color)).join('')}</div>` : '';
        const tables = (m.tables || []).map((t) => `
            <div class="card rp-card" style="margin-bottom:1.25rem;">
                ${t.title && t.title !== m.title ? `<h4>${esc(t.title)}</h4>` : ''}
                ${t.limit && t.rows.length > t.limit ? note(`En pantalla se muestran los ${t.limit} más recientes de ${t.rows.length}; el PDF y el Excel traen todos.`) : ''}
                ${tableHtml(t)}
            </div>`).join('');
        return kpis + tables;
    }

    function mount(container, opts) {
        injectStyles();
        const S = sisdel();
        const RX = exporter();
        const can = (key) => S.can(key);
        const condoId = opts.condominioId;
        const condoName = opts.condoName || 'Condominio';
        const userName = opts.userName || 'Administrador';
        const slug = condoName.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'condominio';
        const catalogs = catalogFor(can);
        const canExport = can('reportes.exportar');
        // Imprimir, PDF, WhatsApp y Excel sacan datos del sistema: los da un solo privilegio (reportes.exportar)
        const actions = () => (RX ? RX.actionsHtml({ print: canExport, pdf: canExport, whatsapp: canExport, excel: canExport }) : '');
        let current = '';   // reporte abierto ('' = catalogo)
        let openCat = null; // categoria desplegada: al entrar todas arrancan cerradas
        let report = null;  // modelo del reporte en pantalla (lo usan los botones)
        let seq = 0;        // descarta respuestas de un reporte anterior si el usuario cambio de rango o de reporte
        let range = null;   // ultimo rango de fechas: se conserva al pasar de un reporte de garita a otro

        container.innerHTML = `
            <div id="rpCatalog"></div>
            <div id="rpView" style="display:none;">
                <div class="rp-back rp-noprint"><button type="button" class="btn btn-ghost btn-sm" id="rpBackCatalog" style="border:1px solid var(--border-strong);">${ICONS.back} Volver al catálogo</button></div>
                <div id="rpBody"></div>
            </div>`;
        const catalogEl = container.querySelector('#rpCatalog');
        const viewEl = container.querySelector('#rpView');
        const body = container.querySelector('#rpBody');
        container.querySelector('#rpBackCatalog').addEventListener('click', () => { location.hash = '#reportes'; });

        const usersMap = () => new Map((opts.getUsers ? opts.getUsers() : []).map((u) => [u.id, u]));
        const userLabel = (map, id) => (map.get(id) ? map.get(id).name : '');
        const findReport = (id) => {
            for (const c of catalogs) { const def = c.items.find((i) => i.id === id && !i.href); if (def) return def; }
            return null;
        };

        // Cabecera del reporte con las cuatro acciones
        function reportHead(m, extra) {
            return `
                <div class="rp-head">
                    <div>
                        <p class="rp-printonly text-sm text-muted">${esc(m.condoName)} · ${esc(m.title)}</p>
                        <h3>${esc(m.title)}${m.subtitle ? `: ${esc(m.subtitle)}` : ''}</h3>
                        <p class="text-xs text-muted">Generado el ${esc(dateTime(m.at.toISOString()))} por ${esc(m.userName)}</p>
                        ${(m.notes || []).map((n) => note(n)).join('')}
                        ${(m.warnings || []).map((w) => note(w, true)).join('')}
                    </div>
                    <div class="rp-actions rp-noprint">${extra || ''}${actions()}</div>
                </div>`;
        }
        function paint(target, m, extra) {
            report = m;
            target.innerHTML = reportHead(m, extra) + modelHtml(m);
            if (RX) RX.bind(target, () => report);
        }

        // ── Catalogo en acordeon ──
        function renderCatalog() {
            if (!catalogs.length) { catalogEl.innerHTML = emptyState('Su usuario no tiene reportes disponibles. Pídale al administrador que se los asigne.'); return; }
            catalogEl.innerHTML = `
                <p class="rp-hint">Click en una categoría para ver sus reportes.</p>
                <div class="rp-acc">${catalogs.map((c) => {
                    const open = openCat === c.id;
                    return `<div class="rp-acc-group${open ? ' open' : ''}">
                        <button type="button" class="rp-acc-header" data-rp-cat="${c.id}" aria-expanded="${open}">
                            ${ICONS[c.icon]}<span class="rp-acc-title">${esc(c.label)}</span><span class="rp-acc-count">${c.items.length}</span>${open ? ICONS.up : ICONS.down}
                        </button>
                        ${open ? `<ul class="rp-acc-items">${c.items.map((r) => (r.href
                            ? `<li><a class="rp-acc-item" href="${esc(r.href)}" title="${esc(r.text)}"><span class="rp-acc-label">${esc(r.label)}</span><span class="rp-acc-arrow">›</span></a></li>`
                            : `<li><button type="button" class="rp-acc-item" data-rp-open="${esc(r.id)}" title="${esc(r.text)}"><span class="rp-acc-label">${esc(r.label)}</span><span class="rp-acc-arrow">›</span></button></li>`)).join('')}</ul>` : ''}
                    </div>`;
                }).join('')}</div>`;
            catalogEl.querySelectorAll('[data-rp-cat]').forEach((b) => b.addEventListener('click', () => { openCat = openCat === b.dataset.rpCat ? null : b.dataset.rpCat; renderCatalog(); }));
            catalogEl.querySelectorAll('[data-rp-open]').forEach((b) => b.addEventListener('click', () => { location.hash = `#reportes/${b.dataset.rpOpen}`; }));
        }

        // ── Garita: un rango de fechas y un reporte distinto sobre los mismos datos ──
        function garitaShell(def) {
            body.innerHTML = `
                <div class="rp-noprint">
                    <div class="rp-presets" id="rpPresets">
                        <button class="rp-preset" data-preset="today">Hoy</button>
                        <button class="rp-preset" data-preset="7d">Últimos 7 días</button>
                        <button class="rp-preset" data-preset="30d">Últimos 30 días</button>
                        <button class="rp-preset" data-preset="month">Este mes</button>
                        <button class="rp-preset" data-preset="lastMonth">Mes anterior</button>
                    </div>
                    <div class="rp-filter">
                        <div class="rp-field"><label for="rpFrom">Desde</label><input type="date" class="form-input" id="rpFrom"></div>
                        <div class="rp-field"><label for="rpTo">Hasta</label><input type="date" class="form-input" id="rpTo"></div>
                        <button class="btn btn-primary btn-sm" id="rpGenerate">Generar reporte</button>
                    </div>
                </div>
                <div id="rpOut"></div>`;
            const setPreset = (name) => {
                const t = today();
                let from = t;
                let to = t;
                if (name === '7d') from = addDays(t, -6);
                else if (name === '30d') from = addDays(t, -29);
                else if (name === 'month') from = new Date(t.getFullYear(), t.getMonth(), 1);
                else if (name === 'lastMonth') { from = new Date(t.getFullYear(), t.getMonth() - 1, 1); to = new Date(t.getFullYear(), t.getMonth(), 0); }
                body.querySelector('#rpFrom').value = ymd(from);
                body.querySelector('#rpTo').value = ymd(to);
                body.querySelectorAll('.rp-preset').forEach((b) => b.classList.toggle('active', b.dataset.preset === name));
            };
            body.querySelectorAll('.rp-preset').forEach((b) => b.addEventListener('click', () => { setPreset(b.dataset.preset); buildGarita(def); }));
            ['rpFrom', 'rpTo'].forEach((id) => body.querySelector(`#${id}`).addEventListener('input', () => body.querySelectorAll('.rp-preset').forEach((b) => b.classList.remove('active'))));
            body.querySelector('#rpGenerate').addEventListener('click', () => buildGarita(def));
            if (range) { body.querySelector('#rpFrom').value = range.from; body.querySelector('#rpTo').value = range.to; }
            else setPreset('7d');
            buildGarita(def);
        }

        async function buildGarita(def) {
            const from = body.querySelector('#rpFrom').value;
            const to = body.querySelector('#rpTo').value;
            const out = body.querySelector('#rpOut');
            if (!from || !to || from > to) { S.showToast('Elija un rango de fechas válido.', 'warning'); return; }
            if ((parseYmd(to) - parseYmd(from)) / 86400000 + 1 > MAX_DAYS) { S.showToast(`El rango no puede pasar de ${MAX_DAYS} días.`, 'warning'); return; }
            range = { from, to };
            const mine = ++seq;
            report = null;
            out.innerHTML = emptyState('Generando reporte...');

            const fromIso = parseYmd(from).toISOString();
            const toIso = addDays(parseYmd(to), 1).toISOString();
            if (def.id === 'garita-accesos') { await buildAccesos(def, { from, to, fromIso, toIso, mine, out }); return; }
            const [logs, visits, exits] = await Promise.all([
                S.getCameraLogsBetween(condoId, fromIso, toIso, MAX_LOGS),
                S.getVisitsBetween(condoId, from, to),
                S.getExitsBetween(condoId, fromIso, toIso, MAX_LOGS)
            ]);
            if (mine !== seq) return;
            if (!logs || !visits) { out.innerHTML = emptyState('No se pudo cargar la información. Revise su conexión e intente de nuevo.'); return; }
            const exitsOk = exits !== null;
            const users = usersMap();

            const logsIn = logs.filter(isAllowed);
            const neighborIn = logsIn.filter((l) => logKind(l) === 'vecino');
            const denied = logs.filter((l) => !isAllowed(l));
            const reminders = logs.filter((l) => l.status === 'Reminder').length;
            const neighborOut = exitsOk ? exits : [];
            const visitsIn = visits.filter((v) => v.enteredAt);
            const visitsOut = visits.filter((v) => v.exitedAt);
            const inside = visits.filter((v) => S.isVisitInside(v));
            const noShow = visits.filter((v) => !v.enteredAt).length;

            // Movimiento por dia (fecha local de cada evento)
            const days = new Map();
            for (let d = parseYmd(from); d <= parseYmd(to); d = addDays(d, 1)) days.set(ymd(d), { nIn: 0, vIn: 0, nOut: 0, vOut: 0, den: 0 });
            const bump = (iso, field) => { const row = days.get(ymd(new Date(iso))); if (row) row[field]++; };
            neighborIn.forEach((l) => bump(l.createdAt, 'nIn'));
            visitsIn.forEach((v) => bump(v.enteredAt, 'vIn'));
            neighborOut.forEach((x) => bump(x.createdAt, 'nOut'));
            visitsOut.forEach((v) => bump(v.exitedAt, 'vOut'));
            denied.forEach((l) => bump(l.createdAt, 'den'));
            const dayRows = [...days.entries()].reverse().filter(([, r]) => r.nIn + r.vIn + r.nOut + r.vOut + r.den > 0)
                .map(([d, r]) => [d, r.nIn, r.vIn, r.nOut, r.vOut, r.den]);

            // Horas con mas ingresos
            const hours = Array.from({ length: 24 }, () => ({ n: 0, v: 0 }));
            neighborIn.forEach((l) => { hours[new Date(l.createdAt).getHours()].n++; });
            visitsIn.forEach((v) => { hours[new Date(v.enteredAt).getHours()].v++; });
            const hourRows = hours.map((h, i) => [i, h]).filter(([, h]) => h.n + h.v > 0).map(([i, h]) => [`${pad(i)}:00`, h.n, h.v, h.n + h.v]);

            // Placas
            const plateStats = new Map();
            logs.forEach((l) => {
                if (!l.plate || l.plate === 'RESIDENTE') return;
                const st = plateStats.get(l.plate) || { total: 0, denied: 0, last: '', reason: '' };
                if (isAllowed(l)) st.total++;
                else { st.denied++; if (!st.reason) st.reason = l.reason || ''; }
                if (l.createdAt > st.last) st.last = l.createdAt;
                plateStats.set(l.plate, st);
            });
            const plateRows = [...plateStats.entries()].filter(([, st]) => st.total > 0).sort((a, b) => b[1].total - a[1].total).slice(0, 10)
                .map(([p, st]) => [p, st.total, stamp(st.last)]);
            const deniedRows = [...plateStats.entries()].filter(([, st]) => st.denied > 0).sort((a, b) => b[1].denied - a[1].denied).slice(0, 10)
                .map(([p, st]) => [p, st.denied, st.reason]);
            const houseRows = [...countBy(visits, (v) => v.casa || 'Sin casa').entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);

            // Detalle de movimientos de vecinos (ingresos, salidas y denegados), del mas nuevo al mas viejo
            const movements = [
                ...logs.filter((l) => logKind(l) !== 'visita').map((l) => ({
                    at: l.createdAt, type: isAllowed(l) ? (l.status === 'Reminder' ? 'Ingreso con aviso de mora' : 'Ingreso') : 'Denegado',
                    plate: l.plate === 'RESIDENTE' ? '' : l.plate, who: l.reason || '', casa: ''
                })),
                ...neighborOut.map((x) => ({ at: x.createdAt, type: 'Salida', plate: x.plate || '', who: x.name || x.reason || '', casa: x.casa || '' }))
            ].sort((a, b) => (a.at < b.at ? 1 : -1));
            const movementRows = movements.map((m) => [stamp(m.at), m.type, m.plate, m.who, m.casa]);
            const visitRows = [...visits].sort((a, b) => ((b.enteredAt || b.visitDate) > (a.enteredAt || a.visitDate) ? 1 : -1)).map((v) => [
                v.visitDate, v.visitorName, v.casa || '', userLabel(users, v.userId), v.vehiclePlate || '', hm(v.enteredAt),
                v.exitedAt && v.exitedAt >= (v.enteredAt || '') ? hm(v.exitedAt) : '', stay(v), !v.enteredAt ? 'Sin ingreso' : (S.isVisitInside(v) ? 'Dentro' : 'Salió')
            ]);

            const tables = {
                'garita-resumen': { title: 'Movimiento por día', headers: ['Fecha', 'Ingresos vecinos', 'Ingresos visitas', 'Salidas vecinos', 'Salidas visitas', 'Denegados'], rows: dayRows, numeric: [1, 2, 3, 4, 5] },
                'garita-vecinos': { title: def.label, headers: ['Fecha y hora', 'Movimiento', 'Placa', 'Vecino / detalle', 'Casa'], rows: movementRows, plate: [2], limit: SHOWN_ROWS },
                'garita-visitas': { title: def.label, headers: ['Fecha', 'Visitante', 'Casa', 'Autoriza', 'Placa', 'Ingresó', 'Salió', 'Estancia', 'Estado'], rows: visitRows, plate: [4], limit: SHOWN_ROWS },
                'garita-horas': { title: def.label, headers: ['Hora', 'Vecinos', 'Visitas', 'Total'], rows: hourRows, numeric: [1, 2, 3], bar: 3 },
                'garita-placas': { title: def.label, headers: ['Placa', 'Ingresos', 'Último ingreso'], rows: plateRows, plate: [0], numeric: [1] },
                'garita-denegadas': { title: def.label, headers: ['Placa', 'Veces', 'Motivo'], rows: deniedRows, plate: [0], numeric: [1] },
                'garita-casas': { title: def.label, headers: ['Casa', 'Visitas'], rows: houseRows, numeric: [1] }
            };
            const kpis = def.id === 'garita-resumen' ? [
                { label: 'Ingresos de vecinos', value: neighborIn.length, color: 'var(--success)' },
                { label: 'Salidas de vecinos', value: neighborOut.length, color: 'var(--primary-light)' },
                { label: 'Ingresos de visitas', value: visitsIn.length, color: 'var(--success)' },
                { label: 'Salidas de visitas', value: visitsOut.length, color: 'var(--primary-light)' },
                { label: 'Visitas dentro', value: inside.length, color: 'var(--accent)' },
                { label: 'Visitas sin ingreso', value: noShow, color: 'var(--text-muted)' },
                { label: 'Con aviso de mora', value: reminders, color: 'var(--warning)' },
                { label: 'Denegados', value: denied.length, color: 'var(--danger)' }
            ] : [];
            const suffix = from === to ? from : `${from}_a_${to}`;
            const warnings = [];
            if (logs.length >= MAX_LOGS || (exitsOk && exits.length >= MAX_LOGS)) warnings.push(`El período tiene más de ${MAX_LOGS} registros; los totales cubren solo los más recientes. Reduzca el rango para un total exacto.`);
            if (!exitsOk) warnings.push('No se pudieron leer las salidas de vecinos; el reporte las muestra en cero.');
            paint(out, {
                title: def.label, subtitle: from === to ? longDate(from) : `${longDate(from)} al ${longDate(to)}`, condoName, userName, at: new Date(),
                kpis, tables: [tables[def.id]], warnings, fileName: `${def.id}-${slug}-${suffix}`
            });
        }

        // ── Registro de ingresos y salidas (coleccion accesos, accesos.js): un renglon por cada movimiento, con sus campos propios ──
        async function buildAccesos(def, { from, to, fromIso, toIso, mine, out }) {
            const A = window.SisdelAccesos;
            if (!A) { out.innerHTML = emptyState('Falta accesos.js en la página.'); return; }
            const [rows, firstAt] = await Promise.all([S.getAccessBetween(condoId, fromIso, toIso, MAX_LOGS), S.getFirstAccessAt(condoId)]);
            if (mine !== seq) return;
            if (!rows) { out.innerHTML = emptyState('No se pudo cargar la información. Revise su conexión e intente de nuevo.'); return; }
            const entered = rows.filter((r) => r.direction === 'entrada' && r.outcome !== 'denegado');
            const left = rows.filter((r) => r.direction === 'salida');
            const denied = rows.filter((r) => r.outcome === 'denegado');
            const isNeighbor = (r) => r.kind === 'residente' || r.kind === 'vehiculo';
            const tableRows = rows.map((r) => [
                stamp(r.at), A.label('direction', r.direction), A.label('kind', r.kind), A.who(r), r.casa || '', r.plate || '',
                r.kind === 'visita' ? (r.name || '') : '', A.label('via', r.via), A.label('outcome', r.outcome),
                r.source === 'camara' ? 'Cámara de placas' : (r.guardName || '')
            ]);
            const kpis = [
                { label: 'Ingresos', value: entered.length, color: 'var(--success)' },
                { label: 'Salidas', value: left.length, color: 'var(--primary-light)' },
                { label: 'Ingresos de vecinos', value: entered.filter(isNeighbor).length, color: 'var(--success)' },
                { label: 'Ingresos de visitas', value: entered.filter((r) => r.kind === 'visita').length, color: 'var(--accent)' },
                { label: 'Con aviso de mora', value: rows.filter((r) => r.outcome === 'aviso_mora').length, color: 'var(--warning)' },
                { label: 'Denegados', value: denied.length, color: 'var(--danger)' }
            ];
            const notes = [];
            if (firstAt) notes.push(`Este registro tiene los movimientos desde el ${longDate(ymd(new Date(firstAt)))}. Lo anterior está en los otros reportes de garita.`);
            else notes.push('Todavía no hay movimientos en este registro: cada ingreso y salida se anota aquí desde que se activó, con quién, su casa, su placa y el guardia que lo registró.');
            const warnings = rows.length >= MAX_LOGS ? [`El período tiene más de ${MAX_LOGS} movimientos; el reporte cubre solo los más recientes. Reduzca el rango para ver todos.`] : [];
            const suffix = from === to ? from : `${from}_a_${to}`;
            paint(out, {
                title: def.label, subtitle: from === to ? longDate(from) : `${longDate(from)} al ${longDate(to)}`, condoName, userName, at: new Date(),
                kpis, notes, warnings, fileName: `${def.id}-${slug}-${suffix}`,
                tables: [{ title: def.label, headers: ['Fecha y hora', 'Movimiento', 'Tipo', 'Nombre', 'Casa', 'Placa', 'Autoriza (visitas)', 'Medio', 'Resultado', 'Registró'], rows: tableRows, plate: [5], limit: SHOWN_ROWS }]
            });
        }

        // ── Morosos a la fecha ──
        function renderMorosos(def) {
            const users = (opts.getUsers ? opts.getUsers() : []).filter((u) => u.role === S.ROLES.VECINO);
            const days = (u) => (u.morosoSince ? Math.max(0, Math.floor((Date.now() - new Date(u.morosoSince).getTime()) / 86400000)) : null);
            const morosos = users.filter((u) => u.paymentStatus === S.PAYMENT_STATUS.MOROSO).sort((a, b) => (days(b) || 0) - (days(a) || 0));
            const withPhone = can('usuarios.contacto');
            const finLink = can('finanzas.usar') && can('finanzas.reportes_morosos');
            const rate = users.length ? Math.round((morosos.length / users.length) * 100) : 0;
            const at = new Date();
            paint(body, {
                title: def.label, subtitle: `al ${dateTime(at.toISOString())}`, condoName, userName, at,
                notes: ['El estado de pago de cada vecino lo calcula el Sistema Financiero.'],
                kpis: [
                    { label: 'Vecinos', value: users.length, color: 'var(--primary-light)' },
                    { label: 'Al día', value: users.length - morosos.length, color: 'var(--success)' },
                    { label: 'Morosos', value: morosos.length, color: 'var(--danger)' },
                    { label: 'Morosidad', value: `${rate} %`, color: 'var(--warning)' }
                ],
                tables: [{
                    title: def.label, headers: ['Nombre', 'Casa', 'Desde', 'Días', ...(withPhone ? ['Teléfono'] : [])],
                    rows: morosos.map((u) => [u.name, u.casa || '', u.morosoSince ? ymd(new Date(u.morosoSince)) : '—', days(u) ?? '—', ...(withPhone ? [u.phone || ''] : [])]), numeric: [3]
                }],
                fileName: `morosos-${slug}-${ymd(at)}`
            }, finLink ? `<a class="btn btn-ghost btn-sm" href="finanzas.html#reportes/morosos">${ICONS.open} Meses adeudados en Finanzas</a>` : '');
        }

        // ── QR de panico por vecino (panico-qr.js): una tarjeta por vecino para la puerta o el carro ──
        // El QR solo lleva el condominio y el vecino (nunca su codigo): por si solo no deja enviar alertas. Se dibuja aqui, en el
        // navegador, con la libreria de vendor/ (nada se manda a otro servicio)
        const PQ = () => (typeof SisdelPanicoQr !== 'undefined' ? SisdelPanicoQr : window.SisdelPanicoQr);
        let qrLibLoad = null;
        function loadQrLib() {
            if (typeof qrcode === 'function') return Promise.resolve(qrcode);
            if (!qrLibLoad) {
                qrLibLoad = new Promise((resolve, reject) => {
                    const tag = document.createElement('script');
                    tag.src = PQ().QR_LIB;
                    tag.onload = () => resolve(window.qrcode);
                    tag.onerror = () => { qrLibLoad = null; reject(new Error('No se pudo cargar el generador de QR')); };
                    document.head.appendChild(tag);
                });
            }
            return qrLibLoad;
        }
        const pqState = { mode: 'all', fase: '', size: 'chica', paper: 'carta', picked: new Set(), search: '' }; // mode: all | casa | lote | fase | picked
        async function renderPanicQr(def) {
            const Q = PQ();
            if (!Q) { body.innerHTML = emptyState('Falta panico-qr.js en la página.'); return; }
            const mine = seq;
            body.innerHTML = emptyState('Cargando los vecinos...');
            // La lista de usuarios del panel puede estar llegando (se abrio la direccion #reportes/panico-qr directo)
            for (let i = 0; i < 40 && !(opts.getUsers ? opts.getUsers() : []).length; i++) await new Promise((r) => setTimeout(r, 250));
            let lib;
            try { lib = await loadQrLib(); } catch (e) { if (mine === seq) body.innerHTML = emptyState('No se pudo cargar el generador de QR. Revise su conexión e intente de nuevo.'); return; }
            if (mine !== seq) return;
            const all = Q.neighbors(opts.getUsers ? opts.getUsers() : []);
            // La entrega de claves con el QR la maneja quien ve las claves (usuarios.codigos; el servidor tambien lo exige)
            const canDeliver = can('usuarios.codigos') && !!(window.sisdelFirebase && window.sisdelFirebase.functions);
            // Activarla o desactivarla pide ademas su privilegio (reportes.panico_entrega: solo el administrador por defecto; el servidor lo exige)
            const canSwitch = canDeliver && can('reportes.panico_entrega');
            const fases = Q.fases(all);
            const hasFases = fases.some((f) => f);
            if (!pqState.fase || !fases.includes(pqState.fase)) pqState.fase = fases[0] || '';
            const origin = Q.publicOrigin(location);
            const matrixCache = new Map();
            const withQr = (card) => {
                if (!matrixCache.has(card.url)) matrixCache.set(card.url, Q.qrMatrix(lib, card.url));
                const matrix = matrixCache.get(card.url);
                return { ...card, matrix, svg: Q.qrSvg(matrix) };
            };
            // La vista previa muestra TODAS las tarjetas (pedido del usuario el 2026-11-20: "que muestre a todos los vecinos";
            // antes solo las primeras 12). Se pintan de 40 en 40 para que la pagina no se trabe con un condominio grande
            // (La Perla: 719); cambiar un filtro antes de terminar corta la pintada anterior (paintSeq)
            const PREVIEW_CHUNK = 40;
            let paintSeq = 0;
            const faseLabel = Q.faseLabel;
            // Solo casas con lote / solo lotes: el tipo de cada residente sale de su ficha financiera (finanzas_residentes: lo marcado o, si
            // no, el agua, como en OIKOS) y leerla pide finanzas.ver. status: loading | ok | denied | error
            let typeStatus = can('finanzas.ver') && typeof S.getFinanceResidents === 'function' ? 'loading' : 'denied';
            let types = null;
            if (pqState.mode === 'casa' || pqState.mode === 'lote') pqState.mode = 'all'; // hasta saber los tipos
            const modeOptions = () => {
                const counts = types ? Q.countTypes(all, types) : { casa: 0, lote: 0 };
                const typeOption = (value, label, n) => (typeStatus === 'ok' ? `<option value="${value}">${label} (${n})</option>`
                    : `<option value="${value}" disabled>${label} (${typeStatus === 'loading' ? 'leyendo los tipos...' : typeStatus === 'denied' ? 'necesita el privilegio "Leer datos financieros"' : 'no se pudieron leer los tipos'})</option>`);
                return `<option value="all">Todos los vecinos (${all.length})</option>${typeOption('casa', 'Solo casas con lote', counts.casa)}${typeOption('lote', 'Solo lotes, sin casa', counts.lote)}<option value="fase">Por fase</option><option value="picked">Elegidos uno por uno</option>`;
            };
            body.innerHTML = `
                <div class="rp-head">
                    <div>
                        <h3>${esc(def.label)}</h3>
                        <p class="text-xs text-muted">${esc(condoName)} · generado por ${esc(userName)}</p>
                    </div>
                    <div class="rp-actions">
                        <button type="button" class="btn btn-primary btn-sm" id="pqPrint" style="gap:0.4rem;">${ICONS.print} Imprimir</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="pqPdf" style="gap:0.4rem; border:1px solid var(--border-strong);">${ICONS.pdf} Descargar PDF</button>
                    </div>
                </div>
                ${note('Cada vecino tiene su propio QR. Al escanearlo, el teléfono pide primero la ubicación y después muestra el botón de pánico. La primera vez en cada teléfono, el vecino escribe su código de acceso para vincularlo (o, si la entrega de claves está activada, ve su clave una sola vez y su teléfono queda vinculado): el QR no lleva el código y por sí solo no deja enviar alertas.')}
                ${canDeliver ? `<div class="card rp-card pq-dlv" id="pqDelivery">
                    <div class="pq-dlv-head">
                        <div style="flex:1; min-width:0;">
                            <h4>Entrega de claves con el QR: <span class="pq-dlv-state" id="pqDlvState">consultando...</span></h4>
                            <p class="pq-dlv-text" id="pqDlvText"></p>
                        </div>
                        <button type="button" class="pq-switch" id="pqDlvSwitch" role="switch" aria-checked="false" aria-label="Activar la entrega de claves" disabled></button>
                    </div>
                    <div class="pq-dlv-opts" id="pqDlvOpts">
                        <div class="rp-field"><label for="pqDlvScope">Para</label>
                            <select class="form-input" id="pqDlvScope" style="padding-left:0.85rem;"><option value="todos">Todos los vecinos (${all.length})</option><option value="lista">Solo las tarjetas de abajo</option></select></div>
                        <div class="rp-field"><label for="pqDlvDays">Se apaga sola en</label>
                            <select class="form-input" id="pqDlvDays" style="padding-left:0.85rem;"><option value="1">1 día</option><option value="3">3 días</option><option value="7" selected>7 días</option><option value="15">15 días</option><option value="30">30 días</option></select></div>
                        <button type="button" class="btn btn-ghost btn-sm" id="pqDlvRefresh" style="border:1px solid var(--border-strong);">Actualizar</button>
                    </div>
                    <p class="pq-dlv-help" id="pqDlvNoPriv" style="display:none;">Usted puede ver si está activada, pero activarla o desactivarla pide el privilegio "Activar o desactivar la entrega de claves con el QR" (Configuración > Privilegios > Reportes).</p>
                    <p class="pq-dlv-help">Mientras esté activada, la primera persona que escanee el QR de cada vecino ve su clave UNA sola vez y ese teléfono queda vinculado al botón; también en los QR que ya estén pegados en puertas o carros, así que actívela solo mientras se reparten las tarjetas. Desactivada, los QR no muestran ninguna clave. Quien ya la recibió no la vuelve a ver: para dársela otra vez a uno, use Finanzas > Residentes > Generar código botón de pánico.</p>
                </div>` : ''}
                <p class="rp-note warn" id="pqWarn" style="display:none;"></p>
                <div class="rp-filter">
                    <div class="rp-field"><label for="pqMode">Imprimir</label>
                        <select class="form-input" id="pqMode" style="padding-left:0.85rem;">${modeOptions()}</select></div>
                    <div class="rp-field" id="pqFaseField"><label for="pqFase">Fase</label>
                        <select class="form-input" id="pqFase" style="padding-left:0.85rem;" ${hasFases ? '' : 'disabled'}>${fases.map((f) => `<option value="${esc(f)}">${esc(faseLabel(f))} (${all.filter((u) => String(u.fase || '').trim() === f).length})</option>`).join('')}</select></div>
                    <div class="rp-field" style="flex:1; min-width:14rem;"><label for="pqSearch">Buscar por nombre o lote</label>
                        <input type="search" class="form-input" id="pqSearch" placeholder="Ej.: juan, perez, 30 o lote 12" autocomplete="off" style="padding-left:1rem;"></div>
                    <div class="rp-field"><label for="pqSize">Tamaño</label>
                        <select class="form-input" id="pqSize" style="padding-left:0.85rem;">${Object.entries(Q.SIZES).map(([id, z]) => `<option value="${id}">${esc(z.label)}</option>`).join('')}</select></div>
                    <div class="rp-field"><label for="pqPaper">Hoja</label>
                        <select class="form-input" id="pqPaper" style="padding-left:0.85rem;">${Object.entries(Q.PAPERS).map(([id, z]) => `<option value="${id}">${esc(z.label)}</option>`).join('')}</select></div>
                </div>
                <p class="rp-note" id="pqTypeNote"></p>
                <div id="pqPick" class="card rp-card" style="margin-bottom:1.25rem; display:none;">
                    <div class="pq-pickbar">
                        <span class="text-sm text-muted" style="flex:1; min-width:12rem;">Escriba arriba el nombre o el lote para encontrar a cada vecino y márquelo.</span>
                        <button type="button" class="btn btn-ghost btn-sm" id="pqPickAll" style="border:1px solid var(--border-strong);">Marcar los de la lista</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="pqPickNone" style="border:1px solid var(--border-strong);">Quitar marcas</button>
                    </div>
                    <div class="pq-picklist" id="pqPickList"></div>
                </div>
                <p class="text-sm" id="pqSummary" style="font-weight:700; margin:0 0 0.75rem;"></p>
                <div class="pq-preview" id="pqPreview"></div>`;
            const $ = (id) => body.querySelector(`#${id}`);
            $('pqMode').value = pqState.mode;
            $('pqFase').value = pqState.fase;
            $('pqSize').value = pqState.size;
            $('pqPaper').value = pqState.paper;
            $('pqSearch').value = pqState.search;
            // Vecinos sin lote: su tarjeta sale solo con el nombre
            const noUnit = all.filter((u) => !String(u.casa || '').trim()).length;
            if (noUnit) { $('pqWarn').textContent = `${noUnit} vecino(s) no tienen lote anotado: su tarjeta sale solo con el nombre.`; $('pqWarn').style.display = ''; }
            // Sin el boton de panico de vecinos activado (RONDIN > Configuracion) el QR no sirve todavia: se avisa
            if (typeof SisdelRondas !== 'undefined') {
                SisdelRondas.neighborPanicEnabled().then((on) => {
                    if (on || mine !== seq) return;
                    const w = $('pqWarn');
                    if (!w) return;
                    w.textContent = 'El botón de pánico de vecinos está apagado (Rondas > Configuración > "Vecinos usarán botón de pánico"): los QR no enviarán alertas hasta activarlo.' + (noUnit ? ` ${w.textContent}` : '');
                    w.style.display = '';
                }).catch(() => {});
            }

            // Lo que se imprime: lo elegido en "Imprimir" (todos, casas, lotes, fase) y, de eso, lo que coincide con la busqueda (sin cambiar
            // el orden por lote). En "Elegidos uno por uno" se imprimen los marcados: la busqueda solo sirve para encontrarlos en la lista
            const base = () => Q.select(all, { mode: pqState.mode, fase: pqState.fase, ids: [...pqState.picked], types });
            const searchOn = () => pqState.mode !== 'picked' && !!pqState.search.trim() && typeof SisdelBusqueda !== 'undefined';
            const chosen = () => (searchOn() ? Q.search(base(), pqState.search, SisdelBusqueda) : base());
            // ── Entrega de claves con el QR (pedido del usuario el 2026-11-22: "boton de activar entrega de claves: activado entrega las
            // claves a todos los QR de casas y lotes; desactivado ya no muestra nada") ──
            // Un interruptor por condominio (el servidor: panicCodeDelivery 'generalOn' / 'generalOff' / 'generalStatus', que pide
            // usuarios.codigos como las reglas de las claves). Para todos o solo las tarjetas que se ven (con la busqueda), y se
            // apaga sola a los dias elegidos. Lo que dice el servidor se pinta con textContent
            let general = null;
            let generalBusy = false;
            let generalError = '';
            const fmtWhen = (iso) => { const d = new Date(iso); return iso && !isNaN(d) ? d.toLocaleString('es-GT', { dateStyle: 'medium', timeStyle: 'short' }) : ''; };
            const callGeneral = async (payload) => {
                try {
                    const r = await window.sisdelFirebase.functions.httpsCallable('panicCodeDelivery')({ condoId, ...payload });
                    return r.data || { ok: false, error: 'Sin respuesta del servidor.' };
                } catch (e) { return { ok: false, error: String((e && e.message) || 'No se pudo completar. Intente de nuevo.').replace(/\s*\[\d{3}\]\s*$/, '') }; }
            };
            // Que se esta viendo abajo, para decirlo al activar solo esas tarjetas ("Solo casas con lote", "Fase 2", "que coinciden con ...")
            const listLabel = () => {
                const opt = $('pqMode') && $('pqMode').selectedOptions[0];
                const base = pqState.mode === 'fase' ? faseLabel(pqState.fase) : pqState.mode === 'picked' ? 'elegidos uno por uno' : (opt ? opt.textContent.replace(/\s*\(.*\)\s*$/, '') : '');
                return (base + (searchOn() ? ` que coinciden con "${pqState.search.trim()}"` : '')).slice(0, 80);
            };
            function paintGeneral() {
                const box = $('pqDelivery');
                if (!box) return;
                const on = !!(general && general.active);
                box.classList.toggle('on', on);
                const sw = $('pqDlvSwitch');
                sw.setAttribute('aria-checked', on ? 'true' : 'false');
                sw.disabled = generalBusy || !general || !canSwitch;
                sw.title = canSwitch ? '' : 'Su usuario no tiene el privilegio "Activar o desactivar la entrega de claves con el QR"';
                $('pqDlvState').textContent = generalBusy ? 'guardando...' : !general ? (generalError ? 'no se pudo consultar' : 'consultando...') : on ? 'ACTIVADA' : 'DESACTIVADA';
                let text = '';
                if (!general) text = generalError;
                else if (on) {
                    text = `Hasta el ${fmtWhen(general.until)}${general.startedByName ? ` (la activó ${general.startedByName})` : ''}, ${general.scope === 'lista' ? `para ${general.count} vecino${general.count === 1 ? '' : 's'}${general.label ? ` (${general.label})` : ''}` : 'para todos los vecinos'}. `
                        + `La primera vez que se escanee el QR de cada uno, mostrará su clave una sola vez. Entregadas en esta entrega: ${general.delivered || 0}.`;
                } else {
                    const ended = general.endedAt ? ` Se desactivó el ${fmtWhen(general.endedAt)}${general.endedByName ? ` (${general.endedByName})` : ''}.`
                        : general.until && Date.parse(general.until) <= Date.now() ? ` La última venció el ${fmtWhen(general.until)}.` : '';
                    text = `Los QR no muestran ninguna clave.${ended}${general.campaignId ? ` En la última entrega se entregaron ${general.delivered || 0}.` : ''}`;
                }
                $('pqDlvText').textContent = text;
                $('pqDlvOpts').style.display = on || !canSwitch ? 'none' : '';
                $('pqDlvNoPriv').style.display = canSwitch ? 'none' : '';
                $('pqDlvRefresh').disabled = generalBusy;
            }
            function paintScopeCount() {
                const opt = $('pqDlvScope') && $('pqDlvScope').querySelector('option[value="lista"]');
                if (opt) opt.textContent = `Solo las tarjetas de abajo (${chosen().length})`;
            }
            async function loadGeneral() {
                const res = await callGeneral({ action: 'generalStatus' });
                if (mine !== seq) return;
                general = res.ok ? res : null;
                generalError = res.ok ? '' : res.error;
                paintGeneral();
            }
            async function runGeneral(payload, done) {
                generalBusy = true;
                paintGeneral();
                const res = await callGeneral(payload);
                generalBusy = false;
                if (mine !== seq) return;
                if (res.ok) { general = res; S.showToast(done, 'success'); }
                else { alert(res.error || 'No se pudo completar. Intente de nuevo.'); if (res.campaignId !== undefined) general = res; }
                paintGeneral();
            }
            function wireGeneral() {
                if (!$('pqDelivery')) return;
                $('pqDlvSwitch').addEventListener('click', () => {
                    if (!general || generalBusy || !canSwitch) return;
                    if (general.active) {
                        if (!confirm('¿Desactivar la entrega de claves?\n\nDesde ahora los QR no mostrarán ninguna clave. Las que ya se entregaron no cambian.')) return;
                        runGeneral({ action: 'generalOff' }, 'Entrega de claves desactivada: los QR ya no muestran claves.');
                        return;
                    }
                    const days = Number($('pqDlvDays').value) || 7;
                    const list = $('pqDlvScope').value === 'lista' ? chosen() : null;
                    if (list && !list.length) { S.showToast('No hay tarjetas en la lista de abajo.', 'warning'); return; }
                    const who = list ? `las ${list.length} tarjeta${list.length === 1 ? '' : 's'} de abajo (${listLabel()})` : `todos los vecinos (${all.length})`;
                    if (!confirm(`¿Activar la entrega de claves para ${who} durante ${days} día${days === 1 ? '' : 's'}?\n\nMientras esté activada, la PRIMERA persona que escanee el QR de cada vecino verá su clave una sola vez (también en los QR que ya estén pegados en puertas o carros). Actívela solo mientras se reparten las tarjetas.`)) return;
                    runGeneral({ action: 'generalOn', days, ...(list ? { ids: list.map((u) => u.id), label: listLabel() } : {}) }, `Entrega de claves activada por ${days} día${days === 1 ? '' : 's'}.`);
                });
                $('pqDlvRefresh').addEventListener('click', () => { general = null; generalError = ''; paintGeneral(); loadGeneral(); });
                loadGeneral();
            }

            // La lista para marcar: con la busqueda, los que mas se parecen primero (como en las demas busquedas del sistema)
            const visibleForPick = () => (pqState.search.trim() && typeof SisdelBusqueda !== 'undefined' ? SisdelBusqueda.filter(all, pqState.search, Q.searchFields) : all);
            // El texto con lo que coincide marcado (sisdel-busqueda.js lo devuelve ya escapado: lo que viene de la base nunca se vuelve HTML)
            const hl = (text) => (pqState.search.trim() && typeof SisdelBusqueda !== 'undefined' ? SisdelBusqueda.highlight(text, pqState.search) : esc(text));
            function paintPick() {
                const list = visibleForPick();
                $('pqPickList').innerHTML = list.length ? list.slice(0, 300).map((u) => `
                    <label class="pq-pickrow"><input type="checkbox" data-pq-id="${esc(u.id)}" ${pqState.picked.has(u.id) ? 'checked' : ''}>
                        <span class="u">${hl(Q.unitLabel(u.casa) || 'Sin lote')}</span><span>${hl(u.name)}</span>${u.fase ? `<span class="text-xs text-muted">${esc(faseLabel(u.fase))}</span>` : ''}</label>`).join('')
                    + (list.length > 300 ? `<p class="text-xs text-muted" style="padding:0.4rem 0.5rem;">Se muestran 300 de ${list.length}: escriba más del nombre o del lote para ver los demás.</p>` : '')
                    : '<p class="text-sm text-muted" style="padding:0.5rem;">Ningún vecino coincide con la búsqueda.</p>';
                $('pqPickList').querySelectorAll('[data-pq-id]').forEach((box) => box.addEventListener('change', () => {
                    if (box.checked) pqState.picked.add(box.dataset.pqId); else pqState.picked.delete(box.dataset.pqId);
                    paintCards();
                }));
            }
            function paintCards() {
                $('pqFaseField').style.display = pqState.mode === 'fase' ? '' : 'none';
                $('pqPick').style.display = pqState.mode === 'picked' ? '' : 'none';
                const list = chosen();
                const L = Q.layout(pqState.paper, pqState.size);
                const sheets = Q.pages(list.length, L.perPage);
                // Con una busqueda se dice cuantos de los elegidos coinciden ("12 de 86")
                const ofTotal = searchOn() ? ` de ${base().length}` : '';
                $('pqSummary').textContent = list.length
                    ? `${list.length}${ofTotal} tarjeta${list.length === 1 && !ofTotal ? '' : 's'}${searchOn() ? ` que coinciden con "${pqState.search.trim()}"` : ''} · ${sheets} hoja${sheets === 1 ? '' : 's'} ${L.paper.label.toLowerCase()} (${L.perPage} por hoja)`
                    : (pqState.mode === 'picked' ? 'Marque a los vecinos que quiere imprimir.' : searchOn() ? `Ningún vecino coincide con "${pqState.search.trim()}".` : 'No hay vecinos para imprimir.');
                paintTypeNote();
                paintScopeCount();
                const preview = $('pqPreview');
                const cards = Q.cardsFor(list, origin, condoId);
                const mine = ++paintSeq;
                const size = pqState.size;
                preview.innerHTML = '';
                preview.style.display = list.length ? '' : 'none';
                $('pqPrint').disabled = $('pqPdf').disabled = !list.length;
                let next = 0;
                (function paintChunk() {
                    if (mine !== paintSeq || !preview.isConnected) return;
                    const chunk = cards.slice(next, next + PREVIEW_CHUNK).map(withQr);
                    preview.insertAdjacentHTML('beforeend', chunk.map((c) => Q.cardHtml(c, size, c.svg, condoName)).join(''));
                    next += PREVIEW_CHUNK;
                    if (next < cards.length) setTimeout(paintChunk, 0);
                })();
            }
            if (!document.getElementById('pqCardStyles')) {
                const style = document.createElement('style');
                style.id = 'pqCardStyles';
                style.textContent = Q.CARD_CSS;
                document.head.appendChild(style);
            }
            // La nota de casas y lotes: de donde sale el tipo y, si no se puede, por que
            function paintTypeNote() {
                const note = $('pqTypeNote');
                if (!note) return;
                note.className = 'rp-note' + (typeStatus === 'denied' || typeStatus === 'error' ? ' warn' : '');
                note.textContent = typeStatus === 'denied' ? 'Las opciones "Solo casas con lote" y "Solo lotes" necesitan el privilegio "Leer datos financieros": el tipo de cada lote sale de su ficha en Finanzas.'
                    : typeStatus === 'error' ? 'No se pudo leer el tipo de cada lote (Finanzas). Revise su conexión y vuelva a abrir este reporte.'
                        : 'Casas y lotes: se usa el tipo marcado en Finanzas; si un residente no lo tiene marcado, se toma por el agua (con agua = casa con lote, sin agua = solo lote).';
            }
            // Los tipos llegan despues (una lectura de las fichas financieras): las opciones se encienden cuando estan
            if (typeStatus === 'loading') {
                S.getFinanceResidents(condoId).then((fichas) => {
                    if (mine !== seq || !$('pqMode')) return;
                    if (fichas) { types = Q.typesFor(all, fichas); typeStatus = 'ok'; } else typeStatus = 'error';
                    const keep = $('pqMode').value;
                    $('pqMode').innerHTML = modeOptions();
                    $('pqMode').value = keep;
                    paintTypeNote();
                });
            }
            $('pqMode').addEventListener('change', (e) => { pqState.mode = e.target.value; if (pqState.mode === 'picked') paintPick(); paintCards(); });
            $('pqFase').addEventListener('change', (e) => { pqState.fase = e.target.value; paintCards(); });
            $('pqSize').addEventListener('change', (e) => { pqState.size = e.target.value; paintCards(); });
            $('pqPaper').addEventListener('change', (e) => { pqState.paper = e.target.value; paintCards(); });
            // Buscar al escribir: en las listas filtra las tarjetas; en "Elegidos uno por uno" filtra la lista para marcar
            $('pqSearch').addEventListener('input', (e) => { pqState.search = e.target.value; if (pqState.mode === 'picked') paintPick(); paintCards(); });
            $('pqPickAll').addEventListener('click', () => { visibleForPick().forEach((u) => pqState.picked.add(u.id)); paintPick(); paintCards(); });
            $('pqPickNone').addEventListener('click', () => { pqState.picked.clear(); paintPick(); paintCards(); });
            const fileName = () => `qr-panico-${slug}-${ymd(today())}`;
            $('pqPrint').addEventListener('click', () => {
                const list = chosen();
                if (!list.length) return;
                // Una ventana aparte solo con las hojas de tarjetas (con su tamano de hoja): lo que se ve es lo que sale
                const win = window.open('', '_blank');
                if (!win) { S.showToast('El navegador bloqueó la ventana de impresión: permita las ventanas emergentes de garita.app.', 'warning'); return; }
                const cards = Q.cardsFor(list, origin, condoId).map(withQr);
                win.document.open();
                win.document.write(Q.printHtml(cards, { paper: pqState.paper, size: pqState.size, condoName, title: fileName() }));
                win.document.close();
                win.focus();
                setTimeout(() => win.print(), 400);
            });
            $('pqPdf').addEventListener('click', async () => {
                const list = chosen();
                if (!list.length) return;
                const btn = $('pqPdf');
                btn.disabled = true;
                try {
                    await RX.ensurePdfLibs();
                    const { jsPDF } = window.jspdf;
                    const L = Q.layout(pqState.paper, pqState.size);
                    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [L.paper.w, L.paper.h], compress: true });
                    Q.drawPdf(doc, Q.cardsFor(list, origin, condoId).map(withQr), { paper: pqState.paper, size: pqState.size, condoName });
                    doc.save(`${fileName()}.pdf`);
                } catch (e) {
                    console.error(e);
                    S.showToast('No se pudo generar el PDF. Revise su conexión e intente de nuevo.', 'error');
                } finally { btn.disabled = false; }
            });
            if (pqState.mode === 'picked') paintPick();
            paintCards();
            wireGeneral();
        }

        function showCatalog(openId) {
            current = '';
            seq++;
            report = null;
            openCat = openId || null;
            viewEl.style.display = 'none';
            catalogEl.style.display = '';
            renderCatalog();
        }

        // show('') abre el catalogo; show('garita') lo abre con esa categoria desplegada (direcciones de antes); show('garita-visitas') abre ese reporte
        function show(id) {
            const category = catalogs.find((c) => c.id === id);
            if (category) { showCatalog(category.id); return ''; }
            const def = id ? findReport(id) : null;
            if (!def) { showCatalog(); return ''; }
            current = def.id;
            seq++;
            report = null;
            catalogEl.style.display = 'none';
            viewEl.style.display = '';
            if (def.id === 'morosos-fecha') renderMorosos(def);
            else if (def.id === 'panico-qr') renderPanicQr(def);
            else garitaShell(def);
            return current;
        }

        return { show, ids: SECTIONS.filter((s) => available().includes(s.id)).map((s) => s.id), current: () => current, refresh: () => show(current) };
    }

    return { available, catalogFor, mount, logKind, FIN_REPORTS, GARITA_REPORTS };
})();
