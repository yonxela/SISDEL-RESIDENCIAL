// Prueba en un navegador de verdad (Chrome sin ventana, contra los emuladores) de la plantilla PROGRAMA SEGURIDAD (pedido del usuario el 2026-11-28):
// una usuaria de oficina (operadora) con SOLO lo que da la plantilla entra al Sistema Financiero y, en Residentes, ve unicamente los marbetes, los
// codigos del boton de panico y agregar placas; nada de mensajes, estado de cuenta, edicion, cuotas, visitas ni chat.
//   cd scripts && npm run seed && node test-programa-seguridad.mjs     (con los emuladores levantados; tambien en `npm run test:navegador`)
import { createRequire } from 'node:module';
import { connect, parseArgs } from './admin.mjs';
import { launch, sleep } from './chrome.mjs';

const require = createRequire(import.meta.url);
const P = require('../privilegios.js');
const args = parseArgs();
const BASE = String(args.url || 'http://127.0.0.1:5050').replace(/\/$/, '');
const CONDO = 'condo-villa-ferrer';
const db = connect('emulator');
const usersRef = db.collection(`condominios/${CONDO}/usuarios`);
const vehiclesRef = db.collection(`condominios/${CONDO}/vehiculos`);
const CODE = 'IVANNA01';

let passed = 0;
const failures = [];
function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
const equal = (name, actual, expected) => record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);

async function run() {
    // La usuaria: operadora con exactamente lo que da la plantilla (lo mismo que guarda "Aplicar esta plantilla a")
    const template = P.templateById('sys-programa-seguridad');
    const overrides = P.toOverrides('operador', P.templateKeys(template, 'operador'));
    await usersRef.doc('u-ivanna').set({ id: 'u-ivanna', condominioId: CONDO, name: 'Ivanna Gonzales', role: 'operador', phone: '55550000', casa: '', active: true, createdAt: new Date().toISOString(), privilegios: overrides, cargo: 'Programa seguridad' });
    await db.doc(`codigos/${CODE}`).set({ condominioId: CONDO, userId: 'u-ivanna', role: 'operador', createdAt: new Date().toISOString() });
    const before = (await vehiclesRef.where('userId', '==', 'u-ana').get()).size;

    const { newPage, close } = await launch(args.chrome);
    try {
        const page = await newPage({ stepTimeoutMs: 120000 });
        await page.login(BASE, CODE);
        await page.waitFor(`location.pathname.endsWith('/finanzas.html')`, 'la pagina de Finanzas (su pagina de inicio)', 60000);
        await page.waitFor(`(() => { const f = document.querySelector('#frameBox iframe'); return !!f && !f.classList.contains('pendiente') && !!f.contentWindow.document.getElementById('residents-table-body'); })()`, 'OIKOS abierto', 60000);
        await sleep(2500);
        const oikos = (js) => page.evaluate(`(async () => { const w = document.querySelector('#frameBox iframe').contentWindow; return w.eval(${JSON.stringify(js)}); })()`);
        const VIS = `const vis = (e) => !!e && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';`;

        console.log('\nPROGRAMA SEGURIDAD: lo que ve en Finanzas');
        await oikos(`navigate('residents')`);
        await page.waitFor(`document.querySelector('#frameBox iframe').contentWindow.document.querySelectorAll('#residents-table-body tr').length > 0`, 'la lista de residentes', 30000);
        const nav = await oikos(`(() => { ${VIS} return Array.from(document.querySelectorAll('#oikos-sidebar [onclick^="navigate("]')).filter(vis).map((b) => b.getAttribute('onclick')); })()`);
        record('el menu de Finanzas ofrece Residentes y no ofrece Contabilidad, Bancos, Configuracion ni Chats', nav.includes("navigate('residents')") && !nav.some((n) => /accounting|bank|config|settings|chat/i.test(n)), JSON.stringify(nav));
        const row = await oikos(`(() => { ${VIS}
            const id = 'u-ana';
            const btns = (menu) => Array.from(document.querySelectorAll('#' + menu + ' button')).filter(vis).map((b) => b.textContent.trim().replace(/\\s+/g, ' '));
            const rowEl = document.querySelector('#menu-' + id).closest('tr');
            const fav = rowEl.querySelector('button.drop-btn[title="Estado de cuenta y mensajes"]');
            const edit = rowEl.querySelector('button[onclick^="editResident("]');
            return { mas: btns('menu-' + id), fav: vis(fav), edit: vis(edit), reminders: vis(document.querySelector('#view-residents button[onclick="openReminders()"]')) };
        })()`);
        equal('en "Mas opciones" solo estan Generar marbete y Generar codigo boton de panico (sin Gestionar visita, cuotas, finiquitar ni eliminar)', row.mas, ['Generar marbete', 'Generar código botón de pánico']);
        record('el menu de estado de cuenta y mensajes no sale, ni el lapiz de editar, ni el boton Mensajes', !row.fav && !row.edit && !row.reminders, JSON.stringify(row));
        // Sin la columna Saldo ni la marca MORA, y sin el orden por morosidad (pedido del usuario el 2026-11-30)
        const bal = await oikos(`(() => { ${VIS}
            const heads = Array.from(document.querySelectorAll('#view-residents thead th')).filter(vis).map((th) => th.textContent.trim());
            const cells = Array.from(document.querySelectorAll('#residents-table-body td:nth-child(6)')).filter(vis).length;
            const money = Array.from(document.querySelectorAll('#residents-table-body tr')).some((tr) => vis(tr) && /Q\s?-?[\d,]+\.\d\d/.test(tr.innerText));
            const mora = Array.from(document.querySelectorAll('#residents-table-body .resident-mora')).filter(vis).length;
            const orders = Array.from(document.querySelectorAll('#res-order option')).map((o) => o.value);
            return { heads, cells, money, mora, orders };
        })()`);
        record('la lista de residentes no muestra la columna Saldo ni ningun monto, ni la marca MORA', !bal.heads.some((h) => /saldo/i.test(h)) && bal.cells === 0 && !bal.money && bal.mora === 0, JSON.stringify(bal));
        record('y no se puede ordenar por "Mayor morosidad" (el orden diria quien debe mas)', !bal.orders.includes('debt') && bal.orders.includes('name'), JSON.stringify(bal.orders));

        console.log('\nPROGRAMA SEGURIDAD: marbetes');
        await oikos(`openMarbete('u-ana')`);
        await page.waitFor(`document.querySelector('#frameBox iframe').contentWindow.document.querySelectorAll('#mbm-body .mbc .mbc-qr svg').length === 2`, 'los dos marbetes de Ana con su QR', 30000);
        const mb = await oikos(`(() => { ${VIS} return { print: vis(document.getElementById('mbm-print')), pdf: vis(document.getElementById('mbm-pdf')), wa: vis(document.getElementById('mbm-wa')), add: vis(document.getElementById('mbm-add')) }; })()`);
        record('la ventana trae Imprimir, Descargar PDF y Enviar por WhatsApp, y el formulario para agregar una placa', mb.print && mb.pdf && mb.wa && mb.add, JSON.stringify(mb));
        await oikos(`(() => { document.getElementById('mbm-veh-plate').value = 'p-777new'; document.getElementById('mbm-veh-brand').value = 'Mazda'; document.getElementById('mbm-veh-model').value = 'CX-5'; document.getElementById('mbm-veh-color').value = 'Rojo'; return marbeteAddVehicle(); })()`);
        await page.waitFor(`document.querySelector('#frameBox iframe').contentWindow.document.querySelectorAll('#mbm-body .mbc .mbc-qr svg').length === 3`, 'el tercer marbete (el vehiculo nuevo)', 30000);
        const after = (await vehiclesRef.where('userId', '==', 'u-ana').get()).docs.map((d) => d.data());
        const nuevo = after.find((v) => v.plate === 'P777NEW') || after.find((v) => /777NEW/.test(v.plateNorm || '')) || {};
        record('agregar la placa desde la ventana registra el vehiculo del vecino con su marca, modelo, color y marbete, sin abrir la ficha', after.length === before + 1 && /MAZDA|Mazda/i.test(nuevo.brand || '') && nuevo.model === 'CX-5' && nuevo.color === 'Rojo' && !!nuevo.marbeteCode && nuevo.userId === 'u-ana', JSON.stringify(nuevo));
        equal('el formulario se limpia', await oikos(`document.getElementById('mbm-veh-plate').value`), '');
        await oikos(`(() => { document.getElementById('mbm-veh-plate').value = 'P-777NEW'; return marbeteAddVehicle(); })()`);
        equal('la misma placa dos veces en el vecino no se registra', (await vehiclesRef.where('userId', '==', 'u-ana').get()).size, before + 1);
        await oikos(`closeModal('modal-marbete')`);

        console.log('\nPROGRAMA SEGURIDAD: codigo del boton de panico');
        await oikos(`openPanicQr('u-ana')`);
        await page.waitFor(`document.querySelector('#frameBox iframe').contentWindow.document.querySelector('#pqm-body svg, #pqm-body .pqm-card') !== null || document.querySelector('#frameBox iframe').contentWindow.document.getElementById('pqm-body').innerHTML.length > 200`, 'la tarjeta del boton de panico', 30000);
        const pq = await oikos(`(() => { ${VIS} return { open: !document.getElementById('modal-panico-qr').classList.contains('hidden-section'), print: vis(document.getElementById('pqm-print')), pdf: vis(document.getElementById('pqm-pdf')), wa: vis(document.getElementById('pqm-wa')), copy: vis(document.getElementById('pqm-copy')), delivery: vis(document.getElementById('pqm-delivery')) }; })()`);
        record('la ventana del codigo del boton de panico abre con Copiar enlace, Imprimir, Descargar PDF y Enviar por WhatsApp', pq.open && pq.print && pq.pdf && pq.wa && pq.copy, JSON.stringify(pq));
        record('y no ofrece entregar la clave (necesita ver las claves de acceso, que ella no tiene)', pq.delivery === false, JSON.stringify(pq));
        await oikos(`closeModal('modal-panico-qr')`);

        console.log('\nPROGRAMA SEGURIDAD: lo que no puede hacer (las reglas lo rechazan aunque se fuerce desde la consola)');
        const ana = (await vehiclesRef.where('userId', '==', 'u-ana').get()).docs.find((d) => !/777NEW/.test(d.data().plateNorm || d.data().plate || ''));
        const anaBefore = ana.data();
        const forced = await oikos(`(async () => { const b = window.parent.sisdelResidentVehicles; const out = { can: b.can, visit: !!window.parent.sisdelResidentVisits };
            out.edit = await b.update(${JSON.stringify(ana.id)}, { plate: 'HACK123', brand: 'X', model: 'X', color: 'X' });
            out.remove = await b.remove(${JSON.stringify(ana.id)});
            return out; })()`);
        equal('el puente le deja registrar vehiculos pero no editarlos ni quitarlos, y no hay puente de visitas', [forced.can.create, forced.can.edit, forced.can.remove, forced.visit], [true, false, false, false]);
        record('y si se fuerza editar o quitar un vehiculo, las reglas lo rechazan y el vehiculo queda igual', forced.edit === false && forced.remove === false && (await vehiclesRef.doc(ana.id).get()).exists && (await vehiclesRef.doc(ana.id).get()).data().plate === anaBefore.plate, JSON.stringify(forced));
        // El unico "error" esperado es el rechazo de las reglas al quitar a la fuerza un vehiculo (lo registra la consola, ya lo comprobamos arriba)
        const unexpected = page.errors.filter((e) => !/deleteVehicle error: FirebaseError: PERMISSION_DENIED/.test(e));
        record('sin errores de JavaScript en la pagina (salvo el rechazo esperado de las reglas al forzar quitar un vehiculo)', unexpected.length === 0, JSON.stringify([...new Set(unexpected)].slice(0, 4)));
    } finally {
        await close();
        for (const d of (await vehiclesRef.where('userId', '==', 'u-ana').get()).docs) { if (/777NEW/.test(d.data().plateNorm || d.data().plate || '')) await d.ref.delete(); }
        await usersRef.doc('u-ivanna').delete();
        await db.doc(`codigos/${CODE}`).delete();
    }
}

try { await run(); } catch (error) { failures.push('la prueba se detuvo'); console.log(`  FALLA la prueba se detuvo: ${error.message}`); }
console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
