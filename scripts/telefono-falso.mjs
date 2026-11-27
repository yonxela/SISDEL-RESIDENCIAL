// Un "telefono de mentira" para probar el ingreso facil sin navegador: hace lo que hace el Face ID o la huella de un telefono
// (WebAuthn): crea un par de llaves, guarda la privada y firma los retos del servidor, con los mismos formatos (CBOR, COSE,
// authenticatorData, clientDataJSON) que un navegador de verdad. Lo usan test-ingreso-facil.mjs y la seccion del ingreso facil
// de test-emulator.mjs. No es para produccion.
import crypto from 'node:crypto';

export const b64url = (buf) => Buffer.from(buf).toString('base64url');
export const fromB64url = (text) => Buffer.from(String(text), 'base64url');

// ─── CBOR minimo (solo lo que arma un alta) ───
function head(major, n) {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
    const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
}
export function cbor(value) {
    if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.concat([head(2, value.length), Buffer.from(value)]);
    if (typeof value === 'string') { const b = Buffer.from(value, 'utf8'); return Buffer.concat([head(3, b.length), b]); }
    if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
    if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
    if (value === true) return Buffer.from([0xf5]);
    if (value === false) return Buffer.from([0xf4]);
    if (value === null) return Buffer.from([0xf6]);
    throw new Error('cbor: tipo no admitido en la prueba');
}

const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40 };
const rpHash = (rpId) => crypto.createHash('sha256').update(rpId, 'utf8').digest();

// origin: la pagina que "tiene abierta" el telefono. alg: -7 (ES256, casi todos) o -257 (RS256, Windows Hello).
// counter: true = lleva la cuenta de usos (los telefonos que sincronizan la llave mandan siempre 0)
export function createPhone({ origin = 'https://garita.app', rpId = 'garita.app', alg = -7, counter = false, verified = true } = {}) {
    const keys = new Map(); // id (texto) -> { privateKey, userHandle, rpId, count }
    const state = { origin, rpId, verified, cancel: false, lastCreated: null };

    function coseOf(publicKey) {
        const jwk = publicKey.export({ format: 'jwk' });
        if (alg === -257) return new Map([[1, 3], [3, -257], [-1, fromB64url(jwk.n)], [-2, fromB64url(jwk.e)]]);
        return new Map([[1, 2], [3, -7], [-1, 1], [-2, fromB64url(jwk.x)], [-3, fromB64url(jwk.y)]]);
    }
    function authData({ withKey, count, flags }) {
        const counterBytes = Buffer.alloc(4);
        counterBytes.writeUInt32BE(count);
        const base = [rpHash(state.rpId), Buffer.from([flags]), counterBytes];
        if (withKey) {
            const idLength = Buffer.alloc(2);
            idLength.writeUInt16BE(withKey.id.length);
            base.push(Buffer.alloc(16), idLength, withKey.id, cbor(coseOf(withKey.publicKey)));
        }
        return Buffer.concat(base);
    }
    const clientData = (type, challenge, extra = {}) => Buffer.from(JSON.stringify({ type, challenge: b64url(challenge), origin: state.origin, crossOrigin: false, ...extra }), 'utf8');
    const flagsNow = (more = 0) => FLAG.UP | (state.verified ? FLAG.UV : 0) | (counter ? 0 : FLAG.BE | FLAG.BS) | more;

    // navigator.credentials.create: da de alta una llave. Devuelve lo que devuelve el navegador (con bytes)
    async function create({ publicKey: pk }) {
        if (state.cancel) throw Object.assign(new Error('The operation either timed out or was not allowed.'), { name: 'NotAllowedError' });
        if (pk.rp && pk.rp.id && pk.rp.id !== state.rpId) throw Object.assign(new Error('rp id'), { name: 'SecurityError' });
        const pair = alg === -257 ? crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }) : crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
        const id = crypto.randomBytes(20);
        // Una llave nueva del mismo usuario y dominio reemplaza a la anterior (como en un telefono de verdad)
        const handle = Buffer.from(pk.user.id);
        for (const [k, v] of keys) if (v.rpId === state.rpId && v.userHandle.equals(handle)) keys.delete(k);
        keys.set(b64url(id), { privateKey: pair.privateKey, userHandle: handle, rpId: state.rpId, count: counter ? 1 : 0, name: pk.user.name });
        const client = clientData('webauthn.create', Buffer.from(pk.challenge));
        const attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData({ withKey: { id, publicKey: pair.publicKey }, count: counter ? 1 : 0, flags: flagsNow(FLAG.AT) })]]));
        state.lastCreated = b64url(id);
        return { id: b64url(id), rawId: id, type: 'public-key', response: { clientDataJSON: client, attestationObject } };
    }

    // navigator.credentials.get: firma el reto con la llave de este dominio (la primera, o la que se pida con pick)
    async function get({ publicKey: pk }) {
        if (state.cancel) throw Object.assign(new Error('The operation either timed out or was not allowed.'), { name: 'NotAllowedError' });
        const allowed = (pk.allowCredentials || []).map((c) => b64url(Buffer.from(c.id)));
        const found = [...keys].filter(([id, k]) => k.rpId === state.rpId && (!allowed.length || allowed.includes(id)));
        const chosen = state.pick ? found.find(([id]) => id === state.pick) : found[found.length - 1];
        if (!chosen) throw Object.assign(new Error('No hay llaves'), { name: 'NotAllowedError' });
        const [id, key] = chosen;
        if (counter) key.count += 1;
        const auth = authData({ count: key.count, flags: flagsNow() });
        const client = clientData('webauthn.get', Buffer.from(pk.challenge));
        const signature = crypto.sign('sha256', Buffer.concat([auth, crypto.createHash('sha256').update(client).digest()]), key.privateKey);
        return { id, rawId: fromB64url(id), type: 'public-key', response: { clientDataJSON: client, authenticatorData: auth, signature, userHandle: key.userHandle } };
    }

    // Lo mismo, ya como lo manda la pagina al servidor (texto base64url)
    const wire = (cred) => ({ id: cred.id, type: cred.type, response: Object.fromEntries(Object.entries(cred.response).map(([k, v]) => [k, b64url(v)])) });
    const optionsFromServer = (pk) => ({ ...pk, challenge: fromB64url(pk.challenge), user: pk.user ? { ...pk.user, id: fromB64url(pk.user.id) } : undefined });

    return { state, keys, create, get, wire, optionsFromServer, clientData, authData, flagsNow, FLAG };
}
