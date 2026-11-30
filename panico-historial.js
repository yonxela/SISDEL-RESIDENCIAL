/* ═══════════════════════════════════════════════════════════════
   SISDEL - Historial de alertas de panico atendidas (Central de Monitoreo)
   ───────────────────────────────────────────────────────────────
   Pedido del usuario el 2026-11-30 con la captura de la central: "colocar un boton a la par de PASES POR
   LLEGAR, al presionarlo mostrara listado de alertas atendidas: fecha, nombre, telefono, estatus,
   ubicacion, observaciones; unicamente mostrara las ultimas 20 alertas atendidas, si se quiere ver mas
   sera con otra opcion; analiza y mejora".

   - El boton es la quinta cifra de la fila (ALERTAS ATENDIDAS HOY, en vivo) y abre la ventana.
   - La ventana trae las 20 mas recientes que ya atendio la garita (atendidas y resueltas); "Ver 20 mas"
     trae las 20 anteriores y "Buscar por fechas" llega a las de cualquier dia.
   - Mostrar (atendidas y resueltas, solo resueltas, atendidas sin cerrar, canceladas por el vecino o
     todas), las pruebas del vecino ("todo sin novedad") ocultas salvo que se pidan, busqueda inteligente
     (sisdel-busqueda.js) por nombre, lote, telefono, quien la atendio u observacion, e Imprimir.
   - Por alerta: quien la atendio y a los cuantos minutos, quien la cerro, el mapa con la precision del
     GPS, las notas, si fue por el QR de panico y cuantos avisos por WhatsApp salieron.
   - Las de hoy se actualizan solas (la misma escucha que cuenta las de hoy); las alertas que todavia
     esperan estan en la barra roja de siempre y aqui no salen.

   Lee condominios/{c}/alertas_panico ordenadas por createdAt (texto ISO en UTC: se ordena igual que la
   fecha), de 60 en 60, sin indices compuestos: el estado y las pruebas se filtran aqui. Las reglas ya
   dejan leerlas con panico.ver ("Ver las alertas activas y su historial"): no hay privilegio nuevo.
   Todo lo que escribieron otros (nombre, lote, telefono, notas) se escapa al pintarlo.

   Se carga en el navegador (SisdelPanicoHistorial) y en Node (las pruebas: scripts/test-panico-historial.mjs).
   ═══════════════════════════════════════════════════════════════ */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SisdelPanicoHistorial = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const PAGE = 20;          // alertas que se ven al abrir y que suma cada "Ver 20 mas"
    const FETCH = 60;         // documentos por lectura
    const MAX_READS = 12;     // lecturas por clic como mucho (720 alertas): una busqueda sin resultados no lee sin fin
    const GT_OFFSET_MS = 6 * 3600 * 1000; // Guatemala: UTC-6 todo el ano

    const STATUS = {
        ATTENDED: { label: 'Atendida', cls: 'att', hint: 'La garita la recibió; todavía no se cierra' },
        RESOLVED: { label: 'Resuelta', cls: 'res', hint: 'Cerrada' },
        CANCELLED: { label: 'Cancelada por el vecino', cls: 'can', hint: 'El vecino indicó que fue un error' }
    };
    const SHOW = {
        atendidas: { label: 'Atendidas y resueltas', statuses: ['ATTENDED', 'RESOLVED'] },
        resueltas: { label: 'Solo resueltas', statuses: ['RESOLVED'] },
        abiertas: { label: 'Atendidas sin cerrar', statuses: ['ATTENDED'] },
        canceladas: { label: 'Canceladas por el vecino', statuses: ['CANCELLED'] },
        todas: { label: 'Todas (menos las que esperan)', statuses: ['ATTENDED', 'RESOLVED', 'CANCELLED'] }
    };

    const str = (v) => (v === null || v === undefined ? '' : String(v));
    const pad = (n) => String(n).padStart(2, '0');
    function esc(v) { return str(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

    // ── Fechas en hora de Guatemala ──
    function gtParts(iso) {
        const t = Date.parse(iso);
        if (!Number.isFinite(t)) return null;
        const d = new Date(t - GT_OFFSET_MS);
        return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
    }
    function dayKey(iso) { const p = gtParts(iso); return p ? `${p.y}-${pad(p.m)}-${pad(p.d)}` : ''; }
    function todayKey(now) { return dayKey(new Date(now === undefined || now === null ? Date.now() : now).toISOString()); }
    function hourOf(p) { return `${p.h % 12 || 12}:${pad(p.mi)} ${p.h < 12 ? 'a. m.' : 'p. m.'}`; }
    function stampLabel(iso) { const p = gtParts(iso); return p ? `${pad(p.d)}/${pad(p.m)}/${p.y} ${hourOf(p)}` : 'Sin fecha'; }
    // "a las 10:35 a. m." si es el mismo dia que ref; si no, "el 01/12/2026 1:05 a. m."
    function whenLabel(iso, ref) { const p = gtParts(iso); if (!p) return ''; return dayKey(iso) === dayKey(ref) ? `a las ${hourOf(p)}` : `el ${stampLabel(iso)}`; }
    function validKey(key) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(key));
        if (!m) return false;
        const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
        return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
    }
    function dayLabel(key) { return validKey(key) ? `${key.slice(8, 10)}/${key.slice(5, 7)}/${key.slice(0, 4)}` : ''; }
    // Primer instante del dia (hora de Guatemala) en UTC, como se guarda createdAt
    function dayStartIso(key) {
        if (!validKey(key)) return null;
        return new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)) + GT_OFFSET_MS).toISOString();
    }
    function nextDayIso(key) { const s = dayStartIso(key); return s ? new Date(Date.parse(s) + 86400000).toISOString() : null; }
    // Rango de "Buscar por fechas": { from, to } en claves AAAA-MM-DD (una puede faltar) -> limites de la consulta o el error
    function rangeOf(from, to, now) {
        const f = str(from).trim(), t = str(to).trim();
        if (!f && !t) return { start: null, end: null, label: '' };
        if ((f && !validKey(f)) || (t && !validKey(t))) return { error: 'Escriba una fecha válida.' };
        if (f && t && f > t) return { error: 'La fecha «Desde» es posterior a «Hasta».' };
        const today = todayKey(now);
        if (f && f > today) return { error: 'La fecha «Desde» todavía no llega.' };
        const label = f && t ? (f === t ? `Del ${dayLabel(f)}` : `Del ${dayLabel(f)} al ${dayLabel(t)}`) : f ? `Desde el ${dayLabel(f)}` : `Hasta el ${dayLabel(t)}`;
        return { start: f ? dayStartIso(f) : null, end: t ? nextDayIso(t) : null, label };
    }
    function durationLabel(ms) {
        if (!Number.isFinite(ms) || ms < 0) return '';
        const min = Math.floor(ms / 60000);
        if (min < 1) return 'menos de 1 min';
        if (min < 60) return `${min} min`;
        const h = Math.floor(min / 60), r = min % 60;
        if (h < 48) return r ? `${h} h ${pad(r)} min` : `${h} h`;
        return `${Math.floor(h / 24)} días`;
    }

    // ── Una alerta ──
    function isTest(a) { return !!a && a.simulacro === true; }
    function statusOf(a) { return (a && STATUS[a.status]) || null; }
    function hasGps(a) { return !!a && typeof a.lat === 'number' && typeof a.lng === 'number' && Number.isFinite(a.lat) && Number.isFinite(a.lng); }
    function mapUrl(a) { return hasGps(a) ? `https://www.google.com/maps?q=${a.lat},${a.lng}` : ''; }
    function telHref(phone) { const d = str(phone).replace(/[^\d+]/g, ''); return d.replace(/\D/g, '').length >= 8 ? `tel:${d}` : ''; }
    function waSummary(a) {
        const wa = a && a.whatsapp;
        if (!wa || typeof wa !== 'object') return '';
        if (Array.isArray(wa.recipients) && wa.recipients.length) return `Avisos por WhatsApp: ${wa.recipients.filter((r) => r && r.exito).length} de ${wa.recipients.length}`;
        if (wa.sent === false && wa.reason) return `WhatsApp: ${str(wa.reason).slice(0, 120)}`;
        return '';
    }

    // Lo que se pinta de cada alerta (textos SIN escapar: se escapan al pintar)
    function rowOf(a) {
        const st = statusOf(a) || { label: str(a.status) || 'Sin estado', cls: '', hint: '' };
        const guard = a.source === 'guardia';
        const attendedAt = str(a.attendedAt);
        const firstAt = attendedAt || (a.status === 'RESOLVED' ? str(a.resolvedAt) : '');
        const response = firstAt ? durationLabel(Date.parse(firstAt) - Date.parse(a.createdAt)) : '';
        const lines = [];
        if (attendedAt || a.attendedByName) lines.push(`Atendió ${a.attendedByName || 'la garita'}${attendedAt ? ' ' + whenLabel(attendedAt, a.createdAt) : ''}${attendedAt && response ? ` (a los ${response})` : ''}`);
        if (a.status === 'RESOLVED') lines.push(`Cerró ${a.resolvedByName || 'la garita'}${a.resolvedAt ? ' ' + whenLabel(a.resolvedAt, a.createdAt) : ''}${!attendedAt && response ? ` (a los ${response})` : ''}`);
        if (a.status === 'CANCELLED' && a.cancelledAt) lines.push(`El vecino la canceló ${whenLabel(a.cancelledAt, a.createdAt)}`);
        const acc = Number(a.accuracy);
        const location = hasGps(a)
            ? { url: mapUrl(a), text: 'Ver en el mapa', coords: `${a.lat.toFixed(5)}, ${a.lng.toFixed(5)}`, note: Number.isFinite(acc) && acc > 0 ? `±${Math.round(acc)} m${acc > 100 ? ' (aproximada)' : ''}` : '' }
            : { url: '', text: 'Sin GPS', coords: '', note: '' };
        const tags = [];
        if (isTest(a)) tags.push('Prueba del vecino (todo sin novedad)');
        if (a.via === 'qr') tags.push('Desde el QR de pánico');
        const wa = waSummary(a);
        if (wa) tags.push(wa);
        return {
            id: str(a.id), createdAt: str(a.createdAt), when: stampLabel(a.createdAt),
            name: str(a.userName) || (guard ? 'Guardia' : 'Vecino'), kind: guard ? 'Guardia' : 'Vecino', casa: str(a.casa),
            phone: str(a.phone), tel: telHref(a.phone),
            status: st, statusKey: str(a.status), lines, response, location,
            notes: str(a.notes).trim(), tags, test: isTest(a)
        };
    }

    // ── Filtros ──
    function fieldsOf(a) { return [a.userName, a.casa, a.phone, a.notes, a.attendedByName, a.resolvedByName]; }
    function fold(text) { return str(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
    // opts: { show, tests, search }; busqueda: SisdelBusqueda (sin el, cada palabra dentro de algun campo). Conserva el orden por fecha
    function pick(list, opts, busqueda) {
        const o = opts || {};
        const show = SHOW[o.show] || SHOW.atendidas;
        let out = (Array.isArray(list) ? list : []).filter((a) => a && show.statuses.includes(a.status) && (o.tests || !isTest(a)));
        const text = str(o.search).trim();
        if (!text) return out;
        if (busqueda && typeof busqueda.query === 'function' && typeof busqueda.score === 'function') {
            const q = busqueda.query(text);
            if (!q.tokens.length) return out;
            const found = out.filter((a) => busqueda.score(q, fieldsOf(a), false) > 0);
            return found.length ? found : out.filter((a) => busqueda.score(q, fieldsOf(a), true) > 0);
        }
        const words = fold(text).split(/\s+/).filter(Boolean);
        return out.filter((a) => { const all = fold(fieldsOf(a).join(' ')); return words.every((w) => all.includes(w)); });
    }
    // Pruebas del vecino que no se ven por estar ocultas (para decirlo)
    function hiddenTests(list, opts) {
        const o = opts || {};
        if (o.tests) return 0;
        const show = SHOW[o.show] || SHOW.atendidas;
        return (Array.isArray(list) ? list : []).filter((a) => a && isTest(a) && show.statuses.includes(a.status)).length;
    }
    // Alertas de verdad de hoy que la garita ya atendio (atendidas o resueltas)
    function countToday(list, now) {
        const today = todayKey(now);
        return (Array.isArray(list) ? list : []).filter((a) => a && !isTest(a) && (a.status === 'ATTENDED' || a.status === 'RESOLVED') && dayKey(a.createdAt) === today).length;
    }
    // Junta las alertas leidas con las que llegan en vivo: por id, sin repetir, de la mas nueva a la mas vieja
    function merge(list, incoming) {
        const byId = new Map();
        (Array.isArray(list) ? list : []).forEach((a) => { if (a && a.id) byId.set(a.id, a); });
        (Array.isArray(incoming) ? incoming : []).forEach((a) => { if (a && a.id) byId.set(a.id, a); });
        return [...byId.values()].sort((x, y) => str(y.createdAt).localeCompare(str(x.createdAt)));
    }

    // ── Pintar ──
    const ICON_MAP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';
    const ICON_PHONE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>';

    // Filas de la tabla (pantalla). mark(texto) devuelve el texto escapado y con lo buscado resaltado
    function rowsHtml(rows, mark) {
        const m = typeof mark === 'function' ? mark : esc;
        return rows.map((r) => `<tr class="ph-row${r.test ? ' ph-test' : ''}" data-id="${esc(r.id)}">
            <td data-l="Fecha"><b>${esc(r.when)}</b></td>
            <td data-l="Nombre"><b>${m(r.name)}</b><span class="ph-mut">${esc(r.kind)}${r.casa ? ' · ' + m(r.casa) : ''}</span></td>
            <td data-l="Teléfono">${r.phone ? (r.tel ? `<a href="${esc(r.tel)}" class="ph-link">${ICON_PHONE} ${m(r.phone)}</a>` : m(r.phone)) : '<span class="ph-mut">Sin teléfono</span>'}</td>
            <td data-l="Estado"><span class="ph-chip ph-${esc(r.status.cls)}" title="${esc(r.status.hint)}">${esc(r.status.label)}</span>${r.lines.map((l) => `<span class="ph-mut">${m(l)}</span>`).join('')}</td>
            <td data-l="Ubicación">${r.location.url ? `<a href="${esc(r.location.url)}" target="_blank" rel="noopener noreferrer" class="ph-link">${ICON_MAP} ${esc(r.location.text)}</a>${r.location.note ? `<span class="ph-mut">${esc(r.location.note)}</span>` : ''}` : `<span class="ph-mut">${esc(r.location.text)}</span>`}</td>
            <td data-l="Observaciones">${r.notes ? `<span class="ph-notes">${m(r.notes)}</span>` : '<span class="ph-mut">Sin observaciones</span>'}${r.tags.map((t) => `<span class="ph-tag">${esc(t)}</span>`).join('')}</td>
        </tr>`).join('');
    }

    // La hoja para imprimir (una ventana nueva). meta: { condoName, userName, filterLabel, at }
    function printHtml(rows, meta) {
        const mt = meta || {};
        const body = rows.map((r) => `<tr>
            <td>${esc(r.when)}</td>
            <td><b>${esc(r.name)}</b><br>${esc(r.kind)}${r.casa ? ' · ' + esc(r.casa) : ''}</td>
            <td>${esc(r.phone || 'Sin teléfono')}</td>
            <td><b>${esc(r.status.label)}</b>${r.lines.map((l) => '<br>' + esc(l)).join('')}</td>
            <td>${r.location.url ? `${esc(r.location.coords)}${r.location.note ? ' ' + esc(r.location.note) : ''}<br><span class="u">${esc(r.location.url)}</span>` : 'Sin GPS'}</td>
            <td>${esc(r.notes || 'Sin observaciones')}${r.tags.map((t) => '<br><i>' + esc(t) + '</i>').join('')}</td>
        </tr>`).join('');
        return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Alertas de pánico atendidas</title>
<style>
@page { size: letter landscape; margin: 12mm; }
body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; font-size: 11px; margin: 0; }
h1 { font-size: 18px; margin: 0 0 2px; } p { margin: 0 0 10px; color: #475569; }
table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #cbd5e1; padding: 5px 6px; text-align: left; vertical-align: top; }
th { background: #e2e8f0; font-size: 10px; text-transform: uppercase; } tr { page-break-inside: avoid; } .u { color: #475569; word-break: break-all; font-size: 9px; }
</style></head><body>
<h1>Alertas de pánico atendidas${mt.condoName ? ' · ' + esc(mt.condoName) : ''}</h1>
<p>${esc(mt.filterLabel || '')}${mt.filterLabel ? ' · ' : ''}${rows.length} alerta${rows.length === 1 ? '' : 's'} · Impreso el ${esc(stampLabel((mt.at || new Date()).toISOString()))}${mt.userName ? ' por ' + esc(mt.userName) : ''}</p>
<table><thead><tr><th>Fecha y hora</th><th>Nombre</th><th>Teléfono</th><th>Estado</th><th>Ubicación</th><th>Observaciones</th></tr></thead><tbody>${body || '<tr><td colspan="6">Sin alertas</td></tr>'}</tbody></table>
</body></html>`;
    }

    const CSS = `
.ph-modal { max-width: 1180px; padding: 1.4rem 1.5rem 1.2rem; }
.ph-head { align-items: flex-start; }
.ph-head h3 { margin: 0; font-size: 1.3rem; font-weight: 800; }
.ph-sub { margin: .2rem 0 0; color: var(--cg-sub); font-size: .88rem; }
.ph-bar { display: flex; flex-wrap: wrap; gap: .6rem .8rem; align-items: flex-end; margin-top: .9rem; }
.ph-field { display: flex; flex-direction: column; gap: .2rem; font-size: .72rem; font-weight: 700; color: var(--cg-sub); letter-spacing: .3px; }
.ph-field select, .ph-field input { background: var(--cg-field); color: var(--cg-txt); border: 1px solid var(--cg-btn-line); border-radius: 10px; padding: .5rem .7rem; font: inherit; font-size: .92rem; font-weight: 500; letter-spacing: 0; min-height: 40px; }
.ph-grow { flex: 1 1 240px; }
.ph-check { display: flex; align-items: center; gap: .45rem; font-size: .88rem; color: var(--cg-txt); min-height: 40px; cursor: pointer; }
.ph-check input { width: 18px; height: 18px; }
.ph-dates { margin-top: .8rem; border: 1px solid var(--cg-line); border-radius: 12px; padding: .55rem .8rem; background: var(--cg-inner); }
.ph-dates summary { cursor: pointer; font-weight: 700; font-size: .9rem; }
.ph-dates .ph-bar { margin-top: .6rem; }
.ph-status { margin: .9rem 0 .5rem; font-size: .9rem; color: var(--cg-sub); min-height: 1.2em; }
.ph-status.err { color: #f87171; font-weight: 700; }
.ph-list { overflow-x: auto; border: 1px solid var(--cg-line); border-radius: 12px; }
.ph-table { width: 100%; border-collapse: collapse; font-size: .88rem; }
.ph-table th { text-align: left; font-size: .7rem; letter-spacing: .4px; color: var(--cg-sub); background: var(--cg-inner); padding: .6rem .7rem; position: sticky; top: 0; }
.ph-table td { padding: .65rem .7rem; border-top: 1px solid var(--cg-line); vertical-align: top; color: var(--cg-txt); }
.ph-table td > span, .ph-table td > a { display: block; }
.ph-mut { color: var(--cg-sub); font-size: .8rem; margin-top: .15rem; overflow-wrap: anywhere; }
.ph-notes { white-space: pre-wrap; overflow-wrap: anywhere; }
.ph-tag { display: inline-block !important; margin: .3rem .3rem 0 0; font-size: .72rem; font-weight: 700; border-radius: 999px; padding: .1rem .55rem; background: var(--cg-inner); border: 1px solid var(--cg-line); color: var(--cg-sub); }
.ph-link { color: #38bdf8; font-weight: 700; text-decoration: none; display: inline-flex !important; align-items: center; gap: .3rem; }
.ph-link:hover { text-decoration: underline; }
.ph-chip { display: inline-block !important; font-size: .74rem; font-weight: 800; letter-spacing: .3px; border-radius: 999px; padding: .15rem .6rem; text-transform: uppercase; }
.ph-att { background: rgba(245, 158, 11, .16); color: #f59e0b; border: 1px solid rgba(245, 158, 11, .45); }
.ph-res { background: rgba(22, 163, 74, .16); color: #22c55e; border: 1px solid rgba(22, 163, 74, .45); }
.ph-can { background: rgba(100, 116, 139, .18); color: #94a3b8; border: 1px solid rgba(100, 116, 139, .45); }
.ph-test td:first-child { box-shadow: inset 3px 0 0 #22c55e; }
.ph-table mark { background: rgba(250, 204, 21, .35); color: inherit; border-radius: 3px; padding: 0 1px; }
.ph-empty { padding: 1.6rem 1rem; text-align: center; color: var(--cg-sub); }
.ph-foot { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; margin-top: .9rem; }
.ph-foot .ph-spacer { flex: 1; }
.ph-end { color: var(--cg-sub); font-size: .85rem; }
body.light-mode .ph-link { color: #0369a1; }
body.light-mode .ph-att { color: #b45309; } body.light-mode .ph-res { color: #15803d; } body.light-mode .ph-can { color: #475569; }
@media (max-width: 760px) {
  .ph-modal { padding: 1rem .9rem; }
  .ph-list { border: 0; overflow: visible; }
  .ph-table thead { display: none; }
  .ph-table, .ph-table tbody, .ph-table tr, .ph-table td { display: block; width: 100%; }
  .ph-table tr { border: 1px solid var(--cg-line); border-radius: 12px; margin-bottom: .7rem; padding: .3rem 0; background: var(--cg-inner); }
  .ph-table td { border-top: 0; padding: .35rem .8rem; display: grid; grid-template-columns: 6.6rem 1fr; gap: .5rem; }
  .ph-table td::before { content: attr(data-l); font-size: .7rem; font-weight: 800; color: var(--cg-sub); letter-spacing: .3px; text-transform: uppercase; padding-top: .15rem; }
  .ph-table td > * { grid-column: 2; }
  .ph-table td > .ph-chip, .ph-table td > .ph-tag { justify-self: start; }
  .ph-test td:first-child { box-shadow: none; }
}`;

    // ── En el navegador ──
    // opts: { db, condoId, condoName, userName, button, countEl, busqueda, toast }
    function mount(opts) {
        const o = opts || {};
        const doc = document;
        const B = o.busqueda || null;
        const toast = (msg, type) => { try { if (o.toast) o.toast(msg, type); } catch (e) { /* sin aviso */ } };
        const col = () => o.db.collection('condominios').doc(o.condoId).collection('alertas_panico');

        if (!doc.getElementById('phCss')) {
            const style = doc.createElement('style');
            style.id = 'phCss';
            style.textContent = CSS;
            doc.head.appendChild(style);
        }
        const overlay = doc.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.id = 'panicHistory';
        overlay.style.display = 'none';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'phTitle');
        overlay.innerHTML = `<div class="modal cg ph-modal">
            <div class="modal-header ph-head">
                <div><h3 id="phTitle">Alertas de pánico atendidas</h3><p class="ph-sub" id="phSub"></p></div>
                <button type="button" class="btn btn-ghost btn-icon modal-close" data-ph="close" aria-label="Cerrar" title="Cerrar">&times;</button>
            </div>
            <div class="ph-bar">
                <label class="ph-field"><span>Mostrar</span><select id="phShow">${Object.keys(SHOW).map((k) => `<option value="${k}">${esc(SHOW[k].label)}</option>`).join('')}</select></label>
                <label class="ph-field ph-grow"><span>Buscar</span><input type="search" id="phSearch" placeholder="Nombre, lote, teléfono, quién la atendió u observación" autocomplete="off" spellcheck="false"></label>
                <label class="ph-check"><input type="checkbox" id="phTests"> Incluir las pruebas del vecino</label>
            </div>
            <details class="ph-dates" id="phDates">
                <summary>Buscar por fechas (para ver alertas más antiguas)</summary>
                <div class="ph-bar">
                    <label class="ph-field"><span>Desde</span><input type="date" id="phFrom"></label>
                    <label class="ph-field"><span>Hasta</span><input type="date" id="phTo"></label>
                    <button type="button" class="btn btn-primary btn-sm" data-ph="dates">Buscar</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-ph="clear" id="phClear" hidden>Quitar las fechas</button>
                </div>
            </details>
            <div class="ph-status" id="phStatus" aria-live="polite"></div>
            <div class="ph-list" id="phList"></div>
            <div class="ph-foot">
                <button type="button" class="btn btn-primary" data-ph="more" id="phMore" hidden>Ver 20 más</button>
                <span class="ph-end" id="phEnd"></span>
                <span class="ph-spacer"></span>
                <button type="button" class="btn btn-ghost btn-sm" data-ph="refresh">Actualizar</button>
                <button type="button" class="btn btn-ghost btn-sm" data-ph="print">Imprimir</button>
            </div>
        </div>`;
        doc.body.appendChild(overlay);
        const $ = (id) => doc.getElementById(id);

        // all: lo leido (todos los estados), last: el ultimo documento leido (para seguir), done: ya no hay mas
        const st = { all: [], last: null, done: false, shown: PAGE, token: 0, show: 'atendidas', tests: false, search: '', range: rangeOf('', ''), loading: false, error: '' };
        let running = null, again = false;

        async function readMore() {
            const token = st.token;
            let reads = 0;
            while (!st.done && pick(st.all, st, B).length < st.shown && reads < MAX_READS) {
                reads++;
                let q = col();
                if (st.range.start) q = q.where('createdAt', '>=', st.range.start);
                if (st.range.end) q = q.where('createdAt', '<', st.range.end);
                q = q.orderBy('createdAt', 'desc');
                if (st.last) q = q.startAfter(st.last);
                const snap = await q.limit(FETCH).get();
                if (token !== st.token) return; // cambiaron las fechas o se actualizo mientras se leia
                st.all = merge(st.all, snap.docs.map((d) => ({ ...d.data(), id: d.id })));
                if (snap.docs.length) st.last = snap.docs[snap.docs.length - 1];
                if (snap.docs.length < FETCH) st.done = true;
                paint();
            }
        }
        // Una sola lectura a la vez: lo que se pide mientras tanto se hace al terminar
        function fill() {
            if (running) { again = true; return running; }
            st.loading = true; st.error = '';
            paint();
            running = (async () => {
                do { again = false; await readMore(); } while (again);
            })().catch((error) => {
                console.error('historial de alertas', error);
                st.error = error && error.code === 'permission-denied'
                    ? 'Su usuario no puede ver las alertas de pánico (pida «Ver alertas de pánico»).'
                    : 'No se pudieron leer las alertas. Revise la conexión y toque «Actualizar».';
            }).finally(() => { running = null; st.loading = false; paint(); });
            return running;
        }
        function reset() {
            st.token++;
            st.all = []; st.last = null; st.done = false; st.shown = PAGE;
            return fill();
        }

        function mark(text) { return st.search && B && typeof B.highlight === 'function' ? B.highlight(text, st.search) : esc(text); }
        function paint() {
            if (overlay.style.display === 'none') return;
            const list = pick(st.all, st, B);
            const rows = list.slice(0, st.shown).map(rowOf);
            const showLabel = SHOW[st.show].label.toLowerCase();
            $('phSub').textContent = st.range.label
                ? `${st.range.label}: ${showLabel}.`
                : `Las ${PAGE} más recientes que ya atendió la garita (${showLabel}). Las que esperan siguen en la barra roja.`;
            $('phClear').hidden = !st.range.label;
            const tests = hiddenTests(st.all, st);
            const statusEl = $('phStatus');
            statusEl.classList.toggle('err', !!st.error);
            if (st.error) statusEl.textContent = st.error;
            else if (st.loading && !rows.length) statusEl.textContent = 'Buscando alertas...';
            else if (!rows.length) statusEl.textContent = '';
            else statusEl.textContent = `Mostrando ${rows.length} alerta${rows.length === 1 ? '' : 's'}${st.search ? ` que coinciden con «${st.search}»` : ''}${st.loading ? ' · buscando más...' : ''}${tests ? ` · ${tests} prueba${tests === 1 ? '' : 's'} del vecino oculta${tests === 1 ? '' : 's'}` : ''}`;
            if (rows.length) {
                $('phList').innerHTML = `<table class="ph-table"><thead><tr><th>Fecha y hora</th><th>Nombre</th><th>Teléfono</th><th>Estado</th><th>Ubicación</th><th>Observaciones</th></tr></thead><tbody>${rowsHtml(rows, mark)}</tbody></table>`;
            } else if (!st.loading && !st.error) {
                const why = st.search ? `Ninguna alerta coincide con «${esc(st.search)}».`
                    : st.range.label ? 'No hay alertas así en esas fechas.' : 'Todavía no hay alertas así.';
                $('phList').innerHTML = `<div class="ph-empty">${why}${tests ? ` Hay ${tests} prueba${tests === 1 ? '' : 's'} del vecino: marque «Incluir las pruebas del vecino».` : ''}</div>`;
            } else if (!rows.length) {
                $('phList').innerHTML = '';
            }
            const more = list.length > st.shown || !st.done;
            $('phMore').hidden = !rows.length || !more || !!st.error;
            $('phMore').disabled = st.loading;
            $('phEnd').textContent = rows.length && !more && !st.error ? (st.range.label ? 'Son todas las de esas fechas.' : 'No hay más alertas.') : '';
        }

        function open() {
            overlay.style.display = 'flex';
            $('phTo').max = todayKey(); $('phFrom').max = todayKey();
            reset();
            setTimeout(() => { try { overlay.querySelector('[data-ph="close"]').focus(); } catch (e) { /* sin foco */ } }, 30);
        }
        function close() { overlay.style.display = 'none'; }

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) { close(); return; }
            const btn = e.target.closest('[data-ph]');
            if (!btn) return;
            const act = btn.dataset.ph;
            if (act === 'close') close();
            else if (act === 'more') { st.shown += PAGE; fill(); }
            else if (act === 'refresh') reset();
            else if (act === 'dates') {
                const r = rangeOf($('phFrom').value, $('phTo').value);
                if (r.error) { toast(r.error, 'warning'); return; }
                if (!r.label) { toast('Escriba la fecha «Desde», «Hasta» o las dos.', 'warning'); return; }
                st.range = r;
                reset();
            } else if (act === 'clear') {
                $('phFrom').value = ''; $('phTo').value = '';
                st.range = rangeOf('', '');
                reset();
            } else if (act === 'print') printNow();
        });
        doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && overlay.style.display !== 'none') close(); });
        $('phShow').addEventListener('change', (e) => { st.show = SHOW[e.target.value] ? e.target.value : 'atendidas'; st.shown = PAGE; fill(); });
        $('phTests').addEventListener('change', (e) => { st.tests = !!e.target.checked; st.shown = PAGE; fill(); });
        let typing = null;
        $('phSearch').addEventListener('input', (e) => {
            clearTimeout(typing);
            typing = setTimeout(() => { st.search = e.target.value.trim().slice(0, 80); st.shown = PAGE; paint(); fill(); }, 350);
        });
        $('phSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });

        function printNow() {
            const rows = pick(st.all, st, B).slice(0, st.shown).map(rowOf);
            if (!rows.length) { toast('No hay alertas que imprimir.', 'warning'); return; }
            const w = window.open('', '_blank');
            if (!w) { toast('El navegador bloqueó la ventana de impresión: permita las ventanas emergentes de garita.app.', 'warning'); return; }
            const filterLabel = `${st.range.label ? st.range.label + ': ' : ''}${SHOW[st.show].label}${st.tests ? ', con las pruebas del vecino' : ''}${st.search ? `, que coinciden con «${st.search}»` : ''}`;
            w.document.open();
            w.document.write(printHtml(rows, { condoName: o.condoName, userName: o.userName, filterLabel, at: new Date() }));
            w.document.close();
            w.focus();
            setTimeout(() => { try { w.print(); } catch (e) { /* la persona imprime desde la ventana */ } }, 300);
        }

        // La cifra de hoy en el boton, en vivo; con la ventana abierta, las de hoy tambien se actualizan solas
        let todayKeyNow = '', unsubToday = null;
        function watchToday() {
            const key = todayKey();
            if (key === todayKeyNow) return;
            todayKeyNow = key;
            if (unsubToday) unsubToday();
            unsubToday = col().where('createdAt', '>=', dayStartIso(key)).onSnapshot((snap) => {
                const list = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
                if (o.countEl) o.countEl.textContent = String(countToday(list, Date.now()));
                if (overlay.style.display !== 'none' && !st.loading && st.all.length) {
                    // Solo lo que cabe en lo que se esta viendo: sin fechas, o con un rango que llega hasta hoy
                    const fits = (a) => (!st.range.start || str(a.createdAt) >= st.range.start) && (!st.range.end || str(a.createdAt) < st.range.end);
                    st.all = merge(st.all, list.filter(fits));
                    paint();
                }
            }, (error) => {
                console.error('alertas de hoy', error);
                if (o.countEl) o.countEl.textContent = '—';
            });
        }
        watchToday();
        setInterval(watchToday, 60000);

        if (o.button) {
            o.button.style.display = '';
            o.button.addEventListener('click', open);
        }
        return { open, close };
    }

    return {
        PAGE, FETCH, MAX_READS, STATUS, SHOW,
        esc, gtParts, dayKey, todayKey, stampLabel, whenLabel, dayLabel, dayStartIso, nextDayIso, rangeOf, durationLabel,
        isTest, statusOf, hasGps, mapUrl, telHref, waSummary, rowOf, fieldsOf, pick, hiddenTests, countToday, merge,
        rowsHtml, printHtml, mount
    };
});
