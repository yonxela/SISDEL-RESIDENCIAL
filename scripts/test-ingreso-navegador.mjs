// El ingreso facil en un navegador de verdad (index.html en Chrome sin ventana, contra los emuladores), con un Face ID SIMULADO:
// el autenticador virtual de Chrome (protocolo de depuracion, dominio WebAuthn), que crea llaves y firma como el de un telefono.
// Que se prueba: la pregunta despues de entrar con la clave, activar, entrar la proxima vez con un toque, "No, gracias" y pedirlo
// despues, la X (ahora no), un Face ID que falla y el vecino que pasa a recordar su ingreso, el guardia (solo Face ID), quitarlo
// del equipo y un equipo que el servidor ya no reconoce.
// No corre con `npm test` porque necesita Chrome instalado:
//   cd scripts && npm run seed && node test-ingreso-navegador.mjs     (con los emuladores levantados; tambien en `npm run test:navegador`)
// La pagina se abre como http://localhost:5050 (no 127.0.0.1): una llave de acceso no se puede atar a una direccion IP.
import { connect, parseArgs } from './admin.mjs';
import { launch, sleep } from './chrome.mjs';

const args = parseArgs();
const BASE = String(args.url || 'http://localhost:5050').replace(/\/$/, '');
const CONDO = 'condo-villa-ferrer';
const db = connect('emulator');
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
        const openLogin = async () => {
            await page.goto(`${BASE}/index.html`);
            await page.waitFor(`!!document.getElementById('accessCode') && typeof SISDEL !== 'undefined' && typeof SisdelIngresoFacil !== 'undefined'`, 'pantalla de ingreso');
            await sleep(150);
        };
        // Salir como lo hace el boton Salir: cierra la sesion y vuelve a la pantalla de ingreso
        const logout = async () => {
            await page.waitFor(`typeof SISDEL !== 'undefined' && !!SISDEL.getSession()`, 'la pagina con su sesion');
            await page.evaluate('SISDEL.logout()');
            await page.waitFor(`${at('index.html')} && !!document.getElementById('accessCode') && typeof SisdelIngresoFacil !== 'undefined'`, 'volver a la pantalla de ingreso');
            await sleep(250);
        };
        const typeCode = (code) => page.evaluate(`(() => { document.getElementById('accessCode').value = ${JSON.stringify(code)}; document.getElementById('btnSubmit').click(); })()`);
        const hint = () => page.evaluate(`JSON.parse(localStorage.getItem('sisdel_ingreso_facil'))`);
        const declined = () => page.evaluate(`!!localStorage.getItem('sisdel_ingreso_facil_no')`);
        const stored = () => page.evaluate(`Object.keys(localStorage).filter((k) => k !== '__errores').map((k) => k + '=' + localStorage.getItem(k)).join(' | ')`);
        const session = () => page.evaluate(`JSON.parse(sessionStorage.getItem('sisdel_session'))`);

        console.log('\nEl vecino activa el Face ID despues de entrar con su clave');
        await openLogin();
        equal('un equipo nuevo: solo el formulario de la clave, con el cursor en el', [await page.evaluate(shown('easyBox')), await page.evaluate(shown('easyForget')), await page.evaluate(shown('easyOffer')), await page.evaluate(`document.activeElement.id`)], [false, false, false, 'accessCode']);
        await typeCode('VA101');
        await page.waitFor(shown('modalEasy'), 'la pregunta del ingreso facil');
        equal('despues de la clave correcta pregunta por el Face ID, antes de pasar al portal', [/Face ID \(reconocimiento facial\)/.test(await text('easyAskText')), /nunca salen de este iPhone/.test(await text('easyAskSmall')), await text('easyAskYes'), await text('easyAskNo'), await page.evaluate(shown('easyAskAlt')), await page.evaluate(`location.pathname.endsWith('/index.html')`)], [true, true, 'Sí, activar Face ID', 'No, gracias', false, true]);
        await tap('easyAskYes');
        await page.waitFor(at('vecino.html'), 'el portal del vecino');
        const h1 = await hint();
        equal('queda activado en este equipo: de quien es, y nunca la clave', [h1.kind, h1.c, h1.userId, h1.name, h1.condo, /VA101/i.test(await stored())], ['biometria', CONDO, 'u-ana', 'Ana García', condoName, false]);
        const d1 = await live('u-ana');
        equal('el servidor guarda la llave publica de ese telefono y la huella de la clave', [d1.length, d1[0].kind, d1[0].publicKey.kty, d1[0].rpId, d1[0].device, typeof d1[0].codeHash, JSON.stringify(d1).includes('VA101')], [1, 'biometria', 'EC', 'localhost', 'iPhone', 'string', false]);

        console.log('\nLa proxima vez entra con un toque');
        await logout();
        equal('la pantalla de ingreso muestra su nombre y el boton del Face ID, arriba de la clave', [await page.evaluate(shown('easyBox')), await text('easyName'), await text('easyCondo'), await text('easyBtnText'), await page.evaluate(shown('easyForget')), await page.evaluate(`document.activeElement.id !== 'accessCode'`), await page.evaluate(`document.getElementById('easyBtn').getBoundingClientRect().top < document.getElementById('accessCode').getBoundingClientRect().top`)], [true, 'Ana García', condoName, 'Entrar con Face ID', true, true, true]);
        await tap('easyBtn');
        await page.waitFor(at('vecino.html'), 'el portal del vecino con el Face ID');
        const s1 = await session();
        equal('entra al portal con su sesion de siempre, sin escribir ni guardar la clave', [s1.role, s1.userId, s1.condominioId, s1.userName, 'code' in s1], ['vecino', 'u-ana', CONDO, 'Ana García', false]);
        await page.waitFor(`typeof SISDEL !== 'undefined' && !!SISDEL.getSession()`, 'el portal cargado');
        equal('se anota el uso en el servidor', (await live('u-ana'))[0].uses, 1);
        await logout();
        await tap('easyBtn');
        await page.waitFor(at('vecino.html'), 'el portal otra vez');
        equal('y entra las veces que haga falta', (await live('u-ana'))[0].uses, 2);

        console.log('\nQuitarlo del equipo');
        await logout();
        page.dialogs.length = 0;
        await tap('easyForget');
        await page.waitFor(`!${shown('easyBox')}`, 'que se quite el boton');
        const d2 = (await devices()).filter((d) => d.userId === 'u-ana');
        equal('pregunta antes, el equipo lo olvida y el servidor lo anula', [/Quitar el ingreso fácil/.test(page.dialogs[0] || ''), await hint(), d2.length, d2[0].revokedBy, await page.evaluate(shown('easyForget'))], [true, null, 1, 'usuario', false]);

        console.log('\nLa X (ahora no) y "No, gracias"');
        await typeCode('VA101');
        await page.waitFor(shown('modalEasy'), 'la pregunta otra vez');
        await tap('easyAskClose');
        await page.waitFor(at('vecino.html'), 'el portal tras cerrar con la X');
        equal('la X no activa nada ni lo descarta', [await hint(), await declined()], [null, false]);
        await logout();
        await typeCode('VA101');
        await page.waitFor(shown('modalEasy'), 'la pregunta en el siguiente ingreso');
        record('con la X, vuelve a preguntar en el siguiente ingreso', true);
        await tap('easyAskNo');
        await page.waitFor(at('vecino.html'), 'el portal tras "No, gracias"');
        equal('"No, gracias" queda anotado en el equipo', [await hint(), await declined()], [null, true]);
        await logout();
        equal('y la pantalla de ingreso ofrece pedirlo despues', [await page.evaluate(shown('easyOffer')), await text('easyOffer')], [true, 'Entrar más fácil la próxima vez']);
        await typeCode('VA101');
        await page.waitFor(`${at('vecino.html')} || ${shown('modalEasy')}`, 'entrar sin la pregunta');
        equal('despues de "No, gracias" ya no pregunta: entra directo', await page.evaluate(at('vecino.html')), true);
        await logout();
        await tap('easyOffer');
        await sleep(100);
        equal('al pedirlo, se vuelve a preguntar la proxima vez', [await declined(), await page.evaluate(shown('easyOffer')), await page.evaluate(`document.activeElement.id`)], [false, false, 'accessCode']);

        console.log('\nEl Face ID falla: el vecino puede pedir que se recuerde su ingreso');
        await page.send('WebAuthn.setUserVerified', { authenticatorId: phone, isUserVerified: false });
        await typeCode('VA101');
        await page.waitFor(shown('modalEasy'), 'la pregunta');
        await tap('easyAskYes');
        await page.waitFor(shown('easyAskError'), 'el aviso de que no se activo');
        await page.waitFor(`!document.getElementById('easyAskYes').disabled`, 'los botones otra vez');
        equal('dice por que no se activo y deja intentar de nuevo, recordar el ingreso o seguir sin activar', [/No se activó/.test(await text('easyAskError')), /Contraseñas de iCloud/.test(await text('easyAskError')), await text('easyAskYes'), await page.evaluate(shown('easyAskAlt')), await text('easyAskAlt'), await text('easyAskNo'), await page.evaluate(`location.pathname.endsWith('/index.html')`), await hint()], [true, true, 'Intentar de nuevo', true, 'Mejor recordar mi ingreso en este equipo', 'Continuar sin activar', true, null]);
        await tap('easyAskAlt');
        equal('la otra opcion avisa del riesgo y de cuando se desactiva', [/recuerde su ingreso/.test(await text('easyAskText')), /quien lo tenga en la mano podrá entrar como usted/.test(await text('easyAskSmall')), /90 días/.test(await text('easyAskSmall')), await text('easyAskYes'), await page.evaluate(shown('easyAskAlt'))], [true, true, true, 'Sí, recordar en este equipo', false]);
        await tap('easyAskYes');
        await page.waitFor(at('vecino.html'), 'el portal tras recordar el ingreso');
        const h2 = await hint();
        equal('el equipo guarda una clave al azar (no la clave de acceso)', [h2.kind, /^[A-Za-z0-9_-]{43}$/.test(h2.key), h2.name, /VA101/i.test(await stored())], ['recordado', true, 'Ana García', false]);
        const d3 = await live('u-ana');
        equal('y el servidor solo su huella', [d3.length, d3[0].kind, JSON.stringify(d3).includes(h2.key)], [1, 'recordado', false]);
        await logout();
        equal('la pantalla de ingreso lo dice', [await text('easyBtnText'), await text('easyNote'), await text('easyName')], ['Entrar sin escribir la clave', 'Este equipo recuerda su ingreso.', 'Ana García']);
        await tap('easyBtn');
        await page.waitFor(at('vecino.html'), 'el portal con el ingreso recordado');
        equal('entra con un toque', [(await session()).userId, 'code' in (await session())], ['u-ana', false]);

        console.log('\nUn equipo que el servidor ya no reconoce (por ejemplo, le cambiaron la clave)');
        for (const d of await live('u-ana')) await db.doc(`condominios/${CONDO}/ingreso_dispositivos/${d.id}`).update({ revokedAt: new Date().toISOString(), revokedBy: 'clave' });
        await logout();
        await tap('easyBtn');
        await page.waitFor(`!${shown('easyBox')}`, 'que se quite el boton');
        await sleep(200);
        equal('no entra, el boton se quita solo y queda el formulario de la clave', [await page.evaluate(`location.pathname.endsWith('/index.html')`), await hint(), await page.evaluate(`document.activeElement.id`), await page.evaluate(`!!sessionStorage.getItem('sisdel_session')`)], [true, null, 'accessCode', false]);

        console.log('\nEl guardia: solo con Face ID o huella');
        await page.send('WebAuthn.setUserVerified', { authenticatorId: phone, isUserVerified: true });
        // Otro telefono: el del guardia no tiene la llave (ya anulada) de Ana. Con dos llaves de garita.app en un mismo telefono, el
        // telefono deja elegir a la persona; el Chrome sin ventana elegiria cualquiera
        await page.send('WebAuthn.clearCredentials', { authenticatorId: phone });
        await typeCode('vp103');
        await page.waitFor(shown('modalEasy'), 'la pregunta al guardia');
        equal('al guardia se le ofrece el Face ID', [/Face ID/.test(await text('easyAskText')), await page.evaluate(shown('easyAskAlt'))], [true, false]);
        await tap('easyAskYes');
        await page.waitFor(at('garita.html'), 'la Central de Monitoreo');
        await logout();
        await tap('easyBtn');
        await page.waitFor(at('garita.html'), 'la Central de Monitoreo con el Face ID');
        const guardDevices = (await devices()).filter((d) => d.role === 'policia' && !d.revokedAt);
        equal('el guardia entra a su pantalla con el Face ID', [(await session()).role, guardDevices.length, guardDevices[0].kind, guardDevices[0].uses], ['policia', 1, 'biometria', 1]);
        await logout();
        await tap('easyForget');
        await page.waitFor(`!${shown('easyBox')}`, 'quitar el del guardia');
        // Un equipo sin Face ID ni huella
        await page.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: phone });
        await openLogin();
        await typeCode('vp103');
        await page.waitFor(`${at('garita.html')} || ${shown('modalEasy')}`, 'el ingreso del guardia sin Face ID');
        equal('en un equipo sin Face ID ni huella al guardia no se le pregunta nada (no puede recordar su ingreso)', [await page.evaluate(at('garita.html')), await hint()], [true, null]);
        await logout();
        await typeCode('VA101');
        await page.waitFor(shown('modalEasy'), 'la pregunta al vecino sin Face ID');
        equal('al vecino, en ese equipo, se le ofrece recordar su ingreso', [/recuerde su ingreso/.test(await text('easyAskText')), await text('easyAskYes'), await page.evaluate(shown('easyAskAlt'))], [true, 'Sí, recordar en este equipo', false]);
        await tap('easyAskClose');
        await page.waitFor(at('vecino.html'), 'el portal');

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
