// Pruebas del QR de panico por vecino, sin emuladores:
//  1. panico-qr.js: el enlace del QR, la lista de vecinos, el QR (con la libreria de vendor/), las tarjetas, la hoja y el PDF.
//  2. functions/src/panico-qr.js (linkPanicDevice y panicDevice) con una base de datos simulada en memoria: vincular el
//     telefono con el codigo del vecino, enviar la alerta, verla, cancelarla, desvincular, y que un extrano no pueda nada.
//  3. La entrega de la clave con el QR (panicCodeDelivery y panicCodeReveal): la oficina la activa y el vecino la ve una sola vez.
// Las mismas funciones corren contra los emuladores en test-emulator.mjs (seccion "QR de panico").
// Uso: node test-panico-qr.mjs (tambien corre con npm test).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// Las funciones registran cada intento con el logger de Firebase; aqui se silencia para leer la salida
const writeOut = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => (/^\{"[\s\S]*"severity"/.test(String(chunk)) ? true : writeOut(chunk, ...rest));

let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, value) => equal(name, !!value, true);

const Q = require('../panico-qr.js');
const qrcode = require('../vendor/qrcode-generator-1.4.4.js');
const P_ITEM = (key) => !!require('../privilegios.js').itemOf(key);

console.log('\nEl enlace del QR');
{
    const url = Q.panicUrl('https://garita.app', 'condo-villa-ferrer', 'u-ana');
    equal('el QR lleva solo el condominio y el vecino', url, 'https://garita.app/panico.html?c=condo-villa-ferrer&v=u-ana');
    equal('panico.html lee el condominio y el vecino del enlace', Q.parsePanicQuery(new URL(url).search), { c: 'condo-villa-ferrer', v: 'u-ana' });
    equal('un enlace sin vecino, con rutas o con identificadores raros no es un QR valido', [Q.parsePanicQuery('?c=abc'), Q.parsePanicQuery('?c=a/b&v=x'), Q.parsePanicQuery('?c=..&v=x'), Q.parsePanicQuery(`?c=${'a'.repeat(65)}&v=x`), Q.parsePanicQuery('')], [null, null, null, null, null]);
    equal('las tarjetas apuntan a garita.app (tambien impresas desde el espejo de Firebase) y, en desarrollo, a la maquina local', [
        Q.publicOrigin({ hostname: 'garita.app', origin: 'https://garita.app' }),
        Q.publicOrigin({ hostname: 'sisdel-datacenter.web.app', origin: 'https://sisdel-datacenter.web.app' }),
        Q.publicOrigin({ hostname: 'localhost', origin: 'http://localhost:5050' })
    ], ['https://garita.app', 'https://garita.app', 'http://localhost:5050']);
    equal('las funciones: en la nube, y en la maquina local los emuladores (salvo que se pida la nube)', [
        Q.functionUrl({ hostname: 'garita.app' }, 'panicDevice'),
        Q.functionUrl({ hostname: '127.0.0.1' }, 'panicDevice'),
        Q.functionUrl({ hostname: 'localhost' }, 'panicDevice', true)
    ], ['https://us-central1-sisdel-datacenter.cloudfunctions.net/panicDevice', 'http://127.0.0.1:5001/sisdel-datacenter/us-central1/panicDevice', 'https://us-central1-sisdel-datacenter.cloudfunctions.net/panicDevice']);
    equal('el QR nunca lleva el codigo de acceso: solo los parametros c (condominio) y v (vecino)', [Q.panicUrl.length, [...new URL(url).searchParams.keys()]], [3, ['c', 'v']]);
}

console.log('\nLlamar al servidor sin el SDK de Firebase (protocolo de las funciones callable)');
{
    const calls = [];
    const fakeFetch = (reply, status = 200) => async (url, init) => { calls.push({ url, init }); return { ok: status < 400, status, json: async () => { if (reply === 'nojson') throw new Error('x'); return reply; } }; };
    const r = await Q.callFunction('https://x/f', { a: 1 }, fakeFetch({ result: { ok: true } }));
    equal('manda POST { data } en JSON y devuelve result', [r, calls[0].init.method, JSON.parse(calls[0].init.body), calls[0].init.headers['Content-Type']], [{ ok: true }, 'POST', { data: { a: 1 } }, 'application/json']);
    const err = async (p) => { try { await p; return 'sin error'; } catch (e) { return e.message; } };
    equal('un error del servidor se lanza con su mensaje; una respuesta rara, con el estado HTTP', [
        await err(Q.callFunction('https://x/f', {}, fakeFetch({ error: { message: 'Acción no válida', status: 'INVALID_ARGUMENT' } }, 400))),
        await err(Q.callFunction('https://x/f', {}, fakeFetch('nojson', 502)))
    ], ['Acción no válida', 'HTTP 502']);
    equal('lo que el telefono recuerda de cada QR va por condominio y vecino', Q.storageKey('c1', 'u1'), 'sisdel_panico_qr_c1_u1');
}

console.log('\nVecinos y tarjetas');
{
    const users = [
        { id: 'u3', role: 'vecino', name: 'Carla', casa: 'A10', fase: '2' },
        { id: 'u1', role: 'vecino', name: 'Ana', casa: 'A2', fase: '1' },
        { id: 'u2', role: 'vecino', name: 'Beto', casa: 'A2', fase: '' },
        { id: 'u4', role: 'policia', name: 'Guardia', casa: '' },
        { id: 'u5', role: 'vecino', name: 'De baja', casa: 'B1', active: false },
        { id: 'mal/id', role: 'vecino', name: 'Raro', casa: 'C1' }
    ];
    const list = Q.neighbors(users);
    equal('solo vecinos activos, por lote en orden natural (A2 antes que A10) y por nombre', list.map((u) => u.id), ['u1', 'u2', 'u3']);
    equal('las fases que existen (sin fase al final)', Q.fases(list), ['1', '2', '']);
    equal('imprimir todos, una fase, sin fase o los elegidos (uno solo es elegir uno)', [
        Q.select(list, {}).map((u) => u.id), Q.select(list, { mode: 'fase', fase: '2' }).map((u) => u.id),
        Q.select(list, { mode: 'fase', fase: '' }).map((u) => u.id), Q.select(list, { mode: 'picked', ids: ['u3'] }).map((u) => u.id)
    ], [['u1', 'u2', 'u3'], ['u3'], ['u2'], ['u3']]);
    equal('"Lote 12" bajo el QR; si la casa ya dice Casa o Lote, se deja igual', [Q.unitLabel('12'), Q.unitLabel('A-12'), Q.unitLabel('Casa 12'), Q.unitLabel('lote 45'), Q.unitLabel('  '), Q.unitLabel(null)], ['Lote 12', 'Lote A-12', 'Casa 12', 'lote 45', '', '']);
    const cards = Q.cardsFor(list, 'https://garita.app', 'c1');
    equal('cada tarjeta trae su enlace, su lote y su nombre', cards[0], { id: 'u1', name: 'Ana', unit: 'Lote A2', fase: '1', url: 'https://garita.app/panico.html?c=c1&v=u1' });
}

console.log('\nEl QR (qrcode-generator 1.4.4 de vendor/, dibujado en el navegador)');
{
    const lib = read('vendor/qrcode-generator-1.4.4.js');
    yes('la libreria es la del paquete de npm (MIT) con su licencia, sin cambios', /Copyright \(c\) 2009 Kazuhiko Arase/.test(lib) && /Licensed under the MIT license/.test(lib) && sha256(lib) === '18ae399f81182bc9de916e9c77b195df20cc58d6f2d55a62b085a299f1bf1780');
    equal('panico-qr.js carga la libreria desde vendor/ (no desde otro sitio)', Q.QR_LIB, 'vendor/qrcode-generator-1.4.4.js');
    const url = Q.panicUrl('https://garita.app', 'AbCdEfGhIjKlMnOpQrSt', 'UvWxYz0123456789AbCd');
    const m = Q.qrMatrix(qrcode, url);
    equal('un enlace de 76 caracteres (ids de 20, como los de Firestore) da un QR de 45 x 45 modulos con correccion Q', [url.length, m.size], [76, 45]);
    // Los tres cuadros de las esquinas (deteccion): borde de 7 x 7 oscuro, anillo claro y centro de 3 x 3 oscuro
    const finder = (r0, c0) => [0, 6].every((i) => [...Array(7).keys()].every((j) => m.dark(r0 + i, c0 + j) && m.dark(r0 + j, c0 + i)))
        && [1, 5].every((i) => [1, 2, 3, 4, 5].every((j) => !m.dark(r0 + i, c0 + j))) && [2, 3, 4].every((i) => [2, 3, 4].every((j) => m.dark(r0 + i, c0 + j)));
    yes('el QR tiene sus tres cuadros de deteccion en las esquinas', finder(0, 0) && finder(0, m.size - 7) && finder(m.size - 7, 0));
    const runs = Q.qrRuns(m);
    let dark = 0;
    for (let r = 0; r < m.size; r++) for (let c = 0; c < m.size; c++) if (m.dark(r, c)) dark++;
    const covered = new Set();
    let overlap = false;
    runs.forEach((t) => { for (let i = 0; i < t.w; i++) { const k = `${t.y},${t.x + i}`; if (covered.has(k) || !m.dark(t.y, t.x + i)) overlap = true; covered.add(k); } });
    equal('los tramos cubren exactamente los modulos oscuros, sin encimarse', [covered.size, overlap], [dark, false]);
    const svg = Q.qrSvg(m);
    yes('el SVG lleva el margen blanco de 4 modulos y nitidez de modulo', svg.includes(`viewBox="0 0 ${m.size + 8} ${m.size + 8}"`) && svg.includes('shape-rendering="crispEdges"') && (svg.match(/M\d+ \d+h\d+v1h-\d+z/g) || []).length === runs.length);
    const short = Q.qrMatrix(qrcode, Q.panicUrl('https://garita.app', 'condo-villa-ferrer', 'u-ana'));
    yes('distintos vecinos tienen distintos QR', Q.qrSvg(short) !== Q.qrSvg(Q.qrMatrix(qrcode, Q.panicUrl('https://garita.app', 'condo-villa-ferrer', 'u-maria'))));
}

console.log('\nTarjetas, hojas y PDF');
{
    equal('tarjetas por hoja: chica (carro) 9 en carta y 12 en oficio; mediana (puerta) 4 en carta y 6 en oficio', [
        Q.layout('carta', 'chica').perPage, Q.layout('oficio', 'chica').perPage, Q.layout('carta', 'mediana').perPage, Q.layout('oficio', 'mediana').perPage
    ], [9, 12, 4, 6]);
    for (const p of ['carta', 'oficio']) for (const z of ['chica', 'mediana']) {
        const L = Q.layout(p, z);
        yes(`${p} / ${z}: las tarjetas caben en la hoja con su margen`, L.x0 >= Q.MARGIN - 0.01 && L.y0 >= Q.MARGIN - 0.01 && L.x0 * 2 + L.cols * L.size.w + (L.cols - 1) * Q.GAP <= L.paper.w + 0.01 && L.y0 * 2 + L.rows * L.size.h + (L.rows - 1) * Q.GAP <= L.paper.h + 0.01);
    }
    const lib = qrcode;
    const evil = { id: 'u1', name: '<img src=x onerror=alert(1)> Ñoño', unit: 'Lote <b>1</b>', url: 'https://garita.app/panico.html?c=c&v=u1' };
    const matrix = Q.qrMatrix(lib, evil.url);
    const html = Q.cardHtml(evil, 'chica', Q.qrSvg(matrix), 'Villa "Ferrer" & <Co>');
    yes('la tarjeta escapa el nombre, el lote y el condominio', !html.includes('<img') && !html.includes('<b>') && html.includes('&lt;img src=x onerror=alert(1)&gt; Ñoño') && html.includes('Villa &quot;Ferrer&quot; &amp; &lt;Co&gt;'));
    yes('la tarjeta lleva el icono del boton de panico (SVG, sin emojis), el QR, "Escanee en una emergencia", el lote y el nombre', html.includes('BOTÓN DE PÁNICO') && /<svg[^>]*aria-hidden="true"><circle/.test(html) && html.includes('class="pq-qr"') && html.includes('Escanee en una emergencia') && html.includes('pq-unit') && html.includes('pq-name') && !/[\u{1F300}-\u{1FAFF}]/u.test(html));
    const cards = Array.from({ length: 10 }, (_, i) => ({ ...evil, id: `u${i}`, svg: '<svg></svg>' }));
    const page = Q.printHtml(cards, { paper: 'carta', size: 'chica', condoName: 'X', title: 'qr' });
    equal('la impresion: hoja carta sin margenes del navegador, una seccion por hoja (10 tarjetas = 2 hojas de 9)', [/@page \{ size: 215\.9mm 279\.4mm; margin: 0; \}/.test(page), (page.match(/<section class="pq-sheet">/g) || []).length, (page.match(/class="pq-card"/g) || []).length], [true, 2, 10]);
    // PDF con un jsPDF de mentira: hojas, figuras dentro de la hoja y textos en Latin-1
    const ops = { pages: 1, rects: [], circles: [], texts: [], bad: [] };
    const doc = {
        setDrawColor() {}, setFillColor() {}, setTextColor() {}, setLineWidth() {}, setLineDashPattern() {}, setFont() {}, setFontSize() {},
        roundedRect(x, y, w, h) { ops.rects.push([x, y, w, h]); }, rect(x, y, w, h) { ops.rects.push([x, y, w, h]); }, circle(cx, cy, r) { ops.circles.push([cx, cy, r]); }, ellipse(cx, cy, rx, ry) { ops.circles.push([cx, cy, Math.max(rx, ry)]); },
        text(t) { (Array.isArray(t) ? t : [t]).forEach((line) => { ops.texts.push(line); if (/[^\x00-\xff]/.test(line)) ops.bad.push(line); }); },
        getTextWidth: (t) => String(t).length * 1.5, splitTextToSize: (t, w) => { const per = Math.max(1, Math.floor(w / 1.5)); const out = []; for (let i = 0; i < t.length; i += per) out.push(t.slice(i, i + per)); return out; },
        addPage() { ops.pages++; }
    };
    const pdfCards = Array.from({ length: 13 }, (_, i) => ({ id: `u${i}`, name: `Vecina ${i} con un nombre muy largo que no cabe en dos lineas de la tarjeta → sí`, unit: `Lote ${i}`, url: evil.url, matrix }));
    const L = Q.drawPdf(doc, pdfCards, { paper: 'oficio', size: 'chica', condoName: 'Residencial Ñandú' });
    equal('el PDF: 13 tarjetas chicas en oficio = 2 hojas', ops.pages, 2);
    yes('todo lo que se dibuja queda dentro de la hoja', ops.rects.every(([x, y, w, h]) => x >= 0 && y >= 0 && x + w <= L.paper.w + 0.02 && y + h <= L.paper.h + 0.02)
        && ops.circles.every(([cx, cy, r]) => cx - r >= 0 && cy - r >= 0 && cx + r <= L.paper.w + 0.02 && cy + r <= L.paper.h + 0.02));
    // El icono del boton de panico va GRANDE arriba de la tarjeta (pedido del usuario el 2026-11-20: "no solo una franja")
    {
        const big = ops.circles.filter(([, , r]) => Math.abs(r - 6.5) < 0.01);
        equal('el PDF dibuja el icono del boton de panico (aro blanco de 13 mm) en cada una de las 13 tarjetas', big.length, 13);
        const icon = Q.ICON_LAYERS;
        yes('el icono es un boton de domo rojo sobre su base, con brillo y signo de admiracion', icon.length === 10 && icon[0].f === '#ffffff' && icon.some((l) => l.f === '#dc2626') && icon.some((l) => l.t === 'e') && icon.some((l) => l.t === 'r') && icon.filter((l) => l.f === '#ffffff').length === 3);
        const svg = Q.panicIconSvg('13mm');
        equal('el SVG de la vista previa dibuja las mismas capas que el PDF', [(svg.match(/<circle/g) || []).length, (svg.match(/<ellipse/g) || []).length, (svg.match(/<rect/g) || []).length], [8, 1, 1]);
        equal('la parte de arriba mide 18.9 mm en la chica y 26.5 en la mediana (icono 13 mm + titulo)', [Q.headHeight(1).toFixed(1), Q.headHeight(1.4).toFixed(1)], ['18.9', '26.5']);
        equal('en la vista previa el icono es de 13 mm (chica) y 18.2 mm (mediana) y va arriba, antes del QR', [/class="pq-head"><svg[^>]*width="13\.00mm"/.test(Q.cardHtml(evil, 'chica', '<svg></svg>', 'X')), /class="pq-head"><svg[^>]*width="18\.20mm"/.test(Q.cardHtml(evil, 'mediana', '<svg></svg>', 'X'))], [true, true]);
    }
    yes('los textos del PDF van en Latin-1 (acentos y enie si; flechas y demas, "?"), y un nombre largo se corta con "..."', ops.bad.length === 0 && ops.texts.includes('Residencial Ñandú') && ops.texts.some((t) => t.endsWith('...')) && ops.texts.includes('BOTÓN DE PÁNICO'));
}

console.log('\nLo que el telefono recuerda: la clave en dos copias (localStorage e IndexedDB)');
{
    // Un localStorage y un IndexedDB de mentira (el IndexedDB responde como el de verdad: despues, con eventos)
    const fakeStorage = (opts = {}) => {
        const data = new Map();
        return { data, getItem: (k) => { if (opts.throws) throw new Error('bloqueado'); return data.has(k) ? data.get(k) : null; }, setItem: (k, v) => { if (opts.throws) throw new Error('bloqueado'); data.set(k, String(v)); }, removeItem: (k) => { data.delete(k); } };
    };
    const fakeIdb = (opts = {}) => {
        const dbs = new Map();
        return {
            dbs,
            open(name) {
                if (opts.throws) throw new Error('sin IndexedDB');
                const request = {};
                setTimeout(() => {
                    if (opts.hang) return;
                    const fresh = !dbs.has(name);
                    if (fresh) dbs.set(name, new Map());
                    const stores = dbs.get(name);
                    const db = {
                        createObjectStore: (n) => { if (!stores.has(n)) stores.set(n, new Map()); },
                        close() {},
                        transaction(n) {
                            const tx = {};
                            const run = (fn) => { const r = {}; setTimeout(() => { r.result = fn(); if (r.onsuccess) r.onsuccess(); setTimeout(() => tx.oncomplete && tx.oncomplete(), 0); }, 0); return r; };
                            tx.objectStore = () => ({ get: (k) => run(() => stores.get(n).get(k)), put: (v, k) => run(() => { stores.get(n).set(k, v); return k; }), delete: (k) => run(() => { stores.get(n).delete(k); }) });
                            return tx;
                        }
                    };
                    request.result = db;
                    if (fresh && request.onupgradeneeded) request.onupgradeneeded();
                    if (request.onsuccess) request.onsuccess();
                }, 0);
                return request;
            }
        };
    };
    const SECRET = 'A'.repeat(43);
    const LINK = { secret: SECRET, name: 'Ana García', casa: 'Casa 12', condoName: 'Villa Uno', canCancel: true, at: '2026-11-20T12:00:00.000Z' };
    const KEY = Q.storageKey('c1', 'u-ana');
    const make = (ls, idb, nav) => Q.createKeeper({ localStorage: ls, indexedDB: idb, navigator: nav }, KEY);
    const nav = (persisted = false, grant = true) => ({ storage: { persisted: async () => persisted, persist: async () => grant } });
    const idbHas = (idb) => { const st = idb.dbs.get('sisdel-panico'); return !!(st && st.get('vinculos') && st.get('vinculos').has(KEY)); };

    let ls = fakeStorage(), idb = fakeIdb();
    let k = make(ls, idb, nav());
    equal('sin nada guardado no hay vinculo', await k.load(), { link: null, from: null, repaired: false });
    const saved = await k.save(LINK);
    equal('guardar deja las DOS copias y pide que el navegador no las borre', [saved.local, saved.idb, saved.persistent, ls.data.has(KEY), idbHas(idb)], [true, true, true, true, true]);
    equal('lo guardado es lo mismo en las dos y nunca incluye un codigo de acceso', [JSON.parse(ls.data.get(KEY)).secret, JSON.parse(idb.dbs.get('sisdel-panico').get('vinculos').get(KEY)).secret, JSON.stringify(LINK).includes('code')], [SECRET, SECRET, false]);
    equal('al abrir lo lee de localStorage al instante (sin esperar a IndexedDB)', k.readLocal(), LINK);
    equal('con las dos copias no repara nada', [(await k.load()).from, (await k.load()).repaired], ['local', false]);

    ls.data.clear();
    equal('si el telefono pierde localStorage, el vinculo sigue ahi (IndexedDB) y se repone', [await k.load(), ls.data.has(KEY)], [{ link: LINK, from: 'idb', repaired: true }, true]);
    idb.dbs.clear();
    equal('si pierde IndexedDB, localStorage lo repone', [await k.load(), idbHas(idb)], [{ link: LINK, from: 'local', repaired: true }, true]);
    ls.data.clear(); idb.dbs.clear();
    equal('si pierde las dos (borrar los datos del sitio, o Safari tras 7 dias sin uso) hay que vincular de nuevo', await k.load(), { link: null, from: null, repaired: false });

    // Datos danados o ajenos no sirven
    ls = fakeStorage(); idb = fakeIdb(); k = make(ls, idb, nav());
    ls.data.set(KEY, '{no es json');
    equal('un localStorage danado se ignora', await k.load(), { link: null, from: null, repaired: false });
    ls.data.set(KEY, JSON.stringify({ secret: 'corta' }));
    equal('una clave que no tiene la forma de las del servidor se ignora', await k.load(), { link: null, from: null, repaired: false });
    equal('validLink: pide una clave de 40 a 64 letras, numeros, guion o guion bajo', [Q.validLink(LINK), Q.validLink({ secret: 'x'.repeat(40) }), Q.validLink({ secret: 'x'.repeat(39) }), Q.validLink({ secret: 'a b'.repeat(20) }), Q.validLink(null)], [true, true, false, false, false]);

    // Navegadores que no dejan guardar
    ls = fakeStorage({ throws: true }); idb = fakeIdb(); k = make(ls, idb, nav());
    equal('sin localStorage (modo privado) queda la copia de IndexedDB', [await k.save(LINK), (await k.load()).from], [{ local: false, idb: true, persistent: true }, 'idb']);
    ls = fakeStorage(); k = make(ls, null, nav());
    equal('sin IndexedDB queda la de localStorage y avisa que una sola copia', [await k.save(LINK), (await k.load()).from], [{ local: true, idb: false, persistent: true }, 'local']);
    ls = fakeStorage({ throws: true }); k = make(ls, fakeIdb({ throws: true }), nav());
    equal('sin ninguno de los dos no se puede guardar y lo dice (el telefono tendra que vincularse cada vez)', await k.save(LINK), { local: false, idb: false, persistent: true });
    ls = fakeStorage(); k = make(ls, fakeIdb(), null);
    equal('sin la API de almacenamiento persistente no se rompe: guarda y dice que no lo sabe', (await k.save(LINK)).persistent, null);
    ls = fakeStorage(); k = make(ls, fakeIdb(), nav(false, false));
    equal('si el navegador niega la persistencia, igual guarda las dos copias', await k.save(LINK), { local: true, idb: true, persistent: false });
    ls = fakeStorage(); k = make(ls, fakeIdb(), nav(true));
    equal('si ya era persistente no lo vuelve a pedir', (await k.save(LINK)).persistent, true);

    // IndexedDB que no responde no atrasa el boton
    ls = fakeStorage(); k = make(ls, fakeIdb({ hang: true }), nav());
    const t0 = Date.now();
    const slow = await k.save(LINK);
    equal('un IndexedDB que no responde no cuelga la pagina (espera poco y sigue con localStorage)', [slow.local, slow.idb, Date.now() - t0 < 6000], [true, false, true]);

    ls = fakeStorage(); idb = fakeIdb(); k = make(ls, idb, nav());
    await k.save(LINK);
    await k.drop();
    equal('desvincular borra las dos copias', [ls.data.has(KEY), idbHas(idb), (await k.load()).link], [false, false, null]);
}

console.log('\nServidor: vincular el telefono y enviar la alerta (base simulada)');
const store = new Map();
let autoId = 0;
const snapOf = (path) => ({ exists: store.has(path), data: () => (store.has(path) ? { ...store.get(path) } : undefined), id: path.split('/').pop(), ref: docRef(path) });
function docRef(path) {
    return {
        path, id: path.split('/').pop(),
        get: async () => snapOf(path),
        delete: async () => { store.delete(path); },
        set: async (data) => { store.set(path, { ...data }); },
        create: async (data) => { if (store.has(path)) throw new Error('ya existe'); store.set(path, { ...data }); },
        update: async (data) => { if (!store.has(path)) throw new Error('no existe'); store.set(path, { ...store.get(path), ...data }); }
    };
}
function collectionRef(path, filters = []) {
    return {
        doc: (id) => docRef(`${path}/${id || `auto${++autoId}`}`),
        add: async (data) => { const ref = docRef(`${path}/auto${++autoId}`); await ref.set(data); return ref; },
        where: (field, op, value) => collectionRef(path, [...filters, [field, op, value]]),
        get: async () => {
            const docs = [...store.keys()].filter((k) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/'))
                .filter((k) => filters.every(([f, op, v]) => op === '==' && store.get(k)[f] === v)).map(snapOf);
            return { docs, size: docs.length, empty: !docs.length };
        }
    };
}
const fakeDb = {
    doc: docRef,
    collection: (path) => collectionRef(path),
    runTransaction: async (fn) => fn({
        get: async (ref) => ref.get(),
        set: (ref, data) => store.set(ref.path, { ...data }),
        update: (ref, data) => store.set(ref.path, { ...store.get(ref.path), ...data })
    })
};
const devicePathOf = (condo, secret) => `condominios/${condo}/panico_dispositivos/${sha256(secret)}`;
process.env.FUNCTIONS_EMULATOR = 'true';
const firebasePath = require.resolve('../functions/src/firebase.js');
require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true, exports: { db: fakeDb, auth: {} } };
const { linkPanicDevice, panicDevice, panicCodeDelivery, panicCodeReveal, notifyHousehold, _test: QRT } = require('../functions/src/panico-qr.js');
// Una entrega cuenta solo si fue despues de la clave vigente (2026-11-30: al cambiar las claves de los vecinos, el QR vuelve a ofrecer la nueva)
{
    const d = { status: 'delivered', deliveredAt: '2026-11-01T10:00:00.000Z', deliveredOn: 'iPhone', history: [{ status: 'delivered', deliveredAt: '2026-10-01T10:00:00.000Z' }, { status: 'cancelled', cancelledAt: '2026-10-05T10:00:00.000Z' }] };
    const after = QRT.forCode(d, '2026-11-30T10:00:00.000Z');
    equal('forCode: una entrega de antes de la clave vigente ya no cuenta (ni la de la historia); lo que no fue entrega se queda', [QRT.deliveryState(after).status, after.history.length, after.history[0].status], ['none', 1, 'cancelled']);
    equal('forCode: la entrega despues de la clave vigente si cuenta; sin fecha de la clave, todo igual que antes', [QRT.deliveryState(QRT.forCode(d, '2026-10-15T00:00:00.000Z')).status, QRT.forCode(d, ''), QRT.forCode(null, '2026-11-30')], ['delivered', d, null]);
    const cp = { enabled: true, until: new Date(Date.now() + 86400000).toISOString() };
    equal('forCode: con la entrega general activa, a quien recibio la clave VIEJA se le vuelve a ofrecer la nueva', [QRT.deliverable(d, cp, 'u'), QRT.deliverable(after, cp, 'u')], [null, 'general']);
}

let ipCounter = 0;
const req = (data, ip) => ({ auth: null, data, rawRequest: { headers: { 'user-agent': 'Prueba/1.0', 'x-forwarded-for': ip || `10.0.0.${++ipCounter % 250}` }, ip: '127.0.0.1' } });
const link = (c, v, code, ip) => linkPanicDevice.run(req({ c, v, code }, ip));
const device = (data) => panicDevice.run(req(data));
const errOf = async (p) => { try { await p; return 'sin error'; } catch (e) { return e.code || e.message; } };

function seed() {
    store.clear();
    const person = (condo, id, code, role, extra = {}) => {
        store.set(`codigos/${code}`, { condominioId: condo, userId: id, role });
        store.set(`condominios/${condo}/usuarios/${id}`, { name: `Nombre ${id}`, role, casa: extra.casa || '', phone: '55551234', ...extra });
    };
    store.set('condominios/c1', { name: 'Villa Uno', active: true });
    store.set('condominios/c2', { name: 'Villa Dos', active: true });
    store.set('condominios/c1/rondas_config/general', { neighbor_panic_enabled: 1 });
    store.set('condominios/c2/rondas_config/general', { neighbor_panic_enabled: 1 });
    person('c1', 'u-ana', 'VA101', 'vecino', { casa: 'Casa 12' });
    person('c1', 'u-maria', 'VM102', 'vecino', { casa: 'Casa 23' });
    person('c1', 'u-guardia', 'VP103', 'policia');
    person('c1', 'u-sincancel', 'VS106', 'vecino', { privilegios: { 'panico.cancelar': false } });
    person('c2', 'u-otro', 'VO200', 'vecino');
}
seed();
{
    equal('un QR sin condominio o vecino validos no se vincula', (await link('c1', 'a/b', 'VA101')).ok, false);
    const bad = await link('c1', 'u-ana', 'NOEXISTE');
    equal('con un codigo que no existe no se vincula, y el mensaje no dice de quien es ningun codigo', [bad.ok, bad.error], [false, 'Ese código no es el de este vecino. Escriba el código de acceso de la persona del QR.']);
    const other = await link('c1', 'u-ana', 'VM102');
    equal('con el codigo de OTRO vecino tampoco (un extrano que escanea el QR de su vecino no puede usarlo), con el mismo mensaje', [other.ok, other.error], [false, bad.error]);
    equal('nada quedo vinculado', [...store.keys()].filter((k) => k.includes('panico_dispositivos')).length, 0);
    for (let i = 0; i < 3; i++) await link('c1', 'u-ana', `MAL${i}`);
    const blocked = await link('c1', 'u-ana', 'VA101');
    equal('5 intentos fallidos con el QR de un vecino lo bloquean 15 minutos (aunque despues pongan el codigo bueno)', [blocked.ok, blocked.blocked], [false, true]);
    store.delete(`_privado/rate/panico_vincular/${sha256('c1/u-ana').slice(0, 32)}`);
    for (let i = 0; i < 30; i++) await link('c1', `u-x${i}`, `X${i}`, '9.9.9.9');
    equal('y 30 intentos fallidos desde una misma red tambien (para quien prueba codigos en muchos QR)', (await link('c1', 'u-maria', 'VM102', '9.9.9.9')).blocked, true);
}
seed();
let secretAna = '';
{
    const ok = await link('c1', 'u-ana', ' va101 ');
    secretAna = ok.secret;
    equal('con su propio codigo (sin importar mayusculas ni espacios) el telefono queda vinculado', [ok.ok, ok.name, ok.casa, ok.condoName, ok.canCancel, ok.alert], [true, 'Nombre u-ana', 'Casa 12', 'Villa Uno', true, null]);
    yes('el telefono recibe una clave al azar larga (no el codigo)', /^[A-Za-z0-9_-]{43}$/.test(ok.secret) && !ok.secret.includes('VA101'));
    const devKeys = [...store.keys()].filter((k) => k.includes('panico_dispositivos'));
    const dev = store.get(devKeys[0]);
    equal('el servidor guarda solo la huella de la clave y del codigo, nunca la clave ni el codigo', [devKeys.length, devKeys[0], dev.codeHash === sha256('VA101'), JSON.stringify(dev).includes(ok.secret), JSON.stringify(dev).includes('VA101')],
        [1, `condominios/c1/panico_dispositivos/${sha256(ok.secret)}`, true, false, false]);
    const g = await link('c1', 'u-guardia', 'VP103');
    equal('el QR de alguien que no es vecino no se vincula ni con su codigo', [g.ok, g.error], [false, 'Este QR ya no corresponde a un vecino registrado. Pida uno nuevo a la administración.']);
    store.set('condominios/c1/rondas_config/general', { neighbor_panic_enabled: 0 });
    const off = await link('c1', 'u-maria', 'VM102');
    equal('con el panico de vecinos apagado en RONDIN no se vincula y se dice por que', [off.ok, /no está activado/.test(off.error)], [false, true]);
    store.set('condominios/c1/rondas_config/general', { neighbor_panic_enabled: 1 });
}
{
    const check = await device({ action: 'check', c: 'c1', v: 'u-ana', secret: secretAna });
    equal('el telefono vinculado se comprueba al abrir el QR', [check.ok, check.name, check.alert], [true, 'Nombre u-ana', null]);
    equal('una clave inventada, de otro vecino o de otro condominio pide vincular', [
        (await device({ action: 'check', c: 'c1', v: 'u-ana', secret: 'x'.repeat(43) })).relink,
        (await device({ action: 'check', c: 'c1', v: 'u-maria', secret: secretAna })).relink,
        (await device({ action: 'check', c: 'c2', v: 'u-ana', secret: secretAna })).relink,
        (await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: '' })).relink
    ], [true, true, true, true]);
    equal('una accion desconocida se rechaza', await errOf(device({ action: 'borrar', c: 'c1', v: 'u-ana', secret: secretAna })), 'invalid-argument');

    const sent = await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: secretAna, lat: 14.6, lng: -90.5, accuracy: 12.4 });
    const alertKeys = [...store.keys()].filter((k) => k.startsWith('condominios/c1/alertas_panico/'));
    const saved = store.get(alertKeys[0]);
    equal('la alerta sale como la del portal (alertas_panico, source vecino) con los datos del vecino, su ubicacion y via qr', [sent.ok, alertKeys.length, saved.source, saved.via, saved.userId, saved.userName, saved.casa, saved.phone, saved.lat, saved.lng, saved.accuracy, saved.status, saved.condominioId],
        [true, 1, 'vecino', 'qr', 'u-ana', 'Nombre u-ana', 'Casa 12', '55551234', 14.6, -90.5, 12, 'ACTIVE', 'c1']);
    equal('el telefono recibe como va su alerta (sin datos de mas) y que la envio el', [Object.keys(sent.alert).sort(), sent.alert.mine], [['attendedByName', 'createdAt', 'hasLocation', 'id', 'mine', 'status'], true]);
    equal('la alerta guarda de que telefono salio (para no avisarle a el mismo)', saved.deviceId, sha256(secretAna));
    yes('el telefono queda con la fecha de su ultimo uso', store.get(`condominios/c1/panico_dispositivos/${sha256(secretAna)}`).lastUsedAt === saved.createdAt);
    await new Promise((r) => setTimeout(r, 5)); // la segunda alerta, un momento despues
    const nogps = await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: secretAna, lat: 200, lng: 'x' });
    const saved2 = store.get(`condominios/c1/alertas_panico/${nogps.alert.id}`);
    equal('sin ubicacion valida la alerta sale igual, sin coordenadas', [nogps.ok, saved2.lat, saved2.lng, saved2.accuracy, nogps.alert.hasLocation], [true, null, null, null, false]);
    const back = await device({ action: 'check', c: 'c1', v: 'u-ana', secret: secretAna });
    equal('al volver a escanear se ve la alerta abierta mas reciente', back.alert && back.alert.id, nogps.alert.id);
    store.set(`condominios/c1/alertas_panico/${sent.alert.id}`, { ...saved, status: 'ATTENDED', attendedByName: 'Guardia Pedro' });
    const st = await device({ action: 'status', c: 'c1', v: 'u-ana', secret: secretAna, alertId: sent.alert.id });
    equal('ve como va su alerta: atendida y por quien', [st.ok, st.alert.status, st.alert.attendedByName], [true, 'ATTENDED', 'Guardia Pedro']);
    equal('no la puede cancelar si ya fue atendida', (await device({ action: 'cancel', c: 'c1', v: 'u-ana', secret: secretAna, alertId: sent.alert.id })).ok, false);
    const cancel = await device({ action: 'cancel', c: 'c1', v: 'u-ana', secret: secretAna, alertId: nogps.alert.id });
    equal('cancela su alerta activa (fue un error)', [cancel.ok, cancel.alert.status, !!store.get(`condominios/c1/alertas_panico/${nogps.alert.id}`).cancelledAt], [true, 'CANCELLED', true]);
    // Una alerta de otro vecino no se ve ni se cancela con este telefono
    store.set('condominios/c1/alertas_panico/ajena', { id: 'ajena', userId: 'u-maria', status: 'ACTIVE', createdAt: new Date().toISOString() });
    equal('la alerta de otro vecino no se ve ni se cancela', [
        (await device({ action: 'status', c: 'c1', v: 'u-ana', secret: secretAna, alertId: 'ajena' })).ok,
        (await device({ action: 'cancel', c: 'c1', v: 'u-ana', secret: secretAna, alertId: 'ajena' })).ok,
        store.get('condominios/c1/alertas_panico/ajena').status
    ], [false, false, 'ACTIVE']);
    // Simulacro desde el QR (prueba del boton, 2026-11-23): queda marcado y el telefono ve cuantos avisos de prueba salieron
    const drill = await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: secretAna, simulacro: true, lat: 14.6, lng: -90.5 });
    const drillPath = `condominios/c1/alertas_panico/${drill.alert.id}`;
    equal('un simulacro desde el QR queda marcado y el telefono sabe que es un simulacro', [drill.ok, store.get(drillPath).simulacro, drill.alert.simulacro, drill.alert.whatsapp], [true, true, true, undefined]);
    store.set(drillPath, { ...store.get(drillPath), whatsapp: { sent: true, reason: '', recipients: [{ nombre: 'Central SISDEL', exito: true }, { nombre: 'Nombre u-ana', exito: true }, { nombre: 'Garita', exito: false }] } });
    const drillStatus = await device({ action: 'status', c: 'c1', v: 'u-ana', secret: secretAna, alertId: drill.alert.id });
    equal('ve cuantos avisos de prueba salieron, sin los telefonos ni los nombres', drillStatus.alert.whatsapp, { done: true, sent: 2, reason: '' });
    // Prueba "todo sin novedad" (2026-11-25): el telefono sabe cuando y quien la recibio en la garita (aunque despues la cierren) y
    // la precision del GPS, para mostrar punto por punto que funciono (panico-prueba.js)
    equal('antes de que la garita la reciba: sin recepcion', [drillStatus.alert.receivedAt, drillStatus.alert.receivedBy], ['', '']);
    store.set(drillPath, { ...store.get(drillPath), status: 'ATTENDED', attendedAt: '2026-11-25T14:00:03.000Z', attendedByName: 'Garita norte', accuracy: 18.6 });
    const got = (await device({ action: 'status', c: 'c1', v: 'u-ana', secret: secretAna, alertId: drill.alert.id })).alert;
    equal('recibida por la pantalla de la garita: cuando, quien y la precision del GPS', [got.receivedAt, got.receivedBy, got.accuracy], ['2026-11-25T14:00:03.000Z', 'Garita norte', 19]);
    store.set(drillPath, { ...store.get(drillPath), status: 'RESOLVED', resolvedAt: '2026-11-25T14:02:03.000Z', resolvedByName: 'Garita norte' });
    const closed = (await device({ action: 'status', c: 'c1', v: 'u-ana', secret: secretAna, alertId: drill.alert.id })).alert;
    equal('cerrada sola despues, la recepcion se queda', [closed.status, closed.receivedAt, closed.receivedBy], ['RESOLVED', '2026-11-25T14:00:03.000Z', 'Garita norte']);
    // Respuesta del encargado de la Central (2026-12-18): el telefono del QR la recibe en el resumen, solo de una prueba y sin el id de quien la dio
    equal('sin respuesta de la Central: el resumen no la trae', closed.centralReply, undefined);
    store.set(drillPath, { ...store.get(drillPath), centralReply: { kind: 'sin_coordenadas', at: '2026-12-18T14:00:30.000Z', byId: 'u-pedro', byName: 'Pedro Ramirez' } });
    const replied = (await device({ action: 'status', c: 'c1', v: 'u-ana', secret: secretAna, alertId: drill.alert.id })).alert;
    equal('la respuesta de la Central llega al telefono: tipo, hora y quien (nunca el id)', replied.centralReply, { kind: 'sin_coordenadas', at: '2026-12-18T14:00:30.000Z', byName: 'Pedro Ramirez' });
    store.set(drillPath, { ...store.get(drillPath), centralReply: { kind: 'otra_cosa', at: 'x', byName: 'x' } });
    equal('una respuesta con un tipo que no existe no se entrega', (await device({ action: 'status', c: 'c1', v: 'u-ana', secret: secretAna, alertId: drill.alert.id })).alert.centralReply, undefined);
    const notDrill = await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: secretAna, simulacro: 'si' });
    store.set(`condominios/c1/alertas_panico/${notDrill.alert.id}`, { ...store.get(`condominios/c1/alertas_panico/${notDrill.alert.id}`), centralReply: { kind: 'recibida', at: 'x', byName: 'x' } });
    equal('una alerta de verdad nunca entrega respuesta de prueba', (await device({ action: 'status', c: 'c1', v: 'u-ana', secret: secretAna, alertId: notDrill.alert.id })).alert.centralReply, undefined);
    store.set(`condominios/c1/alertas_panico/${notDrill.alert.id}`, (({ centralReply, ...rest }) => rest)(store.get(`condominios/c1/alertas_panico/${notDrill.alert.id}`)));

    equal('solo simulacro: true cuenta (cualquier otra cosa es una alerta de verdad)', [store.get(`condominios/c1/alertas_panico/${notDrill.alert.id}`).simulacro, notDrill.alert.simulacro], [undefined, undefined]);
    // Avisos de la casa (2026-11-24): otro telefono de Ana activa los avisos; cuando Ana envia una alerta, le llega a el y no al que la envio
    const other = await link('c1', 'u-ana', 'VA101');
    store.set('_privado/push', { publicKey: 'BPublicaDePrueba', privateKey: 'privada' });
    const key = await device({ action: 'pushkey', c: 'c1', v: 'u-ana', secret: other.secret });
    equal('el telefono pide la llave publica para activar los avisos', [key.ok, key.publicKey], [true, 'BPublicaDePrueba']);
    const sub = { endpoint: 'https://push.example.com/prueba-sisdel-familia', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } };
    equal('una suscripcion que no es de un servicio de avisos se rechaza', (await device({ action: 'push', c: 'c1', v: 'u-ana', secret: other.secret, subscription: { endpoint: 'http://malo', keys: {} } })).ok, false);
    const on = await device({ action: 'push', c: 'c1', v: 'u-ana', secret: other.secret, subscription: sub });
    equal('activa los avisos de la casa en ese telefono y queda guardado (solo direccion y llaves)', [on.ok, on.pushOn, Object.keys(store.get(devicePathOf('c1', other.secret)).push).sort()], [true, true, ['at', 'endpoint', 'keys', 'userAgent']]);
    equal('al abrir el boton, el telefono sabe que los tiene activados', (await device({ action: 'check', c: 'c1', v: 'u-ana', secret: other.secret })).pushOn, true);
    const fromA = { source: 'vecino', userId: 'u-ana', userName: 'Nombre u-ana', casa: 'Casa 12', lat: 14.6, lng: -90.5, deviceId: sha256(secretAna) };
    const before = [...store.keys()].filter((k) => k.startsWith('_push_simulados/')).length;
    const r1 = await notifyHousehold('c1', 'al-1', fromA);
    const sentPush = [...store.entries()].filter(([k]) => k.startsWith('_push_simulados/')).map(([, v]) => v).slice(before);
    equal('una alerta de Ana avisa al OTRO telefono de la casa (no al que la envio)', [r1.sent, r1.failed, sentPush.length, sentPush[0] && sentPush[0].endpoint], [1, 0, 1, sub.endpoint]);
    equal('el aviso dice alerta de panico, el lote, quien y lleva al boton con esa alerta', [sentPush[0].payload.kind, /ALERTA DE PÁNICO · Casa 12/.test(sentPush[0].payload.title), /Nombre u-ana activó el botón de pánico \(con su ubicación\)/.test(sentPush[0].payload.body), sentPush[0].payload.url, sentPush[0].payload.requireInteraction],
        ['panico', true, true, '/panico.html?c=c1&v=u-ana&alerta=al-1', true]);
    equal('una alerta que salio de ese mismo telefono no le avisa a el', (await notifyHousehold('c1', 'al-2', { ...fromA, deviceId: sha256(other.secret) })).sent, 0);
    equal('un simulacro no avisa a la casa', (await notifyHousehold('c1', 'al-3', { ...fromA, simulacro: true })).sent, 0);
    equal('la alerta de un guardia tampoco', (await notifyHousehold('c1', 'al-4', { ...fromA, source: 'guardia' })).sent, 0);
    // Lo que ve el otro telefono al abrir: la alerta de su casa, con quien y el mapa (no "su" alerta)
    store.set('condominios/c1/alertas_panico/al-casa', { id: 'al-casa', userId: 'u-ana', userName: 'Nombre u-ana', status: 'ACTIVE', createdAt: new Date().toISOString(), lat: 14.6, lng: -90.5, deviceId: sha256(secretAna) });
    const seenByOther = await device({ action: 'status', c: 'c1', v: 'u-ana', secret: other.secret, alertId: 'al-casa' });
    equal('el otro telefono ve que la alerta es de otro de su casa, con quien y el mapa', [seenByOther.alert.mine, seenByOther.alert.userName, seenByOther.alert.mapUrl], [false, 'Nombre u-ana', 'https://maps.google.com/?q=14.6,-90.5']);
    const seenBySender = await device({ action: 'status', c: 'c1', v: 'u-ana', secret: secretAna, alertId: 'al-casa' });
    equal('el que la envio la ve como suya (sin mapa ni nombre de mas)', [seenBySender.alert.mine, seenBySender.alert.mapUrl, seenBySender.alert.userName], [true, undefined, undefined]);
    // Un telefono que el servicio de avisos ya no reconoce se quita solo
    store.get(devicePathOf('c1', other.secret)).push.endpoint = 'https://push.example.com/prueba-sisdel-gone';
    const gone = await notifyHousehold('c1', 'al-5', fromA);
    equal('si el servicio dice que ese telefono ya no existe, se le quitan los avisos', [gone.sent, gone.failed, store.get(devicePathOf('c1', other.secret)).push, typeof store.get(devicePathOf('c1', other.secret)).pushGoneAt], [0, 1, null, 'string']);
    const off = await device({ action: 'push', c: 'c1', v: 'u-ana', secret: other.secret, subscription: null });
    equal('el telefono puede desactivarlos (queda anotado cuando)', [off.ok, off.pushOn, typeof store.get(devicePathOf('c1', other.secret)).pushOffAt], [true, false, 'string']);
    // Tope de alertas (un telefono o programa que se queda enviando)
    let last = null;
    for (let i = 0; i < 9; i++) last = await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: secretAna });
    equal('mas de 10 alertas en 10 minutos se frenan con un aviso', [last.ok, /varias alertas/.test(last.error)], [false, true]);
}
seed();
{
    const sc = await link('c1', 'u-sincancel', 'VS106');
    const a = await device({ action: 'alert', c: 'c1', v: 'u-sincancel', secret: sc.secret });
    equal('sin el privilegio panico.cancelar el telefono no ofrece ni puede cancelar', [sc.canCancel, (await device({ action: 'cancel', c: 'c1', v: 'u-sincancel', secret: sc.secret, alertId: a.alert.id })).ok], [false, false]);

    const ana = await link('c1', 'u-ana', 'VA101');
    store.set('condominios/c1/usuarios/u-ana', { ...store.get('condominios/c1/usuarios/u-ana'), privilegios: { 'panico.activar': false } });
    const noPriv = await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: ana.secret });
    equal('si el administrador le quita el boton de panico, el telefono vinculado deja de enviar (sin pedir vincular)', [noPriv.ok, noPriv.relink, /no tiene el botón de pánico/.test(noPriv.error)], [false, undefined, true]);
    store.set('condominios/c1/usuarios/u-ana', { ...store.get('condominios/c1/usuarios/u-ana'), privilegios: {}, active: false });
    equal('un vecino desactivado tampoco', /desactivado/.test((await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: ana.secret })).error), true);
    store.set('condominios/c1/usuarios/u-ana', { ...store.get('condominios/c1/usuarios/u-ana'), active: true });
    store.set('condominios/c1', { name: 'Villa Uno', active: false });
    equal('un condominio sin servicio tampoco', (await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: ana.secret })).error, 'El condominio no está activo.');
    store.set('condominios/c1', { name: 'Villa Uno', active: true });

    // Cambiarle el codigo al vecino desvincula sus telefonos (asi se corta un telefono perdido)
    store.delete('codigos/VA101');
    store.set('codigos/VA999', { condominioId: 'c1', userId: 'u-ana', role: 'vecino' });
    const changed = await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: ana.secret });
    equal('si el administrador le cambia el codigo, el telefono pide vincularse otra vez con el codigo nuevo', [changed.ok, changed.relink, /cambió/.test(changed.error)], [false, true, true]);
    equal('nadie envio la alerta despues del cambio', [...store.keys()].filter((k) => k.startsWith('condominios/c1/alertas_panico/') && store.get(k).userId === 'u-ana').length, 0);
    const relinked = await link('c1', 'u-ana', 'VA999');
    equal('con el codigo nuevo se vuelve a vincular', relinked.ok, true);
    equal('desvincular este telefono', (await device({ action: 'unlink', c: 'c1', v: 'u-ana', secret: relinked.secret })).ok, true);
    equal('despues de desvincularlo, el telefono ya no envia', (await device({ action: 'alert', c: 'c1', v: 'u-ana', secret: relinked.secret })).relink, true);
}
seed();
{
    // Tope de telefonos por vecino (con el codigo vigente)
    const phones = [];
    for (let i = 0; i < 5; i++) { phones.push((await link('c1', 'u-maria', 'VM102')).secret); store.get(devicePathOf('c1', phones[i])).createdAt = `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`; }
    const liveCount = () => [...store.entries()].filter(([k, v]) => k.startsWith('condominios/c1/panico_dispositivos/') && v.userId === 'u-maria' && !v.revokedAt).length;
    equal('un vecino tiene hasta 5 telefonos vinculados a la vez (los de su casa; pedido del usuario el 2026-11-24)', liveCount(), 5);
    // Quien tiene su codigo nunca se queda sin poder vincular: el telefono que lleva mas tiempo sin usarse se reemplaza (un telefono que
    // olvida su clave se vincula de nuevo y deja el vinculo viejo huerfano)
    const extra = await link('c1', 'u-maria', 'VM102');
    equal('el sexto telefono se vincula (con el codigo) y suelta al mas viejo sin uso: siguen 5, y el telefono lo sabe', [extra.ok, liveCount(), extra.replaced], [true, 5, 1]);
    equal('el reemplazado deja de servir (hay que vincularlo de nuevo) y queda anotado', [(await device({ action: 'check', c: 'c1', v: 'u-maria', secret: phones[0] })).relink, store.get(devicePathOf('c1', phones[0])).revokedBy], [true, 'reemplazado']);
    equal('el telefono soltado dice por que (el boton admite 5) y como volver', /se vincularon otros teléfonos de este vecino y el botón admite 5/.test((await device({ action: 'check', c: 'c1', v: 'u-maria', secret: phones[0] })).error), true);
    equal('los demas siguen sirviendo', [(await device({ action: 'check', c: 'c1', v: 'u-maria', secret: phones[1] })).ok, (await device({ action: 'check', c: 'c1', v: 'u-maria', secret: extra.secret })).ok], [true, true]);
    // Uno que se uso hace poco no se reemplaza aunque sea de los primeros en vincularse
    store.get(devicePathOf('c1', phones[1])).lastUsedAt = '2026-11-19T00:00:00.000Z';
    const again = await link('c1', 'u-maria', 'VM102');
    equal('al siguiente se reemplaza el mas viejo SIN USO (el que se uso hace poco se queda)', [again.ok, !!store.get(devicePathOf('c1', phones[1])).revokedAt, !!store.get(devicePathOf('c1', phones[2])).revokedAt, liveCount()], [true, false, true, 5]);
    // Abrir el boton tambien cuenta como uso: un familiar que nunca envio una alerta pero lo abre no se suelta
    const seen = await device({ action: 'check', c: 'c1', v: 'u-maria', secret: phones[3] });
    const seenAt = store.get(devicePathOf('c1', phones[3])).lastSeenAt;
    equal('abrir el boton anota cuando se vio el telefono', [seen.ok, typeof seenAt], [true, 'string']);
    await device({ action: 'check', c: 'c1', v: 'u-maria', secret: phones[3] });
    equal('y no lo vuelve a anotar en cada apertura (cada 12 horas como mucho)', store.get(devicePathOf('c1', phones[3])).lastSeenAt, seenAt);
    const third = await link('c1', 'u-maria', 'VM102');
    equal('el que se abrio hace poco no se suelta: se suelta el que lleva mas tiempo sin abrirse', [third.ok, !!store.get(devicePathOf('c1', phones[3])).revokedAt, !!store.get(devicePathOf('c1', phones[4])).revokedAt, liveCount()], [true, false, true, 5]);
}

console.log('\nEntregar la clave con el QR (la oficina la activa; el vecino la ve una sola vez)');
{
    seed();
    store.set('condominios/c1/usuarios/u-admin', { name: 'Admin Uno', role: 'admin' });
    store.set('condominios/c1/usuarios/u-op', { name: 'Operador Sin Claves', role: 'operador' });
    const staffReq = (uid, data, token) => ({ auth: uid ? { uid, token: token || { condominioId: 'c1' } } : null, data, rawRequest: { headers: { 'user-agent': 'Oficina/1.0' }, ip: '127.0.0.1' } });
    const office = (data, uid = 'u-admin', token) => panicCodeDelivery.run(staffReq(uid, data, token));
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';
    const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36';
    const reveal = (data, ua = IPHONE, ip) => panicCodeReveal.run({ auth: null, data, rawRequest: { headers: { 'user-agent': ua, 'x-forwarded-for': ip || `10.1.0.${++ipCounter % 250}` }, ip: '127.0.0.1' } });
    const deliveryOf = (v) => store.get(`condominios/c1/panico_entregas/${v}`);
    const devicesOf = (v) => [...store.entries()].filter(([k, d]) => k.startsWith('condominios/c1/panico_dispositivos/') && d.userId === v && !d.revokedAt);

    equal('sin sesion, o sin el privilegio de ver claves (un operador comun o un vecino), nadie activa ni consulta entregas', [
        await errOf(panicCodeDelivery.run(staffReq(null, { action: 'status', residentId: 'u-ana' }))),
        await errOf(office({ action: 'arm', residentId: 'u-ana' }, 'u-op')),
        await errOf(office({ action: 'arm', residentId: 'u-maria' }, 'u-ana')),
        await errOf(office({ action: 'borrar', residentId: 'u-ana' }))
    ], ['unauthenticated', 'permission-denied', 'permission-denied', 'invalid-argument']);
    equal('antes de activarla: la oficina ve "pendiente" y el QR no ofrece la clave ni dice de quien es', [(await office({ action: 'status', residentId: 'u-ana' })).status, await reveal({ action: 'peek', c: 'c1', v: 'u-ana' })], ['none', { ok: true, available: false, reshow: false }]);
    const early = await reveal({ action: 'claim', c: 'c1', v: 'u-ana' });
    equal('escanear sin la entrega activa NO muestra la clave (asi los QR ya pegados en puertas y carros nunca la dan)', [early.ok, early.code, /no está activa/.test(early.error), devicesOf('u-ana').length, !!deliveryOf('u-ana')], [false, undefined, true, 0, false]);
    equal('solo se entrega la clave de un vecino', (await office({ action: 'arm', residentId: 'u-guardia' })).error, 'Solo se entrega la clave de un vecino.');

    const t0 = Date.now();
    const armed = await office({ action: 'arm', residentId: 'u-ana' });
    const hours = (Date.parse(armed.armedUntil) - t0) / 3600000;
    equal('la oficina activa la entrega por 24 horas y queda quien la activo', [armed.ok, armed.status, armed.armedByName, hours > 23.9 && hours < 24.1], [true, 'armed', 'Admin Uno', true]);
    yes('el registro de la entrega nunca guarda la clave', !JSON.stringify(deliveryOf('u-ana')).includes('VA101'));
    equal('con la entrega activa el QR la ofrece (con el lote y el nombre de la tarjeta), sin mostrarla todavia', await reveal({ action: 'peek', c: 'c1', v: 'u-ana' }), { ok: true, available: true, reshow: false, name: 'Nombre u-ana', casa: 'Casa 12', condoName: 'Villa Uno' });
    equal('mirar si hay una entrega no la gasta', (await office({ action: 'status', residentId: 'u-ana' })).status, 'armed');

    const got = await reveal({ action: 'claim', c: 'c1', v: 'u-ana' }, IPHONE);
    equal('al tocar "Ver mi clave" el vecino ve SU clave y su telefono queda vinculado al boton', [got.ok, got.code, /^[A-Za-z0-9_-]{43}$/.test(got.secret || ''), got.name, got.casa, got.problem, devicesOf('u-ana').length, devicesOf('u-ana')[0][1].via], [true, 'VA101', true, 'Nombre u-ana', 'Casa 12', null, 1, 'entrega']);
    equal('ese telefono ya manda alertas con el QR (sin escribir el codigo)', (await device({ action: 'check', c: 'c1', v: 'u-ana', secret: got.secret })).ok, true);
    const st = await office({ action: 'status', residentId: 'u-ana' });
    equal('la oficina ve que se entrego, cuando y en que telefono', [st.status, !!st.deliveredAt, st.deliveredOn], ['delivered', true, 'iPhone']);
    const second = await reveal({ action: 'claim', c: 'c1', v: 'u-ana' }, ANDROID);
    equal('UNA sola vez: otro telefono que escanea despues no la ve, y se le dice cuando y en que telefono se entrego', [second.ok, second.code, second.delivered, second.deliveredOn, second.deliveredAt === st.deliveredAt, JSON.stringify(second).includes('VA101')], [false, undefined, true, 'iPhone', true, false]);
    equal('el QR ya no la ofrece a otros (solo dice que ya se entrego)', await reveal({ action: 'peek', c: 'c1', v: 'u-ana' }, ANDROID), { ok: true, available: false, reshow: false, deliveredAt: st.deliveredAt, deliveredOn: 'iPhone' });
    // Se corto la senal o recargo la pagina: el MISMO telefono la puede volver a ver un rato
    equal('el mismo telefono puede volver a verla durante 15 minutos (sin crear otro vinculo)', [
        (await reveal({ action: 'peek', c: 'c1', v: 'u-ana', secret: got.secret })).reshow,
        (await reveal({ action: 'claim', c: 'c1', v: 'u-ana', secret: got.secret })).code,
        devicesOf('u-ana').length
    ], [true, 'VA101', 1]);
    deliveryOf('u-ana').deliveredAt = new Date(Date.now() - 16 * 60000).toISOString();
    equal('pasados los 15 minutos ya no, ni en ese telefono', [(await reveal({ action: 'peek', c: 'c1', v: 'u-ana', secret: got.secret })).available, (await reveal({ action: 'claim', c: 'c1', v: 'u-ana', secret: got.secret })).ok], [false, false]);

    // Si el vecino dice que no fue el: se le cambia la clave y la oficina activa otra entrega con la MISMA tarjeta
    store.delete('codigos/VA101');
    store.set('codigos/VA777', { condominioId: 'c1', userId: 'u-ana', role: 'vecino', createdAt: '2026-11-22T10:00:00.000Z' });
    const again = await office({ action: 'arm', residentId: 'u-ana' });
    equal('otra entrega con la misma tarjeta: la anterior queda en la historia', [again.status, again.times, deliveryOf('u-ana').history.length, deliveryOf('u-ana').history[0].status], ['armed', 2, 1, 'delivered']);
    const fresh = await reveal({ action: 'claim', c: 'c1', v: 'u-ana' }, ANDROID);
    equal('y se ve la clave VIGENTE (la nueva)', [fresh.ok, fresh.code, (await office({ action: 'status', residentId: 'u-ana' })).deliveredOn], [true, 'VA777', 'Android']);
    equal('el telefono vinculado con la clave vieja deja de servir (pide vincular otra vez)', (await device({ action: 'check', c: 'c1', v: 'u-ana', secret: got.secret })).relink, true);

    // Vencida y cancelada
    await office({ action: 'arm', residentId: 'u-maria' });
    deliveryOf('u-maria').armedUntil = new Date(Date.now() - 1000).toISOString();
    equal('pasadas las 24 horas sin usarse la entrega vence: la oficina lo ve y el QR ya no la ofrece', [(await office({ action: 'status', residentId: 'u-maria' })).status, (await reveal({ action: 'peek', c: 'c1', v: 'u-maria' })).available, (await reveal({ action: 'claim', c: 'c1', v: 'u-maria' })).ok], ['expired', false, false]);
    equal('cancelar una entrega vencida no se puede (no hay una activa)', (await office({ action: 'cancel', residentId: 'u-maria' })).ok, false);
    await office({ action: 'arm', residentId: 'u-maria' });
    const cancelled = await office({ action: 'cancel', residentId: 'u-maria' });
    equal('la oficina puede cancelar una entrega activa y el QR ya no la ofrece', [cancelled.ok, cancelled.status, (await reveal({ action: 'claim', c: 'c1', v: 'u-maria' })).ok, deliveryOf('u-maria').cancelledByName], [true, 'cancelled', false, 'Admin Uno']);

    // Un telefono que ya estaba vinculado (con el codigo) tambien puede verla, sin otro vinculo
    const maryPhone = await link('c1', 'u-maria', 'VM102');
    await office({ action: 'arm', residentId: 'u-maria' });
    const maryGot = await reveal({ action: 'claim', c: 'c1', v: 'u-maria', secret: maryPhone.secret });
    equal('un telefono ya vinculado la ve sin crear otro vinculo', [maryGot.ok, maryGot.code, maryGot.secret, devicesOf('u-maria').length], [true, 'VM102', undefined, 1]);

    // Vecino desactivado, condominio sin servicio y el panico de vecinos apagado
    store.set('condominios/c1/usuarios/u-maria', { ...store.get('condominios/c1/usuarios/u-maria'), active: false });
    equal('a un vecino desactivado no se le activa la entrega', /desactivado/.test((await office({ action: 'arm', residentId: 'u-maria' })).error), true);
    store.set('condominios/c1/usuarios/u-maria', { ...store.get('condominios/c1/usuarios/u-maria'), active: true });
    store.set('condominios/c1/rondas_config/general', { neighbor_panic_enabled: 0 });
    store.set('codigos/VS106', { condominioId: 'c1', userId: 'u-sincancel', role: 'vecino' });
    await office({ action: 'arm', residentId: 'u-sincancel' });
    const off = await reveal({ action: 'claim', c: 'c1', v: 'u-sincancel' });
    equal('con el panico de vecinos apagado en Rondas ve su clave igual y se le dice por que el boton no funciona todavia', [off.ok, off.code, /no está activado/.test(off.problem || ''), devicesOf('u-sincancel').length], [true, 'VS106', true, 1]);
    store.set('condominios/c1/rondas_config/general', { neighbor_panic_enabled: 1 });

    equal('el Master tambien la activa (en el condominio que elige)', (await office({ action: 'status', residentId: 'u-ana', condoId: 'c1' }, 'master', { role: 'master' })).status, 'delivered');
    // La clave no queda en ninguna parte fuera de codigos (ni entregas, ni telefonos vinculados, ni limites)
    const leaks = [...store.entries()].filter(([k]) => !k.startsWith('codigos/')).filter(([, d]) => /VA101|VA777|VM102|VS106/.test(JSON.stringify(d)));
    equal('la clave no se guarda en ningun otro lugar de la base', leaks.map(([k]) => k), []);
    // Muchos intentos desde una misma red se frenan
    let lastPeek = null;
    for (let i = 0; i < 61; i++) lastPeek = await reveal({ action: 'peek', c: 'c1', v: 'u-ana' }, IPHONE, '7.7.7.7');
    equal('60 intentos desde una misma red en 15 minutos se frenan', [lastPeek.ok, lastPeek.blocked], [false, true]);
}

console.log('\nSolo casas con lote, solo lotes y la busqueda por nombre o lote');
{
    const Busqueda = require('../sisdel-busqueda.js');
    const users = [
        { id: 'u1', role: 'vecino', name: 'Juan Núñez', casa: '12', fase: '1' },
        { id: 'u2', role: 'vecino', name: 'Ana López', casa: 'Casa 7', fase: '2' },
        { id: 'u3', role: 'vecino', name: 'Beto Pérez', casa: 'A10', fase: '1' },
        { id: 'u4', role: 'vecino', name: 'Carla Díaz', casa: '120', fase: '' },
        { id: 'u5', role: 'vecino', name: 'Sin ficha', casa: '5', fase: '2' }
    ];
    // El tipo de propiedad es el de OIKOS (unitTypeOf de finanzas/index.html): se compara con el codigo de OIKOS tal cual, no con una copia
    {
        const oik = fs.readFileSync(new URL('../finanzas/index.html', import.meta.url), 'utf8');
        const grab = (name) => (oik.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n        \\}`)) || oik.match(new RegExp(`function ${name}\\([^)]*\\) \\{[^\\n]*\\}`)) || [''])[0];
        const src = `${grab('isUnitType')}\n${grab('unitTypeMarked')}\n${grab('unitTypeOf')}`;
        const vm = await import('node:vm');
        const ctx = vm.createContext({ SisdelCuotas: require('../finanzas/sisdel-cuotas.js') });
        vm.runInContext(`${src}\nthis.__t = unitTypeOf;`, ctx);
        const cases = [undefined, null, {}, { unitType: 'casa' }, { unitType: 'lote' }, { unitType: 'lote', waterUnits: 1 }, { unitType: 'casa', waterUnits: 0 }, { unitType: 'otro', waterUnits: 1 },
            { waterUnits: 0 }, { waterUnits: 0.5 }, { waterUnits: 1 }, { waterUnits: '1' }, { waterUnits: '0.5' }, { waterUnits: 2 }, { waterUnits: -1 }, { waterUnits: 'x' }, { unitType: '', waterUnits: 1 }];
        equal(`el tipo de propiedad da lo mismo que unitTypeOf de OIKOS en ${cases.length} casos (marcado, agua, ficha ausente y datos raros)`, cases.map((c) => Q.unitTypeOf(c)), cases.map((c) => ctx.__t(c)));
        yes('se encontro el codigo de OIKOS que se compara (la prueba no compara contra nada)', src.includes('function unitTypeOf') && src.includes('function isUnitType') && src.includes('function unitTypeMarked'));
    }
    const fichas = [{ id: 'u1', waterUnits: 1 }, { id: 'u2', unitType: 'lote', waterUnits: 1 }, { id: 'u3', unitType: 'casa' }, { id: 'u4', waterUnits: 0 }];
    const types = Q.typesFor(users, fichas);
    equal('cada vecino queda como casa o lote (u5 no tiene ficha: solo lote)', [...types], [['u1', 'casa'], ['u2', 'lote'], ['u3', 'casa'], ['u4', 'lote'], ['u5', 'lote']]);
    equal('cuantos hay de cada uno', Q.countTypes(users, types), { casa: 2, lote: 3 });
    equal('imprimir solo casas con lote, solo lotes (sin casa) o todos', [Q.select(users, { mode: 'casa', types }).map((u) => u.id), Q.select(users, { mode: 'lote', types }).map((u) => u.id), Q.select(users, { mode: 'all', types }).length], [['u1', 'u3'], ['u2', 'u4', 'u5'], 5]);
    equal('sin saber los tipos (sin permiso o sin leerlos todavia) casas y lotes no eligen a nadie', [Q.select(users, { mode: 'casa' }).length, Q.select(users, { mode: 'lote' }).length], [0, 0]);
    equal('los demas modos siguen igual: por fase y elegidos', [Q.select(users, { mode: 'fase', fase: '2', types }).map((u) => u.id), Q.select(users, { mode: 'picked', ids: ['u4', 'u1'], types }).map((u) => u.id)], [['u2', 'u5'], ['u1', 'u4']]);

    const ids = (list) => list.map((u) => u.id);
    equal('buscar por nombre sin acentos ni mayusculas: "nunez" encuentra a Núñez', ids(Q.search(users, 'nunez', Busqueda)), ['u1']);
    equal('por el principio de cada palabra y en cualquier orden: "pe be" encuentra a Beto Pérez', ids(Q.search(users, 'pe be', Busqueda)), ['u3']);
    equal('por lote: "12" encuentra el 12 y el 120 (partes del numero), no el 7', ids(Q.search(users, '12', Busqueda)), ['u1', 'u4']);
    equal('"lote 7" y "casa 7" encuentran la casa 7 (el lote se busca tal como esta anotado y como sale en la tarjeta)', [ids(Q.search(users, 'lote 7', Busqueda)), ids(Q.search(users, 'casa 7', Busqueda))], [['u2'], ['u2']]);
    equal('la fase no entra en la busqueda (se busca por nombre o lote: "2" no trae a toda la Fase 2; para eso esta "Por fase")', [ids(Q.search(users, 'fase 2', Busqueda)), ids(Q.search(users, '2', Busqueda))], [[], []]);
    equal('el resultado sigue el orden de siempre (por lote), no por parecido: asi las hojas salen en el orden de las casas', ids(Q.search(Q.neighbors(users), 'e', Busqueda)).join(), ids(Q.neighbors(users)).filter((id) => ids(Q.search(Q.neighbors(users), 'e', Busqueda)).includes(id)).join());
    equal('sin nada escrito salen todos, y una busqueda que no encuentra deja la lista vacia', [Q.search(users, '', Busqueda).length, Q.search(users, '   ', Busqueda).length, Q.search(users, 'zzzzz', Busqueda).length], [5, 5, 0]);
    equal('se combina con lo elegido: entre las casas con lote, "12" deja solo a Juan', ids(Q.search(Q.select(users, { mode: 'casa', types }), '12', Busqueda)), ['u1']);
    equal('sin el modulo de busqueda no se rompe: salen todos', Q.search(users, 'nunez', null).length, 5);
    equal('Fase 2 y Sin fase se escriben como en el reporte', [Q.faseLabel('2'), Q.faseLabel('Fase 3'), Q.faseLabel('')], ['Fase 2', 'Fase 3', 'Sin fase']);

    // La pantalla del reporte
    const rp = read('reportes-ui.js');
    const admin = read('admin.html');
    const core = read('sisdel-core.js');
    yes('el selector "Imprimir" ofrece Solo casas con lote y Solo lotes (sin casa), con cuantos hay de cada uno', /Solo casas con lote/.test(rp) && /Solo lotes, sin casa/.test(rp) && /typeOption\('casa'/.test(rp) && /typeOption\('lote'/.test(rp));
    yes('sin el privilegio "Leer datos financieros" (finanzas.ver) esas dos opciones quedan apagadas y dicen por que; mientras leen los tipos, tambien', /can\('finanzas\.ver'\)/.test(rp) && /necesita el privilegio "Leer datos financieros"/.test(rp) && /leyendo los tipos\.\.\./.test(rp) && /value="\$\{value\}" disabled/.test(rp));
    yes('los tipos salen de las fichas financieras (una lectura de finanzas_residentes con SISDEL.getFinanceResidents) y la nota dice la regla', /S\.getFinanceResidents\(condoId\)/.test(rp) && /sub\(condominioId, 'finanzas_residentes'\)\.get\(SERVER\)/.test(core) && /getFinanceResident, getFinanceResidents,/.test(core) && /se toma por el agua/.test(rp));
    yes('un fallo al leer los tipos lo dice y deja las dos opciones apagadas (no imprime lo que no sabe)', /typeStatus = 'error'/.test(rp) && /No se pudo leer el tipo de cada lote/.test(rp));
    yes('un campo de busqueda por nombre o lote con la busqueda inteligente de todo el sistema (SisdelBusqueda.filter, no includes)', /<label for="pqSearch">Buscar por nombre o lote<\/label>/.test(rp) && /SisdelBusqueda\.filter\(all, pqState\.search, Q\.searchFields\)/.test(rp) && /Q\.search\(base\(\), pqState\.search, SisdelBusqueda\)/.test(rp) && !/\.includes\(pqState\.search/.test(rp));
    yes('en "Elegidos uno por uno" la busqueda filtra la lista para marcar (no las tarjetas) y lo que coincide sale resaltado y escapado', /const searchOn = \(\) => pqState\.mode !== 'picked'/.test(rp) && /if \(pqState\.mode === 'picked'\) paintPick\(\); paintCards\(\);/.test(rp) && /SisdelBusqueda\.highlight\(text, pqState\.search\)/.test(rp));
    yes('el resumen dice cuantas tarjetas coinciden con la busqueda', /que coinciden con/.test(rp) && /Ningún vecino coincide con/.test(rp));
    yes('admin.html carga sisdel-busqueda.js antes de reportes-ui.js', admin.indexOf('src="sisdel-busqueda.js') > 0 && admin.indexOf('src="sisdel-busqueda.js') < admin.indexOf('src="reportes-ui.js'));
    yes('el reporte solo usa privilegios del catalogo (finanzas.ver incluido)', P_ITEM('finanzas.ver'));
}

console.log('\nEntrega GENERAL de claves (el interruptor de Reportes > QR de panico)');
{
    seed();
    store.set('condominios/c1/usuarios/u-admin', { name: 'Admin Uno', role: 'admin' });
    store.set('condominios/c1/usuarios/u-op', { name: 'Operador Sin Claves', role: 'operador' });
    store.set('codigos/VS106', { condominioId: 'c1', userId: 'u-sincancel', role: 'vecino' });
    const staffReq = (uid, data, token) => ({ auth: uid ? { uid, token: token || { condominioId: 'c1' } } : null, data, rawRequest: { headers: { 'user-agent': 'Oficina/1.0' }, ip: '127.0.0.1' } });
    const office = (data, uid = 'u-admin', token) => panicCodeDelivery.run(staffReq(uid, data, token));
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';
    const reveal = (data, ua = IPHONE) => panicCodeReveal.run({ auth: null, data, rawRequest: { headers: { 'user-agent': ua, 'x-forwarded-for': `10.2.0.${++ipCounter % 250}` }, ip: '127.0.0.1' } });
    const peek = async (v) => (await reveal({ action: 'peek', c: 'c1', v })).available;
    const deliveryOf = (v) => store.get(`condominios/c1/panico_entregas/${v}`);

    equal('solo quien ve las claves maneja la entrega general (ni un operador comun ni un vecino)', [await errOf(office({ action: 'generalOn' }, 'u-op')), await errOf(office({ action: 'generalStatus' }, 'u-ana'))], ['permission-denied', 'permission-denied']);
    const off0 = await office({ action: 'generalStatus' });
    equal('al principio esta desactivada y ningun QR ofrece la clave', [off0.ok, off0.active, await peek('u-ana'), await peek('u-maria')], [true, false, false, false]);
    const on = await office({ action: 'generalOn', days: 3 });
    const days = (Date.parse(on.until) - Date.now()) / 86400000;
    equal('activarla (para todos, 3 dias): queda quien la activo, hasta cuando y en cero entregadas', [on.ok, on.active, on.scope, on.startedByName, days > 2.99 && days < 3.01, on.delivered], [true, true, 'todos', 'Admin Uno', true, 0]);
    equal('con la general activa, el QR de cada vecino ofrece su clave (sin activar nada vecino por vecino)', [await peek('u-ana'), await peek('u-maria'), await peek('u-sincancel')], [true, true, true]);
    equal('la ventana de OIKOS de un vecino dice que la general lo cubre', (await office({ action: 'status', residentId: 'u-ana' })).general.covers, true);
    const ana = await reveal({ action: 'claim', c: 'c1', v: 'u-ana' });
    equal('el vecino ve su clave y queda anotada como entregada por la general', [ana.ok, ana.code, deliveryOf('u-ana').status, deliveryOf('u-ana').via, deliveryOf('u-ana').campaignId === on.campaignId, deliveryOf('u-ana').armedByName], [true, 'VA101', 'delivered', 'general', true, 'Admin Uno']);
    equal('una sola vez: otro telefono ya no la ve', [(await reveal({ action: 'claim', c: 'c1', v: 'u-ana' }, 'Android')).ok, await peek('u-ana')], [false, false]);
    await reveal({ action: 'claim', c: 'c1', v: 'u-maria' });
    equal('la oficina ve cuantas van entregadas en esta entrega', (await office({ action: 'generalStatus' })).delivered, 2);
    yes('la general no guarda claves (ni su configuracion ni las entregas)', !/VA101|VM102|VS106/.test(JSON.stringify([...store.entries()].filter(([k]) => /panico_(config|entregas)/.test(k)))));
    const offed = await office({ action: 'generalOff' });
    equal('desactivarla: los QR dejan de mostrar claves (tambien a quien no la recibio)', [offed.ok, offed.active, offed.endedByName, await peek('u-sincancel'), (await reveal({ action: 'claim', c: 'c1', v: 'u-sincancel' })).ok], [true, false, 'Admin Uno', false, false]);
    equal('desactivar dos veces dice que no estaba activa', (await office({ action: 'generalOff' })).ok, false);
    // Activarla otra vez: solo para quien nunca la recibio
    const again = await office({ action: 'generalOn', days: 7 });
    equal('otra entrega general: quien ya la recibio NO la vuelve a ver; los demas si; la anterior queda en la historia', [again.campaignId !== on.campaignId, await peek('u-ana'), await peek('u-maria'), await peek('u-sincancel'), store.get('condominios/c1/panico_config/entregas').history.length], [true, false, false, true, 1]);
    // Para dar la clave OTRA vez a uno que ya la recibio: la oficina (OIKOS), aunque la general este activa
    await office({ action: 'arm', residentId: 'u-ana' });
    equal('a quien ya la recibio, la oficina se la puede volver a dar desde OIKOS', [(await reveal({ action: 'claim', c: 'c1', v: 'u-ana' })).code, deliveryOf('u-ana').via], ['VA101', 'oficina']);
    // Solo para una lista (lo que se ve en el reporte)
    await office({ action: 'generalOff' });
    store.delete('condominios/c1/panico_entregas/u-sincancel');
    store.delete('condominios/c1/panico_entregas/u-maria');
    const list = await office({ action: 'generalOn', days: 1, ids: ['u-maria', 'x/../y', 'u-maria'], label: 'Solo casas con lote' });
    equal('para una lista: solo esos vecinos (sin repetidos ni ids raros) y con el nombre de la lista', [list.scope, list.count, list.label, await peek('u-maria'), await peek('u-sincancel')], ['lista', 1, 'Solo casas con lote', true, false]);
    equal('una lista vacia no se activa', (await office({ action: 'generalOn', ids: [] })).ok, false);
    equal('dias raros se toman como 7', Math.round((Date.parse((await office({ action: 'generalOn', days: 999 })).until) - Date.now()) / 86400000), 7);
    // Se apaga sola
    store.get('condominios/c1/panico_config/entregas').until = new Date(Date.now() - 1000).toISOString();
    equal('al pasar los dias elegidos se apaga sola', [(await office({ action: 'generalStatus' })).active, await peek('u-sincancel')], [false, false]);
    equal('con una entrega vencida, ver el estado no da error y apagarla dice que no esta activa', (await office({ action: 'generalOff' })).ok, false);
    equal('el Master tambien la maneja (en el condominio que elige)', (await office({ action: 'generalStatus', condoId: 'c1' }, 'master', { role: 'master' })).ok, true);
    // El interruptor tiene su privilegio (Configuracion > Privilegios > Reportes): solo lo trae el administrador
    store.set('condominios/c1/usuarios/u-adm2', { name: 'Admin Sin Entrega', role: 'admin', privilegios: { 'reportes.panico_entrega': false } });
    store.set('condominios/c1/usuarios/u-opc', { name: 'Operador Claves', role: 'operador', privilegios: { 'usuarios.ver': true, 'usuarios.codigos': true, 'reportes.ver': true } });
    store.set('condominios/c1/usuarios/u-ope', { name: 'Operador Entrega', role: 'operador', privilegios: { 'usuarios.ver': true, 'usuarios.codigos': true, 'reportes.ver': true, 'reportes.panico_entrega': true } });
    equal('sin "Activar o desactivar la entrega de claves" se ve como esta pero no se enciende ni se apaga (aunque vea las claves)', [
        (await office({ action: 'generalStatus' }, 'u-adm2')).ok, await errOf(office({ action: 'generalOff' }, 'u-adm2')), await errOf(office({ action: 'generalOn' }, 'u-opc')), (await office({ action: 'generalStatus' }, 'u-opc')).ok
    ], [true, 'permission-denied', 'permission-denied', true]);
    equal('a un operador que ve las claves se le puede marcar y entonces si la maneja', [(await office({ action: 'generalOn', days: 1 }, 'u-ope')).startedByName, (await office({ action: 'generalOff' }, 'u-ope')).ok], ['Operador Entrega', true]);
    equal('la entrega de un vecino por la oficina (OIKOS) no pide ese privilegio', (await office({ action: 'status', residentId: 'u-ana' }, 'u-adm2')).ok, true);
    // Un vecino desactivado no la recibe aunque la general este activa
    await office({ action: 'generalOn', days: 1 });
    store.set('condominios/c1/usuarios/u-sincancel', { ...store.get('condominios/c1/usuarios/u-sincancel'), active: false });
    equal('un vecino desactivado no la recibe aunque la general este activa', [await peek('u-sincancel'), (await reveal({ action: 'claim', c: 'c1', v: 'u-sincancel' })).ok], [false, false]);
}

console.log('\nReglas y paginas');
{
    const rules = read('firestore.rules');
    yes('las reglas no dejan leer ni escribir los telefonos vinculados desde el navegador', /match \/panico_dispositivos\/\{deviceId\} \{\s*allow read, write: if false;\s*\}/.test(rules));
    yes('ni las entregas de la clave', /match \/panico_entregas\/\{userId\} \{\s*allow read, write: if false;\s*\}/.test(rules));
    // panico_config tambien guarda la configuracion del boton ('general', Configuracion > Boton de panico): el navegador solo alcanza ese documento
    yes('ni la entrega general', /allow read: if docId == 'general' && \(isMaster\(\) \|\| pPanicoConfigurar\(condoId\)\);/.test(rules) && /function panicConfigOk\(\) \{\s*let d = request\.resource\.data;\s*return docId == 'general'/.test(rules)
        && (rules.match(/match \/panico_config\/\{docId\}/g) || []).length === 1);
    const index = read('functions/index.js');
    yes('functions/index.js publica linkPanicDevice y panicDevice', /require\('\.\/src\/panico-qr'\)/.test(index) && /linkPanicDevice, panicDevice/.test(index));
    yes('y las dos de la entrega de la clave', /const \{ linkPanicDevice, panicDevice, panicCodeDelivery, panicCodeReveal \} = require\('\.\/src\/panico-qr'\)/.test(index) && /linkPanicDevice, panicDevice, panicCodeDelivery, panicCodeReveal,/.test(index));
    const page = read('panico.html');
    yes('panico.html no carga el SDK de Firebase (abre rapido) y llama al servidor con panico-qr.js', !/firebasejs/.test(page) && /Q\.callFunction\(Q\.functionUrl\(location, name, forceProd\)/.test(page));
    yes('panico.html no se indexa ni manda su direccion a otros sitios', /<meta name="robots" content="noindex, nofollow">/.test(page) && /<meta name="referrer" content="no-referrer">/.test(page));
    yes('el codigo no se queda en la pagina ni en el telefono: se borra del campo y solo se guarda la clave del vinculo', /input\.value = ''; \/\/ el codigo no se queda en la pagina/.test(page) && /link = \{ secret: res\.secret, name: res\.name, casa: res\.casa, condoName: res\.condoName, canCancel: res\.canCancel, at: /.test(page) && !/code:\s*code[\s\S]{0,40}saveLink/.test(page));
    yes('panico.html pinta los datos del vecino con textContent (nunca como HTML)', !/innerHTML/.test(page.split('<script>').slice(1).join('')));
    const R = require('../functions/src/recordatorios-core.js');
    const closing = R.accessCodeText({ name: 'X', code: 'Y', condoName: '' }).split('\n').pop();
    yes('la clave entregada con el QR lleva el mismo aviso del mensaje "Enviar clave de acceso"', /^Favor guarde y no comparta su clave\./.test(closing) && page.includes(`<p class="pq-notice" id="pqRevealNotice">${closing}</p>`));
    yes('la clave se pide al servidor solo al tocar "Ver mi clave" (abrir la pagina o una vista previa del enlace no la gasta)', page.split("action: 'claim'").length === 2 && page.indexOf("action: 'claim'") > page.indexOf("$('pqRevealBtn').addEventListener('click'") && /api\('panicCodeReveal', \{ action: 'peek'/.test(page));
    yes('la clave se pinta con textContent y no se guarda en el telefono (solo la hora en que se vio)', /\$\('pqRevealCode'\)\.textContent = showing \? reveal\.code : '';/.test(page) && /safeStorage\.setItem\(SHOW_FLAG, String\(Date\.now\(\)\)\)/.test(page) && !/setItem\([^)]*(code|reveal)/.test(page));
    yes('"Ya la guarde" la borra de la pantalla y un telefono vinculado ve el boton sin esperar a nada mas', /\$\('pqRevealDone'\)\.addEventListener\('click', \(\) => \{\s*if \(!confirm\(/.test(page) && /if \(!link && !peekDone\) return;/.test(page) && /\$\('pqStepPanic'\)\.hidden = blocked \|\| !link;/.test(page));
    yes('si ya se entrego, el paso de vincular dice cuando y en que telefono (para que el vecino sepa si fue el)', /La clave de este QR ya se entregó el \$\{when\}/.test(page) && /id="pqDelivered"/.test(page));
    const v = (f, name) => (read(f).match(new RegExp(`${name.replace('.', '\\.')}\\?v=(\\w+)`)) || [])[1];
    yes('panico-qr.js lleva la misma version en admin.html y panico.html', v('admin.html', 'panico-qr.js') && v('admin.html', 'panico-qr.js') === v('panico.html', 'panico-qr.js'));
    const admin = read('admin.html');
    yes('admin.html carga panico-qr.js antes de reportes-ui.js', admin.indexOf('src="panico-qr.js') > 0 && admin.indexOf('src="panico-qr.js') < admin.indexOf('src="reportes-ui.js'));
    const rp = read('reportes-ui.js');
    yes('el reporte usa la libreria de vendor/ y el privilegio reportes.panico_qr', /tag\.src = PQ\(\)\.QR_LIB;/.test(rp) && /can\('reportes\.panico_qr'\)/.test(rp) && /else if \(def\.id === 'panico-qr'\) renderPanicQr\(def\);/.test(rp));
    yes('la vista previa muestra TODAS las tarjetas (no solo las primeras), pintadas de 40 en 40 y cortando la pintada anterior al cambiar un filtro', /const cards = Q\.cardsFor\(list, origin, condoId\);/.test(rp) && !/list\.slice\(0, PREVIEW\)/.test(rp) && /const PREVIEW_CHUNK = 40;/.test(rp) && /if \(mine !== paintSeq \|\| !preview\.isConnected\) return;/.test(rp) && /if \(next < cards\.length\) setTimeout\(paintChunk, 0\);/.test(rp));
    yes('el reporte trae el interruptor "Entrega de claves con el QR" solo para quien ve las claves, y llama al servidor (panicCodeDelivery)',
        /const canDeliver = can\('usuarios\.codigos'\) && !!\(window\.sisdelFirebase && window\.sisdelFirebase\.functions\);/.test(rp) && /\$\{canDeliver \? `<div class="card rp-card pq-dlv" id="pqDelivery">/.test(rp)
        && /httpsCallable\('panicCodeDelivery'\)\(\{ condoId, \.\.\.payload \}\)/.test(rp) && /role="switch" aria-checked="false"/.test(rp));
    yes('activar y desactivar piden confirmar, advierten de los QR ya pegados y dicen para quien y cuantos dias',
        /runGeneral\(\{ action: 'generalOff' \}/.test(rp) && /Desactivar la entrega de claves\?/.test(rp) && /la PRIMERA persona que escanee el QR de cada vecino verá su clave una sola vez \(también en los QR que ya estén pegados/.test(rp)
        && /runGeneral\(\{ action: 'generalOn', days, \.\.\.\(list \? \{ ids: list\.map\(\(u\) => u\.id\), label: listLabel\(\) \} : \{\}\) \}/.test(rp) && /<option value="7" selected>7 días<\/option>/.test(rp));
    yes('el interruptor se enciende solo con "Activar o desactivar la entrega de claves con el QR"; sin el se ve el estado y un aviso',
        /const canSwitch = canDeliver && can\('reportes\.panico_entrega'\);/.test(rp) && /sw\.disabled = generalBusy \|\| !general \|\| !canSwitch;/.test(rp) && /if \(!general \|\| generalBusy \|\| !canSwitch\) return;/.test(rp) && /id="pqDlvNoPriv"/.test(rp));
    const Pq = require('../privilegios.js');
    yes('el privilegio esta en Configuracion > Privilegios > Reportes, debajo de QR de panico, sensible, lo exige el servidor y solo lo trae el administrador',
        Pq.itemOf('reportes.panico_entrega').parent === 'reportes.panico_qr' && Pq.itemOf('reportes.panico_entrega').sensitive === true && Pq.itemOf('reportes.panico_entrega').enforce === 'reglas'
        && Pq.has('admin', {}, 'reportes.panico_entrega') && !Pq.has('operador', { 'reportes.ver': true }, 'reportes.panico_entrega') && !Pq.templateById('sys-admin-delegado').claves.includes('reportes.panico_entrega'));
    yes('lo que dice el servidor (quien la activo) se pinta con textContent', /\$\('pqDlvText'\)\.textContent = text;/.test(rp) && /\$\('pqDlvState'\)\.textContent = /.test(rp));
    yes('reportes-ui.js lleva la misma version en admin.html y en finanzas.html (que lo carga para el QR de panico)', (admin.match(/reportes-ui\.js\?v=(\w+)/) || [])[1] === (read('finanzas.html').match(/reportes-ui\.js\?v=(\w+)/) || [])[1]);
    yes('el reporte avisa si el boton de panico de vecinos esta apagado en RONDIN', /SisdelRondas\.neighborPanicEnabled\(\)\.then/.test(rp) && /los QR no enviarán alertas hasta activarlo/.test(rp));
    yes('el reporte no manda nada a otro servicio para hacer el QR (sin APIs de QR externas)', !/api\.qrserver|chart\.googleapis|quickchart/i.test(rp + read('panico-qr.js')));
}

console.log('\nUna entrega de la oficina que deja ver la clave DOS veces (usesLeft, para un caso puntual: 2026-11-30)');
{
    seed();
    const reveal2 = (data, ua) => panicCodeReveal.run({ auth: null, data, rawRequest: { headers: { 'user-agent': ua, 'x-forwarded-for': `10.2.0.${++ipCounter % 250}` }, ip: '127.0.0.1' } });
    const path2 = 'condominios/c1/panico_entregas/u-ana';
    store.set(path2, { userId: 'u-ana', condominioId: 'c1', status: 'armed', via: 'oficina', armedAt: new Date().toISOString(), armedUntil: new Date(Date.now() + 86400000).toISOString(), armedByName: 'Soporte', usesLeft: 2, history: [] });
    const one = await reveal2({ action: 'claim', c: 'c1', v: 'u-ana' }, 'iPhone');
    equal('la primera vista muestra la clave y la entrega SIGUE activa con una vista mas (queda en la historia)', [one.ok, one.code, store.get(path2).status, store.get(path2).usesLeft, store.get(path2).history.length, store.get(path2).history[0].status], [true, 'VA101', 'armed', 1, 1, 'delivered']);
    equal('el QR la sigue ofreciendo', (await reveal2({ action: 'peek', c: 'c1', v: 'u-ana' }, 'Android')).available, true);
    const two = await reveal2({ action: 'claim', c: 'c1', v: 'u-ana' }, 'Android');
    equal('la segunda vista tambien, y con ella queda entregada como siempre', [two.ok, two.code, store.get(path2).status, store.get(path2).usesLeft], [true, 'VA101', 'delivered', 0]);
    equal('una tercera ya no (ni la ofrece)', [(await reveal2({ action: 'claim', c: 'c1', v: 'u-ana' }, 'otro')).ok, (await reveal2({ action: 'peek', c: 'c1', v: 'u-ana' }, 'otro')).available], [false, false]);
}

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) failures.forEach((f) => console.log(`  - ${f}`));
process.exit(failures.length ? 1 : 0);
