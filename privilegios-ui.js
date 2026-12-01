/* ═══════════════════════════════════════════════════════════════
   SISDEL - Pantalla de privilegios por usuario (admin.html)
   ───────────────────────────────────────────────────────────────
   Adaptada del editor visual de privilegios de MULTISYS: tarjetas por modulo con
   las acciones que el administrador del condominio activa o quita a cada usuario,
   plantillas reutilizables y cambios sin guardar resaltados.

   - renderMatrix(): las tarjetas (tambien se usa dentro del formulario de usuario nuevo).
   - openEditor(): ventana para cambiar los privilegios de un usuario existente.
   - templateChoices(): plantillas del sistema + las propias del condominio.

   Requiere privilegios.js, sisdel-core.js y styles.css.
   ═══════════════════════════════════════════════════════════════ */

const SisdelPrivilegiosUI = (() => {
    const PRIV = window.SisdelPrivilegios;

    const ICONS = {
        on: '<svg class="pv-ico pv-ico-on" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="8 12 11 15 16 9"/></svg>',
        off: '<svg class="pv-ico pv-ico-off" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/></svg>',
        search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
        shield: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>'
    };

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function injectStyles() {
        if (document.getElementById('pvStyles')) return;
        const style = document.createElement('style');
        style.id = 'pvStyles';
        style.textContent = `
        .pv-bar { display:flex; align-items:center; gap:0.6rem; flex-wrap:wrap; margin-bottom:1rem; }
        .pv-bar select, .pv-bar input[type=search] { background:var(--input-bg); border:1px solid var(--border-strong); color:var(--text-primary); border-radius:var(--radius-md); padding:0.55rem 0.8rem; font-size:0.85rem; }
        .pv-bar input[type=search] { flex:1; min-width:160px; }
        .pv-btn { display:inline-flex; align-items:center; gap:0.4rem; padding:0.5rem 0.9rem; border-radius:var(--radius-md); border:1px solid var(--border-strong); background:transparent; color:var(--text-secondary); font-size:0.8rem; font-weight:600; cursor:pointer; }
        .pv-btn:hover:not(:disabled) { border-color:var(--primary); color:var(--text-primary); }
        .pv-btn:disabled { opacity:0.45; cursor:not-allowed; }
        .pv-btn.primary { background:var(--primary); border-color:var(--primary); color:#fff; }
        .pv-btn.primary:hover:not(:disabled) { background:var(--primary-hover); }
        .pv-btn.danger { color:var(--danger); }
        .pv-cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(290px, 1fr)); gap:0.9rem; }
        .pv-card { background:var(--bg-surface-solid); border:1px solid var(--border-strong); border-radius:var(--radius-lg); overflow:hidden; }
        .pv-card-head { display:flex; align-items:center; justify-content:space-between; gap:0.5rem; padding:0.7rem 0.9rem; background:var(--info-bg); border-bottom:1px solid var(--border-strong); }
        .pv-card-head strong { font-size:0.78rem; text-transform:uppercase; letter-spacing:0.05em; color:var(--text-primary); }
        /* Tarjeta "Privilegios de gerente": se marca a mano, usuario por usuario (borde ambar y una nota) */
        .pv-card.is-hand { border-color:rgba(217,119,6,0.55); }
        .pv-card.is-hand .pv-card-head { background:rgba(217,119,6,0.14); }
        .pv-card-note { margin:0; padding:0.55rem 0.9rem; font-size:0.74rem; line-height:1.4; color:var(--text-secondary); border-bottom:1px solid var(--border-strong); }
        .pv-count { font-size:0.7rem; font-weight:700; color:var(--info); background:var(--info-bg); padding:0.15rem 0.55rem; border-radius:var(--radius-full); }
        .pv-all { font-size:0.68rem; font-weight:700; color:var(--primary-light); background:transparent; border:1px solid var(--primary); border-radius:var(--radius-sm); padding:0.15rem 0.5rem; cursor:pointer; }
        .pv-all:disabled { opacity:0.4; cursor:not-allowed; }
        .pv-rows { padding:0.35rem; display:flex; flex-direction:column; gap:2px; }
        .pv-sub { margin:0.5rem 0.4rem 0.1rem; font-size:0.66rem; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:var(--primary-light); }
        .pv-child { margin-left:1.1rem; width:calc(100% - 1.1rem); padding-top:0.4rem; padding-bottom:0.4rem; }
        .pv-child .pv-label { font-size:0.83rem; }
        .pv-row { display:flex; align-items:flex-start; gap:0.6rem; padding:0.55rem 0.6rem; border-radius:var(--radius-md); border:1px solid transparent; background:transparent; color:var(--text-primary); text-align:left; cursor:pointer; width:100%; font:inherit; }
        .pv-row:hover:not(:disabled) { background:var(--bg-item); }
        .pv-row:disabled { cursor:default; }
        .pv-row.is-on { background:var(--success-bg); }
        .pv-row.is-added { border-color:var(--primary); }
        .pv-row.is-removed { border-color:var(--warning); }
        .pv-ico { flex-shrink:0; margin-top:1px; }
        .pv-ico-on { color:var(--success); }
        .pv-ico-off { color:var(--text-muted); opacity:0.6; }
        .pv-label { font-size:0.88rem; font-weight:600; line-height:1.25; display:flex; gap:0.4rem; align-items:center; flex-wrap:wrap; }
        .pv-desc { display:block; font-size:0.74rem; color:var(--text-muted); margin-top:0.15rem; line-height:1.35; }
        .pv-tag { font-size:0.62rem; font-weight:700; letter-spacing:0.03em; text-transform:uppercase; padding:0.1rem 0.4rem; border-radius:var(--radius-sm); }
        .pv-tag.sens { background:var(--warning-bg); color:var(--warning); }
        .pv-tag.added { background:var(--info-bg); color:var(--info); }
        .pv-tag.removed { background:var(--warning-bg); color:var(--warning); }
        /* Busqueda: los que mejor coinciden arriba, para ir directo a ellos; lo buscado resaltado; el elegido parpadea al llegar */
        .pv-results { display:flex; flex-wrap:wrap; align-items:center; gap:0.45rem; margin:-0.3rem 0 0.9rem; padding:0.6rem 0.75rem; background:var(--info-bg); border:1px solid var(--border-strong); border-radius:var(--radius-md); }
        .pv-results-n { font-size:0.78rem; font-weight:700; color:var(--text-secondary); }
        .pv-results-tip { font-size:0.72rem; color:var(--text-muted); margin-left:auto; }
        .pv-jump { display:inline-flex; flex-direction:column; align-items:flex-start; gap:1px; padding:0.35rem 0.65rem; border-radius:var(--radius-md); border:1px solid var(--primary); background:var(--bg-surface-solid); color:var(--text-primary); font:inherit; font-size:0.8rem; font-weight:700; cursor:pointer; text-align:left; }
        .pv-jump:hover { background:var(--bg-item); }
        .pv-jump small { font-size:0.66rem; font-weight:600; color:var(--text-muted); text-transform:uppercase; letter-spacing:0.04em; }
        mark.pv-hit { background:rgba(250,204,21,0.38); color:inherit; border-radius:3px; padding:0 1px; }
        .pv-row.pv-flash { animation:pvFlash 1.8s ease-out; }
        /* Plantillas: aplicar la plantilla a un usuario */
        .pv-apply { display:flex; flex-wrap:wrap; align-items:center; gap:0.6rem; margin-bottom:1rem; padding:0.75rem 0.9rem; border:1px solid var(--primary); border-radius:var(--radius-md); background:var(--info-bg); }
        .pv-apply label { font-size:0.85rem; font-weight:700; color:var(--text-primary); }
        .pv-apply select { flex:1; min-width:220px; width:auto; }
        .pv-apply-note, .pv-apply-none { flex-basis:100%; font-size:0.75rem; color:var(--text-muted); }
        @keyframes pvFlash { 0%, 35% { box-shadow:0 0 0 3px var(--primary); background:var(--info-bg); } 100% { box-shadow:0 0 0 0 transparent; } }
        .pv-modal { max-width:1000px !important; width:calc(100% - 2rem); max-height:92vh; padding:0 !important; display:flex; flex-direction:column; overflow:hidden; }
        .pv-modal-head { display:flex; align-items:center; justify-content:space-between; gap:1rem; padding:1.1rem 1.4rem; border-bottom:1px solid var(--border-strong); }
        .pv-modal-head h3 { margin:0; font-size:1.1rem; }
        .pv-modal-body { padding:1.2rem 1.4rem; overflow-y:auto; flex:1; }
        .pv-modal-foot { display:flex; align-items:center; gap:0.6rem; flex-wrap:wrap; padding:0.9rem 1.4rem; border-top:1px solid var(--border-strong); background:var(--bg-surface-solid); }
        .pv-modal-foot .grow { flex:1; min-width:180px; font-size:0.82rem; color:var(--text-muted); }
        .pv-modal-foot .dirty { color:var(--warning); font-weight:700; }
        .pv-note { font-size:0.8rem; color:var(--text-secondary); background:var(--info-bg); border:1px solid var(--border-strong); border-radius:var(--radius-md); padding:0.6rem 0.8rem; margin-bottom:0.9rem; }
        .pv-note.warn { background:var(--warning-bg); color:var(--text-primary); }
        .pv-page { display:grid; grid-template-columns:280px 1fr; gap:1rem; align-items:start; }
        .pv-side { background:var(--bg-surface-solid); border:1px solid var(--border-strong); border-radius:var(--radius-lg); overflow:hidden; display:flex; flex-direction:column; max-height:calc(100vh - 230px); position:sticky; top:0.5rem; }
        .pv-side-search { display:flex; align-items:center; gap:0.5rem; padding:0.65rem 0.8rem; border-bottom:1px solid var(--border-strong); color:var(--text-muted); }
        .pv-side-search input { flex:1; background:transparent; border:none; outline:none; color:var(--text-primary); font-size:0.85rem; min-width:0; }
        .pv-side-count { padding:0.45rem 0.9rem; font-size:0.66rem; font-weight:700; text-transform:uppercase; letter-spacing:0.05em; color:var(--text-muted); background:var(--info-bg); }
        .pv-userlist { overflow-y:auto; padding:0.3rem; flex:1; }
        .pv-user { display:flex; align-items:center; gap:0.5rem; width:100%; text-align:left; padding:0.6rem 0.7rem; margin:2px 0; border-radius:var(--radius-md); border:1px solid transparent; background:transparent; color:var(--text-primary); cursor:pointer; font:inherit; }
        .pv-user:hover { background:var(--bg-item); }
        .pv-user.is-active { background:var(--info-bg); border-color:var(--primary); }
        .pv-user.is-off { opacity:0.55; }
        .pv-user strong { display:block; font-size:0.85rem; line-height:1.2; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .pv-user small { display:block; font-size:0.7rem; color:var(--text-muted); margin-top:1px; }
        .pv-user-count { font-size:0.68rem; font-weight:800; color:var(--info); background:var(--info-bg); padding:0.1rem 0.5rem; border-radius:var(--radius-full); flex-shrink:0; }
        .pv-user-count.custom { color:var(--warning); background:var(--warning-bg); }
        .pv-main { min-width:0; }
        .pv-userhead { margin-bottom:0.8rem; }
        .pv-userhead h3 { margin:0; font-size:1.15rem; }
        .pv-userhead small { color:var(--text-muted); font-size:0.8rem; }
        .pv-empty { background:var(--bg-surface-solid); border:1px dashed var(--border-strong); border-radius:var(--radius-lg); padding:3rem 1.5rem; text-align:center; color:var(--text-muted); }
        .pv-empty svg { color:var(--primary-light); margin-bottom:0.5rem; width:44px; height:44px; }
        .pv-empty h3 { margin:0.3rem 0; color:var(--text-primary); }
        .pv-foot { position:sticky; bottom:0; display:flex; align-items:center; gap:0.6rem; flex-wrap:wrap; padding:0.8rem 1rem; margin-top:1rem; background:var(--bg-surface-solid); border:1px solid var(--border-strong); border-radius:var(--radius-lg); z-index:2; }
        .pv-foot .grow { flex:1; min-width:180px; font-size:0.82rem; color:var(--text-muted); }
        .pv-foot .dirty { color:var(--warning); font-weight:700; }
        .pv-fields { display:grid; grid-template-columns:1fr 1fr; gap:0.8rem; margin-bottom:1rem; }
        .pv-fields label { display:flex; flex-direction:column; gap:0.3rem; font-size:0.78rem; font-weight:600; color:var(--text-secondary); }
        .pv-fields .wide { grid-column:1 / -1; }
        .pv-input { background:var(--input-bg); border:1px solid var(--border-strong); color:var(--text-primary); border-radius:var(--radius-md); padding:0.6rem 0.8rem; font-size:0.9rem; width:100%; font-family:inherit; }
        .pv-input:disabled { opacity:0.75; }
        @media (max-width: 800px) { .pv-page { grid-template-columns:1fr; } .pv-side { position:static; max-height:260px; } .pv-fields { grid-template-columns:1fr; } }
        @media (max-width: 640px) { .pv-cards { grid-template-columns:1fr; } .pv-modal { max-height:96vh; } }
        `;
        document.head.appendChild(style);
    }

    // Plantillas disponibles: las del sistema y las propias del condominio (campo `claves`)
    function templateChoices(custom) {
        const own = (custom || []).map((t) => ({ ...t, custom: true }));
        return [...PRIV.TEMPLATES.map((t) => ({ ...t, custom: false })), ...own];
    }

    function templateOptions(choices, selected) {
        const group = (label, list) => list.length
            ? `<optgroup label="${label}">${list.map((t) => `<option value="${esc(t.id)}" ${t.id === selected ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup>`
            : '';
        return '<option value="">Elegir plantilla…</option>'
            + group('Del sistema', choices.filter((t) => !t.custom))
            + group('Del condominio', choices.filter((t) => t.custom));
    }

    // Busqueda sin importar acentos ni mayusculas (pedido del usuario el 2026-11-22: escribio "panico" y no salio "QR de pánico"):
    // cada palabra escrita debe estar en el texto (en cualquier orden)
    const foldText = (t) => String(t == null ? '' : t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    function matchesSearch(text, search) {
        const words = foldText(search).split(/\s+/).filter(Boolean);
        if (!words.length) return true;
        const hay = foldText(text);
        return words.every((w) => hay.includes(w));
    }

    // Que tan bien coincide un privilegio con lo buscado; 0 = no coincide (pedido del usuario el 2026-11-24: escribio "marbete" y
    // el que buscaba, "Reporte de marbetes por fase", quedaba en la septima tarjeta, abajo de todo, detras de los que solo
    // mencionan el marbete en su descripcion). Cada palabra escrita debe estar en algun lado, como siempre, pero cuenta mas en el
    // nombre (y mas si una palabra del nombre empieza con ella) que en la tarjeta, el grupo, la clave o la descripcion.
    function searchScore(item, groupTitle, search) {
        const words = foldText(search).split(/\s+/).filter(Boolean);
        if (!words.length) return 0;
        const label = foldText(item.label);
        const labelWords = label.split(/[^a-z0-9]+/).filter(Boolean);
        const where = foldText(`${groupTitle} ${item.sub || ''} ${item.key}`);
        const desc = foldText(item.description);
        let score = 0;
        for (const w of words) {
            if (labelWords.some((lw) => lw.startsWith(w))) score += 4;
            else if (label.includes(w)) score += 3;
            else if (where.includes(w)) score += 2;
            else if (desc.includes(w)) score += 1;
            else return 0;
        }
        return score;
    }

    // El texto escapado con lo buscado resaltado (<mark>), sin importar acentos ni mayusculas
    function markSearch(text, search) {
        const raw = [...String(text == null ? '' : text)];
        const words = foldText(search).split(/\s+/).filter(Boolean);
        if (!words.length) return esc(raw.join(''));
        let folded = '';
        const owner = [];
        raw.forEach((c, i) => { for (const f of foldText(c)) { folded += f; owner.push(i); } });
        const hit = raw.map(() => false);
        words.forEach((w) => {
            for (let at = folded.indexOf(w); at >= 0; at = folded.indexOf(w, at + w.length)) {
                for (let k = at; k < at + w.length; k++) hit[owner[k]] = true;
            }
        });
        let out = '';
        raw.forEach((c, i) => {
            if (hit[i] && (i === 0 || !hit[i - 1])) out += '<mark class="pv-hit">';
            out += esc(c);
            if (hit[i] && (i === raw.length - 1 || !hit[i + 1])) out += '</mark>';
        });
        return out;
    }

    // Lleva la pantalla al privilegio buscado: lo centra, lo resalta un momento y le pone el foco (asi Espacio o Enter lo marcan)
    function jumpToPrivilege(container, key) {
        const row = [...container.querySelectorAll('.pv-row')].find((r) => r.dataset.key === key);
        if (!row) return false;
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row.classList.remove('pv-flash');
        void row.offsetWidth;
        row.classList.add('pv-flash');
        try { row.focus({ preventScroll: true }); } catch (e) { /* sin foco */ }
        return true;
    }

    // ── Tarjetas por modulo ──
    // opts: { role, set (Set de claves activas), onChange(set, cascade), disabled, search, marks (false: sin etiquetas Agregado/Quitado),
    //        template (true: formulario de plantilla; las acciones optIn no se pueden marcar) }
    function renderMatrix(container, opts) {
        injectStyles();
        const defaults = PRIV.defaultsOf(opts.role);
        const filter = String(opts.search || '').trim();
        // Con busqueda: solo lo que coincide, y las tarjetas con el que mejor coincide primero (dentro de cada tarjeta, el orden de
        // siempre, para no romper los subgrupos)
        const scoreOf = new Map();
        let groups = PRIV.GROUPS.map((g, order) => {
            const items = g.items.filter((i) => {
                if (!filter) return true;
                const score = searchScore(i, g.title, filter);
                if (score > 0) scoreOf.set(i.key, { score, group: g.title, label: i.label });
                return score > 0;
            });
            return { ...g, items, order, best: Math.max(0, ...items.map((i) => (scoreOf.get(i.key) || { score: 0 }).score)) };
        }).filter((g) => g.items.length);
        if (filter) groups = groups.slice().sort((a, b) => b.best - a.best || a.order - b.order);
        // Los que mejor coinciden, para ir directo a ellos (y Enter en la busqueda lleva al primero)
        const ranked = filter ? groups.flatMap((g) => g.items).filter((i) => scoreOf.has(i.key))
            .sort((a, b) => scoreOf.get(b.key).score - scoreOf.get(a.key).score) : [];
        container.dataset.firstMatch = ranked.length ? ranked[0].key : '';
        const hl = (text) => (filter ? markSearch(text, filter) : esc(text));
        const results = filter && ranked.length
            ? `<div class="pv-results"><span class="pv-results-n">${ranked.length === 1 ? '1 privilegio coincide' : `${ranked.length} privilegios coinciden`}. Ir directo a:</span>${ranked.slice(0, 6).map((i) => `<button type="button" class="pv-jump" data-jump="${esc(i.key)}"><span>${hl(i.label)}</span><small>${esc(scoreOf.get(i.key).group)}</small></button>`).join('')}${ranked.length > 6 ? `<span class="pv-results-n">y ${ranked.length - 6} más abajo</span>` : ''}<span class="pv-results-tip">Enter lleva al primero.</span></div>`
            : '';

        container.innerHTML = groups.length
            ? `${results}<div class="pv-cards">${groups.map((g) => {
                const full = PRIV.GROUPS.find((x) => x.id === g.id);
                // Los privilegios que su rol no puede tener (onlyRoles) no cuentan ni se activan
                const usable = full.items.filter((i) => PRIV.allowedFor(i.key, opts.role));
                const active = usable.filter((i) => opts.set.has(i.key)).length;
                // Las que empiezan apagadas (optIn, o de solo el administrador para otro rol) no cuentan para "Marcar todo": se marcan a mano.
                // En la tarjeta de gerente (handPicked) su propio "Marcar todo" si las marca: es marcarlas a mano, en esa tarjeta
                const bulkable = g.handPicked && !opts.template ? usable : usable.filter((i) => !PRIV.handOnly(i.key, opts.role));
                const allOn = bulkable.every((i) => opts.set.has(i.key));
                return `<section class="pv-card${g.handPicked ? ' is-hand' : ''}">
                    <div class="pv-card-head">
                        <strong>${esc(g.title)}</strong>
                        <span style="display:flex; gap:0.4rem; align-items:center;">
                            <span class="pv-count">${active} / ${usable.length}</span>
                            ${opts.disabled || !bulkable.length ? '' : `<button type="button" class="pv-all" data-group="${g.id}" data-on="${allOn ? '0' : '1'}">${allOn ? 'Quitar todo' : 'Marcar todo'}</button>`}
                        </span>
                    </div>
                    ${g.note ? `<p class="pv-card-note">${esc(g.note)}</p>` : ''}
                    <div class="pv-rows">${g.items.map((i, index) => {
                        const subHeading = i.sub && (index === 0 || g.items[index - 1].sub !== i.sub) ? `<div class="pv-sub">${esc(i.sub)}</div>` : '';
                        // En una plantilla, lo que el rol debe marcar a mano (y lo que cuelga de ello) no se puede marcar: se habilita usuario por usuario
                        const locked = !PRIV.allowedFor(i.key, opts.role) || (opts.template && PRIV.handOnly(i.key, opts.role));
                        const on = !locked && opts.set.has(i.key);
                        const inRole = defaults[i.key] === true;
                        const marks = opts.marks !== false;
                        const state = marks && on && !inRole ? ' is-added' : (marks && !on && inRole ? ' is-removed' : '');
                        const tag = marks && on && !inRole ? '<span class="pv-tag added">Agregado</span>' : (marks && !on && inRole ? '<span class="pv-tag removed">Quitado</span>' : '');
                        const lockTag = locked ? (PRIV.handOnly(i.key, opts.role) && PRIV.allowedFor(i.key, opts.role) ? '<span class="pv-tag removed">Se marca usuario por usuario</span>' : '<span class="pv-tag removed">Solo administradores y operadores</span>') : '';
                        const optTag = PRIV.explicitFor(i.key, opts.role) && !locked ? '<span class="pv-tag sens">Se habilita aparte</span>' : '';
                        return `${subHeading}<button type="button" class="pv-row${on ? ' is-on' : ''}${state}${i.parent ? ' pv-child' : ''}" data-key="${i.key}" ${opts.disabled || locked ? 'disabled' : ''} aria-pressed="${on}" ${i.depth > 1 ? `style="margin-left:${(i.depth - 1) * 1.1}rem;"` : ''}>
                            ${on ? ICONS.on : ICONS.off}
                            <span style="flex:1; min-width:0;">
                                <span class="pv-label"><span>${hl(i.label)}</span>${i.sensitive ? '<span class="pv-tag sens">Sensible</span>' : ''}${optTag}${tag}${lockTag}</span>
                                <span class="pv-desc">${hl(i.description)}</span>
                            </span>
                        </button>`;
                    }).join('')}</div>
                </section>`;
            }).join('')}</div>`
            : '<p class="text-center text-muted" style="padding:1.5rem;">Ningún privilegio coincide con la búsqueda.</p>';

        container.querySelectorAll('.pv-jump').forEach((button) => {
            button.addEventListener('click', () => jumpToPrivilege(container, button.dataset.jump));
        });
        // Si solo uno coincide, la pantalla va sola a el cuando se deja de escribir
        clearTimeout(container._pvJumpTimer);
        if (filter && ranked.length === 1) container._pvJumpTimer = setTimeout(() => jumpToPrivilege(container, ranked[0].key), 700);

        container.querySelectorAll('.pv-row').forEach((button) => {
            button.addEventListener('click', () => {
                const key = button.dataset.key;
                const turnOn = !opts.set.has(key);
                // Un paraguas se marca con todas sus acciones (se pueden quitar una por una); una accion marca su paraguas
                const withChildren = turnOn && PRIV.childrenOf(key).length > 0;
                const cascade = PRIV.cascade(opts.set, key, turnOn, { children: withChildren, role: opts.role });
                PRIV.toggle(opts.set, key, turnOn, { children: withChildren, role: opts.role });
                opts.onChange(opts.set, { key, on: turnOn, cascade });
            });
        });
        container.querySelectorAll('.pv-all').forEach((button) => {
            button.addEventListener('click', () => {
                const turnOn = button.dataset.on === '1';
                const group = PRIV.GROUPS.find((g) => g.id === button.dataset.group);
                // La tarjeta de gerente marca todo lo suyo (a mano); las demas no encienden lo que se marca usuario por usuario
                group.items
                    .filter((i) => PRIV.allowedFor(i.key, opts.role) && (!turnOn || (group.handPicked && !opts.template) || !PRIV.handOnly(i.key, opts.role)))
                    .forEach((i) => PRIV.toggle(opts.set, i.key, turnOn, { children: turnOn, role: opts.role }));
                opts.onChange(opts.set, { group: button.dataset.group, on: turnOn, cascade: [] });
            });
        });
    }

    function cascadeNote(change) {
        if (!change || !change.cascade || !change.cascade.length) return '';
        const names = change.cascade.map((k) => (PRIV.itemOf(k) || { label: k }).label).join(', ');
        return change.on ? `Se activó también lo que necesita: ${names}.` : `Se quitó también lo que depende de ello: ${names}.`;
    }

    // ── Editor de privilegios de un usuario, dentro de cualquier contenedor ──
    // Se usa en la pestana Privilegios de Configuracion (en linea) y en la ventana del escudo de cada usuario.
    // user: { id, name, role, cargo, privilegios }
    // options: { condominioId, templates (propias del condominio), isSelf, readOnly, onSaved(), onDirty(boolean) }
    // Devuelve { isDirty(), destroy() }
    function mountEditor(container, user, options = {}) {
        injectStyles();
        const role = user.role;
        const effective = PRIV.effective(role, user.privilegios);
        const original = new Set(PRIV.KEYS.filter((k) => effective[k]));
        const set = new Set(original);
        let templates = options.templates || [];
        let search = '';
        const readOnly = !!options.isSelf || !!options.readOnly || !SISDEL.can('usuarios.privilegios');

        const root = document.createElement('div');
        root.className = 'pv-editor';
        root.innerHTML = `
            <div class="pv-note ${readOnly ? 'warn' : ''}" data-ref="intro"></div>
            <div class="pv-note warn pv-noentry" data-ref="noentry" role="status" hidden></div>
            <div class="pv-bar" data-ref="bar"></div>
            <div data-ref="matrix"></div>
            <div class="pv-foot">
                <span class="grow" data-ref="status"></span>
                ${readOnly ? '' : `<button type="button" class="pv-btn" data-act="discard">Descartar</button>
                <button type="button" class="pv-btn primary" data-act="save">Guardar privilegios</button>`}
            </div>`;
        container.innerHTML = '';
        container.appendChild(root);

        const ref = (name) => root.querySelector(`[data-ref=${name}]`);
        const matrix = ref('matrix');
        const status = ref('status');
        const bar = ref('bar');
        const saveButton = root.querySelector('[data-act=save]');
        const discardButton = root.querySelector('[data-act=discard]');

        ref('intro').textContent = options.isSelf
            ? 'Estos son sus propios privilegios. Nadie puede cambiarse los suyos: pídaselo a otro administrador.'
            : readOnly
                ? 'Usted puede ver los privilegios, pero no cambiarlos.'
                : 'Marque lo que este usuario puede ver o usar. Lo que se marca de más o se quita respecto a su rol aparece resaltado. Los cambios se aplican apenas se guardan.';

        function diffCount() {
            let n = 0;
            PRIV.KEYS.forEach((k) => { if (set.has(k) !== original.has(k)) n++; });
            return n;
        }

        // Sin ninguna pantalla (el operador recien creado "sin privilegios") el login no lo deja entrar: "Su usuario no tiene accesos
        // asignados". Pedido del usuario el 2026-11-30: creo a GUARDIA 1 asi y no podia entrar; aqui se dice antes de que lo intente
        function refreshEntry() {
            const box = ref('noentry');
            if (!box || role === 'vecino') return;
            const pages = PRIV.pagesFor(role, PRIV.toOverrides(role, [...set]));
            box.hidden = pages.length > 0;
            if (!pages.length) box.textContent = `Con estos privilegios ${user.name || 'este usuario'} NO puede entrar al sistema: no tiene ninguna pantalla que abrir. `
                + 'Elija una plantilla (por ejemplo «Guardia RONDIN» para un guardia que patrulla, con su botón de pánico, o «Garitero» para la garita) o marque lo que necesita, y guarde.';
        }

        function refreshStatus(note) {
            refreshEntry();
            const n = diffCount();
            status.innerHTML = `${set.size} de ${PRIV.KEYS.length} activos${n ? ` · <span class="dirty">${n} cambio${n === 1 ? '' : 's'} sin guardar</span>` : ''}${note ? ' · ' + esc(note) : ''}`;
            if (saveButton) saveButton.disabled = n === 0;
            if (discardButton) discardButton.disabled = n === 0;
            if (options.onDirty) options.onDirty(n > 0);
        }

        function draw(note) {
            renderMatrix(matrix, { role, set, disabled: readOnly, search, onChange: (_s, change) => { draw(cascadeNote(change)); } });
            refreshStatus(note);
        }

        function drawBar() {
            const choices = templateChoices(templates);
            bar.innerHTML = `
                <input type="search" data-ref="search" placeholder="Buscar privilegio…" aria-label="Buscar privilegio" value="${esc(search)}">
                ${readOnly ? '' : `
                <select data-ref="template" aria-label="Plantilla">${templateOptions(choices, '')}</select>
                <button type="button" class="pv-btn" data-act="all">Marcar todos</button>
                <button type="button" class="pv-btn" data-act="none">Limpiar</button>
                <button type="button" class="pv-btn" data-act="role" title="Dejar exactamente los privilegios que trae su rol">Valores del rol</button>
                <button type="button" class="pv-btn" data-act="saveTemplate" title="Guardar los privilegios marcados como plantilla del condominio">Guardar como plantilla</button>
                <button type="button" class="pv-btn danger" data-act="delTemplate" style="display:none;">Eliminar plantilla</button>`}`;
            bar.querySelector('[data-ref=search]').addEventListener('input', (e) => { search = e.target.value; draw(); });
            // Enter lleva al privilegio que mejor coincide
            bar.querySelector('[data-ref=search]').addEventListener('keydown', (e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                if (matrix.dataset.firstMatch) jumpToPrivilege(matrix, matrix.dataset.firstMatch);
            });
        }

        root.addEventListener('click', async (event) => {
            const act = event.target.closest('[data-act]');
            if (!act || !root.contains(act)) return;
            const kind = act.dataset.act;
            if (kind === 'role') {
                set.clear(); Object.keys(PRIV.defaultsOf(role)).forEach((k) => set.add(k));
                draw('Se dejaron los privilegios del rol');
            } else if (kind === 'all') {
                PRIV.KEYS.filter((k) => PRIV.allowedFor(k, role) && !PRIV.handOnly(k, role)).forEach((k) => set.add(k));
                draw();
            } else if (kind === 'none') {
                set.clear(); draw();
            } else if (kind === 'discard') {
                set.clear(); original.forEach((k) => set.add(k));
                draw('Se descartaron los cambios');
            } else if (kind === 'saveTemplate') {
                const name = (prompt('Nombre de la plantilla (por ejemplo: Secretaria de turno noche):') || '').trim();
                if (!name) return;
                const id = await SISDEL.savePrivilegeTemplate(options.condominioId, { name, role, claves: [...set], description: '' });
                if (id) {
                    templates = await SISDEL.getPrivilegeTemplates(options.condominioId);
                    SISDEL.showToast(`Plantilla "${name}" guardada`, 'success');
                    drawBar();
                    if (options.onTemplatesChanged) options.onTemplatesChanged(templates);
                }
            } else if (kind === 'delTemplate') {
                const picked = templates.find((t) => t.id === bar.querySelector('[data-ref=template]').value);
                if (picked && confirm(`¿Eliminar la plantilla "${picked.name}"? Los usuarios que la usaron conservan sus privilegios.`)) {
                    if (await SISDEL.deletePrivilegeTemplate(options.condominioId, picked.id)) {
                        templates = await SISDEL.getPrivilegeTemplates(options.condominioId);
                        drawBar();
                        if (options.onTemplatesChanged) options.onTemplatesChanged(templates);
                    }
                }
            } else if (kind === 'save') {
                saveButton.disabled = true;
                saveButton.textContent = 'Guardando…';
                const ok = await SISDEL.setUserAccess(user.id, { privilegios: PRIV.toOverrides(role, [...set]) });
                saveButton.textContent = 'Guardar privilegios';
                if (ok) {
                    SISDEL.showToast(`Privilegios de ${user.name} actualizados`, 'success');
                    original.clear(); set.forEach((k) => original.add(k));
                    refreshStatus();
                    if (options.onSaved) options.onSaved();
                } else {
                    SISDEL.showToast('No se pudieron guardar los privilegios', 'error');
                    refreshStatus();
                }
            }
        });

        root.addEventListener('change', (event) => {
            if (event.target.dataset.ref !== 'template') return;
            const tpl = templateChoices(templates).find((t) => t.id === event.target.value);
            bar.querySelector('[data-act=delTemplate]').style.display = tpl && tpl.custom ? '' : 'none';
            if (!tpl) return;
            set.clear();
            PRIV.templateKeys(tpl, role).filter((k) => PRIV.allowedFor(k, role)).forEach((k) => set.add(k));
            draw(`Plantilla "${tpl.name}" aplicada; falta guardar`);
        });

        drawBar();
        draw();
        return { isDirty: () => diffCount() > 0, destroy: () => root.remove() };
    }

    // ── Ventana con el editor (escudo de cada usuario) ──
    function openEditor(user, options = {}) {
        injectStyles();
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal pv-modal" role="dialog" aria-modal="true">
                <div class="pv-modal-head">
                    <div>
                        <h3>Privilegios de ${esc(user.name)}</h3>
                        <div class="text-xs text-muted">${esc(SISDEL.getRoleName(user.role))}${user.cargo ? ' · ' + esc(user.cargo) : ''}</div>
                    </div>
                    <button type="button" class="btn btn-ghost btn-icon modal-close" data-act="close" aria-label="Cerrar">&times;</button>
                </div>
                <div class="pv-modal-body" data-ref="body"></div>
            </div>`;
        document.body.appendChild(overlay);
        const editor = mountEditor(overlay.querySelector('[data-ref=body]'), user, {
            ...options,
            onSaved: () => { overlay.remove(); if (options.onSaved) options.onSaved(); }
        });
        overlay.addEventListener('click', (event) => {
            if (event.target !== overlay && !event.target.closest('.pv-modal-head [data-act=close]')) return;
            if (editor.isDirty() && !confirm('Hay cambios sin guardar. ¿Cerrar de todos modos?')) return;
            overlay.remove();
        });
    }

    // ── Pestana Privilegios: usuarios a la izquierda, tarjetas por modulo a la derecha ──
    // options: { condominioId, users, templates (propias), currentUserId, readOnly, onSaved(), onTemplatesChanged(lista) }
    // Devuelve { setUsers(lista), setTemplates(lista), select(id), isDirty() }
    function mountPrivilegesTab(container, options = {}) {
        injectStyles();
        let users = options.users || [];
        let templates = options.templates || [];
        let selectedId = null;
        let query = '';
        let editor = null;

        container.innerHTML = `
            <div class="pv-page">
                <aside class="pv-side">
                    <div class="pv-side-search">${ICONS.search}<input type="search" placeholder="Buscar usuario…" aria-label="Buscar usuario"></div>
                    <div class="pv-side-count" data-ref="count"></div>
                    <div class="pv-userlist" data-ref="list"></div>
                </aside>
                <section class="pv-main" data-ref="main"></section>
            </div>`;
        const list = container.querySelector('[data-ref=list]');
        const main = container.querySelector('[data-ref=main]');
        const count = container.querySelector('[data-ref=count]');

        const activeCount = (u) => { const e = PRIV.effective(u.role, u.privilegios); return PRIV.KEYS.filter((k) => e[k]).length; };
        const custom = (u) => Object.keys(PRIV.cleanOverrides(u.privilegios)).length > 0;

        function visibleUsers() {
            const q = query.trim();
            return users
                .filter((u) => !q || matchesSearch(`${u.name} ${u.cargo || ''} ${u.casa || ''} ${SISDEL.getRoleName(u.role)}`, q))
                .sort((a, b) => String(a.name).localeCompare(String(b.name)));
        }

        function drawList() {
            const shown = visibleUsers();
            count.textContent = `${shown.length} usuario${shown.length === 1 ? '' : 's'}`;
            list.innerHTML = shown.length ? shown.map((u) => `
                <button type="button" class="pv-user${u.id === selectedId ? ' is-active' : ''}${u.active === false ? ' is-off' : ''}" data-id="${esc(u.id)}">
                    <span style="flex:1; min-width:0;">
                        <strong>${esc(u.name)}</strong>
                        <small>${esc(SISDEL.getRoleName(u.role))}${u.cargo ? ' · ' + esc(u.cargo) : ''}${u.active === false ? ' · inactivo' : ''}</small>
                    </span>
                    <span class="pv-user-count${custom(u) ? ' custom' : ''}" title="${custom(u) ? 'Privilegios distintos a los de su rol' : 'Privilegios de su rol'}">${activeCount(u)}</span>
                </button>`).join('') : '<p class="text-center text-muted text-xs" style="padding:1rem;">Sin coincidencias.</p>';
        }

        function mountMain() {
            const user = users.find((u) => u.id === selectedId);
            if (editor) { editor.destroy(); editor = null; }
            if (!user) {
                main.innerHTML = `<div class="pv-empty">${ICONS.shield}<h3>Elija un usuario</h3><p>Seleccione una persona de la lista para ver y cambiar lo que puede ver o usar.</p></div>`;
                return;
            }
            main.innerHTML = `
                <div class="pv-userhead">
                    <h3>${esc(user.name)}</h3>
                    <small>${esc(SISDEL.getRoleName(user.role))}${user.cargo ? ' · ' + esc(user.cargo) : ''}${user.active === false ? ' · inactivo' : ''}</small>
                </div>
                <div data-ref="ed"></div>`;
            editor = mountEditor(main.querySelector('[data-ref=ed]'), user, {
                condominioId: options.condominioId, templates,
                isSelf: user.id === options.currentUserId, readOnly: !!options.readOnly,
                onSaved: () => { if (options.onSaved) options.onSaved(); },
                onTemplatesChanged: (list) => { templates = list; if (options.onTemplatesChanged) options.onTemplatesChanged(list); }
            });
        }

        function select(id) {
            if (id === selectedId) return;
            if (editor && editor.isDirty() && !confirm('Hay cambios sin guardar en este usuario. ¿Descartarlos?')) return;
            selectedId = id;
            drawList();
            mountMain();
        }

        list.addEventListener('click', (event) => {
            const button = event.target.closest('.pv-user');
            if (button) select(button.dataset.id);
        });
        container.querySelector('.pv-side-search input').addEventListener('input', (event) => { query = event.target.value; drawList(); });

        // Como en MULTISYS: si hay usuarios, ya viene uno elegido
        if (users.length) selectedId = visibleUsers()[0].id;
        drawList();
        mountMain();

        return {
            // Lista nueva (despues de guardar o de crear un usuario). Si hay cambios sin guardar solo se refresca la lista.
            setUsers(next) {
                users = next || [];
                if (!users.some((u) => u.id === selectedId)) selectedId = null;
                if (!selectedId && users.length) selectedId = visibleUsers()[0] ? visibleUsers()[0].id : users[0].id;
                drawList();
                if (!editor || !editor.isDirty()) mountMain();
            },
            setTemplates(next) { templates = next || []; },
            select,
            isDirty: () => !!(editor && editor.isDirty())
        };
    }

    // ── Pestana Plantillas: las del sistema (solo lectura) y las del condominio (crear, editar, borrar) ──
    // options: { condominioId, templates (propias), canManage, onChanged(lista) }
    // Devuelve { setTemplates(lista), isDirty() }
    function mountTemplatesTab(container, options = {}) {
        injectStyles();
        const canManage = !!options.canManage;
        let own = options.templates || [];
        // Usuarios del condominio, para "Aplicar a un usuario" (pedido del usuario el 2026-11-24: abrio su plantilla aqui para
        // darsela a LOURDES y "Guardar plantilla" estaba apagado: ese boton guarda cambios a la plantilla, no la asigna a nadie)
        let users = options.users || [];
        let selectedId = null; // id de plantilla o 'new'
        let dirty = () => false;

        container.innerHTML = `
            <div class="pv-page">
                <aside class="pv-side">
                    <div class="pv-userlist" data-ref="list"></div>
                    ${canManage ? '<div style="padding:0.6rem;"><button type="button" class="pv-btn primary" data-act="new" style="width:100%; justify-content:center;">Nueva plantilla</button></div>' : ''}
                </aside>
                <section class="pv-main" data-ref="main"></section>
            </div>`;
        const list = container.querySelector('[data-ref=list]');
        const main = container.querySelector('[data-ref=main]');

        const row = (t, system) => `
            <button type="button" class="pv-user${t.id === selectedId ? ' is-active' : ''}" data-id="${esc(t.id)}">
                <span style="flex:1; min-width:0;">
                    <strong>${esc(t.name)}</strong>
                    <small>${esc(PRIV.ROLE_LABELS[t.role] || t.role)} · ${(t.claves || []).length} privilegios</small>
                </span>
            </button>`;

        function drawList() {
            list.innerHTML = `
                <div class="pv-side-count">Del sistema (solo lectura)</div>
                ${PRIV.TEMPLATES.map((t) => row(t, true)).join('')}
                <div class="pv-side-count">Del condominio</div>
                ${canManage
                    ? (own.length ? own.map((t) => row(t, false)).join('') : '<p class="text-muted text-xs" style="padding:0.6rem 0.9rem;">Aún no hay plantillas propias.</p>')
                    : '<p class="text-muted text-xs" style="padding:0.6rem 0.9rem;">Las plantillas del condominio las ve quien puede asignar privilegios.</p>'}`;
        }

        function find(id) {
            const system = PRIV.TEMPLATES.find((t) => t.id === id);
            if (system) return { ...system, system: true };
            const mine = own.find((t) => t.id === id);
            return mine ? { ...mine, system: false } : null;
        }

        function mountForm(tpl) {
            const readOnly = tpl.system || !canManage;
            const form = { name: tpl.name || '', role: PRIV.ROLES.includes(tpl.role) ? tpl.role : 'operador', description: tpl.description || '' };
            const set = new Set(PRIV.templateKeys({ ...tpl, claves: tpl.claves || [] }, form.role).filter((k) => PRIV.itemOf(k) && PRIV.allowedFor(k, form.role)));
            const snap = () => JSON.stringify([form.name, form.role, form.description, [...set].sort()]);
            const baseline = snap();
            dirty = () => !readOnly && snap() !== baseline;
            let search = '';
            // A quien se le puede aplicar desde aqui: usuarios del mismo rol que la plantilla, menos uno mismo (nadie cambia sus
            // propios privilegios) y el Master; para otro rol esta el editor de Privilegios
            const canApply = canManage && !!tpl.id;
            const targets = canApply ? users.filter((u) => u.role === form.role && u.id !== options.currentUserId && u.id !== 'master')
                .sort((a, b) => String(a.name).localeCompare(String(b.name))) : [];
            const applyBlock = canApply ? `
                <div class="pv-apply">
                    <label for="pvApplyUser">Aplicar esta plantilla a</label>
                    ${targets.length
                        ? `<select class="pv-input" id="pvApplyUser" data-ref="applyUser"><option value="">Elegir usuario: ${esc(PRIV.ROLE_LABELS[form.role] || form.role)}…</option>${targets.map((u) => `<option value="${esc(u.id)}">${esc(u.name)}${u.cargo ? ' · ' + esc(u.cargo) : ''}${u.active === false ? ' · inactivo' : ''}</option>`).join('')}</select>
                           <button type="button" class="pv-btn primary" data-act="apply">Aplicar y guardar</button>${targets.length > 1 ? `
                           <button type="button" class="pv-btn" data-act="applyAll" title="Aplica la plantilla a cada ${esc(PRIV.ROLE_LABELS[form.role] || form.role)} del condominio (menos usted)">Aplicar a todos (${targets.length})</button>` : ''}`
                        : `<span class="pv-apply-none">No hay usuarios con el rol ${esc(PRIV.ROLE_LABELS[form.role] || form.role)}. Para otro rol, use la pestaña Privilegios.</span>`}
                    <span class="pv-apply-note" data-ref="applyNote">Cambia los privilegios de esa persona por los de la plantilla y los guarda.</span>
                </div>` : '';

            main.innerHTML = `
                <div class="pv-form">
                    <div class="pv-note ${readOnly ? 'warn' : ''}">${tpl.system
                        ? 'Plantilla del sistema: solo se puede ver. Use "Duplicar" para crear una propia a partir de ella.'
                        : (readOnly ? 'Usted puede ver las plantillas, pero no cambiarlas.' : 'Una plantilla es un conjunto completo de privilegios. "Guardar plantilla" guarda los cambios a la plantilla; para dársela a una persona use "Aplicar esta plantilla a" (aquí abajo), o elíjala al crear un usuario o en la pestaña Privilegios.')}</div>
                    ${applyBlock}
                    <div class="pv-fields">
                        <label>Nombre<input class="pv-input" data-f="name" maxlength="60" ${readOnly ? 'disabled' : ''} value="${esc(form.name)}" placeholder="Ej. Secretaria de turno noche"></label>
                        <label>Rol sugerido<select class="pv-input" data-f="role" ${readOnly ? 'disabled' : ''}>${PRIV.ROLES.map((r) => `<option value="${r}" ${r === form.role ? 'selected' : ''}>${esc(PRIV.ROLE_LABELS[r])}</option>`).join('')}</select></label>
                        <label class="wide">Descripción<input class="pv-input" data-f="description" maxlength="200" ${readOnly ? 'disabled' : ''} value="${esc(form.description)}" placeholder="Para qué sirve esta plantilla"></label>
                    </div>
                    <div class="pv-bar">
                        <input type="search" data-ref="search" placeholder="Buscar privilegio…" aria-label="Buscar privilegio">
                        ${readOnly ? '' : '<button type="button" class="pv-btn" data-act="all">Marcar todos</button><button type="button" class="pv-btn" data-act="none">Limpiar</button>'}
                    </div>
                    <div data-ref="matrix"></div>
                    <div class="pv-foot">
                        <span class="grow" data-ref="status"></span>
                        ${tpl.system && canManage ? '<button type="button" class="pv-btn" data-act="duplicate">Duplicar como plantilla propia</button>' : ''}
                        ${!readOnly && tpl.id ? '<button type="button" class="pv-btn danger" data-act="delete">Eliminar</button>' : ''}
                        ${readOnly ? '' : '<button type="button" class="pv-btn" data-act="discard">Descartar</button><button type="button" class="pv-btn primary" data-act="save">Guardar plantilla</button>'}
                    </div>
                </div>`;
            const root = main.querySelector('.pv-form');
            const matrix = root.querySelector('[data-ref=matrix]');
            const status = root.querySelector('[data-ref=status]');
            const saveButton = root.querySelector('[data-act=save]');
            const discardButton = root.querySelector('[data-act=discard]');

            const applyButton = root.querySelector('[data-act=apply]');
            const applyAllButton = root.querySelector('[data-act=applyAll]');
            const applyNote = root.querySelector('[data-ref=applyNote]');
            function refresh(note) {
                const changed = dirty();
                status.innerHTML = `${set.size} privilegios${changed ? ' · <span class="dirty">cambios sin guardar</span>' : ''}${note ? ' · ' + esc(note) : ''}`;
                if (saveButton) saveButton.disabled = !changed && !!tpl.id;
                if (discardButton) discardButton.disabled = !changed;
                // Se aplica la plantilla guardada: con cambios sin guardar, primero hay que guardarla
                if (applyButton) applyButton.disabled = changed;
                if (applyAllButton) applyAllButton.disabled = changed;
                if (applyNote) applyNote.textContent = changed ? 'Guarde primero los cambios de la plantilla para aplicarla.' : 'Cambia los privilegios de esa persona por los de la plantilla y los guarda.';
            }
            function draw(note) {
                renderMatrix(matrix, { role: form.role, set, disabled: readOnly, search, marks: false, template: true, onChange: (_s, change) => draw(cascadeNote(change)) });
                refresh(note);
            }

            root.querySelector('[data-ref=search]').addEventListener('input', (e) => { search = e.target.value; draw(); });
            root.querySelector('[data-ref=search]').addEventListener('keydown', (e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                if (matrix.dataset.firstMatch) jumpToPrivilege(matrix, matrix.dataset.firstMatch);
            });
            root.addEventListener('input', (event) => {
                const field = event.target.dataset.f;
                if (field === 'name' || field === 'description') { form[field] = event.target.value; refresh(); }
            });
            root.addEventListener('change', (event) => {
                if (event.target.dataset.f !== 'role') return;
                form.role = event.target.value;
                // Los privilegios que el nuevo rol no puede tener se quitan
                [...set].forEach((k) => { if (!PRIV.allowedFor(k, form.role)) set.delete(k); });
                draw();
            });
            root.addEventListener('click', async (event) => {
                const act = event.target.closest('[data-act]');
                if (!act) return;
                const kind = act.dataset.act;
                if (kind === 'all') { PRIV.KEYS.filter((k) => PRIV.allowedFor(k, form.role) && !PRIV.handOnly(k, form.role)).forEach((k) => set.add(k)); draw(); }
                else if (kind === 'none') { set.clear(); draw(); }
                else if (kind === 'discard') { mountForm(tpl); }
                else if (kind === 'apply') {
                    const user = users.find((u) => u.id === (root.querySelector('[data-ref=applyUser]') || {}).value);
                    if (!user) { SISDEL.showToast('Elija a qué usuario aplicar la plantilla', 'warning'); return; }
                    const keys = PRIV.templateKeys({ ...tpl, claves: tpl.claves || [] }, user.role).filter((k) => PRIV.allowedFor(k, user.role));
                    const now = PRIV.effective(user.role, user.privilegios);
                    const changes = PRIV.KEYS.filter((k) => !!now[k] !== keys.includes(k)).length;
                    if (!changes) { SISDEL.showToast(`${user.name} ya tiene exactamente los privilegios de esta plantilla`, 'info'); return; }
                    if (!confirm(`¿Aplicar la plantilla "${tpl.name}" a ${user.name}?\n\nSus privilegios pasan a ser los de la plantilla: ${keys.length} privilegios (${changes} cambio${changes === 1 ? '' : 's'}). Se guarda al instante y se aplica la próxima vez que abra una pantalla.`)) return;
                    applyButton.disabled = true;
                    applyButton.textContent = 'Aplicando…';
                    const ok = await SISDEL.setUserAccess(user.id, { privilegios: PRIV.toOverrides(user.role, keys) });
                    if (ok) user.privilegios = PRIV.toOverrides(user.role, keys);
                    applyButton.textContent = 'Aplicar y guardar';
                    applyButton.disabled = false;
                    if (ok) {
                        SISDEL.showToast(`Plantilla "${tpl.name}" aplicada a ${user.name}`, 'success');
                        if (options.onApplied) await options.onApplied(user);
                    } else {
                        SISDEL.showToast('No se pudieron guardar los privilegios', 'error');
                    }
                }
                else if (kind === 'applyAll') {
                    // A todos los usuarios de ese rol de una vez (pedido del usuario el 2026-11-25: asignar la plantilla de la Central de
                    // Monitoreo a los usuarios de garita). Los que ya la tienen no se tocan; uno por uno, igual que "Aplicar y guardar"
                    const plan = targets.map((u) => {
                        const keys = PRIV.templateKeys({ ...tpl, claves: tpl.claves || [] }, u.role).filter((k) => PRIV.allowedFor(k, u.role));
                        const now = PRIV.effective(u.role, u.privilegios);
                        return { user: u, keys, changes: PRIV.KEYS.filter((k) => !!now[k] !== keys.includes(k)).length };
                    });
                    const pending = plan.filter((x) => x.changes > 0);
                    const roleLabel = PRIV.ROLE_LABELS[form.role] || form.role;
                    if (!pending.length) { SISDEL.showToast(`Todos (${plan.length}) ya tienen exactamente los privilegios de esta plantilla`, 'info'); return; }
                    const names = pending.slice(0, 15).map((x) => `• ${x.user.name}${x.user.active === false ? ' (inactivo)' : ''}`).join('\n') + (pending.length > 15 ? `\n… y ${pending.length - 15} más` : '');
                    const same = plan.length - pending.length;
                    if (!confirm(`¿Aplicar la plantilla "${tpl.name}" a ${pending.length} ${pending.length === 1 ? 'usuario' : 'usuarios'} (${roleLabel})?\n\n${names}${same ? `\n\n${same} ya la ${same === 1 ? 'tiene' : 'tienen'} y no se toca${same === 1 ? '' : 'n'}.` : ''}\n\nSus privilegios pasan a ser los de la plantilla. Se guarda al instante y se aplica la próxima vez que cada uno abra una pantalla.`)) return;
                    applyAllButton.disabled = true;
                    if (applyButton) applyButton.disabled = true;
                    let ok = 0;
                    const failed = [];
                    for (let i = 0; i < pending.length; i++) {
                        applyAllButton.textContent = `Aplicando ${i + 1} de ${pending.length}…`;
                        const x = pending[i];
                        const privilegios = PRIV.toOverrides(x.user.role, x.keys);
                        // Lo guardado queda tambien en la lista de esta pestana: otro "Aplicar a todos" ya no lo repite
                        if (await SISDEL.setUserAccess(x.user.id, { privilegios })) { ok++; x.user.privilegios = privilegios; } else failed.push(x.user.name);
                    }
                    applyAllButton.textContent = `Aplicar a todos (${targets.length})`;
                    applyAllButton.disabled = false;
                    if (applyButton) applyButton.disabled = false;
                    if (failed.length) SISDEL.showToast(`Plantilla "${tpl.name}" aplicada a ${ok}; no se pudo con ${failed.join(', ')}`, 'error');
                    else SISDEL.showToast(`Plantilla "${tpl.name}" aplicada a ${ok} ${ok === 1 ? 'usuario' : 'usuarios'}${same ? ` (${same} ya la tenía${same === 1 ? '' : 'n'})` : ''}`, 'success');
                    if (ok && options.onApplied) await options.onApplied(null);
                }
                else if (kind === 'duplicate') {
                    selectedId = 'new'; drawList();
                    mountForm({ name: `${tpl.name} (copia)`, role: tpl.role, description: tpl.description, claves: tpl.claves, system: false });
                } else if (kind === 'delete') {
                    if (!confirm(`¿Eliminar la plantilla "${tpl.name}"? Los usuarios que la usaron conservan sus privilegios.`)) return;
                    if (await SISDEL.deletePrivilegeTemplate(options.condominioId, tpl.id)) {
                        SISDEL.showToast('Plantilla eliminada', 'success');
                        await reload(null);
                    }
                } else if (kind === 'save') {
                    const name = form.name.trim();
                    if (!name) { SISDEL.showToast('Escriba el nombre de la plantilla', 'warning'); return; }
                    if (!set.size) { SISDEL.showToast('Marque al menos un privilegio', 'warning'); return; }
                    saveButton.disabled = true;
                    const id = await SISDEL.savePrivilegeTemplate(options.condominioId, { id: tpl.id || undefined, name, role: form.role, claves: [...set], description: form.description });
                    if (id) {
                        SISDEL.showToast(`Plantilla "${name}" guardada`, 'success');
                        await reload(id);
                    } else {
                        SISDEL.showToast('No se pudo guardar la plantilla', 'error');
                        refresh();
                    }
                }
            });
            draw();
        }

        async function reload(nextSelected) {
            own = await SISDEL.getPrivilegeTemplates(options.condominioId);
            if (options.onChanged) options.onChanged(own);
            select(nextSelected, true);
        }

        function select(id, force) {
            if (!force && id === selectedId) return;
            if (!force && dirty() && !confirm('Hay cambios sin guardar en esta plantilla. ¿Descartarlos?')) return;
            selectedId = id;
            drawList();
            if (!id) {
                dirty = () => false;
                main.innerHTML = `<div class="pv-empty">${ICONS.shield}<h3>Elija una plantilla</h3><p>Las del sistema son de solo lectura${canManage ? '; cree las del condominio con "Nueva plantilla" o duplique una del sistema' : ''}.</p></div>`;
            } else if (id === 'new') {
                mountForm({ name: '', role: 'operador', description: '', claves: [], system: false });
            } else {
                const tpl = find(id);
                if (tpl) mountForm(tpl); else select(null, true);
            }
        }

        list.addEventListener('click', (event) => {
            const button = event.target.closest('.pv-user');
            if (button) select(button.dataset.id);
        });
        const newButton = container.querySelector('[data-act=new]');
        if (newButton) newButton.addEventListener('click', () => select('new'));

        select(null, true);
        return {
            setTemplates(next) { own = next || []; drawList(); },
            // Lista nueva de usuarios: si se esta viendo una plantilla sin cambios, se vuelve a pintar con la lista al dia
            setUsers(next) {
                users = next || [];
                if (selectedId && selectedId !== 'new' && !dirty()) { const tpl = find(selectedId); if (tpl) mountForm(tpl); }
            },
            isDirty: () => dirty()
        };
    }

    return { renderMatrix, mountEditor, openEditor, mountPrivilegesTab, mountTemplatesTab, templateChoices, templateOptions, cascadeNote, esc, ICONS, matchesSearch };
})();
