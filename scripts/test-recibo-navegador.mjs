// Prueba en un navegador de verdad (Chrome sin ventana, contra los emuladores) del documento de la SAT desde un pago de OIKOS (pedido
// del dueno el 2026-12-04: "que los que ya tienen enlazado Digifact puedan de una vez emitir"; "recibo por defecto y pedir NIT arriba
// de 2500, si no que muestre el mensaje que la SAT no deja"). El emisor es el "simulado" (solo existe en el emulador: nada sale a
// Digifact ni a la SAT). Comprueba que sin el privilegio de emitir no aparece nada, las lineas que se arman del pago, el receptor de la
// ficha, el limite de Q2,500, un pago = un documento, el rechazo, el documento anulado, el "sin confirmar" y el PDF y WhatsApp.
// Desde el 2026-12-11 tambien anular el documento ante la SAT sin ir a Facturar: al anular el pago (en el mismo paso, primero la SAT)
// y desde el aviso rojo de un pago ya anulado; y el boton Facturar en la barra de Finanzas.
//   cd scripts && npm run seed && node test-recibo-navegador.mjs     (con los emuladores levantados; tambien en `npm run test:navegador`)
import { createRequire } from 'node:module';
import { connect, parseArgs } from './admin.mjs';
import { launch, sleep } from './chrome.mjs';

const require = createRequire(import.meta.url);
const R = require('../finanzas/sisdel-recibo.js');
const M = require('../finanzas/sisdel-mora.js');
const PDF = require('../factura-pdf.js');
const args = parseArgs();
const BASE = String(args.url || 'http://127.0.0.1:5050').replace(/\/$/, '');
const CONDO = 'condo-villa-ferrer';
const CODE = 'VF100';
const ADMIN_ID = 'u-fernando';
const db = connect('emulator');
const condo = db.doc(`condominios/${CONDO}`);
const txRef = condo.collection('finanzas_movimientos');
const usersRef = condo.collection('usuarios');
const invoices = condo.collection('facturas');
const settingsRef = condo.collection('finanzas_config').doc('oikos_settings');
const adminDoc = usersRef.doc(ADMIN_ID);
const WITH_NIT = 'u-rbnit';
const NO_ID = 'u-rbsin';
const NIT = '12345679';
const RULES = [{ from: '2000-01-01', percent: 3, graceDays: 5, payFirst: 'fee' }];

let passed = 0;
const failures = [];
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
const equal = (name, actual, expected) => record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);
const money = (n) => 'Q' + Number(n).toFixed(2).replace(/\d(?=(\d{3})+\.)/g, '$&,');

// Las tres cuotas anteriores a este mes (vencidas, con mora) y los pagos de la prueba
const now = new Date();
const stamp = now.toISOString();
const periods = [3, 2, 1].map((back) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; });
const fees = periods.map((period) => ({ id: `rb-cuota-${period}`, type: 'charge', kind: 'fee', resiId: WITH_NIT, period, amount: 380, date: `${period}-01T12:00:00.000Z`, concept: `Cuota de mantenimiento ${period}`, breakdown: { maintenance: 300, water: 80 }, created_at: stamp, updated_at: stamp }));
const owed = M.stateOf(WITH_NIT, fees, { moraRules: RULES }, stamp);
const PAID = Math.round((owed.capital + owed.mora) * 100) / 100;
const payment = (id, resiId, amount, extra = {}) => ({ id, type: 'income', ...(resiId ? { resiId } : {}), amount, date: stamp, concept: 'Pago de cuotas', receiptNum: id.toUpperCase(), created_at: stamp, updated_at: stamp, ...extra });
const PAYS = {
    full: payment('rb-pago-1', WITH_NIT, PAID, { docNum: '3226534' }),
    big: payment('rb-pago-2', NO_ID, 2600),
    small: payment('rb-pago-3', NO_ID, 100),
    unsure: payment('rb-pago-4', NO_ID, 150),
    other: payment('rb-pago-5', null, 500, { concept: 'Alquiler del  salón' }),
    plain: payment('rb-pago-6', NO_ID, 90)
};
const expectedLines = R.lines(R.paidBy(PAYS.full, fees.concat([PAYS.full]), { moraRules: RULES }, M), { concept: PAYS.full.concept, amount: PAID }).map((l) => [l.description, l.qty, l.price]);

let previousSettings = null;
let previousPrivileges = null;
async function cleanup() {
    await db.recursiveDelete(invoices);
    await db.recursiveDelete(condo.collection('fel_config'));
    await db.recursiveDelete(condo.collection('fel_uso'));
    await db.doc(`_privado/fel/emisores/${CONDO}`).delete();
    for (const bucket of ['fel_emitir', 'fel_nit', 'fel_anular']) await db.recursiveDelete(db.collection(`_privado/rate/${bucket}`));
    for (const id of fees.map((f) => f.id).concat(Object.values(PAYS).map((p) => p.id), ['rb-pago-7', 'rb-pago-8'])) await txRef.doc(id).delete();
    for (const id of [WITH_NIT, NO_ID]) { await usersRef.doc(id).delete(); await condo.collection('finanzas_residentes').doc(id).delete(); }
    // Si una corrida anterior se corto, quita lo que haya dejado en el administrador de prueba
    const left = { ...(((await adminDoc.get()).data() || {}).privilegios || {}) };
    delete left['facturas.ver']; delete left['facturas.emitir'];
    await adminDoc.update({ privilegios: previousPrivileges || left });
    if (previousSettings) await settingsRef.set(previousSettings);
}

async function run() {
    await cleanup();
    previousPrivileges = ((await adminDoc.get()).data() || {}).privilegios || {};
    const settingsSnap = await settingsRef.get();
    previousSettings = settingsSnap.exists ? settingsSnap.data() : null;
    await settingsRef.set({ currency: 'GTQ', lang: 'es', name: 'Villa Ferrer', fee: 380, chargeDay: 1, graceDays: 5, feeMode: 'manual', moraRules: RULES, updated_at: stamp });
    // Dos vecinos de prueba: uno con NIT, propietario y direccion en su ficha y otro sin NIT ni DPI
    await usersRef.doc(WITH_NIT).set({ id: WITH_NIT, condominioId: CONDO, name: 'Inquilino Con Nit', role: 'vecino', casa: 'RB-1', phone: '5555-0011', active: true, createdAt: stamp });
    await usersRef.doc(NO_ID).set({ id: NO_ID, condominioId: CONDO, name: 'Vecino Sin Datos', role: 'vecino', casa: 'RB-2', phone: '5555-0022', active: true, createdAt: stamp });
    await condo.collection('finanzas_residentes').doc(WITH_NIT).set({ id: WITH_NIT, nit: '1234567-9', propietario: 'Dueño De Prueba', direccion: '1a calle 2-3 zona 1', updated_at: stamp });
    for (const tx of fees.concat(Object.values(PAYS))) await txRef.doc(tx.id).set(tx);
    // La conexion con Digifact "simulada" (como la deja felSaveConfig): certifica sin salir del emulador
    await db.doc(`_privado/fel/emisores/${CONDO}`).set({ env: 'simulado', taxId: '12345679', username: 'USUARIO1', password: 'clave-de-prueba', updatedAt: stamp });
    await condo.collection('fel_config').doc('emisor').set({
        env: 'simulado', taxId: '12345679', sellerName: 'ASOCIACION DE VECINOS DE PRUEBA', afiliacionIVA: 'GEN', tipoPersoneria: '724',
        branch: { code: '1', name: 'OFICINA', address: 'CALLE 1', postalCode: '11001', municipio: 'San Felipe', departamento: 'Retalhuleu' },
        docs: { FACT: { enabled: false, frases: [] }, RECI: { enabled: true, frases: [{ tipo: 4, escenario: 5 }] }, RDON: { enabled: true, frases: [{ tipo: 8, escenario: 4 }, { tipo: 4, escenario: 4 }] } },
        quota: 1000, active: true, configured: true, updatedAt: stamp, updatedBy: 'prueba', updatedByName: 'Prueba'
    });

    const { newPage, close } = await launch(args.chrome);
    try {
        const page = await newPage({ stepTimeoutMs: 120000 });
        const READY = `(() => { const f = document.querySelector('#frameBox iframe'); return !!f && !f.classList.contains('pendiente') && !!f.contentWindow.document.getElementById('residents-table-body'); })()`;
        const oikos = (js) => page.evaluate(`(async () => { const w = document.querySelector('#frameBox iframe').contentWindow; return w.eval(${JSON.stringify(js)}); })()`);
        const waitOikos = (js, what, ms = 30000) => page.waitFor(`(() => { try { const f = document.querySelector('#frameBox iframe'); return f && f.contentWindow.eval(${JSON.stringify(js)}); } catch (e) { return null; } })()`, what, ms);
        const openFinance = async () => {
            await page.goto(`${BASE}/finanzas.html`);
            await page.waitFor(`location.pathname.endsWith('/finanzas.html')`, 'la pagina de Finanzas', 60000);
            await page.waitFor(READY, 'OIKOS', 60000);
            await waitOikos(`Store.get('transactions').some((t) => t.id === 'rb-pago-6') && Store.get('residents').some((r) => r.id === '${WITH_NIT}' && r.nit)`, 'los pagos y los vecinos de la prueba', 60000);
        };
        // Lo que muestra el formulario de la ventana
        const FORM = `(() => {
            const st = felState; const d = document; const text = (id) => { const e = d.getElementById(id); return e && !e.classList.contains('hidden') ? e.textContent.replace(/\\s+/g, ' ').trim() : ''; };
            return {
                view: st && st.view, docType: st && st.docType, kind: st && st.buyer && st.buyer.kind, taxId: (d.getElementById('fel-taxid') || {}).value || '', name: (d.getElementById('fel-name') || {}).value || '',
                address: (d.getElementById('fel-address') || {}).value || '', notes: (d.getElementById('fel-notes') || {}).value || '',
                types: [...d.querySelectorAll('#fel-types [data-type]')].map((b) => b.textContent.trim()),
                lines: st && st.lines ? st.lines.map((l) => [l.description, Number(l.qty), Number(l.price)]) : [], shown: d.querySelectorAll('#fel-lines .fel-line').length,
                total: text('fel-total'), buyerWarn: text('fel-buyer-warn'), warn: text('fel-warn'), disabled: (d.getElementById('fel-submit') || {}).disabled, submit: text('fel-submit-text'),
                env: text('fel-env'), testNote: !!d.getElementById('fel-test-note'), subtitle: text('fel-subtitle'),
                notice: ['fel-uncertain', 'fel-failed', 'fel-canceled'].filter((id) => d.getElementById(id)).join(',')
            };
        })()`;
        // Los NIT o DPI usados antes que ofrece la ventana: [numero, nombre, marcado]
        const RECENT = `(() => { const box = document.getElementById('fel-recent'); const label = box.querySelector('.fel-lbl');
            return { hidden: box.classList.contains('hidden'), label: label ? label.textContent.trim() : '', chips: [...box.querySelectorAll('[data-recent]')].map((b) => [b.querySelector('b').textContent.trim(), (b.querySelector('.fel-recent-name') || { textContent: '' }).textContent.trim(), b.classList.contains('on')]) }; })()`;
        const openFel = async (id) => { await oikos(`openFel(${JSON.stringify(id)})`); await waitOikos(`felState && felState.view !== 'loading'`, 'la ventana del documento'); await sleep(150); return oikos(FORM); };
        // Pulsa Emitir aceptando la pregunta; devuelve lo que se pregunto
        const submit = async () => {
            const asked = await oikos(`(async () => { const seen = []; const real = window.confirm; window.confirm = (m) => { seen.push(String(m)); return true; }; try { await felSubmit(); } finally { window.confirm = real; } return seen; })()`);
            await waitOikos(`felState && !felState.busy`, 'que termine de certificar');
            await sleep(150);
            return asked;
        };
        const closeFel = async () => { await oikos(`closeFel()`); await sleep(450); };

        console.log('\nSin el privilegio de emitir no aparece nada');
        // Desde el 2026-12-09 el administrador trae "Ver facturas" por su rol: para probar sin el privilegio se le quita
        await adminDoc.update({ privilegios: { ...previousPrivileges, 'facturas.ver': false } });
        await page.login(BASE, CODE);
        await openFinance();
        equal('la pagina no arranca el puente con Digifact', await page.evaluate(`window.sisdelFel`), null);
        equal('ni muestra el boton Facturar en su barra', await page.evaluate(`document.getElementById('btnFacturar').style.display`), 'none');
        const hiddenAll = await oikos(`(() => { openVoucherOptions('rb-pago-1'); const a = document.getElementById('voucher-fel').classList.contains('hidden'); closeModal('modal-voucher-options'); openTxDetail('rb-pago-1'); const b = !document.getElementById('tx-fel'); closeModal('modal-tx-detail'); openFel('rb-pago-1'); return [a, b, felState, document.getElementById('modal-fel').classList.contains('hidden-section')]; })()`);
        equal('ni el comprobante ni el detalle del pago ofrecen el documento, y la ventana no abre', hiddenAll, [true, true, null, true]);
        await sleep(500);

        console.log('\nEl administrador, sin nada marcado (lo trae su rol): el recibo del pago que cubrio tres cuotas y su mora');
        await adminDoc.update({ privilegios: { ...previousPrivileges } });
        // Antes de salir de Finanzas se le dan unos segundos. Medido el 2026-12-09 con un guion aparte: si la prueba sale de
        // finanzas.html a menos de unos 2 s de haberla abierto, el emulador de Firestore deja sin respuesta unos 45 s la primera
        // escritura de la pagina siguiente (el diagnostico de carga del panel); page.settle se cansa de esperarla a los 5 s y el
        // cierre de sesion la corta a medias, y entonces el emulador deja sin respuesta tambien las lecturas nuevas de la pagina
        // que sigue: la prueba se quedaba en "Buscando si ya tiene recibo SAT..." (siempre en la primera corrida despues de
        // levantar los emuladores y a veces en las demas). Con 1 s mas ya no pasaba; se esperan 4. No depende de los privilegios
        // ni de lo que guarde OIKOS (pasa igual sin cambiar nada y sin escrituras pendientes)
        await sleep(4000);
        // Antes de salir de cada pagina se espera a que termine de guardar (ver page.settle: el emulador se traba si no)
        await page.settle();
        await page.goto(`${BASE}/admin.html`);
        await page.waitFor(`typeof SISDEL !== 'undefined' && document.readyState === 'complete'`, 'el panel admin');
        await page.settle();
        const seen = page.errors.length;
        await page.evaluate(`SISDEL.logout()`);
        await page.waitFor(`location.pathname.endsWith('/index.html') && document.readyState === 'complete'`, 'el login');
        // Al cerrar la sesion, las escuchas que quedaban abiertas (alertas de panico) avisan que ya no tienen permiso: no es de esta prueba
        page.errors.splice(seen);
        await page.login(BASE, CODE);
        await openFinance();
        await page.waitFor(`!!window.sisdelFel && window.sisdelFel.state.ready`, 'el puente con Digifact');
        equal('el puente esta listo: conexion cargada, ambiente simulado y los tipos activos', await page.evaluate(`[window.sisdelFel.usable(), window.sisdelFel.live(), window.sisdelFel.envLabel(), window.sisdelFel.enabledDocs()]`), [true, false, 'Simulado', ['RECI', 'RDON']]);
        equal('la barra de Finanzas trae el boton Facturar (2026-12-11) y el puente deja anular al administrador', await page.evaluate(`[document.getElementById('btnFacturar').style.display, document.getElementById('btnFacturar').textContent.trim(), window.sisdelFel.canCancel()]`), ['', 'Facturar', true]);
        await oikos(`openVoucherOptions('rb-pago-1')`);
        await waitOikos(`/todavía no tiene/.test(document.getElementById('voucher-fel-status').textContent)`, 'el estado del documento en el comprobante');
        equal('el comprobante del pago ofrece emitir el recibo', await oikos(`[document.getElementById('voucher-fel').classList.contains('hidden'), document.getElementById('voucher-fel-status').textContent, document.getElementById('btn-voucher-fel-text').textContent]`), [false, 'Este pago todavía no tiene documento.', 'Emitir recibo SAT de este pago']);
        await oikos(`openVoucherFel()`);
        await waitOikos(`felState && felState.view === 'form'`, 'el formulario del documento');
        await waitOikos(`/CONTRIBUYENTE DE PRUEBA/.test(document.getElementById('fel-name').value)`, 'el nombre del NIT segun la SAT');
        let form = await oikos(FORM);
        equal('Recibo por defecto; el cajero puede cambiar a Recibo por donacion (la factura no esta activa)', [form.docType, form.types, form.submit], ['RECI', ['Recibo', 'Recibo por donación'], 'Emitir recibo SAT']);
        equal('el receptor sale de la ficha: su NIT, con el nombre que tiene en la SAT y su direccion', [form.kind, form.taxId, form.name, form.address], ['NIT', NIT, `CONTRIBUYENTE DE PRUEBA ${NIT}`, '1a calle 2-3 zona 1']);
        equal('las lineas: las cuotas por mes en una sola y la mora como "Gastos administrativos"', form.lines, expectedLines);
        record('como el recibo de La Perla: "Cuota de mantenimiento y agua - <mes> a <mes>" por 3 y sin nombrar la mora', expectedLines.length === 2 && /^Cuota de mantenimiento y agua - \S+( \d{4})? a \S+ \d{4}$/.test(expectedLines[0][0]) && expectedLines[0][1] === 3 && expectedLines[0][2] === 380 && expectedLines[1][0] === 'Gastos administrativos' && form.lines.every((l) => !/mora/i.test(l[0])), JSON.stringify(expectedLines));
        equal('el total es el del pago y se puede emitir', [form.shown, form.total, form.disabled, form.buyerWarn, form.warn], [2, money(PAID), false, '', '']);
        // La vista previa es una hoja como el documento ya emitido (pedido del usuario el 2026-12-04: "amplia en lo ancho el container
        // y debe parecerse mas a una factura ya realizada porque al final es la previa")
        const sheet = await oikos(`(() => {
            const d = document, s = d.getElementById('fel-sheet'), card = d.getElementById('fel-card'); const text = (id) => { const e = d.getElementById(id); return e ? e.textContent.replace(/\\s+/g, ' ').trim() : ''; };
            const two = (n) => String(n).padStart(2, '0'), now = new Date();
            return { dark: d.documentElement.classList.contains('dark'), bg: s ? getComputedStyle(s).backgroundColor : '', ink: s ? getComputedStyle(s).color : '', field: getComputedStyle(d.getElementById('fel-name')).backgroundColor,
                wide: card.classList.contains('max-w-4xl') && !card.classList.contains('max-w-xl'), fits: !!s && s.scrollWidth <= s.clientWidth + 1 && card.scrollWidth <= card.clientWidth + 1,
                title: text('fel-doc-title'), seller: text('fel-seller'), words: text('fel-words'), phrases: text('fel-phrases'), foot: text('fel-sheet-foot'), tax: !d.getElementById('fel-tax-rows').classList.contains('hidden'),
                today: s.textContent.includes(two(now.getDate()) + '/' + two(now.getMonth() + 1) + '/' + now.getFullYear()), head: [...d.querySelectorAll('#fel-sheet .fel-head span')].map((e) => e.textContent.trim()).filter(Boolean),
                notes: d.getElementById('fel-notes').tagName };
        })()`);
        record('la vista previa es una hoja blanca (tambien con OIKOS en oscuro), en una ventana ancha y sin desbordarse', sheet.dark === true && sheet.bg === 'rgb(255, 255, 255)' && sheet.ink === 'rgb(26, 26, 26)' && sheet.field === 'rgba(0, 0, 0, 0)' && sheet.wide && sheet.fits, JSON.stringify(sheet));
        record('la hoja se lee como el documento: titulo, emisor con su NIT y direccion, fecha de hoy, columnas, frases y el total en letras',
            /^recibo$/i.test(sheet.title) && sheet.seller.includes('ASOCIACION DE VECINOS DE PRUEBA') && sheet.seller.includes('NIT 12345679') && sheet.seller.includes('CALLE 1') && sheet.seller.includes('San Felipe, Retalhuleu') && sheet.today
            && JSON.stringify(sheet.head) === JSON.stringify(['No.', 'Cantidad', 'Tipo', 'Descripción', 'Precio unitario', 'Total']) && sheet.words === PDF.amountInWords(PAID) && /QUETZALES/.test(sheet.words)
            && /Exenta del IVA/.test(sheet.phrases) && /al certificar/i.test(sheet.foot) && sheet.tax === false && sheet.notes === 'TEXTAREA', JSON.stringify(sheet));
        equal('avisa que es el ambiente de pruebas y dice de que pago es', [form.env, form.testNote, /Pago No\. RB-PAGO-1 · RB-1 - Inquilino Con Nit/.test(form.subtitle)], ['Simulado', true, true]);
        equal('la observacion lleva la propiedad, el comprobante y la boleta', form.notes, 'Propiedad RB-1. Comprobante No. RB-PAGO-1. Boleta 3226534');
        await oikos(`felLineInput(1, 'price', '1')`);
        form = await oikos(FORM);
        record('si se cambia un monto y el total deja de ser el del pago, no se emite', form.disabled === true && /tiene que ser el del pago/.test(form.warn), JSON.stringify(form.warn));
        await oikos(`felResetLines()`);
        form = await oikos(FORM);
        equal('"Como el pago" vuelve a armar las lineas', [form.lines, form.disabled], [expectedLines, false]);
        await oikos(`felSetBuyerKind('CF')`);
        form = await oikos(FORM);
        equal('por menos de Q2,500 puede ir a consumidor final', [form.kind, form.buyerWarn, form.disabled], ['CF', '', false]);
        await oikos(`felSetBuyerKind('NIT')`);
        form = await oikos(FORM);
        equal('y al volver a NIT regresa el de la ficha', [form.kind, form.taxId], ['NIT', NIT]);
        const typeNit = (value) => oikos(`(() => { const id = document.getElementById('fel-taxid'); id.value = ${JSON.stringify(value)}; id.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await typeNit('6K');
        form = await oikos(FORM);
        equal('si se escribe otro NIT, el nombre del anterior se quita (no se emite a nombre de otro)', [form.taxId, form.name, form.disabled, form.buyerWarn], ['6K', '', true, 'Falta el nombre del receptor: pulse Buscar.']);
        await oikos(`felLookupNit(false)`);
        await waitOikos(`document.getElementById('fel-name').value === 'CONTRIBUYENTE DE PRUEBA 6K'`, 'el nombre del otro NIT');
        // Mientras se busca (pedido del usuario el 2026-12-04: "pareciera que se queda trabado, colocale alguna manera de saber que
        // esta buscando"): se detiene la respuesta del servidor para ver la ventana a media busqueda
        const LOOK = `(() => { const d = document, b = d.getElementById('fel-lookup'), n = d.getElementById('fel-name'), note = d.getElementById('fel-buyer-note');
            return { button: b.textContent.trim(), disabled: b.disabled, spin: !!b.querySelector('.fa-spin'), busy: b.classList.contains('busy'), field: n.classList.contains('fel-looking'), anim: getComputedStyle(n).animationName, aria: n.getAttribute('aria-busy'), holder: n.placeholder, note: note.classList.contains('hidden') ? '' : note.textContent, value: n.value, warn: d.getElementById('fel-buyer-warn').classList.contains('hidden') ? '' : d.getElementById('fel-buyer-warn').textContent, submit: d.getElementById('fel-submit').disabled }; })()`;
        await typeNit('1234567-9');
        const looking = await oikos(`(async () => {
            const api = window.parent.sisdelFel, real = api.lookupNit; let release;
            api.lookupNit = (nit) => new Promise((resolve, reject) => { release = () => real(nit).then(resolve, reject); });
            try {
                const pending = felLookupNit(false);
                const during = ${LOOK};
                // Aunque la ventana se vuelva a pintar a media busqueda (otro tipo de documento), sigue diciendo que busca
                felSetDocType('RDON'); felSetDocType('RECI');
                const repainted = ${LOOK};
                release();
                await pending;
                const after = ${LOOK};
                // Si a media busqueda se escribe otro NIT, esa busqueda ya no cuenta: Buscar queda listo de una vez y su respuesta se descarta
                const second = felLookupNit(false);
                const id = document.getElementById('fel-taxid'); id.value = '6K'; id.dispatchEvent(new Event('input', { bubbles: true }));
                const typed = ${LOOK};
                release();
                await second;
                const stale = ${LOOK};
                id.value = '1234567-9'; id.dispatchEvent(new Event('input', { bubbles: true }));
                api.lookupNit = real;
                await felLookupNit(false);
                return { during, repainted, after, typed, stale };
            } finally { api.lookupNit = real; }
        })()`);
        record('si a media busqueda se escribe otro NIT, deja de buscar de una vez y la respuesta del anterior no se usa',
            [looking.typed, looking.stale].every((s) => s.button === 'Buscar' && !s.disabled && !s.field && s.holder === 'Nombre del receptor' && s.note === '' && s.value === '' && s.warn === 'Falta el nombre del receptor: pulse Buscar.'), JSON.stringify([looking.typed, looking.stale]));
        record('mientras busca el NIT en la SAT: el boton gira y dice "Buscando", la casilla del nombre late y se avisa, sin el aviso de que falta el nombre (tambien si la ventana se repinta)',
            [looking.during, looking.repainted].every((s) => s.button === 'Buscando' && s.disabled && s.spin && s.busy && s.field && s.anim === 'fel-shimmer' && s.aria === 'true' && s.holder === 'Buscando en la SAT...' && s.note === 'Buscando el nombre en la SAT...' && s.value === '' && s.warn === '' && s.submit === true), JSON.stringify(looking));
        record('y al llegar la respuesta todo vuelve: el boton Buscar, la casilla quieta y "Nombre según la SAT."',
            looking.after.button === 'Buscar' && !looking.after.disabled && !looking.after.spin && !looking.after.busy && !looking.after.field && looking.after.anim === 'none' && looking.after.aria === 'false' && looking.after.holder === 'Nombre del receptor' && looking.after.note === 'Nombre según la SAT.' && looking.after.value === 'CONTRIBUYENTE DE PRUEBA ' + NIT && looking.after.warn === '' && looking.after.submit === false, JSON.stringify(looking.after));
        await waitOikos(`document.getElementById('fel-name').value === 'CONTRIBUYENTE DE PRUEBA ${NIT}'`, 'el nombre del NIT de la ficha');
        form = await oikos(FORM);
        equal('Buscar trae el nombre de ese NIT y deja el NIT limpio', [form.taxId, form.name, form.disabled], [NIT, `CONTRIBUYENTE DE PRUEBA ${NIT}`, false]);
        const asked = await submit();
        record('antes de emitir pregunta, con el receptor y diciendo que es de prueba', asked.length === 1 && asked[0].includes(`¿Emitir Recibo por ${money(PAID)}?`) && asked[0].includes(`NIT ${NIT}`) && asked[0].includes('Ambiente de pruebas: sin validez fiscal.'), JSON.stringify(asked));
        await waitOikos(`felState && felState.view === 'done'`, 'el documento certificado');
        const saved = (await invoices.doc('recibo_rb-pago-1').get()).data() || {};
        equal('el documento queda certificado con el identificador del pago', [saved.status, saved.docType, saved.env, saved.total, saved.residentId, saved.emittedBy], ['certified', 'RECI', 'simulado', PAID, WITH_NIT, ADMIN_ID]);
        equal('con las lineas y el receptor que se vieron', [(saved.items || []).map((i) => [i.description, i.qty, i.price]), saved.buyer && [saved.buyer.kind, saved.buyer.taxId, saved.buyer.name, saved.buyer.address], saved.observaciones], [expectedLines, ['NIT', NIT, `CONTRIBUYENTE DE PRUEBA ${NIT}`, '1a calle 2-3 zona 1'], 'Propiedad RB-1. Comprobante No. RB-PAGO-1. Boleta 3226534']);
        const done = await oikos(`(() => ({ title: document.getElementById('fel-done-title').textContent, data: document.getElementById('fel-done-data').textContent.replace(/\\s+/g, ' ').trim(), buttons: [...document.querySelectorAll('#fel-body button[onclick^="felDocAction"]')].map((b) => b.textContent.trim()) }))()`);
        record('la ventana muestra el recibo certificado con su numero, serie y autorizacion, y sus tres salidas', done.title === 'Recibo certificado' && done.data.includes(saved.number) && done.data.includes(saved.authNumber) && JSON.stringify(done.buttons) === JSON.stringify(['Descargar PDF', 'Imprimir', 'WhatsApp']), JSON.stringify(done));
        equal('y la ventana vuelve a su ancho de siempre (la hoja es solo la vista previa)', await oikos(`(() => { const c = document.getElementById('fel-card'); return [c.classList.contains('max-w-xl'), c.classList.contains('max-w-4xl'), !!document.getElementById('fel-sheet')]; })()`), [true, false, false]);

        console.log('\nEl PDF y WhatsApp');
        const pdf = await oikos(`(async () => {
            const out = { names: [], opened: [] }; const realClick = HTMLAnchorElement.prototype.click; const realOpen = window.open; const realShare = navigator.share;
            HTMLAnchorElement.prototype.click = function () { out.names.push(this.download); out.href = this.href; };
            window.open = (url) => { out.opened.push(String(url)); return {}; };
            try { navigator.share = undefined; } catch (e) {}
            try {
                await felDocAction('download');
                const blob = await (await fetch(out.href)).blob();
                out.type = blob.type; out.size = blob.size; out.head = (await blob.slice(0, 5).text());
                out.msg1 = document.getElementById('fel-done-msg').textContent;
                await felDocAction('whatsapp');
                out.msg2 = document.getElementById('fel-done-msg').textContent;
            } finally { HTMLAnchorElement.prototype.click = realClick; window.open = realOpen; try { navigator.share = realShare; } catch (e) {} }
            return out;
        })()`);
        record('descarga el PDF con el formato propio (no el de Digifact), con el numero en el nombre', pdf.names[0] === `Recibo-${saved.number}.pdf` && pdf.type === 'application/pdf' && pdf.head === '%PDF-' && pdf.size > 3000, JSON.stringify({ names: pdf.names, type: pdf.type, size: pdf.size, head: pdf.head }));
        const wa = decodeURIComponent(pdf.opened[0] || '');
        record('WhatsApp: descarga el PDF y abre el chat del residente con el numero y la autorizacion', pdf.names.length === 2 && /50255550011/.test(wa) && wa.includes(`recibo electrónico No. ${saved.number} de ASOCIACION DE VECINOS DE PRUEBA por ${money(PAID)}`) && wa.includes(`Autorización SAT: ${saved.authNumber}`) && /adjunte el PDF/.test(pdf.msg2), JSON.stringify({ wa, msg: pdf.msg2 }));

        console.log('\nUn pago, un documento');
        await closeFel();
        await waitOikos(`/^Recibo No\\. /.test(document.getElementById('voucher-fel-status').textContent)`, 'el comprobante con su recibo');
        const voucherFel = await oikos(`[document.getElementById('voucher-fel-status').textContent, document.getElementById('btn-voucher-fel-text').textContent, !document.getElementById('voucher-fel-actions').classList.contains('hidden')]`);
        record('el comprobante ya dice que recibo tiene (con su fecha), trae Imprimir, PDF y WhatsApp y ofrece ver sus datos', voucherFel[0].startsWith(`Recibo No. ${saved.number} · ${money(PAID)} · de prueba · `) && voucherFel[1] === 'Ver datos del recibo SAT' && voucherFel[2], JSON.stringify(voucherFel));
        await oikos(`closeModal('modal-voucher-options')`);
        await sleep(400);
        form = await openFel('rb-pago-1');
        equal('abrirlo de nuevo muestra el recibo, no el formulario', form.view, 'done');
        const again = await page.evaluate(`window.sisdelFel.issue({ requestId: 'recibo_rb-pago-1', docType: 'RECI', items: [{ description: 'Otra cosa', qty: 1, price: 5 }], buyer: { kind: 'CF' } })`);
        equal('aunque se fuerce otra emision del mismo pago, el servidor devuelve el mismo documento', [again.ok, again.repeated, again.authNumber, again.total], [true, true, saved.authNumber, PAID]);
        equal('y solo hay un documento', (await invoices.get()).size, 1);
        await closeFel();
        await oikos(`openTxDetail('rb-pago-1')`);
        await waitOikos(`/^Recibo No\\. /.test((document.getElementById('tx-fel-status') || {}).textContent || '')`, 'el detalle del pago con su recibo');
        equal('el detalle del movimiento tambien lo muestra', await oikos(`[document.getElementById('tx-fel-status').textContent, document.getElementById('tx-fel-btn').textContent]`), [`Recibo No. ${saved.number} · ${money(PAID)} · de prueba`, 'Ver recibo SAT']);
        await oikos(`closeModal('modal-tx-detail')`);
        await sleep(400);

        console.log('\nDesde Q2,500 la SAT no admite consumidor final');
        form = await openFel('rb-pago-2');
        const SAT = 'Desde Q2,500.00 la SAT no admite consumidor final: escriba el NIT o el DPI del receptor.';
        equal('un pago de Q2,600 de un vecino sin NIT ni DPI: pide el NIT y dice por que', [form.view, form.kind, form.taxId, form.buyerWarn, form.disabled], ['form', 'NIT', '', SAT, true]);
        equal('sin deudas, todo el pago es un anticipo', form.lines, [['Anticipo de cuotas de mantenimiento', 1, 2600]]);
        // Los NIT o DPI usados antes (pedido del usuario el 2026-12-04: "que en NIT vaya recordando el ultimo utilizado para proximos
        // poder seleccionarlo"). RECENT: lo que ofrece la ventana bajo el receptor
        await sleep(600);
        equal('a un vecino al que nunca se le emitio no se le ofrece ningun NIT usado antes', await oikos(RECENT), { hidden: true, label: '', chips: [] });
        await oikos(`felSetBuyerKind('CF')`);
        form = await oikos(FORM);
        equal('si elige consumidor final, el mismo mensaje y no deja emitir', [form.kind, form.buyerWarn, form.disabled], ['CF', SAT, true]);
        equal('pulsar Emitir no hace nada', [await submit(), (await invoices.doc('recibo_rb-pago-2').get()).exists], [[], false]);
        const refused = await page.evaluate(`window.sisdelFel.issue({ requestId: 'recibo_rb-pago-2', docType: 'RECI', items: [{ description: 'Anticipo', qty: 1, price: 2600 }], buyer: { kind: 'CF' } }).then(() => 'emitio', (e) => e.message)`);
        record('y forzandolo, el servidor tampoco lo emite', /no admite consumidor final/.test(String(refused)), String(refused));
        await oikos(`(() => { felSetBuyerKind('CUI'); const id = document.getElementById('fel-taxid'); id.value = '1234 56789 0123'; id.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        form = await oikos(FORM);
        equal('con el DPI (y su nombre) ya se puede', [form.kind, form.buyerWarn, form.disabled, form.name], ['CUI', '', false, 'Vecino Sin Datos']);
        await oikos(`felSetDocType('RDON')`);
        form = await oikos(FORM);
        equal('y se puede cambiar a Recibo por donacion sin perder lo escrito', [form.docType, form.submit, form.taxId, form.kind], ['RDON', 'Emitir recibo por donación SAT', '1234 56789 0123', 'CUI']);
        const askedBig = await submit();
        await waitOikos(`felState && felState.view === 'done'`, 'el recibo por donacion certificado');
        const big = (await invoices.doc('recibo_rb-pago-2').get()).data() || {};
        equal('queda certificado como Recibo por donacion, con el DPI', [big.status, big.docType, big.buyer && big.buyer.kind, big.buyer && big.buyer.taxId, big.total, /¿Emitir Recibo por donación por Q2,600\.00\?/.test(askedBig[0] || '') && /DPI 1234567890123/.test(askedBig[0] || '')], ['certified', 'RDON', 'CUI', '1234567890123', 2600, true]);
        await closeFel();

        console.log('\nUn rechazo de Digifact, y despues el mismo documento');
        form = await openFel('rb-pago-3');
        equal('un pago chico de un vecino sin datos va a consumidor final, con su nombre', [form.kind, form.name, form.disabled, form.notice], ['CF', 'Vecino Sin Datos', false, '']);
        await waitOikos(`felState && felState.recent && felState.recent.length === 1`, 'el DPI usado antes con este vecino');
        equal('en su siguiente pago se ofrece el DPI con que ya se le emitio, sin elegirlo solo', [await oikos(RECENT), form.kind], [{ hidden: false, label: 'Usados antes', chips: [['DPI 1234567890123', 'Vecino Sin Datos', false]] }, 'CF']);
        await oikos(`document.querySelector('#fel-recent [data-recent="0"]').click()`);
        form = await oikos(FORM);
        equal('un clic lo pone de receptor (con su nombre) y queda marcado', [form.kind, form.taxId, form.name, form.disabled, (await oikos(RECENT)).chips], ['CUI', '1234567890123', 'Vecino Sin Datos', false, [['DPI 1234567890123', 'Vecino Sin Datos', true]]]);
        await oikos(`felSetBuyerKind('CF')`);
        form = await oikos(FORM);
        equal('y se puede volver a consumidor final (deja de estar marcado)', [form.kind, form.name, (await oikos(RECENT)).chips.map((c) => c[2])], ['CF', 'Vecino Sin Datos', [false]]);
        await oikos(`(() => { const d = document.querySelector('#fel-lines .fel-line-desc'); d.value = 'RECHAZAR esta prueba'; d.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await submit();
        form = await oikos(FORM);
        const failed = (await invoices.doc('recibo_rb-pago-3').get()).data() || {};
        record('si Digifact lo rechaza, la ventana dice por que y el documento no queda certificado', form.view === 'form' && /rechazado/i.test(form.warn) && failed.status === 'failed' && form.lines[0][0] === 'RECHAZAR esta prueba', JSON.stringify([form.view, form.warn, failed.status]));
        // El rechazo que vio el usuario en produccion (afiliacion al IVA del emisor contra su RTU) se dice en claro; el texto de la SAT queda en el detalle
        const RAW = 'FEL, verificción MINIRTU: [9004] - ****** Mensaje ****** FEL_RCP302 El NIT no está afiliado al IVA. La afilicion de IVA ingresada EXE No es correcta según su RTU ****** Información técnica. ****** FELINFOFISCALNIT 9004 FEL_INFO_NIT';
        const said = await oikos(`(() => {
            const d = document, hidden = (id) => d.getElementById(id).classList.contains('hidden'); const before = hidden('fel-warn-detail');
            felState.message = ${JSON.stringify(RAW)}; felPaintTotals();
            return { before, warn: d.getElementById('fel-warn').textContent, detail: !hidden('fel-warn-detail'), raw: d.getElementById('fel-warn-raw').textContent, open: d.getElementById('fel-warn-detail').open };
        })()`);
        record('un rechazo de la SAT por la afiliacion al IVA del emisor (9004) se dice en claro y el texto original queda en "Detalle tecnico"',
            said.before === true && /no se emitió nada/.test(said.warn) && /afiliado al IVA/.test(said.warn) && /9004/.test(said.warn) && !/\*{3}|FEL_RCP|MINIRTU/.test(said.warn) && said.detail && said.raw === RAW && said.open === false, JSON.stringify(said));
        await closeFel();
        form = await openFel('rb-pago-3');
        equal('al volver a abrir avisa que el intento anterior no se certifico', [form.view, form.notice], ['form', 'fel-failed']);
        await submit();
        await waitOikos(`felState && felState.view === 'done'`, 'el recibo certificado en el segundo intento');
        equal('el segundo intento certifica el MISMO documento (no otro)', [((await invoices.doc('recibo_rb-pago-3').get()).data() || {}).status, (await invoices.doc('recibo_rb-pago-3_2').get()).exists], ['certified', false]);
        await closeFel();

        console.log('\nSi el documento se anulo (en Facturar), se emite otro');
        await invoices.doc('recibo_rb-pago-3').update({ status: 'canceled', canceledAt: new Date().toISOString() });
        form = await openFel('rb-pago-3');
        equal('la ventana ofrece emitir uno nuevo y lo dice', [form.view, form.notice, form.disabled], ['form', 'fel-canceled', false]);
        // Este se emite con un NIT escrito a mano (no esta en la ficha): es el que debe recordarse despues
        await oikos(`felSetBuyerKind('NIT')`);
        await typeNit('6K');
        await oikos(`felLookupNit(false)`);
        await waitOikos(`document.getElementById('fel-name').value === 'CONTRIBUYENTE DE PRUEBA 6K'`, 'el nombre del NIT escrito a mano');
        await submit();
        await waitOikos(`felState && felState.view === 'done'`, 'el segundo recibo del pago');
        equal('el anulado se queda anulado y el nuevo es otro documento', [((await invoices.doc('recibo_rb-pago-3').get()).data() || {}).status, ((await invoices.doc('recibo_rb-pago-3_2').get()).data() || {}).status], ['canceled', 'certified']);
        await closeFel();

        console.log('\nSin respuesta de Digifact: no se repite sin revisar');
        await invoices.doc('recibo_rb-pago-4').set({ id: 'recibo_rb-pago-4', status: 'uncertain', docType: 'RECI', env: 'simulado', total: 150, createdAt: new Date().toISOString(), error: 'Digifact no respondió.' });
        form = await openFel('rb-pago-4');
        record('avisa que no se supo si se certifico y no deja emitir sin marcar que ya se reviso', form.view === 'form' && form.notice === 'fel-uncertain' && form.disabled === true && /revise en Digifact/.test(form.warn), JSON.stringify([form.notice, form.disabled, form.warn]));
        await waitOikos(`felState && felState.recent && felState.recent.length === 2`, 'los dos receptores usados antes');
        equal('el NIT escrito a mano en el documento anterior se recuerda: primero el mas reciente, despues el DPI', (await oikos(RECENT)).chips, [['NIT 6K', 'CONTRIBUYENTE DE PRUEBA 6K', false], ['DPI 1234567890123', 'Vecino Sin Datos', false]]);
        await oikos(`document.querySelector('#fel-recent [data-recent="0"]').click()`);
        await waitOikos(`felState && !felState.looking && /Nombre según la SAT/.test(document.getElementById('fel-buyer-note').textContent)`, 'el nombre del NIT elegido, segun la SAT');
        form = await oikos(FORM);
        equal('elegirlo llena el NIT y busca su nombre en la SAT', [form.kind, form.taxId, form.name, (await oikos(RECENT)).chips.map((c) => c[2])], ['NIT', '6K', 'CONTRIBUYENTE DE PRUEBA 6K', [true, false]]);
        await typeNit('1234567-9');
        equal('al escribir otro NIT deja de estar marcado, sin rehacer los botones', (await oikos(RECENT)).chips.map((c) => c[2]), [false, false]);
        await oikos(`felSetBuyerKind('CF')`);
        const blocked = await page.evaluate(`window.sisdelFel.issue({ requestId: 'recibo_rb-pago-4', docType: 'RECI', items: [{ description: 'Anticipo', qty: 1, price: 150 }], buyer: { kind: 'CF' } }).then(() => 'emitio', (e) => e.message)`);
        record('el servidor tampoco lo repite sin esa confirmacion', /No se supo si el intento anterior/.test(String(blocked)), String(blocked));
        await oikos(`(() => { const c = document.getElementById('fel-force'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        form = await oikos(FORM);
        equal('marcando que ya reviso, se habilita', form.disabled, false);
        await submit();
        await waitOikos(`felState && felState.view === 'done'`, 'el recibo tras revisar');
        equal('y queda certificado', ((await invoices.doc('recibo_rb-pago-4').get()).data() || {}).status, 'certified');
        await closeFel();

        console.log('\nUn ingreso que no es de un residente y un pago anulado');
        form = await openFel('rb-pago-5');
        equal('un ingreso sin residente lleva una sola linea con su concepto, a consumidor final', [form.view, form.lines, form.kind, form.name, form.disabled, form.notes], ['form', [['Alquiler del salón', 1, 500]], 'CF', '', false, 'Comprobante No. RB-PAGO-5']);
        await closeFel();
        // Se anulan dos pagos: uno con documento vigente y otro sin documento
        const gone = { deleted: true, deleted_at: new Date().toISOString(), deleted_reason: 'Prueba', updated_at: new Date().toISOString() };
        await txRef.doc('rb-pago-4').update(gone);
        await txRef.doc('rb-pago-6').update(gone);
        await waitOikos(`['rb-pago-4', 'rb-pago-6'].every((id) => (Store.getRaw('transactions').find((t) => t.id === id) || {}).deleted)`, 'que lleguen las anulaciones', 30000);
        await oikos(`openTxDetail('rb-pago-4')`);
        await waitOikos(`/sigue vigente ante la SAT/.test((document.getElementById('tx-fel-status') || {}).textContent || '')`, 'el aviso del pago anulado con documento vigente');
        equal('un pago anulado con su documento vigente lo avisa en su detalle, con el boton para anularlo ahi mismo', await oikos(`[document.getElementById('tx-fel').classList.contains('hidden'), /anúlelo aquí\\.$/.test(document.getElementById('tx-fel-status').textContent), document.getElementById('tx-fel-cancel').classList.contains('hidden'), document.getElementById('tx-fel-cancel').textContent.trim(), document.getElementById('tx-fel-btn').textContent]`), [false, true, false, 'Anular recibo SAT', 'Ver recibo SAT']);
        await oikos(`closeModal('modal-tx-detail')`);
        await sleep(400);
        await oikos(`openTxDetail('rb-pago-6')`);
        await sleep(1200);
        equal('uno anulado sin documento no ofrece nada', await oikos(`document.getElementById('tx-fel').classList.contains('hidden')`), true);
        await oikos(`closeModal('modal-tx-detail')`);
        await sleep(400);
        form = await openFel('rb-pago-6');
        equal('y su ventana no deja emitirle', [form.view, await oikos(`document.getElementById('fel-error').textContent`)], ['error', 'Este pago está anulado: no se le emite documento.']);
        await closeFel();

        // ───────── Reimprimir el ultimo recibo SAT (pedido del usuario el 2026-12-09) ─────────
        console.log('\nReimprimir el ultimo recibo SAT desde el ultimo pago');
        // Lo que se descarga y lo que se abre (sin compartir de verdad ni WhatsApp); cuenta tambien el iframe de imprimir
        const SAT_ACTIONS = `(async () => {
            const out = { names: [], opened: [], frames: 0 }; const realClick = HTMLAnchorElement.prototype.click; const realOpen = window.open; const realShare = navigator.share; const realAppend = document.body.appendChild.bind(document.body);
            HTMLAnchorElement.prototype.click = function () { out.names.push(this.download); };
            window.open = (url) => { out.opened.push(String(url)); return {}; };
            document.body.appendChild = (el) => { if (el && el.tagName === 'IFRAME' && /^blob:/.test(el.src)) { out.frames++; return el; } return realAppend(el); };
            try { navigator.share = undefined; } catch (e) {}
            try {
                await voucherFelAction('print');
                await voucherFelAction('download');
                out.msg = document.getElementById('voucher-fel-msg').textContent;
                await voucherFelAction('whatsapp');
            } finally { HTMLAnchorElement.prototype.click = realClick; window.open = realOpen; document.body.appendChild = realAppend; try { navigator.share = realShare; } catch (e) {} }
            return out;
        })()`;
        await oikos(`reprintLastPayment('${WITH_NIT}')`);
        await waitOikos(`!document.getElementById('voucher-fel-actions').classList.contains('hidden')`, 'el recibo SAT del ultimo pago');
        const rp1 = await oikos(`({ title: document.getElementById('voucher-opts-title').textContent, status: document.getElementById('voucher-fel-status').textContent, last: document.getElementById('voucher-fel-last').classList.contains('hidden'), wa: !document.getElementById('btn-voucher-fel-wa').classList.contains('hidden') })`);
        record('el ultimo pago con su recibo: la ventana de reimprimir trae su recibo SAT con Imprimir, PDF y WhatsApp', /^Último pago · Comprobante No\. RB-PAGO-1/.test(rp1.title) && rp1.status.startsWith(`Recibo No. ${saved.number}`) && rp1.last && rp1.wa, JSON.stringify(rp1));
        const out1 = await oikos(SAT_ACTIONS);
        const wa1 = decodeURIComponent(out1.opened[0] || '');
        record('imprime (en un iframe), descarga el PDF y lo manda por WhatsApp al residente, con el numero y la autorizacion', out1.frames === 1 && out1.names[0] === `Recibo-${saved.number}.pdf` && out1.names.length === 2 && /Se descargó Recibo-/.test(out1.msg) && /50255550011/.test(wa1) && wa1.includes(`No. ${saved.number}`) && wa1.includes(`Autorización SAT: ${saved.authNumber}`), JSON.stringify({ out1, wa1: wa1.slice(0, 160) }));
        await oikos(`closeModal('modal-voucher-options')`);
        await sleep(400);
        // Un pago mas nuevo, todavia sin recibo: ofrece emitir el suyo y, aparte, el ultimo recibo SAT del residente con sus botones
        const later = new Date().toISOString();
        await txRef.doc('rb-pago-7').set(payment('rb-pago-7', WITH_NIT, 50, { date: later, created_at: later, updated_at: later }));
        await waitOikos(`!!Store.getRaw('transactions').find((t) => t.id === 'rb-pago-7')`, 'que llegue el pago nuevo', 30000);
        await oikos(`reprintLastPayment('${WITH_NIT}')`);
        await waitOikos(`!document.getElementById('voucher-fel-last').classList.contains('hidden')`, 'el ultimo recibo del residente');
        const rp2 = await oikos(`({ title: document.getElementById('voucher-opts-title').textContent, status: document.getElementById('voucher-fel-status').textContent, last: document.getElementById('voucher-fel-last').textContent, emit: !document.getElementById('btn-voucher-fel').classList.contains('hidden') && document.getElementById('btn-voucher-fel-text').textContent, actions: !document.getElementById('voucher-fel-actions').classList.contains('hidden') })`);
        record('un pago sin recibo: ofrece emitir el suyo y el ultimo recibo SAT del residente (de que pago es) con sus botones', /Comprobante No\. RB-PAGO-7/.test(rp2.title) && rp2.status === 'Este pago todavía no tiene documento.' && rp2.emit === 'Emitir recibo SAT de este pago' && rp2.actions && rp2.last.includes(`Recibo No. ${saved.number}`) && rp2.last.includes('(pago No. RB-PAGO-1)') && /de prueba$/.test(rp2.last), JSON.stringify(rp2));
        const out2 = await oikos(SAT_ACTIONS);
        record('y esos botones son del ultimo recibo (no del pago nuevo)', out2.names[0] === `Recibo-${saved.number}.pdf` && out2.frames === 1, JSON.stringify(out2.names));
        await oikos(`closeModal('modal-voucher-options')`);
        await sleep(400);
        // Solo con "Ver facturas" (sin "Emitir"): reimprime el ultimo, pero no ofrece emitir y la ventana del documento no muestra el formulario
        await page.evaluate(`(() => { window.__realCanIssue = window.sisdelFel.canIssue; window.sisdelFel.canIssue = () => false; })()`);
        await oikos(`reprintLastPayment('${WITH_NIT}')`);
        await waitOikos(`!document.getElementById('voucher-fel-last').classList.contains('hidden')`, 'el ultimo recibo sin poder emitir');
        const rp3 = await oikos(`({ emit: document.getElementById('btn-voucher-fel').classList.contains('hidden'), actions: !document.getElementById('voucher-fel-actions').classList.contains('hidden'), box: !document.getElementById('voucher-fel').classList.contains('hidden') })`);
        record('sin el privilegio de emitir: se ve y reimprime el ultimo recibo, sin el boton de emitir', rp3.box && rp3.actions && rp3.emit, JSON.stringify(rp3));
        await oikos(`closeModal('modal-voucher-options')`);
        await sleep(400);
        // Sin nada que reimprimir, la seccion igual se ve y dice por que no hay botones (pedido del usuario el 2026-12-09: "no veo recibo SAT")
        const nowAna = new Date().toISOString();
        await txRef.doc('rb-pago-8').set(payment('rb-pago-8', 'u-ana', 75, { date: nowAna, created_at: nowAna, updated_at: nowAna }));
        await waitOikos(`!!Store.getRaw('transactions').find((t) => t.id === 'rb-pago-8')`, 'que llegue el pago de Ana', 30000);
        await oikos(`reprintLastPayment('u-ana')`);
        await waitOikos(`/recibos SAT anteriores/.test(document.getElementById('voucher-fel-last').textContent)`, 'el aviso de que no tiene recibos');
        const rp4 = await oikos(`({ box: !document.getElementById('voucher-fel').classList.contains('hidden'), status: document.getElementById('voucher-fel-status').textContent, last: document.getElementById('voucher-fel-last').textContent, lastShown: !document.getElementById('voucher-fel-last').classList.contains('hidden'), actions: !document.getElementById('voucher-fel-actions').classList.contains('hidden'), emit: !document.getElementById('btn-voucher-fel').classList.contains('hidden') })`);
        record('un residente sin recibos y un usuario que no emite: la seccion se ve y lo dice (sin botones)', rp4.box && /^Este pago todavía no tiene recibo SAT\. Su usuario no puede emitirlo/.test(rp4.status) && rp4.lastShown && /todavía no tiene recibos SAT anteriores\.$/.test(rp4.last) && !rp4.actions && !rp4.emit, JSON.stringify(rp4));
        await oikos(`closeModal('modal-voucher-options')`);
        await sleep(400);
        await oikos(`openVoucherOptions('rb-pago-5')`);
        await waitOikos(`/no puede emitirlo/.test(document.getElementById('voucher-fel-status').textContent)`, 'el aviso en un ingreso sin recibo');
        record('un ingreso sin recibo (sin reimprimir): la seccion tambien se ve con el aviso', await oikos(`!document.getElementById('voucher-fel').classList.contains('hidden') && document.getElementById('voucher-fel-last').classList.contains('hidden')`));
        await oikos(`closeModal('modal-voucher-options')`);
        await sleep(400);
        await txRef.doc('rb-pago-8').delete();
        form = await openFel('rb-pago-7');
        equal('y la ventana de un pago sin recibo no deja emitir', [form.view, /no puede emitirlo/.test(await oikos(`document.getElementById('fel-error').textContent`))], ['error', true]);
        await closeFel();
        form = await openFel('rb-pago-1');
        equal('pero si abre el recibo ya certificado (para verlo y reimprimirlo)', form.view, 'done');
        await closeFel();
        await page.evaluate(`(() => { window.sisdelFel.canIssue = window.__realCanIssue; })()`);
        await txRef.doc('rb-pago-7').delete();

        // ───────── Anular el documento ante la SAT sin ir a Facturar (2026-12-11) ─────────
        // Pedido tras una consulta de La Perla: anularon un pago y su recibo siguio vigente ante la SAT ("no encuentro la opcion de facturar")
        console.log('\nAnular el recibo SAT desde el pago, sin ir a Facturar');
        const invoice = async (id) => (await invoices.doc(id).get()).data() || {};
        const txCloud = async (id) => (await txRef.doc(id).get()).data() || {};
        const until = async (check, what, ms = 30000) => { const end = Date.now() + ms; for (;;) { if (await check()) return; if (Date.now() > end) throw new Error('No llego: ' + what); await sleep(250); } };
        const ANNUL = `(() => { const d = document, shown = (id) => !d.getElementById(id).classList.contains('hidden'), text = (id) => d.getElementById(id).textContent.replace(/\\s+/g, ' ').trim();
            return { box: shown('annul-fel'), text: text('annul-fel-text'), opt: shown('annul-fel-opt'), checked: d.getElementById('annul-fel-check').checked, label: text('annul-fel-label'), hint: shown('annul-fel-hint') ? text('annul-fel-hint') : '',
                msg: shown('annul-fel-msg') ? text('annul-fel-msg') : '', confirm: text('annul-confirm-label'), disabled: d.getElementById('annul-confirm').disabled, open: !d.getElementById('modal-annul').classList.contains('hidden-section') }; })()`;
        const openAnnul = async (id) => { await oikos(`deleteTransaction(${JSON.stringify(id)})`); await waitOikos(`!!annulFel && !annulFel.pending || !felCash(Store.getRaw('transactions').find((t) => t.id === ${JSON.stringify(id)}))`, 'la ventana de anular con lo del documento'); await sleep(150); return oikos(ANNUL); };
        const writeReason = (text) => oikos(`(() => { const el = document.getElementById('annul-reason'); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        const big2 = await invoice('recibo_rb-pago-2');
        const third = await invoice('recibo_rb-pago-3_2');
        const fourth = await invoice('recibo_rb-pago-4');

        // Sin "Anular facturas y recibos": se avisa, pero no se ofrece anular ante la SAT
        await page.evaluate(`(() => { window.__realCanCancel = window.sisdelFel.canCancel; window.sisdelFel.canCancel = () => false; })()`);
        await oikos(`openTxDetail('rb-pago-4')`);
        await waitOikos(`/sigue vigente ante la SAT/.test((document.getElementById('tx-fel-status') || {}).textContent || '')`, 'el aviso sin el privilegio de anular');
        equal('sin el privilegio de anular: el aviso dice quien lo anula y no trae el boton', await oikos(`[/lo anula quien tenga «Anular facturas y recibos»\\.$/.test(document.getElementById('tx-fel-status').textContent), document.getElementById('tx-fel-cancel').classList.contains('hidden')]`), [true, true]);
        await oikos(`openFelCancel('rb-pago-4')`);
        await sleep(300);
        equal('y la ventana de anular el recibo no abre', await oikos(`document.getElementById('modal-fel-cancel').classList.contains('hidden-section')`), true);
        await oikos(`closeModal('modal-tx-detail')`);
        await sleep(400);
        let annul = await openAnnul('rb-pago-2');
        record('sin el privilegio, al anular un pago con recibo: avisa que el recibo SIGUE VIGENTE y no ofrece la marca', annul.open && annul.box && annul.text === `Este pago tiene un documento vigente ante la SAT: Recibo por donación No. ${big2.number} · ${money(2600)} · de prueba.` && !annul.opt && /^Su usuario no puede anularlo ante la SAT: si anula el pago, el documento SIGUE VIGENTE/.test(annul.hint) && annul.confirm === 'Anular pago', JSON.stringify(annul));
        await oikos(`annulBack()`);
        await sleep(450);
        await page.evaluate(`(() => { window.sisdelFel.canCancel = window.__realCanCancel; })()`);

        // Un pago ya anulado con su recibo vigente (el caso de La Perla): el boton del aviso rojo lo anula ante la SAT
        await oikos(`openTxDetail('rb-pago-4')`);
        await waitOikos(`!document.getElementById('tx-fel-cancel').classList.contains('hidden')`, 'el boton Anular recibo SAT');
        await oikos(`document.getElementById('tx-fel-cancel').click()`);
        await waitOikos(`!document.getElementById('modal-fel-cancel').classList.contains('hidden-section')`, 'la ventana Anular recibo SAT');
        await sleep(350);
        const cancelWin = await oikos(`({ title: document.getElementById('fel-cancel-title').textContent, subtitle: document.getElementById('fel-cancel-subtitle').textContent, doc: document.getElementById('fel-cancel-doc').textContent.replace(/\\s+/g, ' ').trim(), reason: document.getElementById('fel-cancel-reason').value, disabled: document.getElementById('fel-cancel-confirm').disabled })`);
        record('la ventana dice que documento es, de que pago, y trae el motivo con que se anulo el pago', cancelWin.title === 'Anular recibo SAT' && /^Pago No\. RB-PAGO-4 · RB-2 - Vecino Sin Datos · pago anulado$/.test(cancelWin.subtitle) && cancelWin.doc.includes(`Recibo No. ${fourth.number}`) && cancelWin.doc.includes(money(150)) && cancelWin.doc.includes(fourth.authNumber) && cancelWin.reason === 'Prueba' && cancelWin.disabled === false, JSON.stringify(cancelWin));
        await oikos(`(() => { const el = document.getElementById('fel-cancel-reason'); el.value = 'abc'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        equal('sin un motivo de 5 letras no deja anular', await oikos(`document.getElementById('fel-cancel-confirm').disabled`), true);
        await oikos(`(() => { const el = document.getElementById('fel-cancel-reason'); el.value = 'Se registró al residente equivocado'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await oikos(`felCancelConfirm()`);
        const canceled4 = await invoice('recibo_rb-pago-4');
        equal('queda anulado ante la SAT (en el servidor), con el motivo y quien lo anulo', [canceled4.status, canceled4.cancelReason, canceled4.canceledBy], ['canceled', 'Se registró al residente equivocado', ADMIN_ID]);
        await waitOikos(`/también está anulado ante la SAT/.test((document.getElementById('tx-fel-status') || {}).textContent || '')`, 'el detalle del pago con su recibo ya anulado');
        equal('la ventana se cierra, lo avisa, y el detalle del pago dice que su recibo tambien esta anulado (sin botones)', await oikos(`[document.getElementById('modal-fel-cancel').classList.contains('opacity-0'), document.getElementById('toast-msg').innerText, document.getElementById('tx-fel-status').textContent, document.getElementById('tx-fel-cancel').classList.contains('hidden'), document.getElementById('tx-fel-open').classList.contains('hidden')]`), [true, `Recibo No. ${fourth.number} anulado ante la SAT.`, `Recibo No. ${fourth.number}: también está anulado ante la SAT.`, true, true]);
        await oikos(`closeModal('modal-tx-detail')`);
        await sleep(400);

        // Anular un pago con recibo: se ofrece anular tambien el recibo, con el mismo motivo. Primero la SAT: si no anula, el pago tampoco
        annul = await openAnnul('rb-pago-3');
        record('al anular un pago con recibo, la ventana lo dice y ofrece anularlo tambien (marcado), y el boton dice las dos cosas', annul.box && annul.text === `Este pago tiene un documento vigente ante la SAT: Recibo No. ${third.number} · ${money(100)} · de prueba.` && annul.opt && annul.checked && annul.label === 'Anular también este recibo SAT ante la SAT, con el mismo motivo.' && /^Primero se anula el documento ante la SAT y después el pago/.test(annul.hint) && annul.confirm === 'Anular pago y recibo SAT' && annul.disabled === true, JSON.stringify(annul));
        await writeReason('Monto equivocado');
        await page.evaluate(`(() => { window.__realCancel = window.sisdelFel.cancel; window.sisdelFel.cancel = async () => ({ ok: false, message: 'El documento ya no se puede anular (prueba)' }); })()`);
        await oikos(`annulConfirm()`);
        annul = await oikos(ANNUL);
        record('si la SAT no anula el recibo, el pago TAMPOCO se anula y la ventana dice por que', annul.open && annul.msg === 'El documento NO se anuló ante la SAT, así que el pago tampoco se anuló. El documento ya no se puede anular (prueba). Intente de nuevo o quite la marca para anular solo el pago.' && annul.disabled === false && annul.confirm === 'Anular pago y recibo SAT', JSON.stringify(annul));
        equal('ni en este equipo ni en la nube', [await oikos(`!!(Store.getRaw('transactions').find((t) => t.id === 'rb-pago-3') || {}).deleted`), !!(await txCloud('rb-pago-3')).deleted, (await invoice('recibo_rb-pago-3_2')).status], [false, false, 'certified']);
        await page.evaluate(`(() => { window.sisdelFel.cancel = window.__realCancel; })()`);
        // Sin la marca se anula solo el pago, y se dice que el recibo sigue vigente
        await oikos(`(() => { const c = document.getElementById('annul-fel-check'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        annul = await oikos(ANNUL);
        record('sin la marca: el boton vuelve a decir solo el pago y avisa que el recibo sigue vigente', annul.confirm === 'Anular pago' && /^Sin la marca el documento SIGUE VIGENTE ante la SAT/.test(annul.hint), JSON.stringify(annul));
        await oikos(`annulConfirm()`);
        await until(async () => !!(await txCloud('rb-pago-3')).deleted, 'la anulacion del pago en la nube');
        equal('se anula solo el pago (con su motivo) y el recibo sigue vigente; el aviso lo recuerda', [(await txCloud('rb-pago-3')).deleted_reason, (await invoice('recibo_rb-pago-3_2')).status, /quedó anulado\..* Su Recibo No\. \d+ · Q100\.00 · de prueba SIGUE VIGENTE ante la SAT\.$/.test(await oikos(`document.getElementById('toast-msg').innerText`))], ['Monto equivocado', 'certified', true]);
        await sleep(450);

        // Con la marca: un solo paso anula el recibo ante la SAT y despues el pago, con el mismo motivo
        annul = await openAnnul('rb-pago-2');
        record('otro pago con recibo (por donacion): la marca viene puesta', annul.box && annul.checked && annul.confirm === 'Anular pago y recibo SAT' && annul.msg === '', JSON.stringify(annul));
        await writeReason('Pago duplicado');
        await oikos(`annulConfirm()`);
        const canceled2 = await invoice('recibo_rb-pago-2');
        equal('el recibo queda anulado ante la SAT con el motivo del pago', [canceled2.status, canceled2.cancelReason, canceled2.canceledBy], ['canceled', 'Pago duplicado', ADMIN_ID]);
        await until(async () => !!(await txCloud('rb-pago-2')).deleted, 'la anulacion del pago en la nube');
        const gone2 = await txCloud('rb-pago-2');
        equal('y el pago tambien, con el mismo motivo y quien lo anulo', [gone2.deleted, gone2.deleted_reason, gone2.deleted_by], [true, 'Pago duplicado', ADMIN_ID]);
        record('la ventana se cierra y el aviso dice las dos cosas', await oikos(`document.getElementById('modal-annul').classList.contains('opacity-0')`) && new RegExp(`^El pago No\\. RB-PAGO-2 por Q2,600\\.00 quedó anulado\\..* Su Recibo por donación No\\. ${big2.number} · Q2,600\\.00 · de prueba también quedó anulado ante la SAT\\.$`).test(await oikos(`document.getElementById('toast-msg').innerText`)), await oikos(`document.getElementById('toast-msg').innerText`));
        await sleep(450);
        await oikos(`openTxDetail('rb-pago-2')`);
        await waitOikos(`/también está anulado ante la SAT/.test((document.getElementById('tx-fel-status') || {}).textContent || '')`, 'el detalle del pago anulado con su recibo anulado');
        equal('el detalle del pago anulado dice que su recibo tambien lo esta', await oikos(`document.getElementById('tx-fel-status').textContent`), `Recibo por donación No. ${big2.number}: también está anulado ante la SAT.`);
        await oikos(`closeModal('modal-tx-detail')`);
        await sleep(400);
        // Un pago sin recibo se anula como siempre: sin el bloque de la SAT
        annul = await openAnnul('rb-pago-5');
        record('un pago sin recibo se anula como siempre (sin el bloque de la SAT)', annul.open && !annul.box && annul.confirm === 'Anular pago', JSON.stringify(annul));
        await oikos(`annulBack()`);
        await sleep(450);

        // Ultimos movimientos de Contabilidad: un icono pequeno en el pago con recibo SAT certificado (pedido del usuario el 2026-12-12)
        const firstDoc = await invoice('recibo_rb-pago-1');
        await oikos(`navigate('accounting')`);
        await waitOikos(`(() => { const icon = document.querySelector('#acc-last-list .acc-last-row[data-id="rb-pago-1"] .acc-fel'); return !!icon && !icon.classList.contains('hidden'); })()`, 'el icono del recibo SAT en Ultimos movimientos');
        await sleep(600);
        const icons = await oikos(`(() => { const out = { rows: {}, expenses: true }; const byId = new Map(lastCashMovements().map((t) => [String(t.id), t]));
            document.querySelectorAll('#acc-last-list .acc-last-row').forEach((row) => { const icon = row.querySelector('.acc-fel'); out.rows[row.dataset.id] = icon ? (icon.classList.contains('hidden') ? 'sin' : icon.title) : 'nada';
                if ((byId.get(row.dataset.id) || {}).type !== 'income' && icon) out.expenses = false; });
            return out; })()`);
        equal('Ultimos movimientos: el pago con recibo certificado lleva el icono con su numero; el pago sin recibo y los gastos, no', [firstDoc.status, icons.rows['rb-pago-1'], icons.rows['rb-pago-5'], icons.expenses], ['certified', `Recibo SAT No. ${firstDoc.number}`, 'sin', true]);
        const follows = await oikos(`(async () => { const icon = () => document.querySelector('#acc-last-list .acc-last-row[data-id="rb-pago-1"] .acc-fel');
            felFound['rb-pago-1'] = { attempt: 2, doc: null, canceled: 1 }; accFelPaint('rb-pago-1'); const off = icon().classList.contains('hidden') && icon().title === '';
            await felFind('rb-pago-1'); return [off, !icon().classList.contains('hidden')]; })()`);
        equal('el icono sigue a lo ultimo que se supo del documento: se quita si se anula y vuelve al leerlo certificado', follows, [true, true]);

        // Estado de cuenta general: el mismo icono junto al No. de Documento (pedido del usuario el 2026-12-13). Se olvida lo que se
        // sabia del pago para comprobar que se pregunta al verse la fila en pantalla
        await oikos(`(() => { delete felFound['rb-pago-1']; accFelAt['rb-pago-1'] = 0; navigate('reports'); selectReport('account-statement'); })()`);
        await waitOikos(`!!document.querySelector('#rep-tbody .acc-fel[data-fel-tx="rb-pago-1"]')`, 'la fila del pago en el Estado de cuenta general');
        const unknownAtFirst = await oikos(`(() => { const icon = document.querySelector('#rep-tbody .acc-fel[data-fel-tx="rb-pago-1"]'); const hidden = icon.classList.contains('hidden'); icon.scrollIntoView({ block: 'center' }); return hidden; })()`);
        await waitOikos(`(() => { const icon = document.querySelector('#rep-tbody .acc-fel[data-fel-tx="rb-pago-1"]'); return !!icon && !icon.classList.contains('hidden'); })()`, 'el icono del recibo SAT en el Estado de cuenta general');
        await sleep(600);
        const ledger = await oikos(`(() => { const out = { rows: {}, expenses: true, code: '', exported: '' };
            const byId = new Map((Store.get('transactions') || []).map((t) => [String(t.id), t]));
            document.querySelectorAll('#rep-tbody tr').forEach((tr) => { const btn = tr.querySelector('button[onclick^="openTxDetail"]'); if (!btn) return;
                const id = (btn.getAttribute('onclick').match(/openTxDetail\\('([^']+)'\\)/) || [])[1]; const icon = tr.querySelector('.acc-fel');
                out.rows[id] = icon ? (icon.classList.contains('hidden') ? 'sin' : icon.title) : 'nada';
                if ((byId.get(id) || {}).type !== 'income' && icon) out.expenses = false;
                if (id === 'rb-pago-1') out.code = btn.textContent.trim(); });
            const model = currentReportModel(false); const table = model && model.tables && model.tables[0];
            const row = table ? table.rows.find((r) => r.indexOf(out.code) >= 0) : null; out.exported = row ? row[2] : '';
            return out; })()`);
        equal('Estado de cuenta general: el pago con recibo lleva el icono con su numero (preguntado al verse en pantalla); el pago sin recibo y los gastos, no',
            [unknownAtFirst, ledger.rows['rb-pago-1'], ledger.rows['rb-pago-5'], ledger.expenses], [true, `Recibo SAT No. ${firstDoc.number}`, 'sin', true]);
        equal('la impresion, el PDF y el Excel del reporte no cambian: el No. de Documento sale solo con su numero', [ledger.code, ledger.exported], ['RB-PAGO-1', 'RB-PAGO-1']);

        const usageDocs = (await condo.collection('fel_uso').get()).docs.map((d) => d.data());
        equal('en total se certificaron cinco documentos de prueba (ninguno repetido); dos se anularon desde el pago y dos siguen vigentes', [usageDocs.map((d) => d.pruebas), usageDocs.map((d) => d.pruebas_anuladas), (await invoices.where('status', '==', 'certified').get()).size, (await invoices.get()).size], [[5], [2], 2, 5]);
        const unexpected = page.errors.filter((e) => !/no admite consumidor final|No se supo si el intento anterior|failed-precondition|invalid-argument|400 \(Bad Request\)/i.test(e));
        record('sin errores de JavaScript en la pagina (salvo los rechazos esperados del servidor)', unexpected.length === 0, JSON.stringify([...new Set(unexpected)].slice(0, 5)));
        // El boton Facturar de la barra lleva a facturar.html (espera a que se guarde todo, como "Volver al panel")
        await page.settle();
        await page.evaluate(`document.getElementById('btnFacturar').click()`);
        await page.waitFor(`location.pathname.endsWith('/facturar.html') && document.readyState === 'complete'`, 'la pagina Facturar', 30000);
        record('el boton Facturar de la barra de Finanzas abre Facturar', true);
        await page.settle();
    } finally {
        await close();
        await cleanup();
    }
}

try { await run(); } catch (error) { failures.push('la prueba se detuvo'); console.log(`  FALLA la prueba se detuvo: ${error.stack || error.message}`); }
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) failures.forEach((f) => console.log('  - ' + f));
process.exit(failures.length ? 1 : 0);
