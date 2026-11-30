// Prueba del historial de alertas de panico atendidas de la Central de Monitoreo (panico-historial.js) en un navegador de verdad (Chrome sin
// ventana, contra los emuladores). Usa un condominio PROPIO de prueba (no el del seed, para no estorbar a las demas pruebas de la garita) con
// dos guardias y 40 alertas, y lo borra al terminar. Se comprueba: el boton a la par de PASES POR LLEGAR con las alertas atendidas de hoy;
// la ventana con las 20 mas recientes (sin las que esperan, las canceladas ni las pruebas del vecino); "Ver 20 mas"; Mostrar; las pruebas
// del vecino; la busqueda sin acentos; "Buscar por fechas"; que lo de hoy se actualiza solo; que lo escrito por otros no se ejecuta; el mapa
// y el telefono; Imprimir; Escape; el celular; y que un guardia sin "Ver alertas de panico" no ve el boton.
// No corre con `npm test` porque necesita Chrome instalado:
//   cd scripts && node test-panico-historial-navegador.mjs     (con los emuladores levantados; tambien en `npm run test:navegador`)
// --url=http://127.0.0.1:5170 si las paginas de este checkout se sirven en otro puerto.
import { createRequire } from 'node:module';
import { connect, parseArgs } from './admin.mjs';
import { launch, sleep } from './chrome.mjs';

const require = createRequire(import.meta.url);
const H = require('../panico-historial.js');
const args = parseArgs();
const BASE = String(args.url || 'http://127.0.0.1:5050').replace(/\/$/, '');
const CONDO = 'condo-prueba-historial';
const CODES = { guardia: 'HPG701', sinPermiso: 'HPS702' };
const db = connect('emulator');
const condoRef = db.doc(`condominios/${CONDO}`);
const alertsRef = condoRef.collection('alertas_panico');

let passed = 0;
const failures = [];
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
const equal = (name, actual, expected) => record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);

async function cleanup() {
    for (const sub of ['alertas_panico', 'usuarios', 'panico_simulacros']) {
        for (const d of (await condoRef.collection(sub).get()).docs) await d.ref.delete();
    }
    for (const code of Object.values(CODES)) await db.doc(`codigos/${code}`).delete().catch(() => {});
    await condoRef.delete().catch(() => {});
}

// 40 alertas: 32 atendidas o resueltas de verdad (una por hora hacia atras, las primeras hoy), 3 canceladas, 4 pruebas del vecino y 1 que espera
const NAMES = ['Ana Núñez', 'Bruno Pérez', 'Carla Ruiz', 'Diego Sosa'];
function buildAlerts(now) {
    const list = [];
    const iso = (min) => new Date(now - min * 60000).toISOString();
    for (let i = 0; i < 32; i++) {
        const at = 5 + i * 60;
        const resolved = i % 3 === 0;
        list.push({
            id: `real-${String(i).padStart(2, '0')}`, condominioId: CONDO, source: i === 7 ? 'guardia' : 'vecino', userId: `u-v${i % 4}`,
            userName: i === 7 ? 'Guardia Tomás' : NAMES[i % 4], casa: i === 7 ? 'Ronda' : `Lote ${String.fromCharCode(65 + (i % 4))}${String(i).padStart(3, '0')}`,
            phone: i === 7 ? '' : `5555-${String(1000 + i)}`, lat: i % 5 === 4 ? null : 14.6 + i / 1000, lng: i % 5 === 4 ? null : -90.5 - i / 1000, accuracy: 15,
            status: resolved ? 'RESOLVED' : 'ATTENDED', createdAt: iso(at), attendedBy: 'u-ph-guardia', attendedByName: 'Pedro Prueba', attendedAt: iso(at - 2),
            ...(resolved ? { resolvedBy: 'u-ph-guardia', resolvedByName: 'Luisa Prueba', resolvedAt: iso(at - 20), notes: `Revisado en el lote ${i}` } : {})
        });
    }
    for (let i = 0; i < 3; i++) list.push({ id: `cancel-${i}`, condominioId: CONDO, source: 'vecino', userId: 'u-v1', userName: 'Bruno Pérez', casa: 'Lote B100', phone: '5555-2000', lat: null, lng: null, status: 'CANCELLED', createdAt: iso(30 + i * 61), cancelledAt: iso(29 + i * 61) });
    for (let i = 0; i < 4; i++) list.push({ id: `prueba-${i}`, condominioId: CONDO, source: 'vecino', userId: 'u-v2', userName: 'Carla Ruiz', casa: 'Lote C200', phone: '5555-3000', lat: 14.61, lng: -90.51, accuracy: 9, status: 'RESOLVED', simulacro: true, createdAt: iso(40 + i * 61), attendedByName: 'Recibida sola', attendedAt: iso(39 + i * 61), resolvedAt: iso(37 + i * 61) });
    list.push({ id: 'espera-0', condominioId: CONDO, source: 'vecino', userId: 'u-v3', userName: 'Diego Sosa', casa: 'Lote D300', phone: '5555-4000', lat: null, lng: null, status: 'ACTIVE', createdAt: iso(1) });
    return list;
}

async function run() {
    await cleanup();
    const now = Date.now();
    const createdAt = new Date().toISOString();
    await condoRef.set({ id: CONDO, name: 'Residencial Los Almendros', address: 'Prueba', active: true, hasQR: true, hasManual: true, hasLPR: false, phone: '', serviceExpiry: null, createdAt });
    // Sin "Recibir avisos y sirena": la pantalla obligatoria de la sirena no tapa la central en un Chrome sin sonido (el historial solo pide panico.ver)
    const users = [
        { id: 'u-ph-guardia', code: CODES.guardia, name: 'Pedro Prueba', privilegios: { 'panico.avisos': false } },
        { id: 'u-ph-sin', code: CODES.sinPermiso, name: 'Sin Permiso', privilegios: { 'panico.ver': false } }
    ];
    for (const u of users) {
        await condoRef.collection('usuarios').doc(u.id).set({ id: u.id, name: u.name, role: 'policia', casa: '', phone: '', email: '', active: true, paymentStatus: null, condominioId: CONDO, createdAt, privilegios: u.privilegios });
        await db.doc(`codigos/${u.code}`).set({ condominioId: CONDO, userId: u.id, role: 'policia', createdAt });
    }
    const alerts = buildAlerts(now);
    const batch = db.batch();
    alerts.forEach((a) => batch.set(alertsRef.doc(a.id), a));
    await batch.commit();
    const realDone = alerts.filter((a) => !a.simulacro && (a.status === 'ATTENDED' || a.status === 'RESOLVED'));

    const { newPage, close } = await launch(args.chrome);
    try {
        const page = await newPage({ stepTimeoutMs: 60000 });
        await page.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
        await page.login(BASE, CODES.guardia);
        await page.goto(`${BASE}/garita.html`);
        await page.waitFor(`document.getElementById('condoName') && document.getElementById('condoName').textContent === 'Residencial Los Almendros' && document.getElementById('kpiPanicHistory') && document.getElementById('kpiPanicHistory').style.display !== 'none'`, 'la central con el boton del historial');
        const ev = (js) => page.evaluate(js);
        const expectedToday = H.countToday(alerts, Date.now());

        console.log('\nEl boton a la par de PASES POR LLEGAR');
        await page.waitFor(`document.getElementById('panicHistoryCount').textContent === ${JSON.stringify(String(expectedToday))}`, 'la cifra de hoy');
        record(`la cifra dice las atendidas de hoy (${expectedToday}, sin la que espera, las canceladas ni las pruebas)`, true);
        const place = await ev(`(() => { const b = document.getElementById('kpiPanicHistory'), p = document.getElementById('kpiPending'); const rb = b.getBoundingClientRect(), rp = p.getBoundingClientRect(); return { sameRow: Math.abs(rb.top - rp.top) < 4, right: rb.left > rp.left, text: b.innerText.replace(/\\s+/g, ' ').trim() }; })()`);
        record('esta en la misma fila, a la derecha de PASES POR LLEGAR', place.sameRow && place.right, JSON.stringify(place));
        record('dice ALERTAS ATENDIDAS HOY y "Ver historial"', /ALERTAS ATENDIDAS HOY/.test(place.text) && /Ver historial/.test(place.text), place.text);

        console.log('\nLa ventana: las 20 mas recientes');
        await ev(`document.getElementById('kpiPanicHistory').click()`);
        await page.waitFor(`document.getElementById('panicHistory').style.display === 'flex' && document.querySelectorAll('#phList tr.ph-row').length > 0 && !document.getElementById('phMore').disabled`, 'la ventana con alertas');
        const rows = () => ev(`[...document.querySelectorAll('#phList tr.ph-row')].map((r) => r.dataset.id)`);
        const first = await rows();
        const expected20 = realDone.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20).map((a) => a.id);
        equal('20 alertas, de la mas nueva a la mas vieja, sin la que espera, las canceladas ni las pruebas', first, expected20);
        const head = await ev(`[...document.querySelectorAll('#phList thead th')].map((t) => t.textContent)`);
        equal('las columnas pedidas', head, ['Fecha y hora', 'Nombre', 'Teléfono', 'Estado', 'Ubicación', 'Observaciones']);
        const focus = await ev(`document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.ph || document.activeElement.id : ''`);
        equal('el foco queda en la X (no en la busqueda: el lector de pistola escribiria ahi)', focus, 'close');
        const status = await ev(`document.getElementById('phStatus').textContent`);
        record('dice cuantas muestra y cuantas pruebas del vecino estan ocultas', /Mostrando 20 alertas/.test(status) && /prueba(s)? del vecino oculta/.test(status), status);
        const cell = await ev(`(() => { const r = document.querySelector('#phList tr[data-id="real-00"]'); return { estado: r.querySelector('[data-l="Estado"]').innerText, mapa: (r.querySelector('[data-l="Ubicación"] a') || {}).href || '', tel: (r.querySelector('[data-l="Teléfono"] a') || {}).href || '', obs: r.querySelector('[data-l="Observaciones"]').innerText }; })()`);
        record('el estado dice quien la atendio, quien la cerro y a los cuantos minutos', /RESUELTA/i.test(cell.estado) && /Atendió Pedro Prueba/.test(cell.estado) && /a los 2 min/.test(cell.estado) && /Cerró Luisa Prueba/.test(cell.estado), cell.estado);
        record('el mapa abre Google Maps en las coordenadas de la alerta', cell.mapa === 'https://www.google.com/maps?q=14.6,-90.5', cell.mapa);
        record('el telefono se puede llamar', cell.tel === 'tel:5555-1000' || cell.tel === 'tel:55551000', cell.tel);
        record('las observaciones', /Revisado en el lote 0/.test(cell.obs), cell.obs);
        const noGps = await ev(`document.querySelector('#phList tr[data-id="real-04"] [data-l="Ubicación"]').innerText`);
        record('sin GPS lo dice', /Sin GPS/.test(noGps), noGps);
        const guardRow = await ev(`document.querySelector('#phList tr[data-id="real-07"]').innerText`);
        record('la alerta de un guardia dice que es de un guardia y que no tiene telefono', /Guardia Tomás/.test(guardRow) && /Guardia · Ronda/.test(guardRow) && /Sin teléfono/.test(guardRow), guardRow);

        console.log('\nVer 20 mas');
        await sleep(450); // la ventana entra con una animacion de 0.3 s
        const foot = await ev(`(() => { const o = document.getElementById('panicHistory'); o.scrollTop = 1e6; const r = document.getElementById('phMore').getBoundingClientRect(); const ov = o.getBoundingClientRect(); return { bottom: Math.round(r.bottom), alto: innerHeight, overlay: Math.round(ov.bottom) }; })()`);
        record('al bajar hasta el final, "Ver 20 más" queda dentro de la pantalla (la ventana empieza debajo del nombre fijo del condominio)', foot.bottom <= foot.alto && foot.overlay <= foot.alto, JSON.stringify(foot));
        await ev(`document.getElementById('phMore').click()`);
        await page.waitFor(`document.querySelectorAll('#phList tr.ph-row').length === ${realDone.length} && document.getElementById('phEnd').textContent !== ''`, 'las 32');
        record(`"Ver 20 más" trae las anteriores (${realDone.length} en total) y dice que no hay mas`, (await ev(`document.getElementById('phMore').hidden`)) && /No hay más alertas/.test(await ev(`document.getElementById('phEnd').textContent`)));

        console.log('\nMostrar, pruebas del vecino y busqueda');
        await ev(`(() => { const s = document.getElementById('phShow'); s.value = 'canceladas'; s.dispatchEvent(new Event('change')); })()`);
        await page.waitFor(`document.querySelectorAll('#phList tr.ph-row').length === 3`, 'las canceladas');
        record('canceladas por el vecino', (await ev(`[...document.querySelectorAll('#phList .ph-chip')].every((c) => /Cancelada por el vecino/i.test(c.textContent))`)));
        await ev(`(() => { const s = document.getElementById('phShow'); s.value = 'atendidas'; s.dispatchEvent(new Event('change')); const t = document.getElementById('phTests'); t.checked = true; t.dispatchEvent(new Event('change')); })()`);
        await page.waitFor(`document.querySelectorAll('#phList tr.ph-test').length === 4`, 'las pruebas del vecino');
        record('con "Incluir las pruebas del vecino" salen marcadas como prueba', (await ev(`[...document.querySelectorAll('#phList tr.ph-test')].every((r) => /Prueba del vecino \\(todo sin novedad\\)/.test(r.innerText))`)));
        await ev(`(() => { const t = document.getElementById('phTests'); t.checked = false; t.dispatchEvent(new Event('change')); const s = document.getElementById('phSearch'); s.value = 'nunez'; s.dispatchEvent(new Event('input')); })()`);
        await page.waitFor(`document.querySelectorAll('#phList tr.ph-row').length === 8 && document.querySelector('#phList mark')`, 'la busqueda');
        record('la busqueda sin acentos encuentra a Ana Núñez y lo resalta', (await ev(`[...document.querySelectorAll('#phList tr.ph-row')].every((r) => /Ana Núñez/.test(r.innerText))`)));
        await ev(`(() => { const s = document.getElementById('phSearch'); s.value = ''; s.dispatchEvent(new Event('input')); })()`);
        await page.waitFor(`document.querySelectorAll('#phList tr.ph-row').length === 20 && !document.querySelector('#phList mark')`, 'sin busqueda');

        console.log('\nBuscar por fechas');
        const target = realDone.find((a) => a.id === 'real-30');
        const dayKey = H.dayKey(target.createdAt);
        const sameDay = realDone.filter((a) => H.dayKey(a.createdAt) === dayKey).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((a) => a.id);
        await ev(`(() => { document.getElementById('phDates').open = true; document.getElementById('phFrom').value = ${JSON.stringify(dayKey)}; document.getElementById('phTo').value = ${JSON.stringify(dayKey)}; document.querySelector('[data-ph="dates"]').click(); })()`);
        await page.waitFor(`document.getElementById('phSub').textContent.startsWith('Del ') && !document.getElementById('phMore').disabled && document.querySelectorAll('#phList tr.ph-row').length > 0`, 'el dia elegido');
        equal(`solo las de ese dia (${H.dayLabel(dayKey)})`, (await rows()).slice(0, sameDay.length), sameDay.slice(0, 20));
        await ev(`document.querySelector('[data-ph="clear"]').click()`);
        await page.waitFor(`!document.getElementById('phSub').textContent.startsWith('Del ') && document.querySelectorAll('#phList tr.ph-row').length === 20`, 'sin fechas');
        record('"Quitar las fechas" vuelve a las mas recientes', true);
        await ev(`(() => { document.getElementById('phFrom').value = '2026-11-20'; document.getElementById('phTo').value = '2026-11-10'; document.querySelector('[data-ph="dates"]').click(); })()`);
        await sleep(300);
        record('un rango al reves no se busca', !(await ev(`document.getElementById('phSub').textContent.startsWith('Del ')`)));

        console.log('\nLo de hoy se actualiza solo y lo escrito por otros no se ejecuta');
        await alertsRef.doc('nueva-hoy').set({ id: 'nueva-hoy', condominioId: CONDO, source: 'vecino', userId: 'u-v9', userName: '<img src=x onerror="window.__xss=1">', casa: '<b>Lote</b>', phone: '5555-9999', lat: 14.7, lng: -90.6, accuracy: 8, status: 'ATTENDED', createdAt: new Date().toISOString(), attendedByName: 'Pedro Prueba', attendedAt: new Date().toISOString(), notes: '<script>window.__xss=2</script>' });
        await page.waitFor(`document.querySelector('#phList tr.ph-row') && document.querySelector('#phList tr.ph-row').dataset.id === 'nueva-hoy'`, 'la alerta nueva arriba');
        record('una alerta que se atiende ahora aparece arriba sin tocar nada', true);
        await page.waitFor(`document.getElementById('panicHistoryCount').textContent === ${JSON.stringify(String(expectedToday + 1))}`, 'la cifra de hoy con la nueva');
        record('la cifra del boton sube sola', true);
        const xss = await ev(`({ flag: window.__xss || null, img: !!document.querySelector('#phList img'), text: document.querySelector('#phList tr[data-id="nueva-hoy"]').innerText })`);
        record('el nombre, el lote y las notas se ven como texto y no se ejecutan', xss.flag === null && !xss.img && xss.text.includes('<img src=x') && xss.text.includes('<b>Lote</b>') && xss.text.includes('<script>window.__xss=2</script>'), JSON.stringify(xss));
        await alertsRef.doc('nueva-hoy').update({ status: 'RESOLVED', resolvedByName: 'Luisa Prueba', resolvedAt: new Date().toISOString(), notes: 'Cerrada desde otra pantalla' });
        await page.waitFor(`/Cerrada desde otra pantalla/.test(document.querySelector('#phList tr[data-id="nueva-hoy"]').innerText)`, 'la alerta cerrada en otra pantalla');
        record('si otra pantalla la cierra, aqui dice Resuelta con sus notas', /RESUELTA/i.test(await ev(`document.querySelector('#phList tr[data-id="nueva-hoy"] .ph-chip').textContent`)) && /Cerró Luisa Prueba/.test(await ev(`document.querySelector('#phList tr[data-id="nueva-hoy"]').innerText`)));

        console.log('\nImprimir, Escape y el celular');
        const printed = await ev(`(() => { let html = ''; const w = { document: { open() {}, write(h) { html += h; }, close() {} }, focus() {}, print() {} }; const real = window.open; window.open = () => w; document.querySelector('[data-ph="print"]').click(); window.open = real; return html; })()`);
        record('Imprimir arma la hoja con las 6 columnas, el condominio y lo que se ve', /Alertas de pánico atendidas · Residencial Los Almendros/.test(printed) && (printed.match(/<tr>/g) || []).length === 21 && !/<img src=x/.test(printed), String(printed.length));
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await page.waitFor(`document.getElementById('panicHistory').style.display === 'none'`, 'Escape cierra');
        record('Escape cierra la ventana', true);
        await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await sleep(400);
        await ev(`document.getElementById('kpiPanicHistory').click()`);
        await page.waitFor(`document.querySelectorAll('#phList tr.ph-row').length > 0 && !document.getElementById('phMore').disabled`, 'la ventana en el celular');
        const mobile = await ev(`({ wide: document.documentElement.scrollWidth, head: getComputedStyle(document.querySelector('#phList thead')).display, card: getComputedStyle(document.querySelector('#phList tr.ph-row')).display, label: getComputedStyle(document.querySelector('#phList td'), '::before').content })`);
        record('en el celular cada alerta es una tarjeta con sus etiquetas y la pagina no se mueve de lado', mobile.wide <= 390 && mobile.head === 'none' && mobile.card === 'block' && /Fecha/.test(mobile.label), JSON.stringify(mobile));
        await page.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
        record('sin errores en la pagina', !page.errors || !page.errors.length, JSON.stringify(page.errors || []));

        console.log('\nUn guardia sin "Ver alertas de pánico"');
        const other = await newPage({ stepTimeoutMs: 60000 });
        await other.login(BASE, CODES.sinPermiso);
        await other.goto(`${BASE}/garita.html`);
        await other.waitFor(`document.getElementById('condoName') && document.getElementById('condoName').textContent === 'Residencial Los Almendros'`, 'la central sin permiso');
        await sleep(1200);
        record('no ve el boton ni la ventana', (await other.evaluate(`document.getElementById('kpiPanicHistory').style.display === 'none' && !document.getElementById('panicHistory')`)));
    } finally {
        await close();
        await cleanup();
    }
}

run().then(() => {
    console.log(`\n${passed} pruebas pasaron, ${failures.length} fallaron`);
    if (failures.length) { console.log('Fallaron:\n - ' + failures.join('\n - ')); process.exit(1); }
    process.exit(0);
}).catch(async (error) => {
    console.error(error);
    try { await cleanup(); } catch (e) { /* ya se intento */ }
    process.exit(1);
});
