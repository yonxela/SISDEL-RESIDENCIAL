// Llaves de acceso del telefono (WebAuthn: Face ID, huella o el PIN del equipo), sin firebase: solo comprueba lo que manda el
// navegador. La usa ingreso-facil.js (entrar a garita.app sin escribir la clave; pedido del usuario el 2026-11-27).
//
// Como funciona: al activarlo, el telefono crea un par de llaves; la privada se queda en el telefono (protegida por su Face ID o
// huella) y aqui solo llega la publica. Para entrar, el servidor manda un reto al azar, el telefono lo firma despues de reconocer
// a la persona y aqui se comprueba la firma con la llave publica. La cara o la huella NUNCA salen del telefono.
//
// No se pide certificado del fabricante (attestation 'none'): el telefono se da de alta con la sesion recien abierta con la clave.
const crypto = require('crypto');

// Paginas desde las que se acepta, con el dominio al que queda atada la llave (rpId). Una llave creada en garita.app no sirve en
// ninguna otra pagina: el telefono no la entrega y la firma lleva la huella del dominio
const ORIGINS = {
    'https://garita.app': 'garita.app',
    'https://www.garita.app': 'garita.app',
    'https://sisdel-datacenter.web.app': 'sisdel-datacenter.web.app',
    'https://sisdel-datacenter.firebaseapp.com': 'sisdel-datacenter.firebaseapp.com'
};
const LOCAL_ORIGIN = /^http:\/\/localhost(:\d{1,5})?$/; // solo con los emuladores

// El dominio de una pagina permitida, o '' si no se acepta. local = corriendo en los emuladores
function rpIdOf(origin, { local = false } = {}) {
    const o = String(origin || '');
    if (Object.prototype.hasOwnProperty.call(ORIGINS, o)) return ORIGINS[o];
    if (local && LOCAL_ORIGIN.test(o)) return 'localhost';
    return '';
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
// Texto base64url a bytes; null si no lo es o pasa del tamano (lo que llega del navegador no se cree)
function fromB64url(text, maxBytes = 4096) {
    if (typeof text !== 'string' || !text || text.length > maxBytes * 2 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
    const buf = Buffer.from(text, 'base64url');
    return buf.length && buf.length <= maxBytes ? buf : null;
}

// ─── CBOR minimo ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Solo lo que trae el alta de una llave: enteros, bytes, texto, listas y mapas de largo definido, y falso / verdadero / nulo.
// Devuelve [valor, siguiente posicion]. Lanza si el dato no es valido (el alta se rechaza).
function decodeCbor(buf, offset = 0, depth = 0) {
    if (depth > 8) throw new Error('cbor: demasiados niveles');
    if (offset >= buf.length) throw new Error('cbor: incompleto');
    const first = buf[offset];
    const major = first >> 5;
    const info = first & 31;
    let pos = offset + 1;
    let n = info;
    if (info === 24) { n = buf.readUInt8(pos); pos += 1; }
    else if (info === 25) { n = buf.readUInt16BE(pos); pos += 2; }
    else if (info === 26) { n = buf.readUInt32BE(pos); pos += 4; }
    else if (info === 27) {
        const big = buf.readBigUInt64BE(pos);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('cbor: numero demasiado grande');
        n = Number(big); pos += 8;
    } else if (info > 27 && major !== 7) throw new Error('cbor: largo indefinido');

    if (major === 0) return [n, pos];
    if (major === 1) return [-1 - n, pos];
    if (major === 2 || major === 3) {
        if (pos + n > buf.length) throw new Error('cbor: incompleto');
        const slice = buf.subarray(pos, pos + n);
        return [major === 2 ? Buffer.from(slice) : slice.toString('utf8'), pos + n];
    }
    if (major === 4) {
        if (n > 64) throw new Error('cbor: lista demasiado larga');
        const list = [];
        for (let i = 0; i < n; i++) { const [v, next] = decodeCbor(buf, pos, depth + 1); list.push(v); pos = next; }
        return [list, pos];
    }
    if (major === 5) {
        if (n > 64) throw new Error('cbor: mapa demasiado largo');
        const map = new Map();
        for (let i = 0; i < n; i++) {
            const [k, afterKey] = decodeCbor(buf, pos, depth + 1);
            if (typeof k !== 'number' && typeof k !== 'string') throw new Error('cbor: llave no admitida');
            const [v, next] = decodeCbor(buf, afterKey, depth + 1);
            map.set(k, v); pos = next;
        }
        return [map, pos];
    }
    if (major === 7) {
        if (info === 20) return [false, pos];
        if (info === 21) return [true, pos];
        if (info === 22) return [null, pos];
    }
    throw new Error('cbor: tipo no admitido');
}

// ─── Datos del autenticador ────────────────────────────────────────────────────────────────────────────────────────────────────
const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 };

// La llave publica (formato COSE) como JWK, que es lo que se guarda. Solo ES256 (casi todos los telefonos) y RS256 (Windows Hello)
function coseToJwk(cose) {
    if (!(cose instanceof Map)) throw new Error('llave: formato no valido');
    const kty = cose.get(1);
    const alg = cose.get(3);
    if (kty === 2 && alg === -7) {
        const x = cose.get(-2);
        const y = cose.get(-3);
        if (cose.get(-1) !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) throw new Error('llave: curva no admitida');
        return { alg, jwk: { kty: 'EC', crv: 'P-256', x: b64url(x), y: b64url(y) } };
    }
    if (kty === 3 && alg === -257) {
        const n = cose.get(-1);
        const e = cose.get(-2);
        if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length < 256 || n.length > 1024 || e.length > 8) throw new Error('llave: RSA no admitida');
        return { alg, jwk: { kty: 'RSA', n: b64url(n), e: b64url(e) } };
    }
    throw new Error('llave: algoritmo no admitido');
}

// Los bytes que firma el autenticador: huella del dominio (32), banderas (1), contador (4) y, en el alta, la llave nueva
function parseAuthData(buf, { withKey = false } = {}) {
    if (!Buffer.isBuffer(buf) || buf.length < 37) throw new Error('datos del autenticador incompletos');
    const flags = buf[32];
    const out = {
        rpIdHash: buf.subarray(0, 32), signCount: buf.readUInt32BE(33),
        userPresent: !!(flags & FLAG.UP), userVerified: !!(flags & FLAG.UV), backedUp: !!(flags & FLAG.BS), hasKey: !!(flags & FLAG.AT)
    };
    if (!withKey) return out;
    if (!out.hasKey || buf.length < 55) throw new Error('el alta no trae la llave');
    const idLength = buf.readUInt16BE(53);
    if (idLength < 1 || idLength > 1023 || buf.length < 55 + idLength + 1) throw new Error('identificador de la llave no valido');
    out.credentialId = Buffer.from(buf.subarray(55, 55 + idLength));
    const [cose] = decodeCbor(buf, 55 + idLength);
    Object.assign(out, coseToJwk(cose));
    return out;
}

// Lo que el navegador dice de la operacion (que hizo, con que reto y en que pagina). En una firma, esto va firmado
function parseClientData(raw, { type, challenge, local }) {
    let data = null;
    try { data = JSON.parse(raw.toString('utf8')); } catch { throw new Error('datos del navegador no validos'); }
    if (!data || data.type !== type) throw new Error('operacion no esperada');
    if (typeof data.challenge !== 'string' || !challenge || !safeEqualText(data.challenge, challenge)) throw new Error('el reto no coincide');
    if (data.crossOrigin === true) throw new Error('pedido desde otra pagina');
    const rpId = rpIdOf(data.origin, { local });
    if (!rpId) throw new Error('pagina no permitida');
    return { rpId, origin: data.origin };
}

function safeEqualText(a, b) {
    const x = Buffer.from(String(a), 'utf8');
    const y = Buffer.from(String(b), 'utf8');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const rpHash = (rpId) => crypto.createHash('sha256').update(rpId, 'utf8').digest();

function checkAuthData(auth, rpId) {
    if (!crypto.timingSafeEqual(auth.rpIdHash, rpHash(rpId))) throw new Error('la llave es de otro dominio');
    if (!auth.userPresent) throw new Error('falta la presencia de la persona');
    // Lo que da el valor: el telefono reconocio a la persona (cara, huella o su PIN). Sin eso no se acepta
    if (!auth.userVerified) throw new Error('el telefono no reconocio a la persona');
}

// ALTA de una llave. credential = lo que devolvio navigator.credentials.create (en base64url). Devuelve lo que se guarda
function verifyRegistration({ credential, challenge, local = false }) {
    const response = (credential && credential.response) || {};
    const clientRaw = fromB64url(response.clientDataJSON, 2048);
    const attestation = fromB64url(response.attestationObject, 8192);
    if (!clientRaw || !attestation) throw new Error('alta incompleta');
    const client = parseClientData(clientRaw, { type: 'webauthn.create', challenge, local });
    const [object] = decodeCbor(attestation);
    const authRaw = object instanceof Map ? object.get('authData') : null;
    if (!Buffer.isBuffer(authRaw)) throw new Error('alta sin datos del autenticador');
    const auth = parseAuthData(authRaw, { withKey: true });
    checkAuthData(auth, client.rpId);
    const credentialId = b64url(auth.credentialId);
    if (!credential.id || !safeEqualText(credential.id, credentialId)) throw new Error('el identificador de la llave no coincide');
    return { credentialId, publicKey: auth.jwk, alg: auth.alg, signCount: auth.signCount, backedUp: auth.backedUp, rpId: client.rpId };
}

// ENTRADA con una llave ya dada de alta. stored = { publicKey (JWK), alg, signCount, rpId }. Devuelve el contador nuevo
function verifyAssertion({ credential, challenge, stored, local = false }) {
    const response = (credential && credential.response) || {};
    const clientRaw = fromB64url(response.clientDataJSON, 2048);
    const authRaw = fromB64url(response.authenticatorData, 1024);
    const signature = fromB64url(response.signature, 1024);
    if (!clientRaw || !authRaw || !signature) throw new Error('firma incompleta');
    const client = parseClientData(clientRaw, { type: 'webauthn.get', challenge, local });
    if (!stored || !stored.publicKey || client.rpId !== stored.rpId) throw new Error('la llave es de otro dominio');
    const auth = parseAuthData(authRaw);
    checkAuthData(auth, stored.rpId);
    const signed = Buffer.concat([authRaw, crypto.createHash('sha256').update(clientRaw).digest()]);
    let key = null;
    try { key = crypto.createPublicKey({ key: stored.publicKey, format: 'jwk' }); } catch { throw new Error('llave guardada no valida'); }
    const ok = stored.alg === -257
        ? crypto.verify('sha256', signed, { key, padding: crypto.constants.RSA_PKCS1_PADDING }, signature)
        : stored.alg === -7 && crypto.verify('sha256', signed, { key, dsaEncoding: 'der' }, signature);
    if (!ok) throw new Error('la firma no es de esta llave');
    // Contador de usos: los telefonos que lo llevan lo suben en cada firma; si baja o se repite, puede ser una copia de la llave.
    // Los que sincronizan la llave (iPhone, Android) mandan siempre 0 y no se compara
    const before = Number(stored.signCount) || 0;
    if ((before > 0 || auth.signCount > 0) && auth.signCount <= before) throw new Error('contador de la llave repetido');
    return { signCount: auth.signCount, backedUp: auth.backedUp };
}

const newChallenge = () => b64url(crypto.randomBytes(32));

module.exports = { ORIGINS, rpIdOf, b64url, fromB64url, decodeCbor, coseToJwk, parseAuthData, verifyRegistration, verifyAssertion, newChallenge, FLAG };
