// El ingreso facil en un navegador de verdad (index.html en Chrome sin ventana, contra los emuladores).
// Desde el 2026-11-30 se pide con la casilla "Recordar mi clave" del formulario (ya no hay pregunta despues de entrar).
// Que se prueba: sin la casilla no pasa nada; el vecino que la marca queda recordado sin ninguna pregunta y entra la proxima vez
// con un toque; no se repite, un equipo recuerda a una sola persona, dejar de recordar y un equipo que el servidor ya no
// reconoce; el vecino que ya tenia el Face ID sigue entrando con el; al personal que la marca se le pide el Face ID del equipo
// (con un Face ID SIMULADO: el autenticador virtual de Chrome, dominio WebAuthn del protocolo de depuracion), que puede fallar;
// un equipo sin Face ID ni huella; y el Master, que nunca se recuerda.
// No corre con `npm test` porque necesita Chrome instalado:
//   cd scripts && npm run seed && node test-ingreso-navegador.mjs     (con los emuladores levantados; tambien en `npm run test:navegador`)
// La pagina se abre como http://localhost:5050 (no 127.0.0.1): una llave de acceso no se puede atar a una direccion IP.
import fs from 'node:fs';
import { connect, parseArgs } from './admin.mjs';
import { launch, sleep } from './chrome.mjs';

const args = parseArgs();
const BASE = String(args.url || 'http://localhost:5050').replace(/\/$/, '');
const CONDO = 'condo-villa-ferrer';
const db = connect('emulator');
// La clave Master de prueba de la siembra (solo existe en el emulador): no se escribe aqui ni se imprime
const MASTER = JSON.parse(fs.readFileSync(new URL('./dev-seed.json', import.meta.url), 'utf8')).masterCode;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1';

let passed = 0;
const failures = [];
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
const equal = (name, actual, expected) => record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);

const devices = async () => (await db.collection(`condominios/${CONDO}/ingreso_dispositivos`).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
const live = async (userId) => (await devices()).filter((d) => d.userId === userId && !d.revokedAt);

async function run() {
    // Sin telefonos ni topes de corridas anteriores
    for (const d of (await db.collection(`condominios/${CONDO}/ingreso_dispositivos`).get()).docs) await d.ref.delete();
    for (const bucket of ['ingreso_alta', 'ingreso_facil', 'login']) for (const d of (await db.collection(`_privado/rate/${bucket}`).get()).docs) await d.ref.delete();
    const condoName = (await db.doc(`condominios/${CONDO}`).get()).data().name;

    const { newPage, close } = await launch(args.chrome);
    let page = null;
    try {
        page = await newPage({ stepTimeoutMs: 60000 });
        await page.send('Emulation.setUserAgentOverride', { userAgent: IPHONE, platform: 'iPhone' });
        await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
        // La ubicacion ya permitida y una posicion de mentira: al vecino con boton de panico el ingreso le pide la ubicacion
        await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
            const pos = { coords: { latitude: 14.6349, longitude: -90.5069, accuracy: 20, altitude: null, altitudeAccuracy: null, heading: null, speed: null }, timestamp: Date.now() };
            Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: (ok) => setTimeout(() => ok(pos), 10), watchPosition: (ok) => { setTimeout(() => ok(pos), 10); return 1; }, clearWatch: () => {} } });
            try { navigator.permissions.query = async () => ({ state: 'granted', onchange: null }); } catch (e) { /* sin API de permisos */ }
        })();` });
        // Los errores de JavaScript de cada pagina, con de donde salen (para decirlo si la prueba falla)
        await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
            const keep = (s) => { try { const a = JSON.parse(localStorage.getItem('__errores') || '[]'); a.push(location.pathname + ' :: ' + s); localStorage.setItem('__errores', JSON.stringify(a.slice(-20))); } catch (e) {} };
            window.addEventListener('error', (e) => keep(String((e.error && e.error.stack) || e.message).slice(0, 600)));
            window.addEventListener('unhandledrejection', (e) => keep('promesa: ' + String((e.reason && e.reason.stack) || e.reason).slice(0, 600)));
        })();` });
        // El Face ID simulado: una llave de ESTE equipo, que reconoce a la persona y que el equipo sabe encontrar sola
        await page.send('WebAuthn.enable', { enableUI: false });
        const addPhone = async () => (await page.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })).authenticatorId;
        let phone = await addPhone();

        // Un toque de la persona (el navegador solo abre la ventana del Face ID pegada a un toque)
        const tap = (id) => page.send('Runtime.evaluate', { expression: `document.getElementById(${JSON.stringify(id)}).click()`, userGesture: true });
        const shown = (id) => `(() => { const e = document.getElementById(${JSON.stringify(id)}); return !!e && getComputedStyle(e).display !== 'none'; })()`;
        const text = (id) => page.evaluate(`document.getElementById(${JSON.stringify(id)}).textContent.trim()`);
        const at = (file) => `location.pathname.endsWith('/${file}') && document.readyState === 'complete'`;
        // Los avisos (toasts) de la pantalla de ingreso se van al cambiar de pagina: se anotan para poder leerlos despues
        const keepToasts = () => page.evaluate(`(() => { if (SISDEL.__anotando) return; SISDEL.__anotando = true; const real = SISDEL.showToast; SISDEL.showToast = (m, t) => { try { const a = JSON.parse(localStorage.getItem('__avisos') || '[]'); a.push(String(m)); localStorage.setItem('__avisos', JSON.stringify(a.slice(-30))); } catch (e) {} return real(m, t); }; })()`);
        const toasts = () => page.evaluate(`JSON.parse(localStorage.getItem('__avisos') || '[]')`);
        const openLogin = async () => {
            await page.goto(`${BASE}/index.html`);
            await page.waitFor(`!!document.getElementById('accessCode') && typeof SISDEL !== 'undefined' && typeof SisdelIngresoFacil !== 'undefined'`, 'pantalla de ingreso');
            await sleep(150);
            await keepToasts();
        };
        // Salir como lo hace el boton Salir: cierra la sesion y vuelve a la pantalla de ingreso
        const logout = async () => {
            await page.waitFor(`typeof SISDEL !== 'undefined' && !!SISDEL.getSession()`, 'la pagina con su sesion');
            await page.evaluate('SISDEL.logout()');
            await page.waitFor(`${at('index.html')} && !!document.getElementById('accessCode') && typeof SisdelIngresoFacil !== 'undefined'`, 'volver a la pantalla de ingreso');
            await sleep(250);
            await keepToasts();
        };
        // La casilla "Recordar mi clave", marcada o no (con un toque, como la persona)
        const setRemember = async (on) => { if ((await page.evaluate(`document.getElementById('rememberMe').checked`)) !== on) await tap('rememberMe'); };
        const entered = (file) => page.waitFor(`${at(file)} || ${shown('modalEasy')}`, `entrar a ${file}`);
        const typeCode = (code) => page.evaluate(`(() => { document.getElementById('accessCode').value = ${JSON.stringify(code)}; document.getElementById('btnSubmit').click(); })()`);
        const hint = () => page.evaluate(`JSON.parse(localStorage.getItem('sisdel_ingreso_facil'))`);
        const stored = () => page.evaluate(`Object.keys(localStorage).filter((k) => k !== '__errores' && k !== '__avisos').map((k) => k + '=' + localStorage.getItem(k)).join(' | ')`);
        const session = () => page.evaluate(`JSON.parse(sessionStorage.getItem('sisdel_session'))`);

        console.log('\nUn equipo nuevo: el formulario con la casilla "Recordar mi clave"');
        await openLogin();
        equal('solo el formulario de la clave, con el cursor en el, y la casilla SIN marcar',
            [await page.evaluate(shown('easyBox')), await page.evaluate(shown('easyForget')), await page.evaluate(`document.activeElement.id`), await page.evaluate(`document.getElementById('rememberMe').checked`), await text('rememberLabel'), await page.evaluate(`!!document.getElementById('easyOffer')`)],
            [false, false, 'accessCode', false, 'Recordar mi clave en este celular', false]);
        equal('la casilla va entre la clave y el boton de entrar, cabe el dedo (44 px o mas de alto) y la pagina no se mueve de lado',
            await page.evaluate(`(() => { const r = document.querySelector('.remember-row').getBoundingClientRect(), a = document.getElementById('accessCode').getBoundingClientRect(), b = document.getElementById('btnSubmit').getBoundingClientRect(); return [r.top >= a.bottom, r.bottom <= b.top, r.height >= 44, document.documentElement.scrollWidth <= innerWidth + 1]; })()`), [true, true, true, true]);

        console.log('\nEl vecino que NO marca la casilla entra como siempre');
        await typeCode('VA101');
        await entered('vecino.html');
        equal('entra directo al portal: ninguna pregunta y nada guardado, ni en el equipo ni en el servidor', [await page.evaluate(at('vecino.html')), await hint(), (await devices()).length], [true, null, 0]);

        console.log('\nEl vecino marca "Recordar mi clave"');
        await logout();
        await setRemember(true);
        await typeCode('VA101');
        await entered('vecino.html');
        equal('entra directo, sin ninguna pregunta (ni Face ID ni ventana), y se le dice que quedo recordado', [await page.evaluate(at('vecino.html')), (await toasts()).some((t) => /Listo: este celular recordará su clave/.test(t))], [true, true]);
        const h1 = await hint();
        equal('el equipo guarda una clave al azar (nunca la clave de acceso) y de quien es', [h1.kind, /^[A-Za-z0-9_-]{43}$/.test(h1.key), h1.c, h1.userId, h1.name, h1.condo, /VA101/i.test(await stored())], ['recordado', true, CONDO, 'u-ana', 'Ana García', condoName, false]);
        const d1 = await live('u-ana');
        equal('y el servidor solo su huella, con la huella de la clave con que se activo', [d1.length, d1[0].kind, JSON.stringify(d1).includes(h1.key), typeof d1[0].codeHash, d1[0].device, JSON.stringify(d1).includes('VA101')], [1, 'recordado', false, 'string', 'iPhone', false]);

        console.log('\nLa proxima vez entra con un toque');
        await logout();
        equal('la pantalla de ingreso muestra su nombre y el boton, arriba de la clave',
            [await page.evaluate(shown('easyBox')), await text('easyName'), await text('easyCondo'), await text('easyBtnText'), await text('easyNote'), await text('easyForget'), await page.evaluate(`document.activeElement.id !== 'accessCode'`), await page.evaluate(`document.getElementById('easyBtn').getBoundingClientRect().top < document.getElementById('accessCode').getBoundingClientRect().top`)],
            [true, 'Ana García', condoName, 'Entrar sin escribir la clave', 'Este celular recuerda su clave.', 'Dejar de recordar mi clave en este celular', true, true]);
        await tap('easyBtn');
        await page.waitFor(at('vecino.html'), 'el portal del vecino con un toque');
        const s1 = await session();
        equal('entra al portal con su sesion de siempre, sin escribir ni guardar la clave', [s1.role, s1.userId, s1.condominioId, s1.userName, 'code' in s1], ['vecino', 'u-ana', CONDO, 'Ana García', false]);
        await page.waitFor(`typeof SISDEL !== 'undefined' && !!SISDEL.getSession()`, 'el portal cargado');
        equal('se anota el uso en el servidor', (await live('u-ana'))[0].uses, 1);
        await logout();
        await tap('easyBtn');
        await page.waitFor(at('vecino.html'), 'el portal otra vez');
        equal('y entra las veces que haga falta', (await live('u-ana'))[0].uses, 2);

        console.log('\nYa recordado: entrar otra vez con la clave y la casilla no lo repite');
        await logout();
        await setRemember(true);
        await typeCode('VA101');
        await entered('vecino.html');
        equal('sigue siendo UN equipo recordado (no se da de alta otra vez)', [(await devices()).length, (await live('u-ana')).length, (await hint()).key === h1.key], [1, 1, true]);

        console.log('\nOtro vecino marca la casilla en el mismo equipo');
        await logout();
        await setRemember(true);
        await typeCode('VM102');
        await entered('vecino.html');
        const h2 = await hint();
        const anaOld = (await devices()).filter((d) => d.userId === 'u-ana');
        equal('el equipo recuerda a UNA persona: deja a la anterior (el servidor la anula) y recuerda a la nueva', [h2.kind, h2.userId, h2.name, anaOld.length, anaOld[0].revokedBy, (await live('u-maria')).length], ['recordado', 'u-maria', 'María Rodríguez', 1, 'usuario', 1]);

        console.log('\nDejar de recordar');
        await logout();
        page.dialogs.length = 0;
        await tap('easyForget');
        await page.waitFor(`!${shown('easyBox')}`, 'que se quite el boton');
        const d2 = (await devices()).filter((d) => d.userId === 'u-maria');
        equal('pregunta antes, el equipo la olvida, el servidor la anula y vuelve el formulario con la casilla sin marcar',
            [/Dejar de recordar su clave en este celular/.test(page.dialogs[0] || ''), await hint(), d2.length, d2[0].revokedBy, await page.evaluate(shown('easyForget')), await page.evaluate(`document.getElementById('rememberMe').checked`)], [true, null, 1, 'usuario', false, false]);

        console.log('\nUn equipo que el servidor ya no reconoce (por ejemplo, le cambiaron la clave)');
        await setRemember(true);
        await typeCode('VA101');
        await entered('vecino.html');
        for (const d of await live('u-ana')) await db.doc(`condominios/${CONDO}/ingreso_dispositivos/${d.id}`).update({ revokedAt: new Date().toISOString(), revokedBy: 'clave' });
        await logout();
        await tap('easyBtn');
        await page.waitFor(`!${shown('easyBox')}`, 'que se quite el boton');
        await sleep(200);
        equal('no entra, el boton se quita solo y queda el formulario de la clave', [await page.evaluate(`location.pathname.endsWith('/index.html')`), await hint(), await page.evaluate(`document.activeElement.id`), await page.evaluate(`!!sessionStorage.getItem('sisdel_session')`)], [true, null, 'accessCode', false]);

        console.log('\nEl vecino que ya habia activado el Face ID (del 27 al 30 de noviembre) sigue entrando con el');
        await typeCode('VA101');
        await entered('vecino.html');
        await page.waitFor(`typeof SISDEL !== 'undefined' && !!SISDEL.getSession() && !!window.sisdelFirebase`, 'el portal cargado');
        // La pagina ya no se lo ofrece al vecino: se da de alta como lo hacia la version anterior, con el modulo, desde su portal
        const old = await page.send('Runtime.evaluate', { userGesture: true, awaitPromise: true, returnByValue: true, expression: `(async () => {
            await new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/ingreso-facil.js'; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
            const e = SisdelIngresoFacil.create({ call: (d) => window.sisdelFirebase.functions.httpsCallable('easyLogin')(d).then((r) => r.data) });
            await e.prepare();
            return JSON.stringify(await e.activate(SISDEL.getSession()));
        })()` });
        equal('(preparacion) su telefono tenia la llave del Face ID', JSON.parse(old.result.value), { ok: true, kind: 'biometria' });
        await logout();
        equal('la pantalla de ingreso le sigue mostrando el boton del Face ID', [await text('easyBtnText'), await text('easyNote'), await text('easyForget'), await text('easyName')], ['Entrar con Face ID', '', 'Quitar el ingreso fácil de este equipo', 'Ana García']);
        await tap('easyBtn');
        await page.waitFor(at('vecino.html'), 'el portal con el Face ID');
        equal('y entra con el', [(await session()).userId, (await live('u-ana')).map((d) => [d.kind, d.uses])], ['u-ana', [['biometria', 1]]]);
        await logout();
        page.dialogs.length = 0;
        await tap('easyForget');
        await page.waitFor(`!${shown('easyBox')}`, 'quitar el Face ID del vecino');
        equal('lo puede quitar como antes', [/Quitar el ingreso fácil de este equipo/.test(page.dialogs[0] || ''), await hint()], [true, null]);

        console.log('\nEl personal: sin la casilla, nada; con la casilla, el Face ID o la huella del equipo');
        // Otro telefono: el del guardia no tiene la llave (ya anulada) de Ana. Con dos llaves de garita.app en un mismo telefono, el
        // telefono deja elegir a la persona; el Chrome sin ventana elegiria cualquiera
        await page.send('WebAuthn.clearCredentials', { authenticatorId: phone });
        await typeCode('vp103');
        await entered('garita.html');
        equal('al guardia que no marca la casilla no se le pregunta nada', [await page.evaluate(at('garita.html')), await hint()], [true, null]);
        await logout();
        await setRemember(true);
        await typeCode('vp103');
        await page.waitFor(shown('modalEasy'), 'la ventana del personal');
        equal('al guardia que la marca se le dice que su ingreso se recuerda con el Face ID del equipo, antes de pasar a su pantalla',
            [await text('easyAskTitle'), /ingreso del personal/.test(await text('easyAskText')), /Face ID \(reconocimiento facial\)/.test(await text('easyAskText')), /nunca salen de este iPhone/.test(await text('easyAskSmall')), await text('easyAskYes'), await text('easyAskNo'), await page.evaluate(`!!document.getElementById('easyAskAlt')`), await page.evaluate(`location.pathname.endsWith('/index.html')`)],
            ['Recordar su ingreso en este equipo', true, true, true, 'Sí, activar Face ID', 'No, gracias', false, true]);
        await tap('easyAskYes');
        await page.waitFor(at('garita.html'), 'la Central de Monitoreo');
        await logout();
        equal('la proxima vez tiene el boton del Face ID', [await text('easyBtnText'), await text('easyForget')], ['Entrar con Face ID', 'Quitar el ingreso fácil de este equipo']);
        await tap('easyBtn');
        await page.waitFor(at('garita.html'), 'la Central de Monitoreo con el Face ID');
        const guardDevices = (await devices()).filter((d) => d.role === 'policia' && !d.revokedAt);
        equal('el guardia entra a su pantalla con el Face ID (su ingreso nunca queda recordado sin el)', [(await session()).role, guardDevices.length, guardDevices[0].kind, guardDevices[0].uses, (await devices()).some((d) => d.role === 'policia' && d.kind === 'recordado')], ['policia', 1, 'biometria', 1, false]);
        await logout();
        await tap('easyForget');
        await page.waitFor(`!${shown('easyBox')}`, 'quitar el del guardia');

        console.log('\nEl Face ID del personal no se activa: se dice por que y entra igual');
        await page.send('WebAuthn.setUserVerified', { authenticatorId: phone, isUserVerified: false });
        await setRemember(true);
        await typeCode('vp103');
        await page.waitFor(shown('modalEasy'), 'la ventana');
        await tap('easyAskYes');
        await page.waitFor(shown('easyAskError'), 'el aviso de que no se activo');
        await page.waitFor(`!document.getElementById('easyAskYes').disabled`, 'los botones otra vez');
        equal('dice por que no se activo y deja intentar de nuevo o seguir sin activar', [/No se activó/.test(await text('easyAskError')), /Contraseñas de iCloud/.test(await text('easyAskError')), await text('easyAskYes'), await text('easyAskNo'), await page.evaluate(`location.pathname.endsWith('/index.html')`), await hint()], [true, true, 'Intentar de nuevo', 'Continuar sin activar', true, null]);
        await tap('easyAskNo');
        await page.waitFor(at('garita.html'), 'la Central de Monitoreo sin activar');
        equal('"Continuar sin activar" entra igual, sin nada guardado', await hint(), null);
        await page.send('WebAuthn.setUserVerified', { authenticatorId: phone, isUserVerified: true });
        await logout();
        await setRemember(true);
        await typeCode('vp103');
        await page.waitFor(shown('modalEasy'), 'la ventana otra vez');
        await tap('easyAskClose');
        await page.waitFor(at('garita.html'), 'la Central de Monitoreo tras cerrar con la X');
        equal('la X (o "No, gracias") no activa nada', [await hint(), (await devices()).filter((d) => d.role === 'policia' && !d.revokedAt).length], [null, 0]);

        console.log('\nUn equipo sin Face ID ni huella');
        await logout();
        await page.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: phone });
        await openLogin();
        await setRemember(true);
        await typeCode('vp103');
        await entered('garita.html');
        equal('al guardia no se le recuerda (se le dice por que) y entra con su clave', [await page.evaluate(at('garita.html')), await hint(), (await toasts()).some((t) => /El ingreso del personal solo se recuerda con el Face ID, la huella o el PIN/.test(t))], [true, null, true]);
        await logout();
        await setRemember(true);
        await typeCode('VA101');
        await entered('vecino.html');
        equal('al vecino, en ese equipo, se le recuerda igual: no necesita Face ID ni huella', [await page.evaluate(at('vecino.html')), (await hint()).kind, (await live('u-ana')).map((d) => d.kind)], [true, 'recordado', ['recordado']]);
        await logout();
        await tap('easyForget');
        await page.waitFor(`!${shown('easyBox')}`, 'dejar de recordar al vecino');

        console.log('\nEl Master nunca se recuerda');
        await setRemember(true);
        await typeCode(MASTER);
        await entered('master.html');
        equal('entra con su clave, se le dice que no se recuerda y no queda nada en el equipo', [await page.evaluate(at('master.html')), await hint(), (await toasts()).some((t) => /La clave Master no se recuerda/.test(t)), (await stored()).includes(MASTER)], [true, null, true, false]);

        const errors = page.errors.filter((e) => !/favicon|ERR_|Failed to load resource|net::/.test(e));
        equal('sin errores de JavaScript en las paginas', errors.slice(0, 3), []);
        if (errors.length) console.log(await page.evaluate(`localStorage.getItem('__errores')`));
    } catch (error) {
        // Si un paso se queda esperando: donde estaba la pagina, que decia y que errores hubo
        try { console.log('Al fallar:', await page.evaluate(`JSON.stringify({ en: location.pathname, avisos: [...document.querySelectorAll('.toast')].map((t) => t.textContent.trim()).slice(-3), errores: JSON.parse(localStorage.getItem('__errores') || '[]').slice(-4) })`)); } catch { /* la pagina ya no esta */ }
        throw error;
    } finally {
        await close();
    }

    console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
    if (failures.length) console.log('Fallaron:\n - ' + failures.join('\n - '));
    process.exit(failures.length ? 1 : 0);
}

run().catch((error) => { console.error('Error en la prueba:', error); process.exit(1); });
