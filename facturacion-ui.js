/* ═══════════════════════════════════════════════════════════════
   SISDEL - Facturacion electronica FEL (SAT Guatemala) con Digifact
   ───────────────────────────────────────────────────────────────
   La pantalla de facturar.html: Emitir (a mano: tipo de documento, receptor y lineas libres), Historial del mes
   (PDF, WhatsApp y anular) y Conexion (solo el Master: credenciales de Digifact y datos del emisor de ese condominio).
   Todo lo hace el servidor (functions/src/fel): aqui no hay credenciales ni se arma el documento. El navegador solo lee
   condominios/{c}/fel_config/emisor, fel_uso/{mes} y facturas (reglas: facturas.ver).
   Requiere firebase-client.js, sisdel-core.js, sisdel-busqueda.js y styles.css.
   ═══════════════════════════════════════════════════════════════ */
const SisdelFacturacion = (() => {
    const DOCS = {
        FACT: { label: 'Factura', hint: 'Con IVA incluido (régimen general). Frase de ISR según el régimen del emisor, p. ej. 1-1 o 1-2.' },
        RECI: { label: 'Recibo', hint: 'Sin IVA. Cuotas a asociaciones: 4-5 (exenta del IVA, art. 7 núm. 10).' },
        RDON: { label: 'Recibo por donación', hint: 'Sin IVA. Entes no lucrativos: 8-4 (exenta del ISR) y 4-4 (donaciones, art. 7 núm. 9). Exige el tipo de personería.' }
    };
    const ENV_LABEL = { test: 'Pruebas', prod: 'Producción', simulado: 'Simulado' };
    const CF_LIMIT = 2500;
    const ICON = {
        plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
        trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
        search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
        download: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
        print: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
        send: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
        check: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
    };

    const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = (n) => 'Q ' + (Number(n) || 0).toLocaleString('es-GT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    const cleanNit = (nit) => String(nit || '').toUpperCase().replace(/[^0-9K]/g, '');
    function validNit(nit) {
        const s = cleanNit(nit);
        if (!/^\d{1,11}[\dK]$/.test(s)) return false;
        const body = s.slice(0, -1);
        let sum = 0;
        for (let i = 0; i < body.length; i++) sum += Number(body[i]) * (body.length + 1 - i);
        const mod = (11 - (sum % 11)) % 11;
        return s.slice(-1) === (mod === 10 ? 'K' : String(mod));
    }
    const validCui = (cui) => /^\d{13}$/.test(String(cui || '').replace(/\D/g, ''));
    const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/-/g, '');
    const monthKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const dateText = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('es-GT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
    // "4-5, 8-4" <-> [{ tipo: 4, escenario: 5 }, ...]
    const parsePhrases = (value) => String(value || '').split(/[,;\n]+/).map((part) => /^\s*(\d{1,2})\s*[-/. ]\s*(\d{1,2})\s*$/.exec(part)).filter(Boolean).map((m) => ({ tipo: Number(m[1]), escenario: Number(m[2]) }));
    const phrasesText = (list) => (Array.isArray(list) ? list : []).map((p) => `${p.tipo}-${p.escenario}`).join(', ');

    function mount(root, opts) {
        const { condominioId, isMaster } = opts;
        const can = opts.can || (() => false);
        const S = SISDEL; // el nucleo (sisdel-core.js) es una constante global, no una propiedad de window
        const db = () => window.sisdelFirebase.db;
        const call = (name, data) => window.sisdelFirebase.functions.httpsCallable(name)({ ...data, ...(isMaster ? { condominioId } : {}) }).then((r) => r.data);
        const condoRef = () => db().collection('condominios').doc(condominioId);
        const toast = (message, type) => S.showToast(message, type);
        const errorText = (error) => (error && error.message && !/^internal$/i.test(error.message) ? error.message : 'No se pudo completar. Intente de nuevo.');

        const state = {
            config: null, usage: {}, tab: 'emitir', requestId: newId(), busy: false, last: null,
            buyerKind: 'NIT', residents: null, resident: null, month: monthKey(), invoices: [], stops: []
        };
        const canIssue = isMaster || can('facturas.emitir');
        const canCancel = isMaster || can('facturas.anular');
        // Buscar un residente para llenar el receptor: hace falta ver usuarios y sus datos de Finanzas (ahi estan NIT y DPI)
        const canResidents = !isMaster && can('usuarios.ver') && can('finanzas.ver');

        root.innerHTML = `
            <div class="fel">
                <div class="card fel-status" id="felStatus"></div>
                <div class="tabs fel-tabs" id="felTabs">
                    <button class="tab active" data-tab="emitir">Emitir</button>
                    <button class="tab" data-tab="historial">Historial</button>
                    ${isMaster ? '<button class="tab" data-tab="conexion">Conexión</button>' : ''}
                </div>
                <section id="felEmitir"></section>
                <section id="felHistorial" style="display:none;"></section>
                <section id="felConexion" style="display:none;"></section>
            </div>`;
        const $ = (selector) => root.querySelector(selector);

        root.querySelector('#felTabs').addEventListener('click', (event) => {
            const tab = event.target.closest('.tab');
            if (tab) showTab(tab.dataset.tab);
        });
        function showTab(tab) {
            state.tab = tab;
            root.querySelectorAll('#felTabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
            $('#felEmitir').style.display = tab === 'emitir' ? '' : 'none';
            $('#felHistorial').style.display = tab === 'historial' ? '' : 'none';
            $('#felConexion').style.display = tab === 'conexion' ? '' : 'none';
            if (tab === 'historial') loadHistory();
        }

        // ── Estado del emisor y contador del mes ──
        const enabledDocs = () => Object.keys(DOCS).filter((type) => state.config && state.config.docs && state.config.docs[type] && state.config.docs[type].enabled);
        function paintStatus() {
            const c = state.config;
            const box = $('#felStatus');
            if (!c || !c.configured) {
                box.innerHTML = `<p style="margin:0; font-weight:600;">La facturación electrónica todavía no está configurada para este condominio.</p>
                    <p class="text-sm text-muted" style="margin:0.35rem 0 0;">${isMaster ? 'Cargue las credenciales de Digifact y los datos del emisor en Conexión.' : 'Pida a SISDEL que active el servicio y cargue la conexión con Digifact.'}</p>`;
                return;
            }
            const live = c.env === 'prod';
            const used = Number(state.usage[live ? 'emitidos' : 'pruebas']) || 0;
            const voided = Number(state.usage[live ? 'anulados' : 'pruebas_anuladas']) || 0;
            const quota = Number(c.quota) || 0;
            box.innerHTML = `
                <div class="fel-status-row">
                    <div>
                        <p class="text-xs text-muted" style="margin:0;">Emisor</p>
                        <p style="margin:0.15rem 0 0; font-weight:700;">${esc(c.sellerName)}</p>
                        <p class="text-sm text-muted" style="margin:0.15rem 0 0;">NIT ${esc(c.taxId)} · Establecimiento ${esc((c.branch || {}).code || '1')}</p>
                    </div>
                    <div>
                        <p class="text-xs text-muted" style="margin:0;">Ambiente</p>
                        <p style="margin:0.25rem 0 0;"><span class="badge ${live ? 'badge-success' : 'badge-warning'}">${esc(ENV_LABEL[c.env] || c.env)}</span>${c.active === false ? ' <span class="badge badge-danger">Desactivado</span>' : ''}</p>
                    </div>
                    <div>
                        <p class="text-xs text-muted" style="margin:0;">Documentos de este mes${live ? '' : ' (pruebas)'}</p>
                        <p style="margin:0.15rem 0 0; font-weight:700; font-size:1.35rem;">${used}${quota && live ? ` <span class="text-sm text-muted" style="font-weight:500;">de ${quota}</span>` : ''}</p>
                        ${voided ? `<p class="text-xs text-muted" style="margin:0;">${voided} anulado${voided === 1 ? '' : 's'}</p>` : ''}
                    </div>
                </div>
                ${live ? '' : '<p class="text-xs" style="margin:0.75rem 0 0; color:var(--warning);">Ambiente de pruebas: estos documentos no tienen validez ante la SAT.</p>'}`;
        }

        // ── Emitir ──
        const lines = [{ description: '', qty: 1, price: '', type: 'Servicio' }];
        function paintEmit() {
            const box = $('#felEmitir');
            if (state.last) return paintResult(box);
            const types = enabledDocs();
            if (!state.config || !state.config.configured || !types.length) { box.innerHTML = ''; return; }
            if (!canIssue) { box.innerHTML = '<div class="card"><p class="text-muted" style="margin:0;">Su usuario puede ver el historial, pero no emitir documentos.</p></div>'; return; }
            box.innerHTML = `
                <form class="card" id="felForm" autocomplete="off">
                    <div class="form-group">
                        <label for="felDocType">Tipo de documento</label>
                        <select class="form-input" id="felDocType">${types.map((t) => `<option value="${t}">${esc(DOCS[t].label)}</option>`).join('')}</select>
                    </div>
                    ${canResidents ? `<div class="form-group" style="position:relative;">
                        <label for="felResident">Residente (opcional)</label>
                        <input class="form-input" id="felResident" placeholder="Busque por nombre, casa o NIT para llenar el receptor">
                        <div class="fel-suggest" id="felSuggest" style="display:none;"></div>
                    </div>` : ''}
                    <div class="form-group">
                        <label>Receptor</label>
                        <div class="fel-seg" id="felBuyerKind">
                            <button type="button" data-kind="NIT">NIT</button>
                            <button type="button" data-kind="CUI">DPI</button>
                            <button type="button" data-kind="CF">Consumidor final</button>
                        </div>
                    </div>
                    <div class="fel-grid" id="felBuyerId">
                        <div class="form-group">
                            <label for="felTaxId" id="felTaxIdLabel">NIT</label>
                            <div style="display:flex; gap:0.5rem;">
                                <input class="form-input" id="felTaxId" inputmode="text" maxlength="20">
                                <button type="button" class="btn btn-ghost" id="felLookup" style="border:1px solid var(--border-strong); gap:0.35rem; white-space:nowrap;">${ICON.search} Buscar</button>
                            </div>
                        </div>
                        <div class="form-group">
                            <label for="felName">Nombre</label>
                            <input class="form-input" id="felName" maxlength="200">
                        </div>
                    </div>
                    <label style="display:block; font-size:0.875rem; font-weight:600; margin-bottom:0.6rem; color:var(--text-secondary);">Detalle</label>
                    <div id="felLines"></div>
                    <button type="button" class="btn btn-ghost btn-sm" id="felAddLine" style="border:1px solid var(--border-strong); gap:0.35rem;">${ICON.plus} Agregar línea</button>
                    <details class="fel-more">
                        <summary>Información completa</summary>
                        <div class="form-group" style="margin-top:1rem;">
                            <label for="felAddress">Dirección del receptor</label>
                            <input class="form-input" id="felAddress" maxlength="200" placeholder="CIUDAD">
                        </div>
                        <div class="form-group">
                            <label for="felNotes">Observaciones</label>
                            <input class="form-input" id="felNotes" maxlength="500">
                        </div>
                    </details>
                    <div class="fel-total">
                        <span class="text-muted">Total</span>
                        <strong id="felTotal">Q 0.00</strong>
                    </div>
                    <p class="text-sm" id="felWarn" style="display:none; color:var(--warning); margin:0 0 1rem;"></p>
                    <button type="submit" class="btn btn-primary btn-lg" id="felSubmit" style="width:100%;">Emitir documento</button>
                </form>`;
            paintLines();
            paintBuyerKind();
            $('#felBuyerKind').addEventListener('click', (event) => {
                const button = event.target.closest('button[data-kind]');
                if (!button) return;
                state.buyerKind = button.dataset.kind;
                paintBuyerKind();
            });
            $('#felLookup').addEventListener('click', lookupNit);
            $('#felTaxId').addEventListener('keydown', (event) => { if (event.key === 'Enter' && state.buyerKind === 'NIT') { event.preventDefault(); lookupNit(); } });
            $('#felAddLine').addEventListener('click', () => { lines.push({ description: '', qty: 1, price: '', type: 'Servicio' }); paintLines(); });
            $('#felLines').addEventListener('input', (event) => {
                const row = event.target.closest('[data-line]');
                if (!row) return;
                lines[Number(row.dataset.line)][event.target.dataset.field] = event.target.value;
                paintTotal();
            });
            $('#felLines').addEventListener('click', (event) => {
                const button = event.target.closest('[data-remove]');
                if (!button) return;
                lines.splice(Number(button.dataset.remove), 1);
                paintLines();
            });
            $('#felForm').addEventListener('submit', (event) => { event.preventDefault(); submit(); });
            if (canResidents) bindResidentSearch();
        }
        const lineTotal = (line) => round2((Number(line.qty) || 0) * (Number(line.price) || 0));
        const total = () => round2(lines.reduce((sum, line) => sum + lineTotal(line), 0));
        function paintLines() {
            $('#felLines').innerHTML = lines.map((line, i) => `
                <div class="fel-line" data-line="${i}">
                    <input class="form-input" data-field="description" placeholder="Descripción" maxlength="500" value="${esc(line.description)}" aria-label="Descripción de la línea ${i + 1}">
                    <input class="form-input" data-field="qty" type="number" min="0.0001" step="any" value="${esc(line.qty)}" aria-label="Cantidad" title="Cantidad">
                    <input class="form-input" data-field="price" type="number" min="0.01" step="0.01" placeholder="Precio" value="${esc(line.price)}" aria-label="Precio" title="Precio unitario">
                    <select class="form-input" data-field="type" aria-label="Bien o servicio"><option value="Servicio"${line.type === 'Servicio' ? ' selected' : ''}>Servicio</option><option value="Bien"${line.type === 'Bien' ? ' selected' : ''}>Bien</option></select>
                    ${lines.length > 1 ? `<button type="button" class="btn btn-ghost btn-icon" data-remove="${i}" title="Quitar línea" aria-label="Quitar línea">${ICON.trash}</button>` : '<span></span>'}
                </div>`).join('');
            paintTotal();
        }
        function paintTotal() {
            const sum = total();
            $('#felTotal').textContent = money(sum);
            const warn = $('#felWarn');
            const blocked = state.buyerKind === 'CF' && sum >= CF_LIMIT;
            warn.style.display = blocked ? '' : 'none';
            warn.textContent = blocked ? `Desde ${money(CF_LIMIT)} la SAT no admite consumidor final: elija NIT o DPI.` : '';
        }
        function paintBuyerKind() {
            root.querySelectorAll('#felBuyerKind button').forEach((b) => b.classList.toggle('active', b.dataset.kind === state.buyerKind));
            const cf = state.buyerKind === 'CF';
            $('#felBuyerId').style.display = cf ? 'none' : '';
            $('#felTaxIdLabel').textContent = state.buyerKind === 'CUI' ? 'DPI (13 números)' : 'NIT';
            $('#felLookup').style.display = state.buyerKind === 'NIT' ? '' : 'none';
            paintTotal();
        }
        async function lookupNit() {
            const nit = cleanNit($('#felTaxId').value);
            if (!validNit(nit)) return toast('El NIT no es válido: revise los números y el dígito verificador.', 'warning');
            const button = $('#felLookup');
            button.disabled = true;
            try {
                const result = await call('felLookupNit', { nit });
                if (result.ok) { $('#felName').value = result.name; $('#felTaxId').value = result.nit; } else toast('La SAT no devolvió un nombre para ese NIT.', 'warning');
            } catch (error) { toast(errorText(error), 'error'); } finally { button.disabled = false; }
        }

        // Receptor desde un residente: su NIT si lo tiene, si no su DPI y, si no, consumidor final
        function bindResidentSearch() {
            const input = $('#felResident');
            const list = $('#felSuggest');
            const load = async () => {
                if (state.residents) return state.residents;
                const [users, extras] = await Promise.all([S.getUsers(condominioId), S.getFinanceResidents(condominioId)]);
                const byId = {};
                (extras || []).forEach((e) => { byId[e.id] = e; });
                state.residents = (users || []).filter((u) => u.role === 'vecino').map((u) => ({ ...u, extra: byId[u.id] || {} }));
                return state.residents;
            };
            input.addEventListener('input', async () => {
                const term = input.value.trim();
                if (term.length < 2) { list.style.display = 'none'; return; }
                const all = await load();
                const found = SisdelBusqueda.filter(all, term, (r) => [r.name, r.casa, r.extra.propietario, r.extra.nit, r.extra.dpi], { limit: 8 });
                list.innerHTML = found.length ? found.map((r) => `<button type="button" data-resident="${esc(r.id)}"><strong>${esc(r.name)}</strong><span class="text-xs text-muted"> ${esc(r.casa || '')}${r.extra.nit ? ' · NIT ' + esc(r.extra.nit) : ''}</span></button>`).join('')
                    : '<p class="text-sm text-muted" style="margin:0; padding:0.6rem 0.85rem;">Sin resultados</p>';
                list.style.display = '';
            });
            list.addEventListener('click', (event) => {
                const button = event.target.closest('[data-resident]');
                if (!button) return;
                const r = state.residents.find((x) => x.id === button.dataset.resident);
                list.style.display = 'none';
                if (!r) return;
                state.resident = r;
                input.value = `${r.name}${r.casa ? ' · ' + r.casa : ''}`;
                const nit = cleanNit(r.extra.nit);
                const dpi = String(r.extra.dpi || '').replace(/\D/g, '');
                state.buyerKind = validNit(nit) && nit.length > 1 ? 'NIT' : validCui(dpi) ? 'CUI' : 'CF';
                $('#felTaxId').value = state.buyerKind === 'NIT' ? nit : state.buyerKind === 'CUI' ? dpi : '';
                $('#felName').value = state.buyerKind === 'CF' ? '' : (r.extra.propietario || r.name || '');
                if (r.extra.direccion) $('#felAddress').value = r.extra.direccion;
                paintBuyerKind();
                if (state.buyerKind === 'NIT') lookupNit();
            });
            input.addEventListener('blur', () => setTimeout(() => { list.style.display = 'none'; }, 200));
        }

        function readForm() {
            const kind = state.buyerKind;
            const buyer = { kind, taxId: kind === 'CF' ? 'CF' : $('#felTaxId').value.trim(), name: kind === 'CF' ? '' : $('#felName').value.trim(), address: $('#felAddress').value.trim() };
            const items = lines.map((line) => ({ description: String(line.description || '').trim(), qty: Number(line.qty), price: Number(line.price), type: line.type }));
            if (items.some((item) => !item.description)) return { error: 'Escriba la descripción de cada línea.' };
            if (items.some((item) => !(item.qty > 0) || !(item.price > 0))) return { error: 'La cantidad y el precio de cada línea deben ser mayores que cero.' };
            if (kind === 'NIT' && !validNit(buyer.taxId)) return { error: 'El NIT del receptor no es válido.' };
            if (kind === 'CUI' && !validCui(buyer.taxId)) return { error: 'El DPI del receptor debe tener 13 números.' };
            if (kind !== 'CF' && !buyer.name) return { error: kind === 'NIT' ? 'Falta el nombre del receptor: pulse Buscar.' : 'Escriba el nombre del receptor.' };
            if (kind === 'CF' && total() >= CF_LIMIT) return { error: `Desde ${money(CF_LIMIT)} la SAT no admite consumidor final.` };
            return { input: { requestId: state.requestId, docType: $('#felDocType').value, buyer, items, observaciones: $('#felNotes').value.trim(), residentId: state.resident ? state.resident.id : null } };
        }
        async function submit() {
            if (state.busy) return;
            const { input, error } = readForm();
            if (error) return toast(error, 'warning');
            const live = state.config.env === 'prod';
            const who = input.buyer.kind === 'CF' ? 'Consumidor final' : `${input.buyer.name} (${input.buyer.kind === 'CUI' ? 'DPI' : 'NIT'} ${input.buyer.taxId})`;
            const ask = `¿Emitir ${DOCS[input.docType].label} por ${money(total())}?\n\nReceptor: ${who}\n${live ? 'Se certifica ante la SAT y tiene validez fiscal.' : 'Ambiente de pruebas: sin validez fiscal.'}`;
            if (!confirm(ask)) return;
            const button = $('#felSubmit');
            state.busy = true; button.disabled = true; button.textContent = 'Certificando...';
            try {
                const result = await call('felIssue', input);
                if (result.ok) {
                    state.last = { ...result, docType: input.docType, buyer: input.buyer, total: result.total, phone: state.resident ? state.resident.phone : '' };
                    state.requestId = newId();
                    lines.splice(0, lines.length, { description: '', qty: 1, price: '', type: 'Servicio' });
                    state.resident = null;
                    paintEmit();
                } else {
                    toast(result.message || 'Digifact no certificó el documento.', 'error');
                    // Sin respuesta de Digifact: el siguiente intento es otro documento solo si el usuario lo decide
                    if (result.uncertain) alert(result.message);
                }
            } catch (err) { toast(errorText(err), 'error'); } finally {
                state.busy = false;
                const again = $('#felSubmit');
                if (again) { again.disabled = false; again.textContent = 'Emitir documento'; }
            }
        }
        function paintResult(box) {
            const r = state.last;
            box.innerHTML = `
                <div class="card fel-result">
                    <div class="fel-ok">${ICON.check}</div>
                    <h3 style="margin:0.75rem 0 0.25rem;">${esc(DOCS[r.docType].label)} ${r.repeated ? 'ya estaba certificado' : 'certificado'}</h3>
                    <p class="text-muted" style="margin:0;">${esc(money(r.total))}</p>
                    <dl class="fel-data">
                        <dt>Autorización</dt><dd>${esc(r.authNumber)}</dd>
                        <dt>Serie</dt><dd>${esc(r.serial || '')}</dd>
                        <dt>Número</dt><dd>${esc(r.number || '')}</dd>
                    </dl>
                    <div class="fel-actions">
                        <button class="btn btn-primary" data-act="download">${ICON.download} Descargar PDF</button>
                        <button class="btn btn-ghost" data-act="print" style="border:1px solid var(--border-strong);">${ICON.print} Imprimir</button>
                        <button class="btn btn-ghost" data-act="whatsapp" style="border:1px solid var(--border-strong);">${ICON.send} Enviar por WhatsApp</button>
                    </div>
                    <button class="btn btn-ghost" data-act="new" style="margin-top:1rem;">Emitir otro documento</button>
                </div>`;
            box.querySelector('.fel-result').addEventListener('click', (event) => {
                const button = event.target.closest('[data-act]');
                if (!button) return;
                const act = button.dataset.act;
                if (act === 'new') { state.last = null; state.buyerKind = 'NIT'; paintEmit(); return; }
                const doc = { id: r.id, docType: r.docType, authNumber: r.authNumber, number: r.number, total: r.total, buyer: r.buyer, phone: r.phone };
                documentAction(act, doc, r.pdfBase64);
            });
        }

        // ── PDF: descargar, imprimir y WhatsApp ──
        async function pdfBlob(id, base64) {
            let data = base64;
            if (!data) {
                const snap = await condoRef().collection('facturas').doc(id).collection('archivos').doc('pdf').get();
                data = snap.exists ? snap.data().data : null;
            }
            if (!data) throw new Error('Este documento no tiene PDF guardado.');
            const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
            return new Blob([bytes], { type: 'application/pdf' });
        }
        const fileName = (doc) => `${DOCS[doc.docType] ? DOCS[doc.docType].label.replace(/\s+/g, '-') : 'Documento'}-${doc.number || doc.authNumber || doc.id}.pdf`;
        async function documentAction(act, doc, base64) {
            try {
                const blob = await pdfBlob(doc.id, base64);
                const name = fileName(doc);
                if (act === 'download') return save(blob, name);
                if (act === 'print') {
                    const url = URL.createObjectURL(blob);
                    const win = window.open(url, '_blank');
                    if (!win) { toast('Permita las ventanas emergentes para imprimir.', 'warning'); return; }
                    setTimeout(() => URL.revokeObjectURL(url), 60000);
                    return;
                }
                // WhatsApp: en el celular se comparte el PDF; en la computadora se descarga y se abre el chat con el texto
                const message = `Le compartimos su ${DOCS[doc.docType].label.toLowerCase()} electrónico${doc.number ? ' No. ' + doc.number : ''} de ${state.config.sellerName} por ${money(doc.total)}.\nAutorización SAT: ${doc.authNumber}`;
                const file = new File([blob], name, { type: 'application/pdf' });
                if (navigator.canShare && navigator.canShare({ files: [file] })) {
                    await navigator.share({ files: [file], text: message });
                    return;
                }
                save(blob, name);
                const phone = String(doc.phone || '').replace(/\D/g, '');
                const to = phone.length === 8 ? '502' + phone : phone.length >= 10 ? phone : '';
                window.open(`https://wa.me/${to}?text=${encodeURIComponent(message)}`, '_blank');
                toast('El PDF se descargó: adjúntelo en el chat de WhatsApp.', 'info');
            } catch (error) {
                if (error && error.name === 'AbortError') return;
                toast(errorText(error), 'error');
            }
        }
        function save(blob, name) {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url; a.download = name;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        }

        // ── Historial del mes ──
        const STATUS = {
            certified: ['Certificado', 'badge-success'], canceled: ['Anulado', 'badge-danger'], failed: ['No certificado', 'badge-warning'],
            processing: ['En proceso', 'badge-info'], uncertain: ['Sin confirmar', 'badge-warning']
        };
        async function loadHistory() {
            const box = $('#felHistorial');
            if (!box.dataset.ready) {
                box.dataset.ready = '1';
                box.innerHTML = `
                    <div class="card">
                        <div class="fel-history-head">
                            <div class="form-group" style="margin:0;"><label for="felMonth">Mes</label><input class="form-input" type="month" id="felMonth" value="${state.month}"></div>
                            <div class="form-group" style="margin:0; flex:1; min-width:12rem;"><label for="felFind">Buscar</label><input class="form-input" id="felFind" placeholder="Receptor, NIT, número o autorización"></div>
                        </div>
                        <p class="text-sm text-muted" id="felHistorySummary" style="margin:1rem 0;"></p>
                        <div id="felHistoryList"></div>
                    </div>`;
                $('#felMonth').addEventListener('change', (event) => { state.month = event.target.value || monthKey(); loadHistory(); });
                $('#felFind').addEventListener('input', paintHistory);
                $('#felHistoryList').addEventListener('click', onHistoryClick);
            }
            $('#felHistoryList').innerHTML = '<p class="text-muted">Cargando...</p>';
            const [year, month] = state.month.split('-').map(Number);
            const from = new Date(year, month - 1, 1).toISOString();
            const to = new Date(year, month, 1).toISOString();
            try {
                const snap = await condoRef().collection('facturas').where('createdAt', '>=', from).where('createdAt', '<', to).orderBy('createdAt', 'desc').limit(1500).get();
                state.invoices = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
                paintHistory();
            } catch (error) {
                console.warn('facturas', error);
                $('#felHistoryList').innerHTML = '<p class="text-muted">No se pudo leer el historial.</p>';
            }
        }
        function paintHistory() {
            const term = ($('#felFind').value || '').trim();
            const all = state.invoices;
            const shown = term ? SisdelBusqueda.filter(all, term, (f) => [(f.buyer || {}).name, (f.buyer || {}).taxId, f.number, f.authNumber, f.serial, (f.items || []).map((i) => i.description).join(' ')]) : all;
            const good = all.filter((f) => f.status === 'certified');
            $('#felHistorySummary').textContent = all.length
                ? `${good.length} certificado${good.length === 1 ? '' : 's'} por ${money(good.reduce((s, f) => s + (Number(f.total) || 0), 0))} · ${all.filter((f) => f.status === 'canceled').length} anulados`
                : 'No hay documentos en este mes.';
            $('#felHistoryList').innerHTML = shown.map((f) => {
                const [label, badge] = STATUS[f.status] || [f.status, 'badge-info'];
                const buyer = f.buyer || {};
                const first = (f.items || [])[0];
                return `
                    <div class="fel-row">
                        <div class="fel-row-main">
                            <p style="margin:0; font-weight:700;">${esc(buyer.name || 'Consumidor final')} <span class="badge ${badge}">${esc(label)}</span>${f.env !== 'prod' ? ' <span class="badge badge-warning">Prueba</span>' : ''}</p>
                            <p class="text-sm text-muted" style="margin:0.2rem 0 0;">${esc((DOCS[f.docType] || {}).label || f.docType)}${f.number ? ' No. ' + esc(f.number) : ''} · ${esc(buyer.taxId || 'CF')} · ${esc(dateText(f.createdAt))}</p>
                            ${first ? `<p class="text-sm text-muted" style="margin:0.2rem 0 0;">${esc(first.description)}${f.items.length > 1 ? ` y ${f.items.length - 1} más` : ''}</p>` : ''}
                            ${f.status === 'canceled' ? `<p class="text-xs" style="margin:0.2rem 0 0; color:var(--danger);">Anulado: ${esc(f.cancelReason || '')}</p>` : ''}
                            ${f.error && f.status !== 'certified' && f.status !== 'canceled' ? `<p class="text-xs" style="margin:0.2rem 0 0; color:var(--warning);">${esc(f.error)}</p>` : ''}
                        </div>
                        <div class="fel-row-side">
                            <strong>${esc(money(f.total))}</strong>
                            <div class="fel-row-actions">
                                ${f.hasPdf ? `<button class="btn btn-ghost btn-icon" data-doc="${esc(f.id)}" data-act="download" title="Descargar PDF" aria-label="Descargar PDF">${ICON.download}</button>
                                <button class="btn btn-ghost btn-icon" data-doc="${esc(f.id)}" data-act="print" title="Imprimir" aria-label="Imprimir">${ICON.print}</button>
                                <button class="btn btn-ghost btn-icon" data-doc="${esc(f.id)}" data-act="whatsapp" title="Enviar por WhatsApp" aria-label="Enviar por WhatsApp">${ICON.send}</button>` : ''}
                                ${f.status === 'certified' && canCancel ? `<button class="btn btn-ghost btn-sm" data-doc="${esc(f.id)}" data-act="cancel" style="color:var(--danger);">Anular</button>` : ''}
                            </div>
                        </div>
                    </div>`;
            }).join('');
        }
        async function onHistoryClick(event) {
            const button = event.target.closest('[data-doc]');
            if (!button) return;
            const doc = state.invoices.find((f) => f.id === button.dataset.doc);
            if (!doc) return;
            if (button.dataset.act !== 'cancel') return documentAction(button.dataset.act, doc, null);
            const reason = prompt(`Motivo de la anulación de ${(DOCS[doc.docType] || {}).label || 'documento'}${doc.number ? ' No. ' + doc.number : ''} (${money(doc.total)}).\n\nLa anulación se envía a la SAT y no se deshace.`);
            if (reason == null) return;
            if (reason.trim().length < 5) return toast('Escriba el motivo de la anulación.', 'warning');
            button.disabled = true;
            try {
                const result = await call('felCancel', { id: doc.id, reason: reason.trim() });
                if (result.ok) { toast('Documento anulado.', 'success'); loadHistory(); } else toast(result.message || 'Digifact no anuló el documento.', 'error');
            } catch (error) { toast(errorText(error), 'error'); } finally { button.disabled = false; }
        }

        // ── Conexion (solo el Master) ──
        function paintConnection() {
            if (!isMaster) return;
            const c = state.config || {};
            const b = c.branch || {};
            const local = ['localhost', '127.0.0.1'].includes(location.hostname);
            const env = c.env || 'test';
            $('#felConexion').innerHTML = `
                <form class="card" id="felConfigForm" autocomplete="off">
                    <p class="text-sm text-muted" style="margin:0 0 1.25rem;">Credenciales del emisor en Digifact. La contraseña se guarda solo en el servidor y no se vuelve a mostrar.</p>
                    <div class="fel-grid">
                        <div class="form-group"><label for="cfgEnv">Ambiente</label>
                            <select class="form-input" id="cfgEnv">
                                <option value="test"${env === 'test' ? ' selected' : ''}>Pruebas (sandbox)</option>
                                <option value="prod"${env === 'prod' ? ' selected' : ''}>Producción (validez ante la SAT)</option>
                                ${local ? `<option value="simulado"${env === 'simulado' ? ' selected' : ''}>Simulado (solo emulador)</option>` : ''}
                            </select></div>
                        <div class="form-group"><label for="cfgTaxId">NIT del emisor</label><input class="form-input" id="cfgTaxId" value="${esc(c.taxId || '')}" maxlength="15"></div>
                        <div class="form-group"><label for="cfgUser">Usuario de Digifact</label><input class="form-input" id="cfgUser" maxlength="60" autocomplete="off" placeholder="${c.configured ? 'Sin cambios' : ''}"></div>
                        <div class="form-group"><label for="cfgPass">Contraseña</label><input class="form-input" id="cfgPass" type="password" maxlength="200" autocomplete="new-password" placeholder="${c.configured ? 'Sin cambios' : ''}"></div>
                    </div>
                    <div class="form-group"><label for="cfgName">Nombre del emisor (como está en la SAT)</label><input class="form-input" id="cfgName" value="${esc(c.sellerName || '')}" maxlength="200"></div>
                    <details class="fel-more" open>
                        <summary>Documentos que emite</summary>
                        <p class="text-xs text-muted" style="margin:0.75rem 0;">Frases de la SAT como pares tipo-escenario separados por coma. Las confirma el contador del emisor.</p>
                        ${Object.keys(DOCS).map((type) => {
                            const d = (c.docs || {})[type] || {};
                            return `<div class="fel-doc">
                                <label style="display:flex; align-items:center; gap:0.5rem; font-weight:600;"><input type="checkbox" id="cfgOn${type}"${d.enabled ? ' checked' : ''} style="width:18px; height:18px;"> ${esc(DOCS[type].label)}</label>
                                <input class="form-input" id="cfgFr${type}" value="${esc(phrasesText(d.frases))}" placeholder="Frases, p. ej. 4-5" style="margin-top:0.5rem;">
                                <p class="text-xs text-muted" style="margin:0.35rem 0 0;">${esc(DOCS[type].hint)}</p>
                            </div>`;
                        }).join('')}
                    </details>
                    <details class="fel-more"${c.configured ? '' : ' open'}>
                        <summary>Información completa</summary>
                        <div class="fel-grid" style="margin-top:1rem;">
                            <div class="form-group"><label for="cfgAfil">Afiliación al IVA</label>
                                <select class="form-input" id="cfgAfil">${[['GEN', 'General'], ['EXE', 'Exento'], ['PEQ', 'Pequeño contribuyente']].map(([v, l]) => `<option value="${v}"${(c.afiliacionIVA || 'GEN') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
                            <div class="form-group"><label for="cfgPers">Tipo de personería (código SAT)</label><input class="form-input" id="cfgPers" value="${esc(c.tipoPersoneria || '')}" maxlength="4" placeholder="P. ej. 724 asociación de vecinos"></div>
                            <div class="form-group"><label for="cfgBrCode">Código de establecimiento</label><input class="form-input" id="cfgBrCode" type="number" min="1" value="${esc(b.code || '1')}"></div>
                            <div class="form-group"><label for="cfgBrName">Nombre comercial</label><input class="form-input" id="cfgBrName" value="${esc(b.name || '')}" maxlength="200"></div>
                        </div>
                        <div class="form-group"><label for="cfgBrAddr">Dirección del establecimiento</label><input class="form-input" id="cfgBrAddr" value="${esc(b.address || '')}" maxlength="200"></div>
                        <div class="fel-grid">
                            <div class="form-group"><label for="cfgBrZip">Código postal</label><input class="form-input" id="cfgBrZip" value="${esc(b.postalCode || '')}" maxlength="10" placeholder="01001"></div>
                            <div class="form-group"><label for="cfgBrMun">Municipio</label><input class="form-input" id="cfgBrMun" value="${esc(b.municipio || '')}" maxlength="80"></div>
                            <div class="form-group"><label for="cfgBrDep">Departamento</label><input class="form-input" id="cfgBrDep" value="${esc(b.departamento || '')}" maxlength="80"></div>
                            <div class="form-group"><label for="cfgQuota">Documentos contratados al mes (0 = sin dato)</label><input class="form-input" id="cfgQuota" type="number" min="0" value="${esc(c.quota || 0)}"></div>
                        </div>
                        <label style="display:flex; align-items:center; gap:0.5rem; font-weight:600;"><input type="checkbox" id="cfgActive"${c.active === false ? '' : ' checked'} style="width:18px; height:18px;"> Servicio activo</label>
                    </details>
                    <div class="fel-actions" style="margin-top:1.5rem;">
                        <button type="submit" class="btn btn-primary" id="cfgSave">Guardar conexión</button>
                        <button type="button" class="btn btn-ghost" id="cfgTest" style="border:1px solid var(--border-strong);"${c.configured ? '' : ' disabled'}>Probar conexión</button>
                    </div>
                    <p class="text-sm" id="cfgResult" style="margin:1rem 0 0;"></p>
                </form>`;
            $('#felConfigForm').addEventListener('submit', saveConfig);
            $('#cfgTest').addEventListener('click', testConnection);
        }
        async function saveConfig(event) {
            event.preventDefault();
            const value = (id) => $('#' + id).value.trim();
            const docs = {};
            Object.keys(DOCS).forEach((type) => { docs[type] = { enabled: $('#cfgOn' + type).checked, frases: parsePhrases(value('cfgFr' + type)) }; });
            const data = {
                env: value('cfgEnv'), taxId: value('cfgTaxId'), sellerName: value('cfgName'), afiliacionIVA: value('cfgAfil'), tipoPersoneria: value('cfgPers'),
                branch: { code: value('cfgBrCode'), name: value('cfgBrName'), address: value('cfgBrAddr'), postalCode: value('cfgBrZip'), municipio: value('cfgBrMun'), departamento: value('cfgBrDep') },
                docs, quota: Number(value('cfgQuota')) || 0, active: $('#cfgActive').checked
            };
            if (value('cfgUser')) data.username = value('cfgUser');
            if ($('#cfgPass').value) data.password = $('#cfgPass').value;
            const missing = Object.keys(DOCS).find((type) => docs[type].enabled && !docs[type].frases.length);
            if (missing) return toast(`Escriba las frases de ${DOCS[missing].label}.`, 'warning');
            if (data.env === 'prod' && !confirm('Ambiente de PRODUCCIÓN: cada documento que se emita tendrá validez ante la SAT. ¿Guardar?')) return;
            const button = $('#cfgSave');
            button.disabled = true;
            try {
                await call('felSaveConfig', data);
                toast('Conexión guardada.', 'success');
                $('#cfgPass').value = ''; $('#cfgUser').value = '';
                $('#cfgTest').disabled = false;
            } catch (error) { toast(errorText(error), 'error'); } finally { button.disabled = false; }
        }
        async function testConnection() {
            const out = $('#cfgResult');
            const button = $('#cfgTest');
            button.disabled = true; out.style.color = 'var(--text-muted)'; out.textContent = 'Probando...';
            try {
                const result = await call('felTestConnection', {});
                out.style.color = result.ok ? 'var(--success)' : 'var(--danger)';
                out.textContent = result.ok ? `Conexión correcta con Digifact (${ENV_LABEL[result.env] || result.env}).` : (result.error || 'Digifact rechazó las credenciales.');
            } catch (error) { out.style.color = 'var(--danger)'; out.textContent = errorText(error); } finally { button.disabled = false; }
        }

        // ── Datos en vivo: la configuracion publica del emisor y el contador del mes ──
        let firstConfig = true;
        state.stops.push(condoRef().collection('fel_config').doc('emisor').onSnapshot((snap) => {
            state.config = snap.exists ? snap.data() : null;
            paintStatus();
            if (!state.busy && !state.last) paintEmit();
            // El formulario de Conexion no se repinta mientras el Master escribe en el
            if (firstConfig || !$('#felConfigForm')) paintConnection();
            if (firstConfig && isMaster && !(state.config && state.config.configured)) showTab('conexion');
            firstConfig = false;
        }, (error) => { console.warn('fel_config', error); paintStatus(); }));
        state.stops.push(condoRef().collection('fel_uso').doc(monthKey()).onSnapshot((snap) => {
            state.usage = snap.exists ? snap.data() : {};
            paintStatus();
        }, (error) => console.warn('fel_uso', error)));

        return { destroy: () => state.stops.forEach((stop) => stop()) };
    }

    return { mount, DOCS, validNit, parsePhrases };
})();
