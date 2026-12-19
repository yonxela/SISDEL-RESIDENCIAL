// Ingreso facil: entrar a garita.app sin escribir la clave (pedido del usuario el 2026-11-27: "colocar opcion para reconocimiento
// facial y poder entrar mas facil"; "despues de ingresar la contrasena correctamente puede preguntar si quiere reconocimiento
// facial para la proxima"; "en los telefonos que no tengan reconocimiento facial puede ser una opcion recordar contrasena").
//
// Dos formas, las dos se activan DESPUES de entrar con la clave (index.html lo pregunta):
//  - 'biometria': una llave de acceso del telefono (WebAuthn, ver webauthn.js) protegida por su Face ID, huella o PIN. La cara o la
//    huella nunca salen del telefono: aqui solo se guarda la llave publica. Para cualquier rol de condominio. El Master NO: siempre
//    entra con su clave.
//  - 'recordado': la casilla "Recordar mi clave" del formulario de ingreso. Una clave al azar se queda en el telefono y aqui solo su
//    huella. Hasta el 2026-12-18 era solo para vecinos y al personal se le pedia el Face ID; ese dia el usuario pidio "no pedir
//    face id porque muchos pasos para activar, mejor solo recordar clave": ahora vale para cualquier usuario de un condominio (el
//    Master nunca). Como quien tenga ese equipo entra sin que nadie lo reconozca, vence si el equipo no entra en 90 dias (vecinos)
//    o en 30 (el personal, que maneja mas), y deja de servir si le cambian la clave o el rol a la persona.
//
// Las dos guardan la huella de la clave de acceso con que se activaron: si al usuario le cambian la clave, todos sus telefonos
// dejan de servir (asi se corta un telefono perdido). Entrar con ellas abre la MISMA sesion que la clave (auth.js openSession:
// condominio activo, usuario activo y alguna pagina). La clave de acceso nunca se guarda en el telefono ni vuelve del servidor.
//
// Datos: condominios/{c}/ingreso_dispositivos/{sha256(identificador de la llave o clave al azar)}. Solo esta funcion los lee y
// escribe (las reglas no dejan desde el navegador) y se borran con el condominio.
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { logger } = require('firebase-functions/v2');
const crypto = require('crypto');
const { db } = require('./firebase');
const { ROLES, sha256, clientIp } = require('./util');
const rateLimit = require('./rateLimit');
const { openSession, CONDO_ROLES } = require('./auth');
const webauthn = require('./webauthn');

const ACTIONS = ['options', 'register', 'remember', 'challenge', 'enter', 'token', 'forget'];
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;
// Telefonos por usuario; el sexto suelta al que lleva mas tiempo sin usarse
const MAX_DEVICES = 5;
const CHALLENGE_MS = 5 * 60 * 1000;
// La clave recordada vence si el telefono pasa este tiempo sin entrar
const REMEMBER_IDLE_MS = 90 * 24 * 3600 * 1000;
// Solo cuentan los intentos que fallan. Amplio: muchos telefonos de una misma compania salen por la misma IP
const ENTER_IP_LIMIT = { max: 40, windowMs: 15 * 60 * 1000 };
const SETUP_LIMIT = { max: 20, windowMs: 10 * 60 * 1000 };
// Recordar la clave (sin Face ID): cualquier usuario de un condominio; el Master nunca (2026-12-18)
const REMEMBER_ROLES = CONDO_ROLES;
// El personal (guardias, administradores...) maneja mas: si su equipo no entra en 30 dias, se le vuelve a pedir la clave
const STAFF_REMEMBER_IDLE_MS = 30 * 24 * 3600 * 1000;
const rememberIdleMs = (role) => (role === ROLES.VECINO ? REMEMBER_IDLE_MS : STAFF_REMEMBER_IDLE_MS);
const SECRET_DOC = '_privado/ingreso';

const LOCAL = () => process.env.FUNCTIONS_EMULATOR === 'true';
const nowIso = () => new Date().toISOString();
const devicesOf = (condoId) => db.collection(`condominios/${condoId}/ingreso_dispositivos`);
const deviceRef = (condoId, key) => db.doc(`condominios/${condoId}/ingreso_dispositivos/${sha256(key)}`);

// En que equipo se activo (para el registro y para decirlo en pantalla), sin guardar mas datos del aparato
function deviceKind(userAgent) {
    const ua = String(userAgent || '');
    if (/iPhone|iPad|iPod/.test(ua)) return 'iPhone';
    if (/Android/.test(ua)) return 'Android';
    if (/Windows/.test(ua)) return 'Windows';
    if (/Macintosh|Mac OS X/.test(ua)) return 'Mac';
    return 'otro';
}

// ─── Retos ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// El reto que firma el telefono no se guarda: lleva su vencimiento y un sello del servidor (HMAC con una llave que solo vive en
// _privado/ingreso), asi pedir un reto no escribe nada en la base. purpose separa los del alta (atados al usuario) de los de entrar
let secretCache = null;
async function serverSecret() {
    if (secretCache) return secretCache;
    const ref = db.doc(SECRET_DOC);
    let snap = await ref.get();
    if (!snap.exists || !snap.data().secret) {
        await ref.create({ secret: crypto.randomBytes(32).toString('base64url'), createdAt: nowIso() }).catch(() => {}); // otra instancia la creo antes
        snap = await ref.get();
    }
    secretCache = Buffer.from(String(snap.data().secret), 'base64url');
    return secretCache;
}
const seal = (secret, purpose, body) => crypto.createHmac('sha256', secret).update(`ingreso|${purpose}|`).update(body).digest().subarray(0, 16);

async function makeChallenge(purpose, now = Date.now()) {
    const body = Buffer.alloc(24);
    crypto.randomBytes(16).copy(body, 0);
    body.writeBigUInt64BE(BigInt(now + CHALLENGE_MS), 16);
    return webauthn.b64url(Buffer.concat([body, seal(await serverSecret(), purpose, body)]));
}

// true si el reto lo hizo este servidor para ese fin y no ha vencido
async function challengeOk(challenge, purpose, now = Date.now()) {
    const raw = webauthn.fromB64url(challenge, 64);
    if (!raw || raw.length !== 40) return false;
    const body = raw.subarray(0, 24);
    if (!crypto.timingSafeEqual(raw.subarray(24), seal(await serverSecret(), purpose, body))) return false;
    return Number(body.readBigUInt64BE(16)) >= now;
}

// El reto que el navegador dice haber firmado (va dentro de clientDataJSON). '' si no se puede leer
function challengeIn(credential) {
    const raw = webauthn.fromB64url(credential && credential.response && credential.response.clientDataJSON, 2048);
    if (!raw) return '';
    try { const c = JSON.parse(raw.toString('utf8')).challenge; return typeof c === 'string' ? c : ''; } catch { return ''; }
}

// ─── Usuario y claves ──────────────────────────────────────────────────────────────────────────────────────────────────────────
async function loadUser(condoId, userId) {
    const [userSnap, condoSnap] = await Promise.all([db.doc(`condominios/${condoId}/usuarios/${userId}`).get(), db.doc(`condominios/${condoId}`).get()]);
    return {
        user: userSnap.exists ? { ...userSnap.data(), id: userSnap.id, condominioId: condoId } : null,
        condo: condoSnap.exists ? { ...condoSnap.data(), id: condoSnap.id } : null
    };
}

// Las huellas de las claves de acceso vigentes del usuario en ese condominio (la mas nueva primero)
async function codeHashes(condoId, userId) {
    const snap = await db.collection('codigos').where('userId', '==', userId).get();
    return snap.docs.filter((d) => d.data().condominioId === condoId)
        .sort((a, b) => String(b.data().createdAt || '').localeCompare(String(a.data().createdAt || '')))
        .map((d) => sha256(d.id));
}

// El identificador que el telefono guarda con la llave: condominio y usuario (ids de la base, sin datos personales). Con el, al
// entrar, el servidor sabe de quien es la llave sin que el telefono tenga que recordar nada mas. Maximo 64 bytes (WebAuthn)
function userHandle(condoId, userId) {
    const handle = Buffer.from(`${condoId}/${userId}`, 'utf8');
    return handle.length <= 64 ? webauthn.b64url(handle) : '';
}
function parseHandle(text) {
    const raw = webauthn.fromB64url(text, 64);
    if (!raw) return null;
    const [condoId, userId, extra] = raw.toString('utf8').split('/');
    return extra === undefined && ID_RE.test(condoId || '') && ID_RE.test(userId || '') ? { condoId, userId } : null;
}

const lastUse = (d) => String(d.lastUsedAt || d.createdAt || '');
const expired = (d, now = Date.now()) => d.kind === 'recordado' && now - Date.parse(lastUse(d) || 0) > rememberIdleMs(d.role);

// Deja como maximo MAX_DEVICES telefonos vivos del usuario, contando el que se acaba de dar de alta (keepId): suelta los mas viejos
async function trimDevices(condoId, userId, keepId, hashes) {
    const snap = await devicesOf(condoId).where('userId', '==', userId).get();
    const live = snap.docs.filter((d) => d.id !== keepId && !d.data().revokedAt && hashes.includes(d.data().codeHash) && !expired(d.data()))
        .sort((a, b) => lastUse(a.data()).localeCompare(lastUse(b.data())));
    const extra = live.slice(0, Math.max(0, live.length - (MAX_DEVICES - 1)));
    await Promise.all(extra.map((d) => d.ref.update({ revokedAt: nowIso(), revokedBy: 'reemplazado' })));
    return extra.length;
}

// ─── Activar (con la sesion recien abierta con la clave) ───────────────────────────────────────────────────────────────────────
async function setup(action, request, log) {
    const { uid, token } = request.auth || {};
    if (!uid) throw new HttpsError('unauthenticated', 'Sesión requerida');
    if (token.role === ROLES.MASTER || !token.condominioId) return { ok: false, reason: 'master', error: 'El Master siempre entra con su clave.' };
    const condoId = token.condominioId;
    if (await rateLimit.isBlocked('ingreso_alta', uid, SETUP_LIMIT)) throw new HttpsError('resource-exhausted', 'Demasiados intentos. Espere unos minutos.');
    await rateLimit.hit('ingreso_alta', uid, SETUP_LIMIT);

    const { user, condo } = await loadUser(condoId, uid);
    if (!user || user.active === false || !condo || condo.active !== true || !CONDO_ROLES.includes(user.role)) throw new HttpsError('permission-denied', 'Sin permisos');
    const hashes = await codeHashes(condoId, uid);
    if (!hashes.length) return { ok: false, reason: 'sin_clave', error: 'Su usuario no tiene una clave de acceso vigente.' };
    const local = LOCAL();
    const base = {
        userId: uid, condominioId: condoId, role: user.role, codeHash: hashes[0], createdAt: nowIso(), lastUsedAt: null, uses: 0,
        device: deviceKind(request.rawRequest?.headers?.['user-agent']), revokedAt: null
    };
    const who = { name: String(user.name || '').slice(0, 80), condo: String(condo.name || '').slice(0, 80) };

    if (action === 'options') {
        const rpId = webauthn.rpIdOf(request.rawRequest?.headers?.origin || request.data?.origin, { local });
        const handle = userHandle(condoId, uid);
        const out = { ok: true, ...who, recordar: REMEMBER_ROLES.includes(user.role), biometria: !!rpId && !!handle };
        if (!out.biometria) return out;
        out.publicKey = {
            challenge: await makeChallenge(`alta|${condoId}|${uid}`),
            rp: { id: rpId, name: 'garita.app' },
            user: { id: handle, name: `${who.name} - ${who.condo}`.slice(0, 64), displayName: who.name || 'garita.app' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
            // Solo la llave de ESTE equipo, que reconoce a la persona (cara, huella o PIN) y que el telefono sabe encontrar sola
            authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'required', requireResidentKey: true },
            attestation: 'none', timeout: 120000
        };
        return out;
    }

    if (action === 'register') {
        const credential = request.data?.credential;
        const challenge = challengeIn(credential);
        if (!(await challengeOk(challenge, `alta|${condoId}|${uid}`))) return { ok: false, reason: 'reto', error: 'La activación tardó demasiado. Inténtelo de nuevo.' };
        let key = null;
        try { key = webauthn.verifyRegistration({ credential, challenge, local }); } catch (error) {
            log('alta_rechazada', { condominioId: condoId, userId: uid, why: String(error.message).slice(0, 80) });
            return { ok: false, reason: 'llave', error: 'No se pudo comprobar la llave de este teléfono. Inténtelo de nuevo.' };
        }
        const ref = deviceRef(condoId, key.credentialId);
        const before = await ref.get();
        if (before.exists && before.data().userId !== uid) return { ok: false, reason: 'llave', error: 'Esa llave ya está en uso.' };
        await ref.set({ ...base, kind: 'biometria', credentialId: key.credentialId, publicKey: key.publicKey, alg: key.alg, signCount: key.signCount, rpId: key.rpId, synced: key.backedUp, used: [] });
        const replaced = await trimDevices(condoId, uid, ref.id, hashes);
        log('alta', { condominioId: condoId, userId: uid, role: user.role, kind: 'biometria', device: base.device, replaced });
        return { ok: true, kind: 'biometria', ...who, replaced };
    }

    // remember: la clave al azar que se queda en el equipo (la casilla "Recordar mi clave")
    if (!REMEMBER_ROLES.includes(user.role)) return { ok: false, reason: 'rol', error: 'Este usuario no puede recordar su clave: escríbala cada vez.' };
    const secret = crypto.randomBytes(32).toString('base64url');
    const ref = deviceRef(condoId, secret);
    await ref.set({ ...base, kind: 'recordado' });
    const replaced = await trimDevices(condoId, uid, ref.id, hashes);
    log('alta', { condominioId: condoId, userId: uid, role: user.role, kind: 'recordado', device: base.device, replaced });
    return { ok: true, kind: 'recordado', token: secret, ...who, replaced };
}

// ─── Entrar (sin sesion) ───────────────────────────────────────────────────────────────────────────────────────────────────────
const GONE = 'El ingreso fácil de este teléfono ya no está activo. Ingrese con su clave y actívelo de nuevo.';
const gone = (why) => ({ success: false, gone: true, why, error: GONE });

// Lo que se revisa igual para las dos formas: el telefono sigue activo, la clave con que se activo sigue vigente y el usuario
// puede entrar. Devuelve la respuesta del login o el motivo
async function sessionFor(condoId, device, ref, extra) {
    if (device.revokedAt) return gone('revocado');
    if (expired(device)) { await ref.update({ revokedAt: nowIso(), revokedBy: 'vencido' }); return gone('vencido'); }
    const [{ user, condo }, hashes] = await Promise.all([loadUser(condoId, device.userId), codeHashes(condoId, device.userId)]);
    if (!user) { await ref.update({ revokedAt: nowIso(), revokedBy: 'usuario' }); return gone('usuario'); }
    // Le cambiaron la clave: el telefono deja de servir hasta que entre con la nueva (asi se corta un telefono perdido)
    if (!hashes.includes(device.codeHash)) { await ref.update({ revokedAt: nowIso(), revokedBy: 'clave' }); return gone('clave'); }
    // Le cambiaron el rol (por ejemplo, el vecino paso a ser administrador): el equipo lo recordo con otro rol y ya no entra solo
    if (device.kind === 'recordado' && (!REMEMBER_ROLES.includes(user.role) || (device.role && device.role !== user.role))) { await ref.update({ revokedAt: nowIso(), revokedBy: 'rol' }); return gone('rol'); }
    const opened = await openSession(user, condo);
    if (!opened.ok) return { success: false, outcome: opened.outcome, error: opened.error, userId: user.id };
    await ref.update({ lastUsedAt: nowIso(), uses: (Number(device.uses) || 0) + 1, ...extra });
    return { ...opened.result, via: device.kind };
}

async function enter(action, request, log, ip) {
    const data = request.data || {};
    if (await rateLimit.isBlocked('ingreso_facil', ip, ENTER_IP_LIMIT)) return { success: false, error: 'Demasiados intentos. Ingrese con su clave o espere 15 minutos.' };
    const fail = async (outcome, result, extra = {}) => { await rateLimit.hit('ingreso_facil', ip, ENTER_IP_LIMIT); log(outcome, extra); return result; };
    const done = (result, device, condoId) => {
        // Queda tambien en la bitacora de logins (servicio login), con la forma en que entro; nunca claves
        logger.info('login', { outcome: result.success ? 'ok' : (result.outcome || 'gone'), ip, via: device.kind, role: device.role, condominioId: condoId, userId: device.userId });
        delete result.outcome; delete result.userId;
        return result;
    };

    if (action === 'token') {
        const condoId = String(data.c || '');
        const secret = String(data.token || '');
        if (!ID_RE.test(condoId) || !TOKEN_RE.test(secret)) return fail('token_malo', gone('formato'));
        const ref = deviceRef(condoId, secret);
        const snap = await ref.get();
        if (!snap.exists || snap.data().kind !== 'recordado') return fail('token_desconocido', gone('desconocido'), { condominioId: condoId });
        return done(await sessionFor(condoId, snap.data(), ref), snap.data(), condoId);
    }

    // enter: la firma de la llave del telefono
    const credential = data.credential;
    const handle = parseHandle(credential && credential.response && credential.response.userHandle);
    const credentialId = credential && typeof credential.id === 'string' && /^[A-Za-z0-9_-]{16,1400}$/.test(credential.id) ? credential.id : '';
    if (!handle || !credentialId) return fail('firma_incompleta', { success: false, error: 'No se pudo leer la llave de este teléfono. Ingrese con su clave.' });
    const challenge = challengeIn(credential);
    if (!(await challengeOk(challenge, 'entrada'))) return { success: false, retry: true, error: 'Tardó demasiado. Toque el botón otra vez.' };

    const ref = deviceRef(handle.condoId, credentialId);
    // Cada reto sirve UNA vez por llave: se anota al usarlo (los que ya vencieron se van) dentro de una transaccion
    const taken = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { missing: true };
        const device = snap.data();
        const used = (Array.isArray(device.used) ? device.used : []).filter((u) => u && u.until > Date.now());
        if (used.some((u) => u.id === sha256(challenge))) return { device, replay: true };
        tx.update(ref, { used: [...used, { id: sha256(challenge), until: Date.now() + CHALLENGE_MS }].slice(-20) });
        return { device };
    });
    if (taken.missing || taken.device.kind !== 'biometria' || taken.device.userId !== handle.userId) return fail('llave_desconocida', gone('desconocido'), { condominioId: handle.condoId });
    if (taken.replay) return fail('reto_repetido', { success: false, retry: true, error: 'Toque el botón otra vez.' }, { condominioId: handle.condoId, userId: handle.userId });
    const device = taken.device;
    if (device.revokedAt) return done(gone('revocado'), device, handle.condoId);
    let checked = null;
    try { checked = webauthn.verifyAssertion({ credential, challenge, stored: device, local: LOCAL() }); } catch (error) {
        return fail('firma_rechazada', { success: false, error: 'No se pudo comprobar este teléfono. Ingrese con su clave.' }, { condominioId: handle.condoId, userId: handle.userId, why: String(error.message).slice(0, 80) });
    }
    return done(await sessionFor(handle.condoId, device, ref, { signCount: checked.signCount }), device, handle.condoId);
}

// Un solo punto de entrada. Sin sesion: challenge, enter, token y forget. Con sesion (recien abierta con la clave): options,
// register y remember
const easyLogin = onCall(async (request) => {
    const action = String(request.data?.action || '');
    if (!ACTIONS.includes(action)) throw new HttpsError('invalid-argument', 'Acción no válida');
    const ip = clientIp(request.rawRequest);
    const log = (outcome, extra = {}) => logger.info('ingreso facil', { action, outcome, ip, ...extra });

    if (action === 'options' || action === 'register' || action === 'remember') return setup(action, request, log);

    if (action === 'challenge') {
        const rpId = webauthn.rpIdOf(request.rawRequest?.headers?.origin || request.data?.origin, { local: LOCAL() });
        if (!rpId) return { ok: false, error: 'Esta página no admite el ingreso con la llave del teléfono.' };
        // Sin lista de llaves: el telefono ofrece la que tenga de garita.app y la firma dice de quien es
        return { ok: true, publicKey: { challenge: await makeChallenge('entrada'), rpId, allowCredentials: [], userVerification: 'required', timeout: 120000 } };
    }

    if (action === 'forget') {
        // Quitar el ingreso facil de este telefono. Basta lo que el telefono guarda (su clave al azar o el identificador de su llave)
        const condoId = String(request.data?.c || '');
        const key = String(request.data?.key || '');
        if (!ID_RE.test(condoId) || !/^[A-Za-z0-9_-]{16,1400}$/.test(key)) return { ok: true };
        const ref = deviceRef(condoId, key);
        const snap = await ref.get();
        if (snap.exists && !snap.data().revokedAt) {
            await ref.update({ revokedAt: nowIso(), revokedBy: 'usuario' });
            log('quitado', { condominioId: condoId, userId: snap.data().userId, kind: snap.data().kind });
        }
        return { ok: true };
    }

    return enter(action, request, log, ip);
});

module.exports = { easyLogin, MAX_DEVICES, REMEMBER_IDLE_MS, STAFF_REMEMBER_IDLE_MS, CHALLENGE_MS, deviceKind, userHandle, parseHandle };
