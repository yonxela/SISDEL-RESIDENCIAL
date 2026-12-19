// Prueba en Chrome de verdad de la RESPUESTA DEL ENCARGADO DE LA CENTRAL a la prueba "todo sin novedad" del vecino (pedido del usuario
// el 2026-12-18): la Central de Monitoreo ve dos botones en la prueba en verde ("Confirmar: recibido correctamente" e "Informar: no
// llegaron las coordenadas"), la respuesta queda en la alerta con quien la dio y el vecino la ve en su pantalla. Contra los emuladores
// (antes: npm run seed). Uso: node test-prueba-respuesta-navegador.mjs   (como test-audio-navegador.mjs: necesita Chrome; con
// puertos propios, --url=http://localhost:5050 y SISDEL_EMU_PUERTOS)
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
const alerts = () => db.collection(`condominios/${CONDO}/alertas_panico`);
// La prueba mas reciente de Ana (la ultima que se creo)
const latestDrill = async () => {
    const snap = await alerts().where('userId', '==', 'u-ana').get();
    const list = snap.docs.map((d) => ({ ...d.data(), id: d.id })).filter((a) => a.simulacro === true).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return list[0] || null;
};
const created = [];

await db.doc(`condominios/${CONDO}/rondas_config/general`).set({ neighbor_panic_enabled: true }, { merge: true });
const { newPage, close } = await launch(args.chrome, ['--autoplay-policy=no-user-gesture-required']);
try {
    console.log('\nLa Central confirma que la prueba llego bien');
    const garita = await newPage({ stepTimeoutMs: 120000 });
    await garita.login(BASE, 'VP103');
    await garita.goto(`${BASE}/garita.html`);
    await waitFor('la Central de Monitoreo abre con el aviso de panico', () => garita.evaluate(`typeof SisdelPanico !== 'undefined' && !!document.querySelector('.pan-bar')`));

    const vecino = await newPage({ stepTimeoutMs: 120000 });
    await vecino.send('Browser.grantPermissions', { permissions: ['geolocation'], origin: BASE }).catch(() => {});
    await vecino.send('Emulation.setGeolocationOverride', { latitude: 14.542, longitude: -90.453, accuracy: 15 });
    await vecino.login(BASE, 'VA101');
    await waitFor('el portal del vecino abre con el boton de panico listo', () => vecino.evaluate(`!!document.getElementById('btnPanicDrill') && getComputedStyle(document.getElementById('panicCard')).display !== 'none'`));
    await sleep(1500);
    await vecino.evaluate(`(() => { document.querySelectorAll('.modal-overlay').forEach((m) => { m.style.display = 'none'; }); window.confirm = () => true; document.getElementById('btnPanicDrill').click(); })()`);
    await waitFor('el vecino envia la prueba "todo sin novedad"', () => vecino.evaluate(`/PRUEBA ENVIADA|TODO SIN NOVEDAD/.test(document.getElementById('panicStatus').innerText)`));
    const drill1 = await waitFor('la prueba queda guardada con sus coordenadas', async () => { const a = await latestDrill(); return a && typeof a.lat === 'number' ? a : null; });
    if (drill1) created.push(drill1.id);

    await waitFor('la Central ve la prueba en verde con los dos botones de respuesta', () => garita.evaluate(`!!document.querySelector('.pan-item.drill [data-reply="recibida"]') && !!document.querySelector('.pan-item.drill [data-reply="sin_coordenadas"]')`));
    equal('los botones dicen lo que se pidio', await garita.evaluate(`[document.querySelector('[data-reply="recibida"]').textContent, document.querySelector('[data-reply="sin_coordenadas"]').textContent]`),
        ['Confirmar: recibido correctamente', 'Informar: no llegaron las coordenadas']);
    equal('arriba de "Ver ubicación", el chequesito verde de "Coordenadas recibidas" con la precision', await garita.evaluate(`(() => { const loc = document.querySelector('.pan-item.drill .pan-loc'); const mark = loc.querySelector('.pan-loc-mark'); const link = loc.querySelector('a'); return [loc.classList.contains('ok'), /Coordenadas recibidas \\(±15 m\\)/.test(mark.innerText), getComputedStyle(mark.querySelector('svg')).stroke, !!link && link.textContent === 'Ver ubicación', mark.getBoundingClientRect().bottom <= link.getBoundingClientRect().top + 1]; })()`), [true, true, 'rgb(22, 163, 74)', true, true]);
    equal('con coordenadas, "recibido correctamente" esta habilitado y "no llegaron" no late', await garita.evaluate(`[document.querySelector('[data-reply="recibida"]').disabled, document.querySelector('[data-reply="sin_coordenadas"]').classList.contains('attn')]`), [false, false]);
    await waitFor('el vecino ve que esperan la respuesta del encargado (la prueba ya funciona sin ella)', () => vecino.evaluate(`/Esperando la respuesta del encargado de la Central/.test(document.getElementById('panicStatus').innerText) && /TODO SIN NOVEDAD/.test(document.getElementById('panicStatus').innerText)`), 30000);

    // Informar "no llegaron" cuando SI traia coordenadas pregunta antes (un error del encargado confundiria al vecino): primero se dice que no
    await garita.evaluate(`window.__confirmMsg = null; window.confirm = (m) => { window.__confirmMsg = m; return false; }; document.querySelector('[data-reply="sin_coordenadas"]').click();`);
    await sleep(900);
    equal('la prueba trae coordenadas: pregunta antes de informar que no llegaron', await garita.evaluate(`/SÍ trae coordenadas/.test(window.__confirmMsg || '')`), true);
    equal('y al decir que no, no se escribe nada', (await alerts().doc(drill1.id).get()).data().centralReply, undefined);
    await garita.evaluate(`window.confirm = () => true;`);

    await garita.evaluate(`document.querySelector('[data-reply="recibida"]').click()`);
    const replied = await waitFor('la respuesta queda en la alerta: recibida, con quien la dio y la hora', async () => {
        const r = (await alerts().doc(drill1.id).get()).data().centralReply;
        return r && r.kind === 'recibida' && r.byId && r.byName && r.at ? r : null;
    });
    equal('la dio el guardia de la Central', replied && replied.byId, 'u-pedro');
    // El aviso en el telefono (2026-12-18): grande y llamativo, "SU MENSAJE FUE RECIBIDO CON ÉXITO" y nada mas, 30 segundos
    const shownAt = await waitFor('el vecino ve en grande y en verde: SU MENSAJE FUE RECIBIDO CON ÉXITO', () => vecino.evaluate(`(() => { const n = document.querySelector('#panicStatus .pp-notice[data-reply="recibida"]'); return n && getComputedStyle(document.getElementById('panicStatus')).display !== 'none' && n.innerText.trim() === 'SU MENSAJE FUE RECIBIDO CON ÉXITO' ? Date.now() : null; })()`), 30000);
    equal('el aviso es grande (letra de 25 px o mas) y en negrita, sin el resultado punto por punto', await vecino.evaluate(`(() => { const t = document.querySelector('.pp-notice-title'); const cs = getComputedStyle(t); return [parseFloat(cs.fontSize) >= 25, Number(cs.fontWeight) >= 800, !document.querySelector('#panicStatus .pp-rows')]; })()`), [true, true, true]);
    equal('la Central ve el boton confirmado y quien respondio', await garita.evaluate(`(() => { const t = document.querySelector('.pan-item.drill').innerText; return [document.querySelector('[data-reply="recibida"]').textContent, /Su respuesta al vecino/.test(t), /recibida correctamente/.test(t)]; })()`),
        ['Confirmado al vecino', true, true]);
    // A los 30 segundos el aviso desaparece solo y vuelve el portal de siempre
    await sleep(20000);
    equal('a los 20 segundos el aviso sigue a la vista', await vecino.evaluate(`!!document.querySelector('#panicStatus .pp-notice') && getComputedStyle(document.getElementById('panicStatus')).display !== 'none'`), true);
    const goneAt = await waitFor('a los 30 segundos el aviso desaparece solo', () => vecino.evaluate(`getComputedStyle(document.getElementById('panicStatus')).display === 'none' ? Date.now() : null`), 30000);
    const shown = shownAt && goneAt ? Math.round((goneAt - shownAt) / 1000) : -1;
    equal('estuvo unos 30 segundos (entre 27 y 36)', shown >= 27 && shown <= 36, true);
    equal('y vuelve el portal de siempre (la bienvenida a la vista)', await vecino.evaluate(`!document.body.classList.contains('vec-alert-open')`), true);
    // La pantalla de la Central cierra sola la prueba 1 minuto despues de la respuesta (sin respuesta, a los 5 minutos)
    const t0 = Date.now() - 30000;
    await waitFor('1 minuto despues de la respuesta, la Central cierra sola la prueba', async () => (await alerts().doc(drill1.id).get()).data().status === 'RESOLVED', 100000);
    const secs = Math.round((Date.now() - t0) / 1000);
    equal('y no antes de tiempo (cerro entre 40 y 95 segundos despues de responder)', secs >= 40 && secs <= 95, true);
    equal('cerrada por la Central, la prueba ya no vuelve a aparecer en el telefono', await vecino.evaluate(`getComputedStyle(document.getElementById('panicStatus')).display === 'none'`), true);

    console.log('\nLa Central informa que NO llegaron las coordenadas');
    // Una prueba que salio sin ubicacion (el telefono tenia el GPS apagado): se crea como la del vecino, sin coordenadas
    const ref = alerts().doc();
    created.push(ref.id);
    await ref.set({ id: ref.id, condominioId: CONDO, source: 'vecino', userId: 'u-ana', userName: 'Ana García', casa: 'Casa 12', phone: '5555-5678', lat: null, lng: null, status: 'ACTIVE', simulacro: true, createdAt: new Date().toISOString() });
    await vecino.goto(`${BASE}/vecino.html`);
    await waitFor('el vecino ve su prueba sin ubicacion', () => vecino.evaluate(`/La prueba salió sin su ubicación/.test(document.getElementById('panicStatus').innerText)`), 30000);
    await waitFor('la Central la ve y "Informar: no llegaron las coordenadas" late (la prueba salio sin GPS)', () => garita.evaluate(`!!document.querySelector('[data-reply="sin_coordenadas"].attn')`));
    equal('sin coordenadas no se puede confirmar como correcta: el boton esta apagado y dice por que', await garita.evaluate(`(() => { const b = document.querySelector('[data-reply="recibida"]'); return [b.disabled, /SIN coordenadas/.test(b.title)]; })()`), [true, true]);
    // Arriba de "Ver ubicacion" (2026-12-18): X roja si no llegaron las coordenadas (y no hay "Ver ubicacion")
    equal('la Central ve la X roja de "Sin coordenadas" y no hay "Ver ubicación"', await garita.evaluate(`(() => { const it = document.querySelector('.pan-item.drill'); const loc = it.querySelector('.pan-loc'); return [loc.classList.contains('no'), /Sin coordenadas/i.test(loc.innerText), getComputedStyle(loc.querySelector('svg')).stroke, !loc.querySelector('a')]; })()`), [true, true, 'rgb(220, 38, 38)', true]);
    await garita.evaluate(`window.__confirmMsg = null; window.confirm = (m) => { window.__confirmMsg = m; return true; }; document.querySelector('[data-reply="sin_coordenadas"]').click();`);
    const noCoords = await waitFor('la respuesta "sin coordenadas" queda en la alerta', async () => {
        const r = (await alerts().doc(ref.id).get()).data().centralReply;
        return r && r.kind === 'sin_coordenadas' ? r : null;
    });
    equal('sin coordenadas no pregunta (es lo que ve la Central)', await garita.evaluate(`window.__confirmMsg`), null);
    equal('responder tambien la dejo recibida por la Central', (await alerts().doc(ref.id).get()).data().status, 'ATTENDED');
    await waitFor('el vecino ve en grande y en rojo que NO se recibio su ubicacion y que hacer', () => vecino.evaluate(`(() => { const n = document.querySelector('#panicStatus .pp-notice.fail[data-reply="sin_coordenadas"]'); return !!n && /NO SE RECIBIÓ SU UBICACIÓN/.test(n.innerText) && /repita la prueba/.test(n.innerText); })()`), 30000);
    equal('la respuesta trae quien y cuando', !!(noCoords && noCoords.byName && noCoords.at), true);

    // Una alerta DE VERDAD tambien lo dice (aqui sin coordenadas): la X roja en la alerta roja
    const real = alerts().doc();
    created.push(real.id);
    await real.set({ id: real.id, condominioId: CONDO, source: 'vecino', userId: 'u-ana', userName: 'Ana García', casa: 'Casa 12', phone: '5555-5678', lat: null, lng: null, status: 'ACTIVE', createdAt: new Date().toISOString() });
    await waitFor('una alerta de verdad sin coordenadas muestra la X roja', () => garita.evaluate(`(() => { const it = [...document.querySelectorAll('.pan-item:not(.drill)')].find((x) => x.querySelector('[data-attend="${real.id}"]')); return !!it && !!it.querySelector('.pan-loc.no') && /Sin coordenadas/i.test(it.innerText); })()`));
    await real.update({ lat: 14.54, lng: -90.45, accuracy: 8 });
    await waitFor('y con coordenadas, el chequesito verde con "Ver ubicación"', () => garita.evaluate(`(() => { const it = [...document.querySelectorAll('.pan-item:not(.drill)')].find((x) => x.querySelector('[data-attend="${real.id}"]')); return !!it && !!it.querySelector('.pan-loc.ok a') && /Coordenadas recibidas \\(±8 m\\)/.test(it.innerText); })()`));
    await real.update({ status: 'RESOLVED', resolvedAt: new Date().toISOString() });
    equal('sin errores en las paginas (Central y telefono del vecino)', [...garita.errors, ...vecino.errors].filter((e) => !/favicon|manifest/i.test(e)).slice(0, 3), []);
} finally {
    for (const id of created) await alerts().doc(id).delete().catch(() => {});
    await close();
}
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
