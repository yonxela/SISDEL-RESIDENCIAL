/* ═══════════════════════════════════════════════════════════════
   SISDEL - Ingreso facil (pedido del usuario el 2026-11-27)
   ───────────────────────────────────────────────────────────────
   Entrar a garita.app sin escribir la clave. Lo usa index.html; el servidor es la funcion easyLogin (functions/src/ingreso-facil.js).
   Desde el 2026-11-30 se pide con la casilla "Recordar mi clave" del formulario de ingreso (a los vecinos se les hacia muy
   complicado activar el reconocimiento facial): ya no se pregunta nada despues de entrar. Dos formas:
    - 'recordado': la del VECINO que marca la casilla: una clave al azar se queda en el telefono (no su clave de acceso).
    - 'biometria': la del PERSONAL que la marca (su ingreso no se recuerda sin proteccion): la llave de acceso del equipo
      (WebAuthn), protegida por su Face ID, su huella o su PIN. La cara y la huella nunca salen del equipo: el servidor solo
      guarda una llave publica. El vecino que la activo antes sigue entrando con ella.
   La clave de acceso NUNCA se guarda en el telefono. Lo que queda en localStorage ('sisdel_ingreso_facil') es de quien es el
   ingreso facil (nombre y condominio, para mostrarlo en el boton) y, en 'recordado', esa clave al azar.
   Logica sin pantalla: el navegador entra por parametro (create), asi se prueba con un telefono de mentira.
   ═══════════════════════════════════════════════════════════════ */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.SisdelIngresoFacil = api;
})(typeof self !== 'undefined' ? self : this, function () {
    const HINT_KEY = 'sisdel_ingreso_facil';
    // La marca del "No, gracias" de la pregunta que hubo del 2026-11-27 al 2026-11-30: ya no se usa y se limpia del equipo
    const OLD_NO_KEY = 'sisdel_ingreso_facil_no';
    // ENTRA SOLO HASTA QUE PRESIONE SALIR (pedido del usuario el 2026-12-18: "que el programa permanezca abierto hasta que el
    // usuario lo cierre"): con el ingreso recordado, al abrir garita.app se entra sin tocar nada. Salir (SISDEL.logout) deja esta
    // marca en el equipo y entonces se vuelve a pedir el toque o la clave; entrar de nuevo la quita
    const OUT_KEY = 'sisdel_ingreso_facil_salio';
    // El reto del servidor dura 5 minutos: uno pedido hace mas de 4 se vuelve a pedir
    const CHALLENGE_FRESH_MS = 4 * 60 * 1000;

    // ─── base64url <-> bytes (asi viajan los datos de la llave) ───
    function toBytes(text) {
        const b64 = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
        const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    function toText(buffer) {
        const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || []);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    // Como se llama en cada equipo lo que reconoce a la persona. El iPhone dice Face ID aunque algunos usan la huella (Touch ID):
    // la ventana del propio telefono muestra la que tiene
    function labelFor(userAgent, platform, touchPoints) {
        const ua = String(userAgent || '');
        const ios = /iP(hone|ad|od)/.test(ua) || (platform === 'MacIntel' && touchPoints > 1);
        if (ios) return { device: 'iPhone', method: 'Face ID', long: 'Face ID (reconocimiento facial) o su huella', where: 'este iPhone' };
        if (/Android/.test(ua)) return { device: 'Android', method: 'huella o rostro', long: 'su huella o su rostro', where: 'este teléfono' };
        if (/Windows/.test(ua)) return { device: 'Windows', method: 'Windows Hello', long: 'Windows Hello (rostro, huella o PIN)', where: 'esta computadora' };
        if (/Macintosh|Mac OS X/.test(ua)) return { device: 'Mac', method: 'Touch ID', long: 'Touch ID (su huella)', where: 'esta computadora' };
        return { device: 'otro', method: 'la llave de este equipo', long: 'la huella, el rostro o el PIN de este equipo', where: 'este equipo' };
    }

    // Por que no se pudo, en palabras, segun el error del navegador. ios: en el iPhone la llave se guarda en el Llavero de iCloud
    function explain(error, { ios = false, entering = false } = {}) {
        const name = String((error && error.name) || '');
        if (name === 'NotAllowedError' || name === 'AbortError') {
            if (entering) return 'No se completó: lo canceló o el teléfono no reconoció a la persona. Toque el botón otra vez o escriba su clave.';
            return ios
                ? 'No se activó: lo canceló o el iPhone no lo permitió. En el iPhone hace falta tener encendidas las Contraseñas de iCloud (Ajustes > su nombre > iCloud > Contraseñas) y el código de desbloqueo.'
                : 'No se activó: lo canceló o el equipo no lo permitió. Revise que el equipo tenga bloqueo de pantalla (huella, rostro o PIN).';
        }
        if (name === 'InvalidStateError') return 'Este equipo ya tenía una llave de garita.app. Inténtelo de nuevo.';
        if (name === 'NotSupportedError' || name === 'ConstraintError') return 'Este equipo no puede guardar la llave de acceso.';
        if (name === 'SecurityError') return 'Esta página no admite el ingreso con la llave del teléfono.';
        return (error && error.message && /^[^<>]{1,160}$/.test(error.message)) ? error.message : 'No se pudo completar. Inténtelo de nuevo.';
    }

    // call(datos) -> promesa con la respuesta de easyLogin. env: el navegador (por defecto, el de verdad)
    function create({ call, env }) {
        const w = env || (typeof window !== 'undefined' ? window : {});
        const nav = w.navigator || {};
        const store = (() => { try { return w.localStorage || null; } catch { return null; } })();
        const label = labelFor(nav.userAgent, nav.platform, nav.maxTouchPoints);
        const ios = label.device === 'iPhone';
        let prepared = null; // lo que el servidor mando para dar de alta la llave
        let preparing = null; // el pedido en curso
        let challenge = null; // el reto para entrar, pedido por adelantado

        const read = (key) => { try { return JSON.parse(store.getItem(key)); } catch { return null; } };
        const write = (key, value) => { try { store.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
        const drop = (key) => { try { store.removeItem(key); } catch { /* sin almacenamiento */ } };

        // De quien es el ingreso facil de este equipo, o null
        function hint() {
            const h = read(HINT_KEY);
            if (!h || (h.kind !== 'biometria' && h.kind !== 'recordado') || typeof h.c !== 'string' || typeof h.key !== 'string' || !h.key) return null;
            return { kind: h.kind, c: h.c, key: h.key, userId: String(h.userId || ''), name: String(h.name || ''), condo: String(h.condo || ''), rp: String(h.rp || ''), at: h.at || '' };
        }
        const saveHint = (h) => { drop(OUT_KEY); return write(HINT_KEY, { v: 1, ...h, at: new Date().toISOString() }); };
        // Al abrir la pagina: entrar solo, sin tocar nada? Solo con el ingreso recordado (el Face ID o la huella necesitan el toque
        // de la persona) y si no presiono Salir desde la ultima vez que entro
        function autoEnter() {
            const h = hint();
            if (!h || h.kind !== 'recordado') return false;
            try { return !store || store.getItem(OUT_KEY) === null; } catch { return false; }
        }
        // Le dice al telefono que una llave ya no sirve, para que deje de ofrecerla (los telefonos nuevos lo admiten; en los demas
        // la llave vieja se queda en sus contrasenas guardadas, sin efecto: el servidor ya no la acepta)
        async function retireKey(rpId, credentialId) {
            try {
                const PKC = w.PublicKeyCredential;
                if (rpId && credentialId && PKC && typeof PKC.signalUnknownCredential === 'function') await PKC.signalUnknownCredential({ rpId, credentialId });
            } catch { /* el telefono no lo admite */ }
        }
        // El identificador que el servidor puso en la llave de ese usuario (condominio/usuario), como llega en la firma
        const handleOf = (c, userId) => toText(new TextEncoder().encode(`${c}/${userId}`));
        const clearHint = () => { drop(HINT_KEY); challenge = null; };
        drop(OLD_NO_KEY);

        // ¿Este equipo tiene con que reconocer a la persona (cara, huella o PIN) y el navegador lo ofrece?
        async function canBiometrics() {
            try {
                const PKC = w.PublicKeyCredential;
                if (!PKC || !nav.credentials || !nav.credentials.create || w.isSecureContext === false) return false;
                if (typeof PKC.isUserVerifyingPlatformAuthenticatorAvailable !== 'function') return false;
                return !!(await PKC.isUserVerifyingPlatformAuthenticatorAvailable());
            } catch { return false; }
        }

        // Que puede hacer este equipo por este usuario, sin preguntar al servidor: el Face ID o la huella, si el equipo los
        // ofrece, y recordar el ingreso sin mas (desde el 2026-12-18 a cualquier usuario de un condominio, tambien el personal:
        // la casilla "Recordar mi clave" ya no pide el Face ID). El Master nunca. null = nada
        async function offerFor(session) {
            if (!session || session.role === 'master') return null;
            const biometria = await canBiometrics();
            return { biometria, recordar: true };
        }

        // Pide al servidor lo necesario para dar de alta la llave y lo deja listo: el telefono solo muestra su ventana pegada a un
        // toque, por eso se pide ANTES de que la persona toque "Si, activar" (mientras lee la pregunta).
        // Devuelve lo que el servidor ofrece { biometria, recordar, name, condo } o null
        function prepare() {
            prepared = null;
            preparing = (async () => {
                const [able, options] = await Promise.all([canBiometrics(), call({ action: 'options', origin: (w.location && w.location.origin) || '' }).catch(() => null)]);
                if (!options || !options.ok) return null;
                const biometria = able && options.biometria && !!options.publicKey;
                if (biometria) prepared = options.publicKey;
                if (!biometria && !options.recordar) return null;
                return { biometria, recordar: !!options.recordar, name: options.name || '', condo: options.condo || '' };
            })();
            return preparing;
        }

        // Da de alta la llave de este equipo (aqui sale la ventana del Face ID o la huella). session: la sesion recien abierta
        async function activate(session) {
            if (!prepared && preparing) await preparing; // toco antes de que el servidor contestara
            if (!prepared) return { ok: false, error: 'No se pudo preparar la activación. Revise su conexión e inténtelo de nuevo.' };
            const pk = prepared;
            prepared = null; // cada alta usa su propio reto
            const rp = (pk.rp && pk.rp.id) || '';
            let cred = null;
            try {
                cred = await nav.credentials.create({
                    publicKey: {
                        ...pk, challenge: toBytes(pk.challenge), user: { ...pk.user, id: toBytes(pk.user.id) },
                        excludeCredentials: []
                    }
                });
            } catch (error) {
                return { ok: false, canceled: true, error: explain(error, { ios }) };
            }
            if (!cred || !cred.response) return { ok: false, error: 'El equipo no devolvió la llave. Inténtelo de nuevo.' };
            const sent = {
                id: cred.id, type: cred.type,
                response: { clientDataJSON: toText(cred.response.clientDataJSON), attestationObject: toText(cred.response.attestationObject) }
            };
            let result = null;
            try { result = await call({ action: 'register', credential: sent }); } catch { result = null; }
            if (!result || !result.ok) return { ok: false, error: (result && result.error) || 'No se pudo guardar la activación. Revise su conexión e inténtelo de nuevo.' };
            saveHint({ kind: 'biometria', c: session.condominioId, userId: session.userId, key: cred.id, rp, name: result.name || session.userName || '', condo: result.condo || session.condominioName || '' });
            return { ok: true, kind: 'biometria' };
        }

        // Quien marco "Recordar mi clave": este equipo recuerda su ingreso con una clave al azar (no su clave de acceso)
        async function remember(session) {
            let result = null;
            try { result = await call({ action: 'remember' }); } catch { result = null; }
            if (!result || !result.ok || !result.token) return { ok: false, error: (result && result.error) || 'No se pudo guardar. Revise su conexión e inténtelo de nuevo.' };
            const saved = saveHint({ kind: 'recordado', c: session.condominioId, userId: session.userId, key: result.token, name: result.name || session.userName || '', condo: result.condo || session.condominioName || '' });
            if (!saved) return { ok: false, error: 'Este navegador no deja guardar datos (¿modo privado?). No se pudo recordar.' };
            return { ok: true, kind: 'recordado' };
        }

        // Pide por adelantado el reto para entrar: asi, al tocar el boton, la ventana del Face ID sale de inmediato
        async function prefetch() {
            const h = hint();
            if (!h || h.kind !== 'biometria') return false;
            try {
                const r = await call({ action: 'challenge', origin: (w.location && w.location.origin) || '' });
                if (r && r.ok && r.publicKey) { challenge = { publicKey: r.publicKey, at: Date.now() }; return true; }
            } catch { /* se pide al tocar */ }
            return false;
        }

        // Entra con lo que este equipo tiene activado. Devuelve la respuesta del servidor (la del login) o { success: false, error }
        async function enter() {
            const h = hint();
            if (!h) return { success: false, error: 'Este equipo no tiene activado el ingreso fácil.' };
            let result = null;
            if (h.kind === 'recordado') {
                try { result = await call({ action: 'token', c: h.c, token: h.key }); } catch { return { success: false, error: 'Error de conexión. Inténtelo de nuevo o escriba su clave.' }; }
            } else {
                if (!challenge || Date.now() - challenge.at > CHALLENGE_FRESH_MS) await prefetch();
                if (!challenge) return { success: false, error: 'Sin conexión con el servidor. Inténtelo de nuevo o escriba su clave.' };
                const pk = challenge.publicKey;
                challenge = null; // cada reto sirve una vez
                let cred = null;
                try {
                    cred = await nav.credentials.get({ publicKey: { ...pk, challenge: toBytes(pk.challenge), allowCredentials: [], hints: ['client-device'] } });
                } catch (error) {
                    prefetch();
                    return { success: false, canceled: true, error: explain(error, { ios, entering: true }) };
                }
                const r = (cred && cred.response) || {};
                const sent = {
                    id: cred && cred.id, type: cred && cred.type,
                    response: {
                        clientDataJSON: toText(r.clientDataJSON), authenticatorData: toText(r.authenticatorData),
                        signature: toText(r.signature), userHandle: r.userHandle ? toText(r.userHandle) : ''
                    }
                };
                try { result = await call({ action: 'enter', credential: sent }); } catch { prefetch(); return { success: false, error: 'Error de conexión. Inténtelo de nuevo o escriba su clave.' }; }
                // Si el telefono tenia mas de una llave de garita.app (por ejemplo, vecino en un condominio y administrador en otro) la
                // persona eligio una: el boton queda con el nombre de esa, que es la que este equipo olvida si se quita el ingreso facil
                if (result && result.success && cred.id) {
                    const s = result.session || {};
                    saveHint({ kind: 'biometria', c: s.condominioId || h.c, userId: s.userId || h.userId, key: cred.id, rp: pk.rpId || h.rp, name: s.userName || h.name, condo: s.condominioName || h.condo });
                }
                if (result && result.gone) {
                    // Esa llave ya no sirve: que el telefono deje de ofrecerla. Si era la de OTRA cuenta (la persona eligio una vieja
                    // en la lista del telefono), el ingreso facil de este equipo sigue en pie
                    await retireKey(pk.rpId || h.rp, cred.id);
                    if (sent.response.userHandle && h.userId && sent.response.userHandle !== handleOf(h.c, h.userId)) {
                        prefetch();
                        return { success: false, error: 'Esa llave ya no está activa. Toque el botón otra vez y elija la suya, o escriba su clave.' };
                    }
                }
            }
            result = result || { success: false, error: 'Sin respuesta del servidor.' };
            if (result.success) drop(OUT_KEY); // entro de nuevo: la proxima vez vuelve a entrar solo
            if (result.gone) clearHint(); // el servidor ya no lo reconoce (cambio de clave, se quito...): no se ofrece mas
            else if (!result.success) prefetch();
            return result;
        }

        // Quita el ingreso facil de este equipo (y lo anula en el servidor, si hay conexion)
        async function forget() {
            const h = hint();
            clearHint();
            if (!h) return true;
            try { await call({ action: 'forget', c: h.c, key: h.key }); } catch { /* el equipo ya lo olvido */ }
            if (h.kind === 'biometria') await retireKey(h.rp, h.key);
            return true;
        }

        return { label, hint, clearHint, autoEnter, canBiometrics, offerFor, prepare, activate, remember, prefetch, enter, forget };
    }

    return { create, labelFor, explain, toBytes, toText, HINT_KEY, OUT_KEY };
});
