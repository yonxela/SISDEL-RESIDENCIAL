// Prueba en navegadores de verdad (Chrome sin ventana, con microfonos de prueba) de la sirena de alerta maxima y del audio de
// doble via entre la garita y el vecino que pidio ayuda (2026-11-24). Contra los emuladores (antes: npm run seed).
// Uso: node test-audio-navegador.mjs   (no entra en npm test: necesita Chrome; como test-finanzas-navegador.mjs)
import { connect, parseArgs } from './admin.mjs';
import { launch, sleep } from './chrome.mjs';

const args = parseArgs();
const BASE = String(args.url || 'http://127.0.0.1:5050').replace(/\/$/, '');
const CONDO = 'condo-villa-ferrer';
const db = connect('emulator');
let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
async function waitFor(name, fn, timeoutMs = 40000) {
    const until = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < until) {
        try { last = await fn(); if (last) { passed++; console.log(`  ok   ${name}`); return last; } } catch (e) { last = e.message; }
        await sleep(400);
    }
    failures.push(name);
    console.log(`  FALLA ${name} (no paso en ${timeoutMs / 1000} s; ultimo: ${JSON.stringify(last)})`);
    return null;
}

await db.doc(`condominios/${CONDO}/rondas_config/general`).set({ neighbor_panic_enabled: true }, { merge: true });
// Cuanto sonido llega a un <audio> de la pagina durante 5 s (el microfono de prueba de Chrome suena a ratos; una linea en silencio o
// un microfono silenciado dan cero). -1 si todavia no hay audio
const levelOf = (page, selector) => page.evaluate(`(async () => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el || !el.srcObject) return -1;
    const ctx = new AudioContext(); await ctx.resume(); const src = ctx.createMediaStreamSource(el.srcObject); const an = ctx.createAnalyser(); an.fftSize = 2048; src.connect(an);
    const buf = new Float32Array(an.fftSize); let max = 0; for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); an.getFloatTimeDomainData(buf); let sum = 0; for (const v of buf) sum += v * v; max = Math.max(max, Math.sqrt(sum / buf.length)); }
    ctx.close(); return Math.round(max * 10000) / 10000; })()`);
// Microfono y permiso de prueba; sin pedir un toque para el sonido (la sirena se prueba sonando)
const { newPage, close } = await launch(args.chrome, ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']);
try {
    console.log('\nSirena de alerta maxima (Control Garita)');
    const garita = await newPage({ stepTimeoutMs: 120000 });
    await garita.login(BASE, 'VP103');
    await garita.goto(`${BASE}/garita.html`);
    await waitFor('la Central de Monitoreo abre con el aviso de panico', () => garita.evaluate(`typeof SisdelPanico !== 'undefined' && !!document.querySelector('.pan-bar')`));
    // Este Chrome deja sonar sin un toque (como la central instalada como aplicacion): la sirena queda activa sola al abrir
    await waitFor('sin tocar nada, el encabezado dice "Sirena activa" (sin el boton flotante)', () => garita.evaluate(`document.getElementById('chipSirenaText').textContent === 'Sirena activa' && !document.querySelector('.pan-sound')`));
    await sleep(1200);
    equal('y como ya suena, la pantalla obligatoria "ACTIVE LA SIRENA" ni aparece', await garita.evaluate(`document.getElementById('sirenGate').hidden`), true);
    // Cuenta los osciladores que se crean: con el sonido ya permitido, la version del 2026-11-24 entraba en un ciclo y creaba miles
    // de sirenas encimadas (el audio se trababa sin sonar en Control Garita)
    await garita.evaluate(`(() => { window.__osc = 0; const P = (window.AudioContext || window.webkitAudioContext).prototype; const f = P.createOscillator; P.createOscillator = function () { window.__osc++; return f.call(this); }; return true; })()`);
    const realRef = db.collection(`condominios/${CONDO}/alertas_panico`).doc();
    await realRef.set({ id: realRef.id, condominioId: CONDO, source: 'vecino', userId: 'u-ana', userName: 'Ana García', casa: 'Casa 12', phone: '5555-5678', lat: 14.54, lng: -90.45, status: 'ACTIVE', createdAt: new Date().toISOString() });
    await waitFor('llega una alerta real: suena la sirena sin parar y la pantalla destella en rojo', () => garita.evaluate(`SisdelSirena.playing() && !document.querySelector('.pan-flash').hidden && /ALERTA DE PÁNICO/.test(document.querySelector('.pan-bar').innerText)`));
    equal('una sola sirena: 4 osciladores (dos tonos y sus ondulaciones), no miles encimados', await garita.evaluate(`window.__osc`), 4);
    await sleep(5000);
    equal('a los 5 segundos sigue sonando (no es un pitido corto)', await garita.evaluate(`SisdelSirena.playing()`), true);
    await garita.evaluate(`document.querySelector('[data-mute="${realRef.id}"]').click()`);
    equal('"Silenciar" calla la sirena y la alerta sigue en pantalla', await garita.evaluate(`[SisdelSirena.playing(), document.querySelector('.pan-flash').hidden, !!document.querySelector('[data-attend="${realRef.id}"]')]`), [false, true, true]);
    await realRef.update({ status: 'RESOLVED', resolvedAt: new Date().toISOString() });
    await waitFor('resuelta, sale de la pantalla', () => garita.evaluate(`!document.querySelector('[data-attend="${realRef.id}"]')`));

    console.log('\nAudio de doble via: la garita llama y el telefono del vecino contesta solo');
    const vecino = await newPage({ stepTimeoutMs: 120000 });
    await vecino.send('Browser.grantPermissions', { permissions: ['geolocation', 'audioCapture'], origin: BASE }).catch(() => {});
    await vecino.send('Emulation.setGeolocationOverride', { latitude: 14.542, longitude: -90.453, accuracy: 15 });
    await vecino.login(BASE, 'VA101');
    await waitFor('el portal del vecino abre con el boton de panico listo', () => vecino.evaluate(`!!document.getElementById('btnPanicDrill') && getComputedStyle(document.getElementById('panicCard')).display !== 'none'`));
    await sleep(1500);
    await vecino.evaluate(`(() => { document.querySelectorAll('.modal-overlay').forEach((m) => { m.style.display = 'none'; }); window.confirm = () => true; document.getElementById('btnPanicDrill').click(); })()`);
    await waitFor('el vecino envia la prueba "todo sin novedad" (se puede probar el audio con ella)', () => vecino.evaluate(`/PRUEBA ENVIADA|TODO SIN NOVEDAD/.test(document.getElementById('panicStatus').innerText)`));
    // La prueba (2026-11-25): en la garita en verde y SIN sirena; la pantalla de la garita la recibe sola y el vecino lo ve punto por punto
    await waitFor('la garita ve la prueba en verde, sin sirena', () => garita.evaluate(`/PRUEBA DEL VECINO · TODO SIN NOVEDAD/.test(document.querySelector('.pan-bar').innerText) && !!document.querySelector('.pan-item.drill') && !SisdelSirena.playing() && document.querySelector('.pan-flash').hidden`));
    await waitFor('la pantalla de la garita la recibe sola y el vecino lo ve', () => vecino.evaluate(`(() => { const t = document.getElementById('panicStatus').innerText; return /La pantalla de la garita la recibió/.test(t) && /Llevó su ubicación GPS \\(±15 m\\)/.test(t) && /no sonó ninguna sirena/.test(t); })()`), 30000);
    equal('la garita la marca como recibida automaticamente', await garita.evaluate(`/Recibida automáticamente por la pantalla de/.test(document.querySelector('.pan-bar').innerText)`), true);
    equal('la prueba nunca hizo sonar la sirena de la garita', await garita.evaluate(`SisdelSirena.playing()`), false);
    const callBtn = await waitFor('en la garita aparece "Escuchar / Hablar" en la alerta del vecino', () => garita.evaluate(`(() => { const b = [...document.querySelectorAll('[data-call]')].pop(); return b ? b.dataset.call : null; })()`));
    // "PRESIONE PARA HABLAR" (2026-11-25, antes "HABLAR A CENTRAL DE MONITOREO"): el microfono se pide al tocarlo (aqui el permiso de prueba lo da solo)
    await waitFor('el telefono del vecino muestra "ACTIVAR PARA HABLAR" mientras la alerta esta abierta', () => vecino.evaluate(`!document.getElementById('panicTalk').hidden && /ACTIVAR PARA HABLAR/.test(document.getElementById('panicTalk').innerText)`));
    await vecino.evaluate(`document.getElementById('panicTalk').click()`);
    await waitFor('al tocarlo da el microfono y avisa a la central: el boton pasa a verde, MICROFONO ACTIVO', () => vecino.evaluate(`document.getElementById('panicTalk').dataset.state === 'live' && /MICRÓFONO ACTIVO/.test(document.getElementById('panicTalk').innerText) && /La central ya sabe que quiere hablar/.test(document.getElementById('panicTalk').innerText) && document.getElementById('panicTalkNote').hidden`), 30000);
    // Las barras del microfono se mueven con el sonido (el microfono de prueba de Chrome suena a ratos)
    await waitFor('las ondas del microfono crecen con la voz', () => vecino.evaluate(`Number(document.getElementById('panicTalk').dataset.level || 0) > 0.05 && Number(getComputedStyle(document.getElementById('panicTalk')).getPropertyValue('--lvl')) > 0.05`), 20000);
    // Con la alerta abierta solo queda el boton de panico, su estado y "PRESIONE PARA HABLAR" (2026-11-25: "para no confundir con tanto texto")
    equal('con la alerta abierta se esconden la prueba, los contactos, la ubicacion y la llamada en texto', await vecino.evaluate(`['btnPanicDrill', 'panicDrillNote', 'btnContacts', 'panicGps', 'panicAudio', 'vecTabs', 'panicTalkNote'].map((id) => getComputedStyle(document.getElementById(id)).display).concat(getComputedStyle(document.querySelector('.welcome-hero')).display)`), ['none', 'none', 'none', 'none', 'none', 'none', 'none', 'none']);
    equal('y el boton de hablar va justo debajo del boton de panico (en su envoltura, con la X)', await vecino.evaluate(`(() => { const w = document.getElementById('panicBtnHost').nextElementSibling; return [w.className, w.contains(document.getElementById('panicTalk')), !!w.querySelector('[data-talk-close]')]; })()`), ['ap-talk-wrap', true, true]);
    await waitFor('la central ve "PIDE HABLAR" y su "Escuchar / Hablar" late en amarillo', () => garita.evaluate(`/PIDE HABLAR/.test(document.querySelector('.pan-bar').innerText) && document.querySelector('[data-call="${callBtn}"]').classList.contains('want')`), 30000);
    await garita.evaluate(`document.querySelector('[data-call="${callBtn}"]').click()`);
    equal('al llamar deja de decir "PIDE HABLAR"', await garita.evaluate(`!/PIDE HABLAR/.test(document.querySelector('.pan-bar').innerText)`), true);
    await waitFor('la garita llama: el telefono del vecino contesta solo y quedan en linea', () => vecino.evaluate(`/está en línea: le escucha/.test(document.getElementById('panicAudioText').textContent)`), 60000);
    await waitFor('la garita ve "Conectado" y puede hablar', () => garita.evaluate(`(() => { const b = document.querySelector('.pan-call'); return !!b && /Conectado/.test(b.innerText) && !b.querySelector('[data-talk]').disabled; })()`), 30000);
    equal('en linea, el boton dice TRANSMITIENDO: la central le escucha', await vecino.evaluate(`!document.getElementById('panicTalk').hidden && document.getElementById('panicTalk').dataset.state === 'live' && /TRANSMITIENDO/.test(document.getElementById('panicTalk').innerText) && /La Central de Monitoreo le escucha/.test(document.getElementById('panicTalk').innerText)`), true);
    equal('los dos reciben el audio del otro', await Promise.all([garita.evaluate(`!!document.querySelector('.pan-call audio').srcObject`), vecino.evaluate(`!!document.getElementById('panicAudioEl').srcObject`)]), [true, true]);
    // DOBLE VIA DESDE QUE CONECTA (2026-11-25: "ahora si escucho al vecino pero el no me escucha a mi": la llamada empezaba con el
    // microfono de la central cerrado y habia que tocar "Hablar"). Sin tocar nada, la voz de la central ya suena en el telefono
    equal('la central entra con SU microfono abierto: el boton dice "Silenciar mi micrófono" (verde)', await garita.evaluate(`(() => { const b = document.querySelector('.pan-call [data-talk]'); return [b.textContent, b.classList.contains('talk-on'), document.querySelector('.pan-call').classList.contains('muted')]; })()`), ['Silenciar mi micrófono', true, false]);
    const heard = await levelOf(vecino, '#panicAudioEl');
    equal('sin tocar "Hablar", al telefono del vecino le llega la voz de la central', heard > 0.001, true);
    await waitFor('la central ve que su voz esta sonando en el telefono del vecino', () => garita.evaluate(`document.querySelector('.pan-call').dataset.neighborHear === 'true' && /El vecino le oye/.test(document.querySelector('.pan-call-state').textContent) && /su voz suena en el teléfono del vecino/.test(document.querySelector('.pan-call-state').textContent)`), 20000);
    await waitFor('las barras de la central se mueven: su microfono y lo que llega del vecino', () => garita.evaluate(`(() => { const b = document.querySelector('.pan-call'); window.__me = Math.max(window.__me || 0, Number(b.dataset.me || 0)); window.__them = Math.max(window.__them || 0, Number(b.dataset.neighbor || 0)); return !b.querySelector('.pan-call-levels').hidden && window.__me > 0.05 && window.__them > 0.05; })()`), 20000);
    await garita.evaluate(`document.querySelector('.pan-call [data-talk]').click()`);
    equal('"Silenciar mi micrófono" lo cierra y la central lo ve en ambar: el vecino NO le oye', await garita.evaluate(`(() => { const box = document.querySelector('.pan-call'); const b = box.querySelector('[data-talk]'); return [/Abrir mi micrófono/.test(b.textContent), b.classList.contains('talk-off'), box.classList.contains('muted'), /SILENCIADO: el vecino NO le oye/.test(box.querySelector('.pan-call-state').textContent)]; })()`), [true, true, true, true]);
    const mutedLevel = await levelOf(vecino, '#panicAudioEl');
    // El silencio de Chrome no es cero (ruido de confort de 0.001 a 0.002): silenciada llega al menos 20 veces mas bajo que abierta
    equal('silenciado, al telefono del vecino ya no le llega sonido de la central', mutedLevel >= 0 && mutedLevel < heard / 20, true);
    await garita.evaluate(`document.querySelector('.pan-call [data-talk]').click()`);
    equal('"Abrir mi micrófono" lo vuelve a abrir', await garita.evaluate(`(() => { const box = document.querySelector('.pan-call'); return [box.querySelector('[data-talk]').textContent, box.classList.contains('muted')]; })()`), ['Silenciar mi micrófono', false]);
    console.log('   al vecino le llega de la central:', heard, '· silenciada:', mutedLevel);
    await garita.evaluate(`document.querySelector('.pan-call [data-hang]').click()`);
    await waitFor('la garita cuelga y el telefono del vecino lo dice', () => vecino.evaluate(`/La garita colgó/.test(document.getElementById('panicAudioText').textContent)`), 20000);
    equal('la garita puede volver a llamar', await garita.evaluate(`!!document.querySelector('.pan-call [data-retry]')`), true);
    equal('al colgar el vecino conserva el microfono listo para la siguiente llamada', await vecino.evaluate(`!document.getElementById('panicTalk').hidden && document.getElementById('panicTalk').dataset.state === 'live' && /MICRÓFONO ACTIVO/.test(document.getElementById('panicTalk').innerText)`), true);

    // ── El telefono del vecino SIN microfono (2026-11-25: en la prueba la central no oia al vecino y decia "escucha lo que pasa") ──
    console.log('\nUn telefono que no dio el microfono: la central lo dice y, al permitirlo, lo escucha sin volver a llamar');
    await vecino.send('Page.close').catch(() => {});
    const sinMic = await newPage({ stepTimeoutMs: 120000 });
    await sinMic.send('Browser.grantPermissions', { permissions: ['geolocation'], origin: BASE }).catch(() => {});
    await sinMic.send('Browser.setPermission', { permission: { name: 'microphone' }, setting: 'denied', origin: BASE }).catch(() => {});
    await sinMic.send('Emulation.setGeolocationOverride', { latitude: 14.542, longitude: -90.453, accuracy: 15 });
    // Chrome de prueba da el microfono sin preguntar: aqui el telefono lo niega (como un iPhone con el microfono bloqueado) hasta
    // que se "permite" mas abajo
    await sinMic.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { if (!navigator.mediaDevices) return; const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); window.__pedidos = 0; window.__permitirMicrofono = () => { navigator.mediaDevices.getUserMedia = real; }; navigator.mediaDevices.getUserMedia = () => { window.__pedidos++; return Promise.reject(new DOMException('Permission denied', 'NotAllowedError')); }; })()` });
    await sinMic.login(BASE, 'VA101');
    await waitFor('el telefono sin microfono abre con su alerta y "PRESIONE PARA HABLAR"', () => sinMic.evaluate(`!document.getElementById('panicTalk').hidden`), 60000);
    await sinMic.evaluate(`document.querySelectorAll('.modal-overlay').forEach((m) => { m.style.display = 'none'; }); true`);
    // Lo que llega a la garita: el nivel del audio del vecino (el microfono de prueba de Chrome suena; la linea en silencio no)
    const level = (page) => levelOf(page, '.pan-call audio');
    await garita.evaluate(`document.querySelector('.pan-call [data-retry]').click()`);
    await waitFor('la garita vuelve a llamar: el telefono contesta sin microfono y la garita lo dice en ambar', () => garita.evaluate(`(() => { const b = document.querySelector('.pan-call'); return !!b && b.classList.contains('nomic') && /NO dio permiso al micrófono/.test(b.innerText); })()`), 60000);
    await waitFor('el vecino ve que la central no le escucha y el boton sigue a la vista', () => sinMic.evaluate(`!document.getElementById('panicTalk').hidden && document.getElementById('panicTalk').dataset.state === 'oncall' && /NO le escucha/.test(document.getElementById('panicAudioText').textContent)`), 30000);
    equal('al contestar solo, el telefono NO pidio el microfono (sin un toque salia la ventana de sorpresa)', await sinMic.evaluate(`window.__pedidos`), 0);
    const quiet = await level(garita);
    equal('sin microfono no llega sonido del vecino a la garita (la linea va en silencio)', quiet >= 0 && quiet < 0.001, true);
    const heardNoMic = await levelOf(sinMic, '#panicAudioEl');
    equal('pero al telefono sin microfono SI le llega la voz de la central (va abierta desde que conecta)', heardNoMic > 0.001, true);
    // Tocar con el microfono negado: el boton se pone rojo y la ayuda sale en una ventana (con el codigo del telefono), no como texto fijo
    await sinMic.evaluate(`document.getElementById('panicTalk').click(); true`);
    await waitFor('con el microfono negado, el boton se pone rojo y la ayuda sale en una ventana con el codigo', () => sinMic.evaluate(`document.getElementById('panicTalk').dataset.state === 'nomic' && !!document.querySelector('.ap-help') && /Código: NotAllowedError/.test(document.querySelector('.ap-help').innerText) && document.getElementById('panicTalkNote').hidden`), 20000);
    await sinMic.evaluate(`[...document.querySelectorAll('.ap-help button')].find((b) => /Entendido/.test(b.textContent)).click(); true`);
    await sinMic.evaluate(`window.__permitirMicrofono(); document.getElementById('panicTalk').click(); true`);
    await waitFor('al permitirlo, la garita lo dice: su microfono esta abierto (sin volver a llamar)', () => garita.evaluate(`(() => { const b = document.querySelector('.pan-call'); return !!b && !b.classList.contains('nomic') && /micrófono está abierto/.test(b.innerText); })()`), 30000);
    await waitFor('y el vecino ve que ya le escuchan: MICROFONO ACTIVO', () => sinMic.evaluate(`/le escucha\./.test(document.getElementById('panicAudioText').textContent) && document.getElementById('panicTalk').dataset.state === 'live'`), 30000);
    const loud = await level(garita);
    equal('ahora si llega el sonido del microfono del vecino a la garita', loud > 0.001, true);
    console.log('   nivel sin microfono:', quiet, '· con microfono:', loud);
    await garita.evaluate(`document.querySelector('.pan-call [data-hang]').click()`);

    // ── ACTIVAR PARA HABLAR: 5 minutos y la X (pedido del usuario el 2026-12-18: "deve mostrase unos 5 minutos despues de precionar el
    // boton de panico o boton de prueba, posteriormete se debe ocultar automaticamente o poner una opcion para que el usuario lo cierre") ──
    console.log('\nACTIVAR PARA HABLAR: 5 minutos desde el boton, se oculta solo y se cierra con la X');
    await sinMic.send('Page.close').catch(() => {});
    const alertsOfAna = async () => (await db.collection(`condominios/${CONDO}/alertas_panico`).where('userId', '==', 'u-ana').get()).docs;
    const closeAll = async () => { for (const d of await alertsOfAna()) if (['ACTIVE', 'ATTENDED'].includes(d.data().status)) await d.ref.update({ status: 'RESOLVED', resolvedAt: new Date().toISOString() }); };
    const testAlert = async (agoMs) => {
        const ref = db.collection(`condominios/${CONDO}/alertas_panico`).doc();
        await ref.set({ id: ref.id, condominioId: CONDO, source: 'vecino', userId: 'u-ana', userName: 'Ana García', casa: 'Casa 12', phone: '5555-5678', lat: 14.542, lng: -90.453, accuracy: 15,
            status: 'ACTIVE', simulacro: true, createdAt: new Date(Date.now() - agoMs).toISOString() });
        return ref;
    };
    await closeAll();
    // La alerta que el portal recupera es la mas reciente del vecino: las de las pruebas de arriba pasan una hora atras
    for (const d of await alertsOfAna()) await d.ref.update({ createdAt: new Date(Date.parse(d.data().createdAt) - 3600000).toISOString() });
    // Una prueba enviada hace 4 min: al abrir el portal queda menos de un minuto del boton
    const casiFin = await testAlert(4 * 60 * 1000);
    const cinco = await newPage({ stepTimeoutMs: 120000 });
    await cinco.send('Browser.grantPermissions', { permissions: ['geolocation', 'audioCapture'], origin: BASE }).catch(() => {});
    await cinco.login(BASE, 'VA101');
    const talkInfo = `(() => { const b = document.getElementById('panicTalk'); const w = b.closest('.ap-talk-wrap'); const x = w && w.querySelector('[data-talk-close]'); const t = w && w.querySelector('[data-talk-timer]');
        const acts = document.querySelector('#panicStatus .pp-actions');
        return { shown: !b.hidden && !!w && !w.hidden && getComputedStyle(w).display !== 'none', x: !!x && !x.hidden, timer: t && !t.hidden ? t.textContent : '', state: b.dataset.state,
            talkOn: document.body.classList.contains('vec-talk-on'), open: document.body.classList.contains('vec-alert-open'), actions: acts ? getComputedStyle(acts).display !== 'none' && acts.innerText.replace(/\\s+/g, ' ').trim() : '' }; })()`;
    await waitFor('una prueba de hace casi 5 minutos: el boton se ve con su X y dice cuanto falta', () => cinco.evaluate(talkInfo).then((i) => i.shown && i.x && /^Se oculta solo en 0:[0-5]\d$/.test(i.timer) && i.talkOn), 40000);
    await waitFor('mientras se ve el boton, la prueba no muestra "Terminar la prueba" ni "Listo"', () => cinco.evaluate(talkInfo).then((i) => i.talkOn && !i.actions), 20000);
    await waitFor('a los 5 minutos se oculta solo (sin tocar nada) y la alerta sigue abierta', () => cinco.evaluate(talkInfo).then((i) => !i.shown && !i.talkOn && i.open), 90000);
    await waitFor('oculto el boton, la prueba ofrece "Terminar la prueba" o "Listo" para salir', () => cinco.evaluate(talkInfo).then((i) => /Terminar la prueba|Listo/.test(i.actions)), 60000);
    // Una prueba recien enviada: 5 minutos y la X
    await closeAll();
    const nueva = await testAlert(0);
    await cinco.evaluate(`location.reload(); true`);
    await waitFor('una prueba recien enviada: el boton se ve con la X y "Se oculta solo en 4:5x"', () => cinco.evaluate(talkInfo).then((i) => i.shown && i.x && /^Se oculta solo en 4:[45]\d$/.test(i.timer)), 40000);
    const t0 = (await cinco.evaluate(talkInfo)).timer;
    await sleep(2200);
    const t1 = (await cinco.evaluate(talkInfo)).timer;
    equal('la cuenta baja sola, segundo a segundo', /^Se oculta solo en 4:[45]\d$/.test(t1) && t1 < t0, true);
    // Con el microfono abierto (pidio hablar) no se oculta solo ni cuenta, pero la X sigue
    await cinco.evaluate(`document.getElementById('panicTalk').click(); true`);
    await waitFor('al pedir hablar (microfono abierto) ya no cuenta, y la X sigue a la vista', () => cinco.evaluate(talkInfo).then((i) => i.shown && i.state === 'live' && i.x && i.timer === ''), 30000);
    await cinco.evaluate(`document.querySelector('[data-talk-close]').click(); true`);
    await waitFor('la X lo cierra: el boton se va y el microfono se apaga', () => cinco.evaluate(talkInfo).then((i) => !i.shown && !i.talkOn && i.state === 'idle'), 15000);
    equal('el telefono recuerda que se cerro esa alerta', await cinco.evaluate(`Object.keys(JSON.parse(localStorage.getItem('sisdel_hablar_cerrado') || '{}')).includes(${JSON.stringify(nueva.id)})`), true);
    await waitFor('cerrado el boton, la prueba ofrece "Terminar la prueba" o "Listo"', () => cinco.evaluate(talkInfo).then((i) => /Terminar la prueba|Listo/.test(i.actions)), 60000);
    await cinco.evaluate(`location.reload(); true`);
    await waitFor('al volver a abrir el portal, la prueba sigue abierta', () => cinco.evaluate(`document.body.classList.contains('vec-alert-open') && /PRUEBA|SIN NOVEDAD|Prueba/i.test(document.getElementById('panicStatus').innerText)`), 40000);
    await sleep(2500);
    equal('y el boton que el vecino cerro no vuelve a salir', (await cinco.evaluate(talkInfo)).shown, false);
    // Si la central llama despues, el boton vuelve (sin la X: en una llamada no se cierra) y al colgar se vuelve a ir
    const callNueva = await waitFor('la garita tiene "Escuchar / Hablar" en esa prueba', () => garita.evaluate(`!!document.querySelector('[data-call="${nueva.id}"]')`), 30000);
    if (callNueva) await garita.evaluate(`document.querySelector('[data-call="${nueva.id}"]').click(); true`);
    await waitFor('la central llama: el boton vuelve a salir, sin la X', () => cinco.evaluate(talkInfo).then((i) => i.shown && !i.x && ['oncall', 'live', 'hear'].includes(i.state)), 60000);
    await garita.evaluate(`(() => { const h = document.querySelector('.pan-call [data-hang]'); if (h) h.click(); return true; })()`);
    await waitFor('la garita cuelga: como el vecino lo habia cerrado, el boton se vuelve a ir', () => cinco.evaluate(talkInfo).then((i) => !i.shown), 30000);
    // "Listo" cierra la prueba en el telefono y lo que llegue despues de esa prueba no la vuelve a abrir
    await waitFor('la prueba ya tiene su resultado y ofrece "Listo"', () => cinco.evaluate(talkInfo).then((i) => /Listo/.test(i.actions)), 60000);
    await cinco.evaluate(`[...document.querySelectorAll('#panicStatus .pp-actions button')].find((b) => /Listo/.test(b.textContent)).click(); true`);
    equal('"Listo" cierra la prueba y vuelve el portal de siempre', await cinco.evaluate(`[document.body.classList.contains('vec-alert-open'), getComputedStyle(document.getElementById('panicStatus')).display]`), [false, 'none']);
    await nueva.update({ note: 'novedad de prueba', updatedAt: new Date().toISOString() });
    await sleep(2500);
    equal('una novedad de esa prueba ya no la vuelve a abrir', await cinco.evaluate(`[document.body.classList.contains('vec-alert-open'), getComputedStyle(document.getElementById('panicStatus')).display]`), [false, 'none']);
    await closeAll();
    void casiFin;
    // Un error en una pagina hace fallar la prueba (2026-11-25: "first is not defined" en la barra de la central solo se imprimia y la
    // prueba pasaba, porque la barra se repintaba en la siguiente novedad)
    equal('sin errores en las paginas (garita, telefono del vecino, telefono sin microfono y el de los 5 minutos)', [...garita.errors, ...vecino.errors, ...sinMic.errors, ...cinco.errors].filter((e) => !/favicon|manifest/i.test(e)).slice(0, 5), []);
} finally {
    await close();
}
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
