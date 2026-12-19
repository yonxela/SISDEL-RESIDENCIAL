/* ═══════════════════════════════════════════════════════════════
   SISDEL - Audio de doble via entre la garita y el vecino que pidio ayuda (pedido del usuario el 2026-11-24)
   ───────────────────────────────────────────────────────────────
   La garita toca "Escuchar / Hablar" en la alerta (panico-alertas.js): su navegador llama al telefono del vecino, que CONTESTA
   SOLO mientras su alerta este abierta (vecino.html y panico.html): la garita escucha lo que pasa y, con "Hablar", le habla.
   El audio va directo entre los dos navegadores (WebRTC); la llamada la pasa el servidor (functions/src/panico-audio.js,
   panicAudio). Nada se graba.
   LIMITES: el telefono del vecino solo contesta con la pagina del boton abierta y la pantalla encendida (el iPhone corta el
   microfono al bloquearse o al pasar a otra app); en redes de celular hace falta un servidor de enlace (TURN) para que conecte
   siempre (scripts/set-audio-enlace.mjs).
   call(action, data): la pagina pone como llama a panicAudio (con el condominio, la alerta y, en el QR, la clave del telefono).
   MICROFONO DEL VECINO (2026-11-25: en la prueba el vecino oia a la central y la central no lo oia: el telefono no habia dado el
   microfono y la central decia "escucha lo que pasa"). El telefono del vecino SIEMPRE manda su linea de audio: con el microfono o,
   si todavia no lo dio, en silencio; en cuanto el vecino toca "PRESIONE PARA HABLAR" y lo permite, el microfono entra en esa
   misma linea (replaceTrack: no hay que volver a llamar). Por un canal de datos de la propia llamada el telefono le dice a la
   central si tiene microfono, y la central lo dice en pantalla. Si el telefono lo tiene bloqueado, se dice como desbloquearlo.
   PRUEBA EN UN IPHONE (2026-11-25, el mismo dia): no se oyo en ningun lado y "PRESIONE PARA HABLAR" no hacia nada. El telefono
   pedia el microfono SOLO al contestar la llamada (sin que nadie tocara nada); Safari recuerda un "No permitir" y ya no vuelve a
   preguntar en esa pagina, asi que cada toque fallaba al instante. Y sin microfono Safari no deja sonar el audio de la central sin
   un toque. Ahora: el microfono se pide SOLO al tocar el boton (al contestar se usa si ya se dio, o si el navegador dice que esta
   permitido y no va a preguntar); el toque tambien hace sonar a la central; si Safari ya lo nego, el boton ofrece recargar la
   pagina (asi vuelve a preguntar); y con el microfono abierto el boton se pone verde, "MICROFONO ACTIVO", con barras que se mueven
   al hablar.
   ═══════════════════════════════════════════════════════════════ */
const SisdelAudioPanico = (() => {
    const GATHER_MS = 4000;     // tiempo para juntar las direcciones de red antes de mandar la oferta o la respuesta
    const WAIT_EVERY_MS = 1500; // la garita pregunta si ya contestaron
    const POLL_EVERY_MS = 3000; // el telefono del vecino pregunta si lo llaman
    const POLL_FOR_MS = 30 * 60 * 1000;
    const FALLBACK_ICE = [{ urls: 'stun:stun.l.google.com:19302' }];
    const supported = () => !!(window.RTCPeerConnection && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    function gathered(pc) {
        return new Promise((resolve) => {
            if (pc.iceGatheringState === 'complete') { resolve(); return; }
            const timer = setTimeout(resolve, GATHER_MS);
            pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); } });
        });
    }
    async function servers(call) {
        try { const r = await call('ice', {}); if (r && Array.isArray(r.iceServers) && r.iceServers.length) return r.iceServers; } catch { /* solo STUN */ }
        return FALLBACK_ICE;
    }
    // onBlocked: el navegador no dejo sonar el audio sin un toque (Safari del iPhone sin el microfono abierto)
    function playRemote(pc, audioEl, onBlocked) {
        pc.addEventListener('track', (e) => {
            audioEl.srcObject = (e.streams && e.streams[0]) || new MediaStream([e.track]);
            audioEl.muted = false;
            audioEl.volume = 1;
            const p = audioEl.play();
            if (p && p.catch) p.catch((err) => { if (onBlocked && err && err.name === 'NotAllowedError') onBlocked(); });
        });
    }
    const micConstraints = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } };
    // SESION DE AUDIO DEL IPHONE (2026-11-25, prueba con el microfono YA permitido en Safari y la central seguia sin oir al vecino).
    // El servidor anoto "InvalidStateError" en 0 ms: el QR de panico carga la sirena (sirena.js), que con cada toque pone la sesion de
    // audio de la pagina en "solo reproduccion" (navigator.audioSession.type = 'playback', para que suene aunque el telefono este en
    // silencio), y en ese modo Safari NO deja abrir el microfono: rechaza al instante, sin preguntar. Antes de pedir el microfono la
    // sesion pasa a 'play-and-record' (reproducir y grabar: tambien suena con el telefono en silencio) y vuelve a como estaba cuando
    // ya nadie usa el microfono. sirena.js no la cambia mientras este en 'play-and-record'. Sin la API (todo lo que no es Safari) no
    // hace nada.
    const captureHolders = new Set();
    let sessionBefore = null;
    function holdCapture(key) {
        captureHolders.add(key);
        try {
            const s = navigator.audioSession;
            if (s && s.type !== 'play-and-record') { if (sessionBefore === null) sessionBefore = s.type; s.type = 'play-and-record'; }
        } catch { /* sin la API */ }
    }
    function dropCapture(key) {
        if (!captureHolders.delete(key) || captureHolders.size) return;
        try {
            const s = navigator.audioSession;
            if (s && sessionBefore !== null && s.type === 'play-and-record') s.type = sessionBefore;
        } catch { /* sin la API */ }
        sessionBefore = null;
    }

    // Cuanto sonido lleva una linea de audio (0 a 1), para los indicadores de la central. Devuelve { level(), close() } o null
    function meterOf(ctx, stream) {
        try {
            const src = ctx.createMediaStreamSource(stream);
            const an = ctx.createAnalyser();
            an.fftSize = 512;
            src.connect(an);
            const buf = new Uint8Array(an.fftSize);
            return {
                level() {
                    an.getByteTimeDomainData(buf);
                    let peak = 0;
                    for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128));
                    return Math.min(1, peak / 48);
                },
                close() { try { src.disconnect(); } catch { /* ya cerrado */ } }
            };
        } catch { return null; }
    }
    // Cuantos datos de audio salieron y llegaron en una llamada (para el diagnostico)
    async function audioBytes(pc) {
        const out = { sent: 0, received: 0, energy: null };
        try {
            const stats = await pc.getStats();
            stats.forEach((r) => {
                const audio = r.kind === 'audio' || r.mediaType === 'audio';
                if (r.type === 'outbound-rtp' && audio) out.sent += r.bytesSent || 0;
                if (r.type === 'inbound-rtp' && audio) { out.received += r.bytesReceived || 0; if (typeof r.totalAudioEnergy === 'number') out.energy = Math.round(r.totalAudioEnergy * 10000) / 10000; }
            });
        } catch { /* sin estadisticas */ }
        return out;
    }
    const DIAG_AFTER_MS = 7000;  // ya en linea, cada lado manda al registro lo que ve de su audio
    const SILENT_MIC_MS = 9000;  // la central con el microfono abierto y sin sonido todo este tiempo: se avisa

    // ── GARITA: llama al telefono del vecino. onState(estado, texto, info): pidiendo_microfono, llamando, conectado, sin_respuesta,
    // colgado, error. Devuelve { talking, setTalk(on), hangup() } de inmediato (se puede colgar mientras conecta).
    // DOBLE VIA DESDE QUE CONECTA (2026-11-25: "ahora si escucho al vecino pero el no me escucha a mi"; la llamada empezaba con el
    // microfono de la central CERRADO y habia que tocar "Hablar": en la captura del usuario, a los 48 s de la llamada, seguia cerrado).
    // Ahora es como una llamada de telefono: el microfono de la central va ABIERTO y el boton lo silencia. onLevel({ me, neighbor }):
    // cuanto sonido da el microfono de la central y cuanto llega del vecino (0 a 1), para que el guardia vea que su voz sale. El
    // telefono del vecino dice por el canal de datos si dio el microfono (mic) y si la voz de la central esta sonando alla (hear) ──
    function callNeighbor({ call, onState, audioEl, onLevel }) {
        let done = false;
        let callId = null;
        let pc = null;
        let stream = null;
        let neighborMic = null;   // el telefono del vecino dio el microfono (null: un telefono con una version anterior no lo dice)
        let neighborHear = null;  // la voz de la central esta sonando en el telefono del vecino
        let micSilent = false;    // el microfono de la central esta abierto y no da sonido
        let meterCtx = null;
        let meters = null;
        let levelTimer = null;
        let diagTimer = null;
        let openSince = 0;
        let mePeak = 0;
        let neighborPeak = 0;
        const info = () => ({ neighborMic, neighborHear, talking: ctl.talking, micSilent });
        const connectedText = () => {
            const parts = [];
            if (neighborMic === false) parts.push('Conectado, pero el teléfono del vecino NO dio permiso al micrófono: usted todavía no lo escucha. Pídale que toque «ACTIVAR PARA HABLAR» y permita el micrófono: en cuanto lo haga, lo escuchará aquí sin volver a llamar.');
            else parts.push(neighborMic === true ? 'Conectado: escucha lo que pasa en el teléfono del vecino (su micrófono está abierto).' : 'Conectado: escucha lo que pasa en el teléfono del vecino.');
            if (!ctl.talking) parts.push('SU micrófono está SILENCIADO: el vecino NO le oye. Toque «Abrir mi micrófono» para hablarle.');
            else if (micSilent) parts.push('SU micrófono está abierto pero NO da sonido: revise que esta computadora tenga un micrófono conectado y que el navegador use el correcto (el candado junto a la dirección).');
            else if (neighborHear === false) parts.push('Su micrófono está abierto, pero el teléfono del vecino todavía NO deja sonar su voz: el vecino debe tocar «ACTIVAR PARA HABLAR» en su pantalla.');
            else parts.push(neighborHear === true ? 'El vecino le oye: su micrófono está abierto y su voz suena en el teléfono del vecino.' : 'El vecino le oye: su micrófono está abierto.');
            return parts.join(' ');
        };
        const paint = () => { if (!done && pc && pc.connectionState === 'connected') onState('conectado', connectedText(), info()); };
        let lastBytes = { sent: 0, received: 0 };
        // Al colgar la conexion ya se cierra: se manda lo ultimo que se midio
        const sendDiag = async (when, fresh = true) => {
            if (!callId || !pc) return;
            const state = pc.connectionState;
            const b = fresh ? await audioBytes(pc) : lastBytes;
            call('diag', { callId, diag: { side: 'central', when, talking: ctl.talking, micSilent, mePeak: Math.round(mePeak * 100) / 100, neighborPeak: Math.round(neighborPeak * 100) / 100,
                neighborMic: neighborMic === null ? 'sin dato' : neighborMic, neighborHear: neighborHear === null ? 'sin dato' : neighborHear, sent: b.sent, received: b.received, state } }).catch(() => {});
        };
        const stopMeters = () => {
            clearInterval(levelTimer); levelTimer = null;
            clearTimeout(diagTimer); diagTimer = null;
            if (meters) { if (meters.me) meters.me.close(); if (meters.neighbor) meters.neighbor.close(); meters = null; }
            if (meterCtx) { try { meterCtx.close(); } catch { /* ya cerrado */ } meterCtx = null; }
        };
        const startMeters = () => {
            if (levelTimer || done) return;
            try {
                const Ctx = window.AudioContext || window.webkitAudioContext;
                meterCtx = new Ctx();
                if (meterCtx.state === 'suspended' && meterCtx.resume) meterCtx.resume().catch(() => {});
                meters = { me: meterOf(meterCtx, stream), neighbor: audioEl.srcObject ? meterOf(meterCtx, audioEl.srcObject) : null };
            } catch { meters = { me: null, neighbor: null }; }
            openSince = Date.now();
            let ticks = 0;
            levelTimer = setInterval(() => {
                if (done || !meters) return;
                if (++ticks % 25 === 0 && pc) audioBytes(pc).then((b) => { if (!done) lastBytes = b; });
                if (!meters.neighbor && audioEl.srcObject && meterCtx) meters.neighbor = meterOf(meterCtx, audioEl.srcObject);
                const me = ctl.talking && meters.me ? meters.me.level() : 0;
                const neighbor = meters.neighbor ? meters.neighbor.level() : 0;
                mePeak = Math.max(mePeak, me);
                neighborPeak = Math.max(neighborPeak, neighbor);
                if (onLevel) { try { onLevel({ me, neighbor }); } catch { /* la ventana ya no esta */ } }
                // Microfono abierto y ni un sonido en todo este tiempo: la computadora no tiene microfono o usa otro
                if (me > 0.04) { openSince = Date.now(); if (micSilent) { micSilent = false; paint(); } }
                else if (ctl.talking && meters.me && !micSilent && Date.now() - openSince > SILENT_MIC_MS) { micSilent = true; paint(); }
            }, 120);
            diagTimer = setTimeout(() => sendDiag('en linea'), DIAG_AFTER_MS);
        };
        const finish = (state, text, tellServer = true) => {
            if (done) return;
            if (callId && pc && pc.connectionState === 'connected') sendDiag('al colgar', false);
            done = true;
            stopMeters();
            try { if (pc) pc.close(); } catch { /* ya cerrada */ }
            if (stream) stream.getTracks().forEach((t) => t.stop());
            dropCapture(ctl);
            audioEl.srcObject = null;
            if (tellServer && callId) call('hangup', { callId }).catch(() => {});
            onState(state, text || '', info());
        };
        const ctl = {
            talking: true,
            setTalk(on) {
                ctl.talking = !!on;
                if (stream) stream.getAudioTracks().forEach((t) => { t.enabled = ctl.talking; });
                openSince = Date.now();
                micSilent = false;
                paint();
            },
            hangup() { finish('colgado', 'Llamada terminada.'); }
        };
        (async () => {
            try {
                if (!supported()) return finish('error', 'Este navegador no puede hacer llamadas de audio.', false);
                onState('pidiendo_microfono', 'Permita el micrófono de esta computadora para poder hablarle al vecino.', info());
                holdCapture(ctl); // la central tambien carga la sirena (Safari en una Mac tiene la misma sesion de audio)
                stream = await navigator.mediaDevices.getUserMedia(micConstraints);
                stream.getAudioTracks().forEach((t) => { t.enabled = ctl.talking; }); // abierto desde el principio (se puede silenciar)
                if (done) { stream.getTracks().forEach((t) => t.stop()); return; }
                pc = new RTCPeerConnection({ iceServers: await servers(call) });
                stream.getTracks().forEach((t) => pc.addTrack(t, stream));
                playRemote(pc, audioEl);
                try {
                    const dc = pc.createDataChannel('sisdel-audio');
                    dc.addEventListener('message', (e) => {
                        let m = null;
                        try { m = JSON.parse(e.data); } catch { return; }
                        if (!m || done) return;
                        if (typeof m.mic === 'boolean') neighborMic = m.mic;
                        if (typeof m.hear === 'boolean') neighborHear = m.hear;
                        paint();
                    });
                } catch { /* sin canal de datos: la llamada sigue igual */ }
                pc.addEventListener('connectionstatechange', () => {
                    if (done) return;
                    if (pc.connectionState === 'connected') { startMeters(); paint(); }
                    if (pc.connectionState === 'failed') finish('error', 'No se pudo conectar el audio: la red del teléfono del vecino no lo dejó pasar. Llámelo por teléfono.');
                });
                await pc.setLocalDescription(await pc.createOffer());
                await gathered(pc);
                if (done) return;
                const r = await call('offer', { sdp: pc.localDescription.sdp });
                if (!r || !r.ok) return finish('error', (r && r.error) || 'No se pudo llamar.', false);
                callId = r.callId;
                onState('llamando', 'Llamando al teléfono del vecino... (contesta solo si tiene abierta la página del botón)', info());
                let answered = false;
                while (!done) {
                    await sleep(answered ? 3000 : WAIT_EVERY_MS);
                    if (done) return;
                    const w = await call('wait', { callId }).catch(() => null);
                    // Colgo mientras se preguntaba: la conexion ya esta cerrada y aplicar la respuesta daria un error (2026-12-18)
                    if (done) return;
                    if (!w) continue;
                    if (w.state === 'conectado' && w.answer && !answered) {
                        answered = true;
                        await pc.setRemoteDescription({ type: 'answer', sdp: w.answer });
                    } else if (w.state === 'sin_respuesta') return finish('sin_respuesta', 'El teléfono del vecino no contestó: tiene cerrada la página del botón o la pantalla apagada. Llámelo por teléfono.');
                    else if (w.state === 'colgado') return finish('colgado', 'El vecino colgó.', false);
                }
            } catch (e) {
                console.error('audio panico (garita)', e);
                finish('error', e && e.name === 'NotAllowedError' ? 'La computadora no dio permiso al micrófono.' : 'No se pudo hacer la llamada de audio.');
            }
        })();
        return ctl;
    }

    // ── VECINO: el microfono se pide al tocar "HABLAR A CENTRAL DE MONITOREO" (talkButton) o, si no lo toco, al contestar la llamada;
    // se guarda mientras dure la alerta (asi una segunda llamada no vuelve a preguntar) ──
    let micPromise = null;
    let micStream = null;
    let micError = '';
    let micMs = null; // cuanto tardo en contestar el telefono (si nego al instante, sin preguntar, lo tiene denegado en sus Ajustes)
    const micListeners = new Set(); // las llamadas abiertas sin microfono: lo meten en su linea en cuanto llega
    const micLive = () => !!micStream && micStream.getAudioTracks().some((t) => t.readyState === 'live');
    function prepareMic() {
        if (!supported()) { micError = 'NoSoportado'; return Promise.resolve(null); }
        if (micLive()) return Promise.resolve(micStream);
        if (!micPromise) {
            const t0 = Date.now();
            holdCapture('vecino'); // en el mismo toque, antes de pedirlo: si la sesion esta en 'playback', Safari lo niega al instante
            micPromise = navigator.mediaDevices.getUserMedia(micConstraints)
                .then((s) => { micStream = s; micError = ''; micMs = Date.now() - t0; micListeners.forEach((fn) => { try { fn(s); } catch { /* esa llamada ya termino */ } }); return s; })
                .catch((e) => { micPromise = null; dropCapture('vecino'); micError = (e && e.name) || 'Error'; micMs = Date.now() - t0; console.warn('microfono', micError, micMs, e && e.message); return null; });
        }
        return micPromise;
    }
    // Al CONTESTAR sola, sin que el vecino toque nada, el microfono se usa solo si ya lo dio en esta pagina o si el navegador dice que
    // esta permitido (entonces no pregunta). Pedirlo sin un toque sacaba la ventana del telefono de sorpresa y, si se respondia "No",
    // Safari ya no volvia a preguntar: cada toque de "PRESIONE PARA HABLAR" fallaba al instante (prueba del 2026-11-25)
    async function micIfAllowed() {
        if (micLive()) return micStream;
        if (micPromise) return micPromise;
        try {
            if (navigator.permissions && navigator.permissions.query) {
                const st = await navigator.permissions.query({ name: 'microphone' });
                if (st && st.state === 'granted') return prepareMic();
            }
        } catch { /* el navegador no dice: no se pregunta */ }
        return null;
    }
    function releaseMic() {
        if (micPromise) micPromise.then((s) => { if (s) s.getTracks().forEach((t) => t.stop()); });
        if (micStream) micStream.getTracks().forEach((t) => t.stop());
        micPromise = null;
        micStream = null;
        dropCapture('vecino');
    }
    // Una linea de audio en silencio para la llamada mientras el vecino no da el microfono: asi la llamada ya lleva su canal de ida
    // y el microfono entra despues con replaceTrack, sin volver a llamar
    function silentLine() {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            const ctx = new Ctx();
            const dst = ctx.createMediaStreamDestination();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            gain.gain.value = 0;
            osc.connect(gain);
            gain.connect(dst);
            osc.start();
            const track = dst.stream.getAudioTracks()[0];
            return track ? { track, stream: dst.stream, close: () => { try { osc.stop(); ctx.close(); } catch { /* ya cerrado */ } } } : null;
        } catch { return null; }
    }

    // Mientras la alerta este abierta, pregunta si la garita lo llama y CONTESTA SOLO. onState(estado, texto): esperando, conectado,
    // colgado, error, cerrada. Devuelve { stop(), hangup() }
    function answerCalls({ call, onState, audioEl }) {
        let stopped = false;
        let pc = null;
        let current = null;
        let sender = null;
        let silent = null;
        let dc = null;
        let hasMic = false;
        let audioBlocked = false;
        let byName = '';
        const started = Date.now();
        let diagTimer = null;
        // La voz de la central esta SONANDO en este telefono (no solo llegando): la central lo ve en su pantalla
        const hearing = () => !!audioEl.srcObject && !audioEl.paused && !audioBlocked;
        const tellMic = () => { try { if (dc && dc.readyState === 'open') dc.send(JSON.stringify({ mic: hasMic, hear: hearing() })); } catch { /* canal cerrado */ } };
        audioEl.addEventListener('playing', tellMic);
        audioEl.addEventListener('pause', tellMic);
        // DIAGNOSTICO (2026-11-25): ya en linea, el telefono manda al registro del servidor lo que ve de su audio (microfono, si suena la
        // central, la sesion de audio del iPhone, cuanto sale y cuanto llega), para saber de que lado esta una falla sin adivinar
        const sendDiag = async () => {
            if (!pc || !current) return;
            const id = current;
            const b = await audioBytes(pc);
            const mt = micStream && micStream.getAudioTracks()[0];
            let session = '';
            try { session = (navigator.audioSession && navigator.audioSession.type) || ''; } catch { /* sin la API */ }
            const ua = navigator.userAgent || '';
            const short = [(ua.match(/iPhone OS [\d_]+|Android [\d.]+|Mac OS X [\d_.]+|Windows NT [\d.]+/) || [''])[0], (ua.match(/CriOS\/[\d.]+|FxiOS\/[\d.]+|EdgiOS\/[\d.]+|Version\/[\d.]+|Chrome\/[\d.]+|Firefox\/[\d.]+/) || [''])[0]].join(' ').trim();
            call('diag', { callId: id, diag: { side: 'vecino', when: 'en linea', mic: hasMic, hear: hearing(), blocked: audioBlocked, paused: !!audioEl.paused, volume: audioEl.volume, muted: !!audioEl.muted,
                session, micTrack: mt ? `${mt.readyState}${mt.muted ? ' muted' : ''}` : 'sin', sent: b.sent, received: b.received, energy: b.energy === null ? 'sin dato' : b.energy, ua: short } }).catch(() => {});
        };
        const liveText = () => (audioBlocked
            ? `${byName} está en línea: toque «ACTIVAR PARA HABLAR» para oírla${hasMic ? '' : ' y permita el micrófono para que le escuche'}.`
            : hasMic
                ? `${byName} está en línea: le escucha.`
                : `${byName} está en línea y usted le oye, pero NO le escucha: toque «ACTIVAR PARA HABLAR» y permita el micrófono.`);
        const info = () => ({ mic: hasMic, audioBlocked });
        // El vecino dio el microfono con la llamada abierta: entra en la linea que ya va a la central
        const onMic = (stream) => {
            const track = stream && stream.getAudioTracks()[0];
            if (!pc || !sender || hasMic || !track) return;
            track.enabled = true;
            sender.replaceTrack(track).then(() => {
                hasMic = true;
                if (silent) { silent.close(); silent = null; }
                tellMic();
                // Con el microfono abierto (lo dio con un toque) el audio de la central ya puede sonar
                if (audioBlocked && audioEl.srcObject) { const pl = audioEl.play(); if (pl && pl.then) pl.then(() => { audioBlocked = false; tellMic(); if (pc && pc.connectionState === 'connected') onState('conectado', liveText(), info()); }).catch(() => {}); }
                if (pc && pc.connectionState === 'connected') onState('conectado', liveText(), info());
            }).catch((e) => console.warn('audio panico: no se pudo abrir el microfono en la llamada', e && e.name));
        };
        micListeners.add(onMic);
        const endCall = (state, text, tellServer) => {
            clearTimeout(diagTimer); diagTimer = null;
            if (pc) { try { pc.close(); } catch { /* ya cerrada */ } pc = null; }
            if (silent) { silent.close(); silent = null; }
            sender = null; dc = null; hasMic = false; audioBlocked = false;
            audioEl.srcObject = null;
            if (tellServer && current) call('hangup', { callId: current }).catch(() => {});
            onState(state, text || '', { mic: false, audioBlocked: false });
        };
        const ctl = {
            stop() { stopped = true; micListeners.delete(onMic); audioEl.removeEventListener('playing', tellMic); audioEl.removeEventListener('pause', tellMic); endCall('cerrada', '', !!pc); current = null; releaseMic(); },
            hangup() { endCall('colgado', 'Usted colgó.', true); },
            // Un toque del vecino (el boton): si el telefono no dejo sonar a la central, ahora si suena
            unlock() {
                if (!audioEl.srcObject || !audioEl.paused) return;
                const pl = audioEl.play();
                if (pl && pl.then) pl.then(() => { if (audioBlocked) { audioBlocked = false; if (pc && pc.connectionState === 'connected') onState('conectado', liveText(), info()); } tellMic(); }).catch(() => {});
            }
        };
        (async () => {
            if (!supported()) return;
            onState('esperando', '');
            while (!stopped && Date.now() - started < POLL_FOR_MS) {
                await sleep(POLL_EVERY_MS);
                if (stopped) return;
                if (document.hidden) continue; // con la pantalla apagada no se puede contestar
                const r = await call('poll', {}).catch(() => null);
                if (!r || !r.ok) continue;
                if (r.open === false) { ctl.stop(); return; }
                if (r.call && r.call.callId !== current) {
                    try {
                        current = r.call.callId;
                        byName = r.call.byName || 'La Central de Monitoreo';
                        const stream = await micIfAllowed();
                        pc = new RTCPeerConnection({ iceServers: await servers(call) });
                        hasMic = !!stream;
                        if (stream) stream.getTracks().forEach((t) => { t.enabled = true; sender = pc.addTrack(t, stream); });
                        else {
                            // Sin microfono todavia: una linea en silencio (el microfono entra despues, al tocar el boton); si ni eso se
                            // puede, al menos oye a la garita
                            silent = silentLine();
                            if (silent) sender = pc.addTrack(silent.track, silent.stream);
                            else pc.addTransceiver('audio', { direction: 'recvonly' });
                        }
                        pc.addEventListener('datachannel', (e) => {
                            dc = e.channel;
                            dc.addEventListener('open', tellMic);
                            if (dc.readyState === 'open') tellMic();
                        });
                        playRemote(pc, audioEl, () => { audioBlocked = true; tellMic(); if (pc && pc.connectionState === 'connected') onState('conectado', liveText(), info()); });
                        pc.addEventListener('connectionstatechange', () => {
                            if (!pc) return;
                            if (pc.connectionState === 'connected') { onState('conectado', liveText(), info()); tellMic(); clearTimeout(diagTimer); diagTimer = setTimeout(sendDiag, DIAG_AFTER_MS); }
                            if (pc.connectionState === 'failed') endCall('error', 'Se cortó el audio con la garita.', true);
                        });
                        await pc.setRemoteDescription({ type: 'offer', sdp: r.call.offer });
                        await pc.setLocalDescription(await pc.createAnswer());
                        await gathered(pc);
                        const a = await call('answer', { callId: current, sdp: pc.localDescription.sdp });
                        if (!a || !a.ok) endCall('colgado', '', false);
                        else onState('conectando', `${byName} le está llamando...`, info());
                    } catch (e) {
                        console.error('audio panico (vecino)', e);
                        endCall('error', 'No se pudo contestar la llamada de la garita.', true);
                    }
                } else if (pc && r.state === 'colgado' && r.callId === current) {
                    endCall('colgado', 'La garita colgó.', false);
                }
            }
        })();
        return ctl;
    }

    // ── VECINO: el boton "ACTIVAR PARA HABLAR" (pedido del usuario el 2026-11-25; antes "HABLAR A CENTRAL DE MONITOREO" y "PRESIONE PARA HABLAR") ──
    // Antes el microfono se pedia solo al enviar la alerta y salia la ventana del telefono "garita.app solicita autorizacion para
    // usar el microfono" sin que el vecino supiera para que (esa ventana es del telefono: una pagina no puede cambiar su texto).
    // Ahora se pide al tocar este boton, que es la forma de autorizarlo: la ventana sale cuando el vecino ya sabe para que es. Al
    // tocarlo, la central ve "PIDE HABLAR" y, cuando llama, el telefono contesta solo con el microfono ya permitido. Si la llamada ya
    // esta en linea sin microfono, el boton sigue a la vista y, al permitirlo, la central lo escucha en esa misma llamada.
    // button lleva [data-talk-label] y [data-talk-sub]; note es donde se explica que paso. Devuelve { show(call), hide(), callState(estado, info) }
    // Como desbloquear el microfono, segun el telefono y el navegador (una pagina no puede abrir los Ajustes del telefono)
    function micHelp(error) {
        const ua = navigator.userAgent || '';
        const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
        const android = /Android/i.test(ua);
        const inApp = /FBAN|FBAV|Instagram|Line\/|WhatsApp|wv\)/i.test(ua);
        if (error === 'NotFoundError') return 'Este teléfono no tiene un micrófono disponible.';
        // El telefono no dejo abrir el microfono en ese momento (en el iPhone: la sesion de audio de la pagina no era de grabar; ya se
        // corrige sola antes de pedirlo, pero si vuelve a pasar, recargar deja la pagina limpia)
        if (error === 'InvalidStateError') return 'El teléfono no dejó abrir el micrófono en este momento. Recargue la página y toque de nuevo; si sigue igual, cierre el navegador por completo y vuelva a abrir el botón de pánico.';
        if (error === 'NotReadableError') return 'El micrófono lo está usando otra aplicación (una llamada, una nota de voz): ciérrela y toque de nuevo.';
        if (error === 'NoSoportado' || inApp) return 'Este navegador no deja usar el micrófono: abra garita.app en Safari (iPhone) o en Chrome (Android) y toque de nuevo.';
        if (ios && /CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) return 'En el iPhone: Ajustes > (su navegador, por ejemplo Chrome) > active «Micrófono»; vuelva a esta página y toque de nuevo. O abra garita.app en Safari.';
        // Nego al instante, sin preguntar: el iPhone lo tiene DENEGADO en sus Ajustes (para Safari o para garita.app)
        if (ios && error === 'NotAllowedError' && micMs != null && micMs < 700) return 'Su iPhone tiene el micrófono DENEGADO y ni siquiera pregunta. Ábralo así: 1) Ajustes del iPhone > Apps > Safari (en iOS 17 o anterior: Ajustes > Safari) > Micrófono > «Preguntar» o «Permitir». 2) En Safari, toque «aA» junto a la dirección > Configuración del sitio web > Micrófono > «Permitir». 3) Vuelva a abrir esta página y toque de nuevo «ACTIVAR PARA HABLAR».';
        if (ios) return 'En el iPhone: toque «aA» (junto a la dirección, arriba o abajo) > Configuración del sitio web > Micrófono > Permitir; o recargue la página. Después toque de nuevo y, cuando el teléfono pregunte, toque «Permitir».';
        if (android) return 'En Android: toque el candado (o el ícono de ajustes) junto a la dirección > Permisos > Micrófono > Permitir; después toque de nuevo.';
        return 'Permita el micrófono para garita.app en los ajustes del navegador (el candado junto a la dirección) y toque de nuevo.';
    }
    // ── El boton del vecino: "ACTIVAR PARA HABLAR" (pedido del usuario el 2026-11-25, tercera version: "lo unico que se tiene que ver
    // despues de enviar la alerta es el boton verde de ALERTA ENVIADA y el boton en relieve de activar para hablar; despues de
    // presionar ese mismo boton muestra un microfono con ondas que muestran que esta transmitiendo") ──
    // Boton en relieve (se hunde al tocarlo). Con el microfono abierto se pone verde y el microfono echa ondas que crecen con la voz
    // (un AnalyserNode sobre el microfono: --lvl y data-level del boton): "TRANSMITIENDO" en la llamada, "MICROFONO ACTIVO" antes.
    // Nada de texto fijo debajo: si el telefono no da el microfono, la ayuda sale en una ventana al tocar (con recargar si hace falta).
    function talkStyles() {
        if (typeof document === 'undefined' || document.getElementById('ap-talk-style')) return;
        const st = document.createElement('style');
        st.id = 'ap-talk-style';
        st.textContent = `
            .panic-talk.ap-talk { position: relative; align-self: stretch; width: 100%; display: flex; align-items: center; gap: 1.35rem; padding: 1.05rem 1.15rem;
                border: none; border-bottom: 7px solid #1e3a8a; border-radius: 22px; background: linear-gradient(180deg, #4f8cff 0%, #2563eb 55%, #1d4ed8 100%); color: #fff;
                box-shadow: 0 12px 26px rgba(0,0,0,0.45), inset 0 2px 0 rgba(255,255,255,0.35); transform: translateY(0);
                transition: transform 80ms ease, border-bottom-width 80ms ease, box-shadow 80ms ease; -webkit-tap-highlight-color: transparent; }
            .panic-talk.ap-talk:active { transform: translateY(5px); border-bottom-width: 2px; box-shadow: 0 4px 10px rgba(0,0,0,0.45), inset 0 2px 0 rgba(255,255,255,0.3); }
            .panic-talk.ap-talk b { font-size: 1.2rem; letter-spacing: 0.04em; }
            .panic-talk.ap-talk[data-state="live"] { background: linear-gradient(180deg, #4ade80 0%, #16a34a 55%, #15803d 100%); border-bottom-color: #14532d; }
            .panic-talk.ap-talk[data-state="nomic"] { background: linear-gradient(180deg, #f87171 0%, #dc2626 55%, #b91c1c 100%); border-bottom-color: #7f1d1d; }
            .ap-mic { position: relative; flex: none; width: 54px; height: 54px; display: grid; place-items: center; border-radius: 50%; background: rgba(255,255,255,0.16); }
            .ap-mic svg { position: relative; z-index: 1; width: 30px; height: 30px; }
            .ap-wave { position: absolute; inset: 0; border-radius: 50%; border: 3px solid rgba(255,255,255,0.85); opacity: 0; pointer-events: none; }
            .panic-talk[data-state="live"] .ap-wave { opacity: calc(0.25 + var(--lvl, 0) * 0.75); transform: scale(calc(1.05 + var(--lvl, 0) * 0.5)); transition: transform 70ms linear, opacity 70ms linear; }
            .panic-talk[data-state="live"] .ap-wave.w2 { transform: scale(calc(1.12 + var(--lvl, 0) * 0.8)); opacity: calc(0.1 + var(--lvl, 0) * 0.6); }
            .panic-talk[data-state="live"] .ap-wave.w3 { animation: ap-ripple 1.6s ease-out infinite; }
            @keyframes ap-ripple { 0% { transform: scale(1); opacity: 0.6; } 100% { transform: scale(1.7); opacity: 0; } }
            .ap-talk-wrap { position: relative; align-self: stretch; width: 100%; display: flex; flex-direction: column; align-items: stretch; gap: 0.4rem; }
            .ap-talk-wrap[hidden], .ap-talk-close[hidden], .ap-talk-timer[hidden] { display: none; }
            .ap-talk-close { position: absolute; top: -12px; right: -8px; z-index: 2; width: 40px; height: 40px; padding: 0; display: flex; align-items: center; justify-content: center;
                border-radius: 50%; border: 2px solid #fff; background: #0f172a; color: #fff; box-shadow: 0 4px 12px rgba(0,0,0,0.5); cursor: pointer; -webkit-tap-highlight-color: transparent; }
            .ap-talk-close svg { width: 18px; height: 18px; }
            .ap-talk-timer { font-size: 0.82rem; opacity: 0.78; text-align: center; }
            .ap-help { position: fixed; inset: 0; z-index: 5000; display: grid; place-items: center; padding: 1rem; background: rgba(2,6,23,0.72); }
            .ap-help-card { width: min(420px, 100%); max-height: calc(100dvh - 2rem); overflow-y: auto; box-sizing: border-box; padding: 1.2rem; border-radius: 16px; background: #1e293b; color: #f8fafc; border: 2px solid #f59e0b; font-size: 1rem; line-height: 1.45; }
            .ap-help-card h3 { margin: 0 0 0.5rem; font-size: 1.15rem; }
            .ap-help-card p { margin: 0 0 0.6rem; }
            .ap-help-card small { display: block; opacity: 0.7; margin-bottom: 0.6rem; }
            .ap-help-card button { display: block; width: 100%; margin-top: 0.5rem; padding: 0.8rem; border-radius: 12px; border: 1px solid #475569; background: #334155; color: #fff; font: inherit; font-weight: 800; cursor: pointer; }
            .ap-help-card button.main { background: #b45309; border-color: #f59e0b; }
            @media (prefers-reduced-motion: reduce) { .panic-talk[data-state="live"] .ap-wave.w3 { animation: none; } }`;
        document.head.appendChild(st);
    }
    // La ayuda para activar el microfono, en una ventana (solo cuando el vecino toca y el telefono no lo da)
    function showMicHelp(text, code, reload) {
        const old = document.querySelector('.ap-help');
        if (old) old.remove();
        const wrap = document.createElement('div');
        wrap.className = 'ap-help';
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        const card = document.createElement('div');
        card.className = 'ap-help-card';
        const h = document.createElement('h3');
        h.textContent = 'Su teléfono no dio el micrófono';
        const p = document.createElement('p');
        p.textContent = text;
        const c = document.createElement('small');
        c.textContent = code;
        card.append(h, p, c);
        if (reload) {
            const r = document.createElement('button');
            r.type = 'button';
            r.className = 'main';
            r.textContent = 'Recargar la página y volver a intentar';
            r.addEventListener('click', () => location.reload());
            card.appendChild(r);
        }
        const ok = document.createElement('button');
        ok.type = 'button';
        ok.textContent = 'Entendido';
        ok.addEventListener('click', () => wrap.remove());
        card.appendChild(ok);
        wrap.appendChild(card);
        wrap.addEventListener('click', (e) => { if (e.target === wrap) wrap.remove(); });
        document.body.appendChild(wrap);
    }
    // ACTIVAR PARA HABLAR se ve 5 minutos desde que se presiono el boton de panico o la prueba y despues se oculta solo; la X lo
    // cierra antes (pedido del usuario el 2026-12-18: "deve mostrase unos 5 minutos despues de precionar el boton de panico o boton de
    // prueba, posteriormete se debe ocultar automaticamente o poner una opcion para que el usuario lo cierre, en especial cuando solo es
    // prueba"). No se oculta en una llamada, mientras el telefono pide el microfono ni con el microfono abierto esperando a la central
    // (el vecino pidio hablar); si la central llama despues, vuelve a salir. El cierre se recuerda por alerta en el equipo
    const TALK_MS = 5 * 60 * 1000;
    const TALK_CLOSED_KEY = 'sisdel_hablar_cerrado';
    function talkClosedMap() {
        try { const m = JSON.parse(localStorage.getItem(TALK_CLOSED_KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; }
    }
    function talkWasClosed(key) { return !!key && !!talkClosedMap()[key]; }
    function rememberTalkClosed(key) {
        if (!key) return;
        try {
            const m = talkClosedMap();
            const now = Date.now();
            Object.keys(m).forEach((k) => { if (!(now - Number(m[k]) < 24 * 3600 * 1000)) delete m[k]; });
            m[key] = now;
            localStorage.setItem(TALK_CLOSED_KEY, JSON.stringify(m));
        } catch { /* sin almacenamiento: queda cerrado solo en esta pagina */ }
    }
    // opts.unlock(): lo que la pagina hace con cada toque para que suene la central (answerCalls.unlock). note ya no se usa (se deja
    // vacio y escondido: la ayuda sale en la ventana)
    function talkButton({ button, note, unlock, onVisible }) {
        talkStyles();
        button.classList.add('ap-talk');
        let call = null;
        let inCall = false;
        let audioBlocked = false;
        let told = false;       // la central ya sabe que quiere hablar (want)
        let wantFailed = false;
        let meterCtx = null;
        let meter = null;
        const label = button.querySelector('[data-talk-label]');
        const sub = button.querySelector('[data-talk-sub]');
        // El icono del microfono dentro de su circulo, con las ondas
        let mic = button.querySelector('.ap-mic');
        if (!mic) {
            mic = document.createElement('span');
            mic.className = 'ap-mic';
            mic.setAttribute('aria-hidden', 'true');
            mic.innerHTML = '<i class="ap-wave w3"></i><i class="ap-wave w2"></i><i class="ap-wave"></i>';
            const icon = button.querySelector('svg');
            if (icon) { button.insertBefore(mic, icon); mic.appendChild(icon); } else button.insertBefore(mic, button.firstChild);
        }
        // La X para cerrarlo y cuanto falta para que se oculte solo, en una envoltura (la X va en la esquina, fuera del boton: un toque
        // en ella no lo activa)
        let wrap = button.parentElement;
        if (!wrap || !wrap.classList.contains('ap-talk-wrap')) {
            wrap = document.createElement('div');
            wrap.className = 'ap-talk-wrap';
            button.parentNode.insertBefore(wrap, button);
            wrap.appendChild(button);
        }
        let closeBtn = wrap.querySelector('.ap-talk-close');
        if (!closeBtn) {
            closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'ap-talk-close';
            closeBtn.setAttribute('data-talk-close', '');
            closeBtn.setAttribute('aria-label', 'Cerrar el botón para hablar');
            closeBtn.title = 'Cerrar';
            closeBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
            wrap.appendChild(closeBtn);
        }
        let timer = wrap.querySelector('.ap-talk-timer');
        if (!timer) {
            timer = document.createElement('div');
            timer.className = 'ap-talk-timer';
            timer.setAttribute('data-talk-timer', '');
            timer.setAttribute('aria-live', 'off');
            wrap.appendChild(timer);
        }
        let key = '';        // la alerta (para recordar que se cerro)
        let until = 0;       // hasta cuando se ve sin que nadie lo cierre
        let closed = false;  // el vecino toco la X
        let ticker = null;
        let shown = null;
        if (note) { note.textContent = ''; note.hidden = true; }
        const TEXT = {
            idle: ['ACTIVAR PARA HABLAR', 'Toque para que la Central de Monitoreo le escuche'],
            asking: ['PERMITA EL MICRÓFONO', 'Toque «Permitir» en la ventana del teléfono'],
            nomic: ['ACTIVAR PARA HABLAR', 'Micrófono bloqueado: toque para ver cómo activarlo'],
            oncall: ['ACTIVAR PARA HABLAR', 'La central está en línea: toque para que le escuche'],
            hear: ['ACTIVAR PARA HABLAR', 'Toque para oír a la central']
        };
        const liveText = () => (inCall
            ? ['TRANSMITIENDO', 'La Central de Monitoreo le escucha']
            : ['MICRÓFONO ACTIVO', wantFailed ? 'No se pudo avisar a la central: toque de nuevo' : (told ? 'La central ya sabe que quiere hablar' : 'Esperando a la central')]);
        function startMeter() {
            if (meter || !micLive()) return;
            try {
                const Ctx = window.AudioContext || window.webkitAudioContext;
                const ctx = meterCtx || new Ctx();
                meterCtx = ctx;
                if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {});
                const an = ctx.createAnalyser();
                an.fftSize = 512;
                ctx.createMediaStreamSource(micStream).connect(an);
                const buf = new Uint8Array(an.fftSize);
                const tick = () => {
                    if (!meter) return;
                    an.getByteTimeDomainData(buf);
                    let peak = 0;
                    for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128));
                    const lvl = Math.min(1, peak / 48);
                    button.dataset.level = lvl.toFixed(2);
                    button.style.setProperty('--lvl', lvl.toFixed(3));
                    meter.raf = requestAnimationFrame(tick);
                };
                meter = { an, raf: requestAnimationFrame(tick) };
            } catch (e) { console.warn('audio panico: indicador del microfono', e && e.name); }
        }
        function stopMeter() {
            if (meter) cancelAnimationFrame(meter.raf);
            meter = null;
            button.style.removeProperty('--lvl');
            delete button.dataset.level;
        }
        function set(state) {
            button.dataset.state = state;
            button.disabled = state === 'asking';
            const t = state === 'live' ? liveText() : TEXT[state];
            label.textContent = t[0];
            sub.textContent = t[1];
            if (state === 'live') startMeter(); else stopMeter();
            paint();
        }
        // A la vista: en una llamada o pidiendo el microfono, siempre; cerrado con la X, no; si no, los 5 minutos o con el microfono abierto
        function visible() {
            if (!call) return false;
            if (inCall || button.dataset.state === 'asking') return true;
            if (closed) return false;
            return Date.now() < until || button.dataset.state === 'live';
        }
        function paint() {
            const vis = visible();
            const st = button.dataset.state;
            button.hidden = !vis;
            wrap.hidden = !vis;
            closeBtn.hidden = !vis || inCall || st === 'asking';
            const left = until - Date.now();
            const counting = vis && !inCall && st !== 'live' && st !== 'asking' && left > 0;
            timer.hidden = !counting;
            if (counting) {
                const secs = Math.ceil(left / 1000);
                timer.textContent = `Se oculta solo en ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
                if (!ticker) ticker = setInterval(paint, 1000);
            } else if (ticker) { clearInterval(ticker); ticker = null; }
            if (note) note.hidden = true;
            if (shown !== vis) {
                shown = vis;
                if (onVisible) { try { onVisible(vis); } catch { /* la pagina */ } }
            }
        }
        // La X: ya no quiere hablar. Con el microfono abierto (sin llamada) se apaga; si la central llama despues, el boton vuelve
        closeBtn.addEventListener('click', () => {
            if (!call || inCall || button.dataset.state === 'asking') return;
            closed = true;
            rememberTalkClosed(key);
            if (micLive()) releaseMic();
            told = false;
            wantFailed = false;
            set('idle');
        });
        // El estado que toca segun la llamada y el microfono (sin pisar "preguntando" ni el de microfono bloqueado)
        function refresh() {
            if (!call || button.dataset.state === 'asking') return;
            if (micLive()) { set('live'); return; }
            if (button.dataset.state === 'nomic') { paint(); return; }
            set(inCall ? (audioBlocked ? 'hear' : 'oncall') : 'idle');
        }
        button.addEventListener('click', async () => {
            const mine = call;
            if (!mine || button.disabled) return;
            // En el mismo toque: que suene la central (Safari no lo deja sin un toque) y el indicador del microfono
            if (unlock) { try { unlock(); } catch { /* sin llamada */ } }
            if (!meterCtx) { try { const Ctx = window.AudioContext || window.webkitAudioContext; meterCtx = new Ctx(); if (meterCtx.resume) meterCtx.resume().catch(() => {}); } catch { meterCtx = null; } }
            if (micLive()) { refresh(); return; }
            set('asking');
            const stream = await prepareMic();
            if (mine !== call) return;
            if (!stream) {
                const ua = navigator.userAgent || '';
                const iosSafari = /iPhone|iPad|iPod/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
                set('nomic');
                showMicHelp(`La Central de Monitoreo no le escucha mientras su teléfono no dé el micrófono. ${micHelp(micError)}`,
                    `Código: ${micError || 'desconocido'}${micMs != null ? ` (${micMs} ms)` : ''}`, iosSafari && (micError === 'NotAllowedError' || micError === 'InvalidStateError'));
                mine('want', { mic: false, micError, micMs, ua: (navigator.userAgent || '').slice(0, 200) }).catch(() => {});
                return;
            }
            wantFailed = false;
            set('live');
            if (inCall) return; // en linea, el microfono ya entro en la llamada (answerCalls)
            let ok = false;
            try { const r = await mine('want', { mic: true }); ok = !!(r && r.ok); } catch { ok = false; }
            if (mine !== call) return;
            told = ok;
            wantFailed = !ok;
            set('live');
        });
        return {
            // opts.key: la alerta; opts.since: cuando se presiono el boton (o cuando se creo la alerta, si la pagina se abrio despues)
            show(fn, opts) {
                if (call === fn) return;
                const o = opts || {};
                call = fn; inCall = false; audioBlocked = false; told = false; wantFailed = false;
                key = String(o.key || '');
                const now = Date.now();
                const since = Number(o.since) > 0 && Number(o.since) <= now ? Number(o.since) : now;
                until = since + (Number(o.windowMs) > 0 ? Number(o.windowMs) : TALK_MS);
                closed = talkWasClosed(key);
                set(micLive() ? 'live' : 'idle');
            },
            hide() { call = null; inCall = false; stopMeter(); paint(); },
            // El estado de la llamada (answerCalls): en linea con microfono, TRANSMITIENDO; sin microfono, pide tocarlo; si el telefono no
            // dejo sonar a la central, pide un toque para oirla
            callState(state, info) {
                if (!call) return;
                inCall = state === 'conectado' || state === 'conectando';
                audioBlocked = !!(info && info.audioBlocked);
                refresh();
            }
        };
    }

    return { supported, callNeighbor, prepareMic, releaseMic, answerCalls, talkButton, TALK_MS };
})();
