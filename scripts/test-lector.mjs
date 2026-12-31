// Pruebas del lector de codigos USB de la garita (lector-codigos.js): sin emuladores ni navegador.
// La logica con teclas simuladas a distintas velocidades (un lector escribe a pocos ms por letra; una persona, a 100 o mas), el
// codigo normalizado y la conexion con una pagina de mentira (campos, foco, Enter que no debe enviar nada, cierre por silencio).
// La garita de verdad, con una rafaga de teclas en Chrome, se prueba en test-garita-lector.mjs.
// Uso: node test-lector.mjs (tambien corre con npm test).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const L = require('../lector-codigos.js');

let passed = 0;
const failures = [];
function equal(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} -> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`); }
}
const yes = (name, value) => equal(name, !!value, true);

// Escribe `text` en el detector con `gap` ms entre letras desde `t0`; devuelve { actions, t (la hora de la ultima tecla) }
function type(det, text, gap, t0 = 1000, extra = {}) {
    let t = t0;
    const actions = [];
    for (let i = 0; i < text.length; i++) {
        actions.push(det.key({ key: text[i], ...extra }, t).action);
        if (i < text.length - 1) t += gap;
    }
    return { actions, t };
}

console.log('\nLa rafaga de un lector');
{
    const det = L.createDetector();
    const r = type(det, 'MARMWPKCY3TCC', 6);
    equal('las dos primeras letras se esperan y de la tercera en adelante ya es una lectura en curso (no se escribe nada en la pagina)', [r.actions[0], r.actions[1], r.actions[2], r.actions[12]], ['buffer', 'buffer', 'swallow', 'swallow']);
    const end = det.key({ key: 'Enter' }, r.t + 8);
    equal('con Enter termina la lectura', [end.action, end.scan.text, end.scan.length, end.scan.endedBy], ['scan', 'MARMWPKCY3TCC', 13, 'Enter']);
    equal('y mide la velocidad (ms por letra)', [end.scan.avgGap, end.scan.maxGap], [6, 6]);
    equal('despues queda limpio para la siguiente', det.size(), 0);
}
{
    const det = L.createDetector();
    const r = type(det, 'VA101', 15);
    const end = det.key({ key: 'Tab' }, r.t + 20);
    equal('algunos lectores terminan con Tab', [end.action, end.scan.text, end.scan.endedBy], ['scan', 'VA101', 'Tab']);
}
{
    const det = L.createDetector();
    const a = type(det, 'MARTEST1', 4);
    const e1 = det.key({ key: 'Enter' }, a.t + 4);
    const b = type(det, 'MARTEST3', 4, a.t + 900);
    const e2 = det.key({ key: 'Enter' }, b.t + 4);
    equal('dos lecturas seguidas salen una por una', [e1.scan.text, e2.scan.text], ['MARTEST1', 'MARTEST3']);
}
{
    const det = L.createDetector();
    const r = type(det, 'MAR', 5);
    det.key({ key: 'Shift' }, r.t + 2);
    const r2 = type(det, 'tEst1', 5, r.t + 6);
    const end = det.key({ key: 'Enter' }, r2.t + 5);
    equal('el Shift que el lector manda entre mayusculas y minusculas no corta la lectura', [end.action, end.scan.text], ['scan', 'MARtEst1']);
}
{
    const det = L.createDetector();
    const r = type(det, 'AB@1234', 8, 1000, { ctrl: true, alt: true });
    const end = det.key({ key: 'Enter' }, r.t + 8);
    equal('AltGr (Ctrl + Alt) es una letra normal (un "@" o un "|" que pide AltGr)', [end.action, end.scan && end.scan.text], ['scan', 'AB@1234']);
}

console.log('\nUna persona no es un lector');
{
    const det = L.createDetector();
    const r = type(det, 'VA101', 150);
    const end = det.key({ key: 'Enter' }, r.t + 200);
    equal('alguien que escribe a mano (150 ms por letra) en la casilla de codigo no es una lectura: el Enter pasa de largo (lo envia la casilla)', end.action, 'ignore');
    equal('(y queda anotado como "no leido" con su ritmo, para el diagnostico)', [end.miss && end.miss.text, end.miss && end.miss.medianGap, end.miss && end.miss.machine], ['VA101', 150, false]);
}
{
    const det = L.createDetector();
    const r = type(det, 'VA101', 150, 1000);
    const end = det.key({ key: 'Enter' }, r.t + 200, 'page');
    equal('fuera de toda casilla lo que llega con Enter SI es una lectura aunque no tenga el ritmo de un lector (no puede ser otra cosa)', [end.action, end.scan && end.scan.text, end.scan && end.scan.machine, end.scan && end.scan.mode], ['scan', 'VA101', false, 'page']);
}
{
    const det = L.createDetector();
    const r = type(det, 'MARMWPKCY3TCC', 120, 1000);
    const end = det.key({ key: 'Enter' }, r.t + 120, 'page');
    equal('un lector LENTO (120 ms por letra, el caso de la otra maquina) fuera de las casillas se lee completo', [end.action, end.scan && end.scan.text], ['scan', 'MARMWPKCY3TCC']);
}
{
    const det = L.createDetector();
    const r = type(det, 'VA101', 150, 1000);
    const end = det.key({ key: 'Tab' }, r.t + 200, 'page');
    equal('fuera de las casillas, escribir despacio y Tab (moverse por la pagina) no es una lectura', end.action, 'ignore');
}
{
    const det = L.createDetector();
    const a = type(det, 'XY', 100, 1000);
    const b = type(det, 'MARMWPKCY3TCC', 6, a.t + 3000);
    const end = det.key({ key: 'Enter' }, b.t + 6, 'page');
    equal('lo que se tecleo hace mas de 2.5 s no se pega a la lectura', end.scan && end.scan.text, 'MARMWPKCY3TCC');
}
{
    const det = L.createDetector();
    const a = type(det, 'MARMWP', 8, 1000);
    const b = type(det, 'KCY3TCC', 8, a.t + 300);
    const end = det.key({ key: 'Enter' }, b.t + 8);
    equal('un lector que se traba 300 ms en medio del codigo (inalambrico, equipo ocupado) no parte la lectura: llega completa', [end.action, end.scan && end.scan.text, end.scan && end.scan.machine], ['scan', 'MARMWPKCY3TCC', true]);
}
{
    const det = L.createDetector();
    const r = [];
    let t = 1000;
    for (const c of 'MARMWPKCY3TCC') { r.push(det.key({ key: c }, t)); t += [0, 3, 7].includes(r.length) ? 140 : 10; }
    const end = det.key({ key: 'Enter' }, t);
    equal('varios saltos de 140 ms (mas de 90, que antes partian la lectura) tampoco: manda la mediana', [end.action, end.scan && end.scan.text], ['scan', 'MARMWPKCY3TCC']);
}
{
    const det = L.createDetector();
    const r = type(det, 'VA101', 70);
    const end = det.key({ key: 'Enter' }, r.t + 70);
    equal('70 ms por letra (mecanografo rapido) no pasa el promedio de un lector', end.action, 'ignore');
}
{
    const det = L.createDetector();
    const a = type(det, 'MAR', 5);
    const b = type(det, 'TEST1', 5, a.t + 800);
    const end = det.key({ key: 'Enter' }, b.t + 5);
    equal('una pausa de 800 ms en medio separa tandas: solo cuenta lo ultimo (5 letras, que si alcanzan)', [end.action, end.scan.text], ['scan', 'TEST1']);
}
{
    const det = L.createDetector();
    const r = type(det, 'VA1', 5);
    const end = det.key({ key: 'Enter' }, r.t + 5);
    equal('menos de 4 letras no es un codigo (el Enter pasa de largo)', end.action, 'ignore');
}
{
    const det = L.createDetector();
    const r = type(det, 'MARTEST1', 5);
    const late = det.key({ key: 'Enter' }, r.t + 600);
    equal('un Enter que llega medio segundo despues de una rafaga de lector sigue siendo su lectura (lector sin Enter y alguien lo da)', [late.action, late.scan && late.scan.text], ['scan', 'MARTEST1']);
    const r2 = type(det, 'MARTEST1', 5, r.t + 5000);
    const end = det.key({ key: 'Enter' }, r2.t + 1200);
    equal('un Enter que llega mas de un segundo despues, en la casilla de codigo, ya es de una persona', end.action, 'ignore');
}
{
    const det = L.createDetector();
    const r = type(det, 'MARTE', 5);
    det.key({ key: 'Backspace' }, r.t + 5);
    const end = det.key({ key: 'Enter' }, r.t + 10);
    equal('Retroceso, Escape o las flechas cortan: es una persona corrigiendo', end.action, 'ignore');
}
{
    const det = L.createDetector();
    const r = type(det, 'MARTEST1', 5, 1000, { repeat: true });
    equal('una tecla sostenida (repeat) nunca es una lectura', [r.actions.every((a) => a === 'ignore'), det.size()], [true, 0]);
    const r2 = type(det, 'MARTEST1', 5, 3000, { ctrl: true });
    equal('Ctrl+letra son atajos (Ctrl+V pega): no es una lectura', [r2.actions.every((a) => a === 'ignore'), det.size()], [true, 0]);
}
{
    const det = L.createDetector();
    const big = 'A'.repeat(80);
    const r = type(det, big, 3);
    const end = det.key({ key: 'Enter' }, r.t + 3);
    equal('mas de 64 letras no es un codigo de este sistema: se queda con las ultimas 64', [end.action, end.scan && end.scan.length], ['scan', 64]);
}

console.log('\nLectores que no mandan Enter');
{
    const det = L.createDetector();
    const r = type(det, 'MARMWPKCY3TCC', 6);
    equal('antes de que pase el silencio no cierra nada (tampoco en una trabada de medio segundo)', [det.idle(r.t + 100), det.idle(r.t + 500)], [null, null]);
    const scan = det.idle(r.t + 700);
    equal('con 650 ms de silencio una lectura larga y rapida se cierra sola', [scan && scan.text, scan && scan.endedBy], ['MARMWPKCY3TCC', 'ninguno']);
}
{
    const det = L.createDetector();
    const r = type(det, 'VA101', 5);
    equal('una lectura corta sin Enter no se cierra sola (se confundiria con cualquiera)', det.idle(r.t + 800), null);
    equal('y la rafaga vieja se descarta pasados 2.5 s', [det.size(), det.idle(r.t + 3000), det.size()], [5, null, 0]);
}
{
    const det = L.createDetector();
    const r = type(det, 'MARTEST1ABC', 40);
    equal('una rafaga lenta sin Enter (40 ms por letra) tampoco', det.idle(r.t + 400), null);
}

console.log('\nEl codigo como lo entiende el sistema');
{
    equal('mayusculas y sin espacios ni caracteres de control', L.normalize('  mar test 1\r\n').code, 'MARTEST1');
    equal('quita el prefijo de simbologia (]Q1) que algunos lectores agregan', L.normalize(']Q1MARMWPKCY3TCC').code, 'MARMWPKCY3TCC');
    equal('un codigo de letras y numeros no trae alternativas', L.normalize('MARMWPKCY3TCC'), { code: 'MARMWPKCY3TCC', alternatives: [], odd: false, panic: false });
    equal('un marbete pegado a lo que quedo de una lectura anterior: se prueba tambien solo el marbete', L.normalize('MARAB12XYMARMWPKCY3TCC').alternatives, ['MARMWPKCY3TCC']);
    equal('y con basura antes o despues (simbolos): el tramo del marbete', L.normalize('0%86%MARMWPKCY3TCC').alternatives.includes('MARMWPKCY3TCC'), true);
    equal('un pase de visita igual', L.normalize('XXVISMI4K2Z3AB').alternatives, ['VISMI4K2Z3AB']);
    equal('el marbete general del propietario (PRO + 9) metido entre otras letras, tambien con basura despues', [L.normalize('XXPROKRUU6Q4W9').alternatives, L.normalize('PROKRUU6Q4W9ZZ').alternatives, L.normalize('PROKRUU6Q4W9').alternatives], [['PROKRUU6Q4W9'], ['PROKRUU6Q4W9'], []]);
    equal('el QR del boton de panico (un enlace) se reconoce, tambien con el teclado en espanol', [L.normalize('https://garita.app/panico.html?c=abc&v=def').panic, L.normalize('httpsÑ--garita.app-panico.html_c¡abc').panic, L.normalize('MARMWPKCY3TCC').panic], [true, true, false]);
    equal('un lector en teclado de ingles escribe "\'" donde va "-" y "Ñ" donde va ":": se ofrece la lectura corregida', L.normalize("VIS'TEST").alternatives, ['VIS-TEST']);
    equal('(y la lectura de verdad se conserva primero)', L.normalize("VIS'TEST").code, "VIS'TEST");
    equal('nada de lo recibido (vacio, null) rompe', [L.normalize('').code, L.normalize(null).code, L.normalize(undefined).alternatives], ['', '', []]);
}

console.log('\nConectado a una pagina');
// Una pagina de mentira: reloj manual, un solo escuchador por tipo de evento y campos con foco
function makePage() {
    const page = { now: 0, handlers: { keydown: [], keyup: [] }, timers: [] };
    page.win = {
        performance: { now: () => page.now },
        setTimeout: (fn, ms) => { const t = { fn, at: page.now + ms, on: true }; page.timers.push(t); return t; },
        clearTimeout: (t) => { if (t) t.on = false; }
    };
    page.doc = {
        defaultView: page.win,
        addEventListener: (type, fn) => { page.handlers[type].push(fn); },
        removeEventListener: (type, fn) => { page.handlers[type] = page.handlers[type].filter((f) => f !== fn); }
    };
    page.advance = (ms) => {
        const end = page.now + ms;
        for (;;) {
            const next = page.timers.filter((t) => t.on && t.at <= end).sort((a, b) => a.at - b.at)[0];
            if (!next) break;
            page.now = next.at; next.on = false; next.fn();
        }
        page.now = end;
    };
    // Una tecla en un elemento: devuelve si la pagina la dejo pasar (false = preventDefault)
    page.press = (target, key, opts = {}) => {
        const ev = { key, target, timeStamp: page.now, repeat: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, ...opts, prevented: false, stopped: false };
        ev.preventDefault = () => { ev.prevented = true; };
        ev.stopImmediatePropagation = () => { ev.stopped = true; };
        page.handlers.keydown.forEach((fn) => fn(ev));
        return ev;
    };
    page.release = (target, key, opts = {}) => {
        const ev = { key, target, timeStamp: page.now, ...opts, prevented: false };
        ev.preventDefault = () => { ev.prevented = true; };
        page.handlers.keyup.forEach((fn) => fn(ev));
        return ev;
    };
    page.burst = (target, text, gap, end = 'Enter') => {
        const evs = [];
        for (const c of text) {
            evs.push(page.press(target, c));
            if (target && typeof target.value === 'string' && !evs[evs.length - 1].prevented) target.value += c;
            page.advance(gap);
        }
        if (end) evs.push(page.press(target, end));
        return evs;
    };
    return page;
}
const body = { tagName: 'BODY' };
const button = { tagName: 'BUTTON', type: 'button' };
const manual = { tagName: 'INPUT', type: 'text', id: 'manualCode', value: '' };
const other = { tagName: 'INPUT', type: 'text', id: 'otro', value: '' };
const checkbox = { tagName: 'INPUT', type: 'checkbox' };
const allowIn = (el) => el.id === 'manualCode';
{
    equal('los campos de texto son editables; un boton, el cuerpo y una casilla no', [L.isEditable(manual), L.isEditable({ tagName: 'TEXTAREA' }), L.isEditable({ tagName: 'DIV', isContentEditable: true }), L.isEditable(button), L.isEditable(body), L.isEditable(checkbox)], [true, true, true, false, false, false]);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    const evs = page.burst(body, 'MARMWPKCY3TCC', 6);
    equal('sin tocar ningun campo: la lectura llega con el codigo y como se leyo', [got.length, got[0].code, got[0].raw, got[0].endedBy], [1, 'MARMWPKCY3TCC', 'MARMWPKCY3TCC', 'Enter']);
    equal('el Enter final no hace nada en la pagina (ni activa un boton ni envia un formulario)', [evs[evs.length - 1].prevented, evs[evs.length - 1].stopped], [true, true]);
    equal('de la tercera letra en adelante la pagina no escribe nada (Firefox busca con "/" y "\'")', evs.slice(0, 13).map((e) => e.prevented).filter(Boolean).length, 11);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    const evs = page.burst(button, 'MARTEST1', 5);
    equal('con un boton con el foco (el de Confirmar Ingreso): el Enter del lector NO lo activa', [got.length, evs[evs.length - 1].prevented], [1, true]);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    manual.value = '';
    page.burst(manual, 'MARTEST1', 5);
    equal('en el campo de codigo tambien: se ve lo que llega, se borra al terminar y el formulario no se envia', [got.length, got[0].code, manual.value], [1, 'MARTEST1', '']);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    manual.value = 'MARAB12XY';
    page.burst(manual, 'MARTEST1', 5);
    equal('la casilla de codigo queda vacia (tampoco queda lo de una lectura anterior que no sirvio)', [got[0].code, manual.value], ['MARTEST1', '']);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    other.value = 'juan ';
    const evs = page.burst(other, 'MARTEST1', 5);
    equal('en cualquier otra casilla (la busqueda del historial) una rafaga de lector SI se lee y la casilla queda como estaba', [got.length, got[0] && got[0].code, other.value, evs[evs.length - 1].prevented], [1, 'MARTEST1', 'juan ', true]);
    equal('(mientras llega, las letras se dejan escribir: no se frena ninguna antes del Enter)', evs.slice(0, -1).some((e) => e.prevented), false);
}
{
    const page = makePage();
    const got = [];
    const misses = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn, onMiss: (m) => misses.push(m) });
    other.value = '';
    const evs = page.burst(other, 'garcia', 150);
    equal('en otra casilla, una persona escribiendo y dando Enter: nada se lee, nada se borra, el Enter es suyo y no se anota', [got.length, other.value, evs[evs.length - 1].prevented, misses.length], [0, 'garcia', false, 0]);
    page.advance(3000);
    other.value = '';
    page.burst(other, 'VA1012', 20);
    equal('en otra casilla se pide una rafaga claramente de lector: 6 letras a 20 ms si se leen', got.length, 1);
    page.advance(3000);
    page.burst(other, 'VA1012', 50);
    equal('(a 50 ms por letra, en otra casilla, no: puede ser alguien rapido)', got.length, 1);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn, otherFields: false });
    other.value = '';
    page.burst(other, 'MARTEST1', 5);
    equal('con otherFields: false las demas casillas nunca leen', [got.length, other.value], [0, 'MARTEST1']);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    manual.value = '';
    const evs = page.burst(manual, 'VA101', 150);
    equal('una persona escribiendo su codigo en el campo: Enter lo envia ella (el modulo no se mete)', [got.length, manual.value, evs[evs.length - 1].prevented], [0, 'VA101', false]);
}
{
    const page = makePage();
    const got = [];
    const misses = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn, onMiss: (m) => misses.push(m) });
    manual.value = '';
    const evs = page.burst(manual, 'MARMWPKCY3TCC', 110);
    equal('un lector lento en la casilla de codigo: el Enter lo envia la casilla (busqueda manual, que tambien lo encuentra)', [got.length, manual.value, evs[evs.length - 1].prevented], [0, 'MARMWPKCY3TCC', false]);
    equal('y queda anotado para el diagnostico con su ritmo y donde estaba el cursor', [misses.length, misses[0] && misses[0].medianGap, misses[0] && misses[0].mode], [1, 110, 'field']);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    const evs = page.burst(body, 'MARMWPKCY3TCC', 120);
    equal('un lector lento con el cursor fuera de las casillas: se lee (antes se perdia sin aviso) y el Enter no hace nada mas', [got.length, got[0] && got[0].code, got[0] && got[0].machine, evs[evs.length - 1].prevented], [1, 'MARMWPKCY3TCC', false, true]);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    // Lector en modo Alt: cada letra es Alt + su numero en el teclado numerico (Alt+0077 = M); el navegador no la escribe fuera de una casilla
    const altType = (target, text) => {
        for (const c of text) {
            page.press(target, 'Alt', { altKey: true, code: 'AltLeft' });
            for (const d of String(c.charCodeAt(0)).padStart(4, '0')) { page.press(target, d, { altKey: true, code: 'Numpad' + d }); page.advance(2); }
            page.release(target, 'Alt', { code: 'AltLeft' });
            page.advance(4);
        }
        return page.press(target, 'Enter');
    };
    const end = altType(body, 'MARMWPKCY3TCC');
    equal('un lector en modo Alt (Alt + numeros) se arma letra por letra y se lee', [got.length, got[0] && got[0].code, end.prevented], [1, 'MARMWPKCY3TCC', true]);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    page.press(body, 'Alt', { altKey: true, code: 'AltLeft' });
    page.release(body, 'Alt', { code: 'AltLeft' });
    page.press(body, 'Escape');
    equal('soltar Alt sin numeros no escribe nada', got.length, 0);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    page.burst(body, 'MARMWPKCY3TCC', 6, null);
    equal('sin Enter: todavia no', got.length, 0);
    page.advance(800);
    equal('sin Enter: con el silencio la lectura se cierra sola', [got.length, got[0] && got[0].endedBy], [1, 'ninguno']);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    manual.value = '';
    page.burst(manual, 'MARMWPKCY3TCC', 6, null);
    page.advance(800);
    equal('sin Enter en el campo de codigo: se cierra sola y se borra lo que alcanzo a escribirse', [got.length, manual.value], [1, '']);
}
{
    const page = makePage();
    const got = [];
    const lector = L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    const probe = [];
    lector.test((s) => probe.push(s));
    page.burst(body, 'MARTEST1', 5);
    equal('en modo de prueba la lectura llega a la prueba y no a la garita', [probe.length, got.length, lector.state().testing, lector.state().last.code], [1, 0, true, 'MARTEST1']);
    lector.test(null);
    page.advance(500);
    page.burst(body, 'MARTEST3', 5);
    equal('al terminar la prueba vuelve a la garita', [got.length, got[0].code, lector.state().testing], [1, 'MARTEST3', false]);
}
{
    const page = makePage();
    const got = [];
    let on = false;
    const lector = L.attach(page.doc, { onScan: (s) => got.push(s), allowIn, enabled: () => on });
    const off = page.burst(body, 'MARTEST1', 5);
    equal('si la garita no deja leer codigos (enabled false) no hace nada ni toca las teclas', [got.length], [0]);
    equal('apagado (escaner manual desactivado) ninguna tecla se frena: ni el Enter ni el espacio', [off.some((e) => e.prevented)], [false]);
    on = true;
    page.advance(500);
    page.burst(body, 'MARTEST1', 5);
    equal('y cuando puede, lee', got.length, 1);
    lector.pause();
    page.advance(500);
    const evs = page.burst(body, 'MARTEST3', 5);
    equal('en pausa tampoco (mientras otra ventana pide el teclado)', [got.length, evs.some((e) => e.prevented)], [1, false]);
    lector.resume();
    page.advance(500);
    page.burst(body, 'MARTEST3', 5);
    equal('y al reanudar lee de nuevo', got.length, 2);
}
{
    const page = makePage();
    const got = [];
    const lector = L.attach(page.doc, { onScan: (s) => { got.push(s); throw new Error('falla de la garita'); }, allowIn });
    const origError = console.error; console.error = () => {};
    page.burst(body, 'MARTEST1', 5);
    page.advance(500);
    page.burst(body, 'MARTEST3', 5);
    console.error = origError;
    equal('un error al procesar una lectura no deja a la pagina sin lector', got.length, 2);
    lector.detach();
    equal('detach quita los escuchadores', [page.handlers.keydown.length, page.handlers.keyup.length], [0, 0]);
}
{
    const page = makePage();
    const got = [];
    L.attach(page.doc, { onScan: (s) => got.push(s), allowIn });
    const evs = page.burst(body, 'AB CD123', 5);
    equal('un espacio dentro de la lectura no activa nada y se quita del codigo', [got[0].raw, got[0].code, evs[2].prevented], ['AB CD123', 'ABCD123', true]);
}

console.log('\nLa garita y el servidor');
{
    const garita = read('garita.html');
    yes('garita.html carga lector-codigos.js antes del script de la pagina', garita.indexOf('lector-codigos.js') > 0 && garita.indexOf('lector-codigos.js') < garita.indexOf("document.addEventListener('DOMContentLoaded'"));
    // Escaner manual y Control Garita (pedido del usuario el 2026-11-23)
    yes('garita.html es la Central de Monitoreo (antes Control Garita): titulo, encabezado con reloj en vivo y el guardia, y el boton Configuración', /<title>SISDEL - Central de Monitoreo<\/title>/.test(garita) && garita.includes('<h1>CENTRAL DE MONITOREO</h1>') && garita.includes('id="cgClock"') && garita.includes('id="guardName"') && garita.includes('id="btnGaritaConfig"'));
    yes('el lector de marbetes tiene su anillo "LISTO PARA LEER", las ultimas lecturas y la tarjeta del marbete (medallon en relieve) con "Era una salida"', garita.includes('id="cgRing"') && garita.includes('LISTO PARA LEER') && garita.includes('id="lastReads"') && garita.includes('id="lectorOverlay"') && garita.includes('id="lovExit"'));
    yes('la configuracion trae escaner, tiempo (3 a 30), sonido, pantalla completa y probar el lector', ['gcfgScanner', 'gcfgSeconds', 'gcfgSound', 'gcfgFull', 'btnGcfgTest', 'gcfgLastProbe'].every((id) => garita.includes(`id="${id}"`)) && /min="3" max="30"/.test(garita));
    yes('las etiquetas de privilegio del diseno no salen en la pagina real', !/Privilegio nuevo:|Privilegio: /.test(garita));
    yes('cada parte se muestra segun su privilegio (garita.lector, garita.configurar, visitas del dia y el historial)', ['lector: SISDEL.can(\'garita.lector\')', 'configurar: SISDEL.can(\'garita.configurar\')', "if (!g.visitasDia) document.getElementById('visitsCard')", 'if (!g.historial) { document.getElementById(\'historyMonitorContainer\')'].every((t) => garita.includes(t)) && garita.includes('const lectorAllowed = g.lector &&') && garita.includes('if (g.configurar) {'));
    yes('el lector solo lee si el escaner esta activado (o se esta probando)', garita.includes('enabled: () => scannerOn || testing'));
    yes('el escáner viene activado de entrada: solo "off" lo apaga, y se recuerda en este equipo por condominio con tolerancia a que no haya almacenamiento', garita.includes("!== 'off'") && garita.includes("setItem(PREF_KEY, 'off')") && /sisdel_escaner_manual_\$\{condoId\}/.test(garita) && /catch \(e\) \{ return true; \}/.test(garita));
    yes('la configuracion (tiempo, sonido, pantalla completa) se guarda en la computadora y el tiempo se limita de 3 a 30', /sisdel_garita_config_\$\{condoId\}/.test(garita) && garita.includes('SECONDS_MIN = 3, SECONDS_MAX = 30') && garita.includes('c.sound !== false') && garita.includes('c.full === true'));
    yes('lo no guardado se anota en el equipo y se guarda al abrir la garita (lectura pendiente)', garita.includes('sisdel_lector_pend_') && garita.includes('for (const rec of pendRead()) enqueueWrite(rec)'));
    yes('avisa cuando la ventana no esta al frente (el lector escribiria en otra ventana)', garita.includes("nofocus:") && /document\.hasFocus/.test(garita) && garita.includes("addEventListener('blur', refreshLector)"));
    yes('el sonido usa Web Audio (sin archivos): agudo al dia, doble en mora, grave si no entra', garita.includes('createOscillator') && !/<audio|\.mp3|\.wav/.test(garita) && garita.includes("tone === 'late'") && garita.includes("tone === 'bad'"));
    yes('Ultimos accesos sale del registro de accesos (con el medio) y las cifras del dia tambien; la camara de placas solo dice su ultima lectura', garita.includes('SISDEL.getAccessBetween(condoId') && garita.includes("VIA_LABEL = { lector: 'Escáner manual', camara: 'Cámara de placas'") && garita.includes('última lectura') && !/Cámara de placas en línea/.test(garita));
    yes('el registro de camera_logs que escribe la propia garita no levanta otra vez la pantalla de moroso', garita.includes('ownLogs.add(') && garita.includes('ownLogs.has(ownKey)'));
    // 2026-12-02: en otra maquina solo leia con el cursor en la casilla de busqueda y varios QR salieron "INVALIDO"
    yes('la busqueda manual limpia lo escrito como el escaner y prueba sus alternativas (teclado de otro idioma, marbete metido entre otras letras)', garita.includes('SisdelLector.normalize(raw)') && garita.includes('await processCode(n.code, n.alternatives)'));
    yes('un codigo que no sirve muestra lo que se leyo y deja la casilla seleccionada (lo siguiente la reemplaza en vez de pegarse)', garita.includes('`No registrado: ${code}`') && garita.includes('input.select()'));
    yes('el QR del boton de panico dice que no es un marbete', garita.includes("scan.panic) return bad('NO ES UN MARBETE'"));
    yes('lo que no se leyo o no esta registrado se anota en _diag con su ritmo y su forma, nunca el codigo (puede ser una clave)', garita.includes("onMiss: (info) => { if (!testing) lectorDiag('no-leido', info); }") && garita.includes("lectorDiag('no-registrado', scan)") && /shape: raw\.slice\(0, 40\)\.replace\(\/\[A-Za-zÑñ\]\/g, 'A'\)\.replace\(\/\[0-9\]\/g, '9'\)/.test(garita) && (() => { const fn = garita.slice(garita.indexOf('function lectorDiag'), garita.indexOf('const lector = SisdelLector.attach')); return !/\bcode\b|text:|raw:|raw,|: raw\b/.test(fn.replace(/raw\.length|raw\.slice\(0, 40\)\.replace|raw\.slice\(0, 3\)|test\(raw\)|const raw = /g, '')); })());
    yes('lector-codigos.js con la version nueva', garita.includes('lector-codigos.js?v=20261231a'));
    // El _diag que escribe la garita cabe en las reglas (solo esas claves)
    const rules = read('firestore.rules');
    yes('las reglas de _diag aceptan lo que anota el lector (page, at, uid, role, condominioId, ms, net, ua)', rules.includes("request.resource.data.keys().hasOnly(['page', 'at', 'uid', 'role', 'condominioId', 'ms', 'net', 'ua'])"));

}

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
process.exit(failures.length ? 1 : 0);
