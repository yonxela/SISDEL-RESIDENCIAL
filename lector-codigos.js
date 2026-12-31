/* ═══════════════════════════════════════════════════════════════
   SISDEL - Lector de codigos USB (de pistola) para la garita
   ───────────────────────────────────────────────────────────────
   Pedido del usuario el 2026-11-23: "ese lector de codigo QR para leer el marbete es marca BROCS... me muestra el codigo en
   una hoja en blanco, pero necesito que agregues esa opcion para usuario garita, para que cuando el vecino pase con su
   marbete con QR se pueda leer con este lector".

   Un lector USB (cable o receptor inalambrico) se comporta como un TECLADO: "escribe" el codigo muy rapido y casi siempre
   termina con Enter (a veces Tab). No hay nada que instalar. Este modulo reconoce esa rafaga de teclas en CUALQUIER parte de
   la pagina (sin tener que tocar un campo), la separa de alguien que escribe a mano y entrega el codigo.

   Dos partes (UMD: navegador y Node):
     - createDetector(opts): la logica pura. Se le dan las teclas con su hora y dice que hacer con cada una. Se prueba en Node.
     - attach(doc, opts): lo conecta a la pagina (keydown en fase de captura, Enter y Tab que no deben activar un boton ni
       enviar un formulario, y el cierre por silencio cuando el lector no manda Enter).
     - normalize(texto): el codigo como lo entiende el sistema (mayusculas, sin espacios ni caracteres de control, sin el
       prefijo de simbologia que algunos lectores agregan) y, si trae simbolos que un teclado de otro idioma cambia, las
       lecturas alternativas.

   Como distingue al lector de una persona: el lector escribe a 2-40 ms por letra; una persona a 100 ms o mas. Se mira la MEDIANA
   del tiempo entre letras (60 ms o menos) de la ultima tanda (huecos de hasta medio segundo: un lector inalambrico o un equipo
   ocupado se traban un momento en medio del codigo y eso no debe partir la lectura) y despues Enter o Tab.

   Donde este el cursor (pedido del usuario el 2026-12-02: "es importante que lea aunque el cursor este en cualquier parte de este
   formulario"; en otra maquina solo leia con el cursor en la casilla de busqueda y varios QR salieron invalidos):
     - FUERA DE TODA CASILLA (la pagina, un boton): lo que se escribe ahi no va a ningun lado, asi que todo lo que llegue con Enter
       es una lectura, AUNQUE NO TENGA EL RITMO de un lector (un lector lento, un equipo que atrasa las teclas o alguien que escribe
       el codigo sin tocar la casilla). Antes, si el ritmo no cuadraba, la lectura se perdia sin aviso.
     - En la casilla de codigo (allowIn): con el ritmo de un lector es una lectura (la casilla queda vacia); si no, el Enter lo envia
       la casilla como siempre (busqueda manual).
     - En cualquier otra casilla (una busqueda, un numero): solo una rafaga claramente de lector (40 ms o menos, 6 o mas letras) y
       la casilla vuelve a quedar como estaba antes de la rafaga.
   Lectores en "modo Alt" (cada letra llega como Alt + su numero en el teclado numerico, comun en Windows con teclado en espanol):
   se arman las letras aqui mismo, porque fuera de una casilla el navegador no las escribe.
   ═══════════════════════════════════════════════════════════════ */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SisdelLector = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const DEFAULTS = {
        fastMedian: 60,      // ms: mediana entre letras de una tanda de lector (una persona va a 100 ms o mas)
        strictMedian: 40,    // ms: en otra casilla (una busqueda, un numero) solo una rafaga claramente de lector...
        otherMinLength: 6,   // ... y de 6 letras o mas
        hiccupGap: 500,      // ms: un hueco mayor separa tandas (lo de antes ya no es parte de la lectura)
        breakGap: 2500,      // ms: tanto tiempo sin teclas y lo escrito antes se olvida
        endGap: 1000,        // ms: lo que puede tardar el Enter despues de la ultima letra
        minLength: 4,        // letras: menos que esto no es un codigo
        maxLength: 64,       // letras: se guardan las ultimas 64 (ningun codigo del sistema es mas largo)
        idleMs: 650,         // ms de silencio para cerrar una lectura sin Enter (mas que hiccupGap: un lector trabado no se parte)
        idleMinLength: 8,    // letras: sin Enter solo se acepta una tanda larga...
        idleMaxMedian: 35    // ... y muy rapida
    };
    // Teclas que no cortan una rafaga (el lector manda Shift entre las mayusculas y las minusculas)
    const NEUTRAL = ['Shift', 'CapsLock', 'Control', 'Alt', 'AltGraph', 'Meta', 'Dead', 'Unidentified', 'NumLock', 'ScrollLock'];
    const MODES = ['page', 'field', 'other'];

    function median(list) {
        if (!list.length) return 0;
        const s = list.slice().sort((a, b) => a - b);
        const m = s.length >> 1;
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }
    const round1 = (n) => Math.round(n * 10) / 10;

    // ── Logica pura ──
    function createDetector(options) {
        const o = Object.assign({}, DEFAULTS, options || {});
        let chars = [];
        let times = [];
        let altDigits = '';   // modo Alt: los numeros que llevan con Alt apretado

        function reset() { chars = []; times = []; altDigits = ''; }
        // La ultima tanda: desde el ultimo hueco de mas de hiccupGap
        function segmentStart() {
            let i = chars.length - 1;
            while (i > 0 && times[i] - times[i - 1] <= o.hiccupGap) i--;
            return Math.max(0, i);
        }
        function statsFrom(from) {
            const gaps = [];
            for (let i = from + 1; i < chars.length; i++) gaps.push(times[i] - times[i - 1]);
            const n = chars.length - from;
            return {
                n, gaps,
                avg: n > 1 ? (times[chars.length - 1] - times[from]) / (n - 1) : 0,
                max: gaps.length ? Math.max.apply(null, gaps) : 0,
                median: median(gaps)
            };
        }
        function build(from, endedBy, machine, mode) {
            const s = statsFrom(from);
            return {
                text: chars.slice(from).join(''), length: s.n, endedBy, machine: !!machine, mode: mode || 'field',
                startedAt: times[from], endedAt: times[times.length - 1],
                avgGap: round1(s.avg), maxGap: round1(s.max), medianGap: round1(s.median)
            };
        }
        // ¿La ultima tanda tiene el ritmo de un lector? (en otra casilla se pide mas)
        function machineLike(s, mode) {
            if (mode === 'other') return s.n >= Math.max(o.minLength, o.otherMinLength) && s.median <= o.strictMedian;
            return s.n >= o.minLength && s.median <= o.fastMedian;
        }
        function pushChar(k, t) {
            if (chars.length && t - times[times.length - 1] > o.breakGap) reset();
            const startsSegment = !chars.length || t - times[times.length - 1] > o.hiccupGap;
            chars.push(k);
            times.push(t);
            if (chars.length > o.maxLength) { chars.shift(); times.shift(); }
            return { action: chars.length >= 3 ? 'swallow' : 'buffer', segmentStart: startsSegment };
        }

        // Una tecla: { key, code, repeat, ctrl, alt, meta, composing }, a la hora t (ms), en `mode`:
        //   'page'  = fuera de toda casilla; 'field' = la casilla de codigo; 'other' = otra casilla.
        // Devuelve { action: 'ignore' | 'buffer' | 'swallow' | 'scan', scan?, miss?, segmentStart? }:
        //   buffer  = parece parte de una lectura (todavia no se sabe)
        //   swallow = ya es una lectura en curso: fuera de las casillas la pagina no debe hacer nada con la tecla
        //   scan    = lectura completa (Enter o Tab): la pagina no debe activar un boton ni enviar un formulario con esa tecla
        //   miss    = (con 'ignore') llego un Enter despues de varias letras que NO se tomaron como lectura: para el diagnostico
        function key(e, t, mode) {
            const m = MODES.indexOf(mode) >= 0 ? mode : 'field';
            if (!e || e.composing || e.repeat) { reset(); return { action: 'ignore' }; }
            const k = e.key;
            // Modo Alt: Alt + numeros del teclado numerico = una letra (se arma al soltar Alt, ver keyUp)
            if (e.alt && !e.ctrl && !e.meta && typeof e.code === 'string' && /^Numpad[0-9]$/.test(e.code)) {
                altDigits = (altDigits + e.code.slice(6)).slice(-4);
                return { action: chars.length >= 3 ? 'swallow' : 'buffer' };
            }
            if (typeof k === 'string' && k.length === 1) {
                // AltGr llega como Ctrl + Alt: es una letra normal. Ctrl, Alt o Meta solos son atajos
                const shortcut = e.meta || (e.ctrl && !e.alt) || (e.alt && !e.ctrl);
                if (shortcut) { reset(); return { action: 'ignore' }; }
                return pushChar(k, t);
            }
            if (k === 'Enter' || k === 'Tab') {
                if (!chars.length) { reset(); return { action: 'ignore' }; }
                const lastGap = t - times[times.length - 1];
                const from = segmentStart();
                const s = statsFrom(from);
                if (lastGap <= o.endGap && machineLike(s, m)) {
                    const scan = build(from, k, true, m);
                    reset();
                    return { action: 'scan', scan };
                }
                // Fuera de toda casilla lo que llega con Enter no puede ser otra cosa que un codigo (aunque no tenga el ritmo de un lector)
                if (m === 'page' && k === 'Enter' && chars.length >= o.minLength && lastGap <= o.breakGap) {
                    const scan = build(0, k, false, m);
                    reset();
                    return { action: 'scan', scan };
                }
                const miss = chars.length >= o.minLength ? build(0, k, false, m) : null;
                reset();
                return miss ? { action: 'ignore', miss } : { action: 'ignore' };
            }
            if (NEUTRAL.indexOf(k) >= 0) return { action: 'ignore' };
            reset();   // Retroceso, Escape, flechas...: es una persona
            return { action: 'ignore' };
        }

        // Al soltar una tecla: en modo Alt, soltar Alt entrega la letra de los numeros que se marcaron (Alt+0077 = "M")
        function keyUp(e, t) {
            if (!e || e.key !== 'Alt' || !altDigits) return { action: 'ignore' };
            const n = parseInt(altDigits, 10);
            altDigits = '';
            if (!(n >= 32 && n <= 255) || n === 127) return { action: 'ignore' };
            return pushChar(String.fromCharCode(n), t);
        }

        // Pasado un silencio (opts.idleMs) sin teclas: una tanda larga y rapidisima se cierra sola (lectores sin Enter)
        function idle(t, mode) {
            if (!chars.length) return null;
            const last = t - times[times.length - 1];
            const from = segmentStart();
            const s = statsFrom(from);
            if (last >= o.idleMs && s.n >= o.idleMinLength && s.median <= o.idleMaxMedian && (mode !== 'other' || machineLike(s, 'other'))) {
                const scan = build(from, 'ninguno', true, mode);
                reset();
                return scan;
            }
            if (last >= o.breakGap) reset();
            return null;
        }

        return { key, keyUp, idle, reset, size: () => chars.length, options: o };
    }

    // ── El codigo como lo entiende el sistema ──
    // Lo que un teclado en espanol escribe cuando el lector esta configurado como teclado en ingles (la tecla fisica es la misma):
    // "'" en lugar de "-", "-" en lugar de "/", "Ñ" en lugar de ":", "ñ" en lugar de ";", "?" en lugar de "_" y "_" en lugar de "?"
    const LAYOUT_FIX = { "'": '-', '-': '/', 'Ñ': ':', 'ñ': ';', '?': '_', '_': '?', '¿': '+', '¡': '=' };

    function clean(text) {
        let t = String(text == null ? '' : text);
        t = t.replace(/[\u0000-\u001f\u007f]/g, '');          // caracteres de control (STX, ETX, CR...)
        t = t.replace(/^\][A-Za-z][0-9A-Za-z]/, '');           // prefijo de simbologia AIM (]Q1, ]C0...) si el lector lo manda
        return t.replace(/\s+/g, '').toUpperCase();
    }
    // Un marbete (MAR...), un marbete general (PRO...) o un pase (VIS...) metido entre otras letras: lo que quedo escrito de una lectura anterior en la casilla,
    // o basura que el lector agrega antes o despues. Se toma cada tramo de letras y numeros y, dentro de el, desde el ultimo MAR o VIS.
    function embeddedCodes(code) {
        const out = [];
        for (const run of String(code).split(/[^A-Z0-9]+/)) {
            if (run.length < 8) continue;
            const i = Math.max(run.lastIndexOf('MAR'), run.lastIndexOf('VIS'));
            if (i >= 0 && run.length - i >= 8) out.push(run.slice(i));
            // El marbete general del propietario (PRO + 9, 2026-12-31): mide siempre 12, asi tambien sale con basura despues
            const p = run.lastIndexOf('PRO');
            if (p >= 0 && run.length - p >= 12) out.push(run.slice(p, p + 12));
        }
        return out;
    }
    // { code, alternatives, odd, panic }: code es la lectura limpia; alternatives, otras lecturas posibles: con los simbolos que un
    // teclado de otro idioma cambia (solo si los trae) y el marbete o pase que venga metido entre otras letras. panic: es el QR del
    // boton de panico de un vecino (un enlace a panico.html), que no sirve para entrar.
    function normalize(text) {
        const code = clean(text);
        const odd = /[^A-Z0-9\-.]/.test(code);
        const alternatives = [];
        const add = (c) => { if (c && c !== code && alternatives.indexOf(c) < 0) alternatives.push(c); };
        let fixed = code;
        if (odd) {
            fixed = code.split('').map((c) => (Object.prototype.hasOwnProperty.call(LAYOUT_FIX, c) ? LAYOUT_FIX[c] : c)).join('');
            add(fixed);
        }
        embeddedCodes(code).forEach(add);
        if (fixed !== code) embeddedCodes(fixed).forEach(add);
        const panic = /PANICO/.test(code) || /PANICO/.test(fixed);
        return { code, alternatives, odd, panic };
    }

    // ── Conexion con la pagina ──
    const EDITABLE_TYPES = ['text', 'search', 'tel', 'url', 'email', 'password', 'number', ''];
    function isEditable(el) {
        if (!el || !el.tagName) return false;
        const tag = String(el.tagName).toLowerCase();
        if (tag === 'textarea' || tag === 'select') return true;
        if (tag === 'input') return EDITABLE_TYPES.indexOf(String(el.type || '').toLowerCase()) >= 0;
        return !!el.isContentEditable;
    }

    // opts: { onScan(scan), enabled() (opcional: false = no escuchar), allowIn(el) (la casilla de codigo de la garita: ahi una
    // lectura deja la casilla vacia), otherFields (false = en las demas casillas nunca se lee), onMiss(info) (un Enter despues de
    // varias letras que no se tomo como lectura: para el diagnostico) y los de createDetector }
    // Devuelve { detach, state(), test(fn | null), pause(), resume() }.
    function attach(doc, opts) {
        const options = opts || {};
        const det = createDetector(options);
        const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
        let timer = null;
        let paused = false;
        let tester = null;
        let last = null;
        let swallowSpace = false;
        let snap = null;   // { el, value }: lo que tenia la casilla antes de la tanda (para dejarla como estaba)

        const nowOf = (ev) => (ev && typeof ev.timeStamp === 'number' && ev.timeStamp > 0 ? ev.timeStamp : (win && win.performance ? win.performance.now() : Date.now()));
        const active = () => !paused && (typeof options.enabled !== 'function' || options.enabled());
        // Donde llega la tecla: 'page' (ninguna casilla), 'field' (la de codigo), 'other' (otra casilla) o 'none' (no leer ahi)
        function modeOf(el) {
            if (!isEditable(el)) return 'page';
            if (typeof options.allowIn === 'function' && options.allowIn(el)) return 'field';
            return options.otherFields === false ? 'none' : 'other';
        }

        function deliver(scan, el, mode) {
            // Lo que alcanzo a escribirse en la casilla mientras se leia no es texto para ella: la de codigo queda vacia y cualquier
            // otra, como estaba antes de la rafaga
            if (el && typeof el.value === 'string' && (mode === 'field' || mode === 'other')) {
                if (mode === 'field') el.value = '';
                else if (snap && snap.el === el) el.value = snap.value;
            }
            snap = null;
            const n = normalize(scan.text);
            const full = Object.assign({}, scan, { raw: scan.text, code: n.code, alternatives: n.alternatives, odd: n.odd, panic: n.panic, at: Date.now() });
            last = full;
            if (typeof tester === 'function') { try { tester(full); } catch (e) { /* la prueba no frena la pagina */ } return; }
            if (typeof options.onScan === 'function') {
                try { const r = options.onScan(full); if (r && typeof r.catch === 'function') r.catch((e) => console.error('Lector: error al procesar la lectura', e)); }
                catch (e) { console.error('Lector: error al procesar la lectura', e); }
            }
        }

        function arm(el, mode) {
            if (timer) win.clearTimeout(timer);
            timer = win.setTimeout(() => {
                timer = null;
                const scan = det.idle(win.performance ? win.performance.now() : Date.now(), mode);
                if (scan) deliver(scan, el, mode);
            }, (det.options.idleMs || DEFAULTS.idleMs) + 30);
        }
        function after(r, ev, el, mode) {
            if (r.segmentStart && (mode === 'field' || mode === 'other') && el && typeof el.value === 'string') snap = { el, value: el.value };
            if (r.action === 'swallow') {
                // Una rafaga en curso: fuera de las casillas no se escribe nada (un espacio no activa un boton, Firefox no busca con
                // "/"); en una casilla se deja escribir (se ve lo que llega) y se arregla al terminar la lectura
                if (mode === 'page' && ev) { ev.preventDefault(); if (ev.key === ' ') swallowSpace = true; }
                arm(el, mode);
            } else if (r.action === 'buffer') {
                arm(el, mode);
            }
        }

        function onKeyDown(ev) {
            if (!active()) { det.reset(); return; }
            const el = ev.target;
            const mode = modeOf(el);
            if (mode === 'none') { det.reset(); return; }
            const r = det.key({ key: ev.key, code: ev.code, repeat: ev.repeat, ctrl: ev.ctrlKey, alt: ev.altKey, meta: ev.metaKey, composing: ev.isComposing }, nowOf(ev), mode);
            if (r.action === 'scan') {
                // El Enter o el Tab final no deben activar un boton con el foco, enviar el formulario ni cambiar de campo
                ev.preventDefault();
                ev.stopImmediatePropagation();
                if (timer) { win.clearTimeout(timer); timer = null; }
                deliver(r.scan, el, mode);
                return;
            }
            if (r.miss) {
                // Solo interesa en la casilla de codigo (en otra casilla una persona escribe y da Enter: no es nada que diagnosticar)
                snap = null;
                if (mode === 'field' && typeof options.onMiss === 'function') { try { options.onMiss(r.miss); } catch (e) { /* el diagnostico no frena la pagina */ } }
                return;
            }
            after(r, ev, el, mode);
        }
        function onKeyUp(ev) {
            // En un boton con el foco, el espacio actua al soltarse: si era parte de una lectura, no
            if (swallowSpace && ev.key === ' ') { ev.preventDefault(); swallowSpace = false; }
            if (!active() || ev.key !== 'Alt') return;
            const el = ev.target;
            const mode = modeOf(el);
            if (mode === 'none') return;
            after(det.keyUp({ key: ev.key }, nowOf(ev)), null, el, mode);
        }

        doc.addEventListener('keydown', onKeyDown, true);
        doc.addEventListener('keyup', onKeyUp, true);
        return {
            detach() { doc.removeEventListener('keydown', onKeyDown, true); doc.removeEventListener('keyup', onKeyUp, true); if (timer) win.clearTimeout(timer); },
            state() { return { paused, testing: typeof tester === 'function', last }; },
            // En modo prueba las lecturas llegan a fn y no a onScan (para ver si el lector funciona sin tocar la garita)
            test(fn) { tester = typeof fn === 'function' ? fn : null; },
            pause() { paused = true; det.reset(); },
            resume() { paused = false; det.reset(); }
        };
    }

    return { DEFAULTS, createDetector, normalize, clean, attach, isEditable, LAYOUT_FIX, embeddedCodes };
});
