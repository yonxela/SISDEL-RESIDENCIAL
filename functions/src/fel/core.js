// Facturacion electronica: la logica (configurar el emisor, emitir, anular y buscar un NIT). No importa firebase: la base,
// internet y el reloj entran por parametro, asi se prueba con una base y un Digifact de mentira (scripts/test-fel.mjs).
//
// Donde vive cada cosa:
//   _privado/fel/emisores/{condominio}          usuario, contraseña y token de Digifact. Las reglas niegan todo al navegador.
//   condominios/{c}/fel_config/emisor           datos del emisor que no son secretos (NIT, nombre, establecimiento, frases).
//   condominios/{c}/fel_config/logo             el logo del emisor para el PDF que arma la pantalla (factura-pdf.js).
//   condominios/{c}/facturas/{id}               cada documento emitido (o fallido), con su estado. Solo lo escribe el servidor.
//   condominios/{c}/facturas/{id}/archivos/pdf  el PDF que devuelve Digifact al certificar (no hay forma de pedirlo despues).
//   condominios/{c}/fel_uso/{AAAA-MM}           contador de documentos del mes.
const D = require('./digifact');
const { fail } = D;

const TOKEN_DAYS = 300; // el token de Digifact dura unos 360 dias
const PROCESSING_MS = 3 * 60 * 1000; // un documento "en proceso" mas viejo que esto se da por interrumpido
const MAX_PDF = 900000; // limite de un documento de Firestore (base64)
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_LOGO = 400000; // el logo del emisor (PNG en base64) cabe holgado en un documento de Firestore
const LOGO_DATA = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

function createFel({ db, fetchImpl, FieldValue, now = () => Date.now(), allowSimulated = false, logger = console }) {
    const privateRef = (c) => db.doc(`_privado/fel/emisores/${c}`);
    const publicRef = (c) => db.doc(`condominios/${c}/fel_config/emisor`);
    const logoRef = (c) => db.doc(`condominios/${c}/fel_config/logo`);
    const invoiceRef = (c, id) => db.doc(`condominios/${c}/facturas/${id}`);
    const usageRef = (c, ms) => db.doc(`condominios/${c}/fel_uso/${D.guatemalaDateTime(ms).slice(0, 7)}`);

    // ── Configuracion del emisor (solo el Master) ──
    async function saveConfig(condominioId, data, actor) {
        const condo = await db.doc(`condominios/${condominioId}`).get();
        if (!condo.exists) fail('El condominio no existe.', 'not-found');
        const previousPrivate = (await privateRef(condominioId).get()).data() || {};
        const previousPublic = (await publicRef(condominioId).get()).data() || {};

        const env = String(data.env || previousPublic.env || 'test');
        if (!D.ENVS.includes(env) && !(env === 'simulado' && allowSimulated)) fail('Ambiente no válido.');
        const taxId = D.cleanNit(data.taxId != null ? data.taxId : previousPublic.taxId);
        if (!D.validNit(taxId)) fail('El NIT del emisor no es válido.');
        const username = D.text(data.username != null ? data.username : previousPrivate.username, 60);
        if (!/^[A-Za-z0-9._-]{2,60}$/.test(username)) fail('Escriba el usuario de Digifact (sin el prefijo GT ni el NIT).');
        const password = data.password ? String(data.password) : previousPrivate.password;
        if (!password || password.length > 200) fail('Escriba la contraseña de Digifact.');
        const sellerName = D.text(data.sellerName != null ? data.sellerName : previousPublic.sellerName, 200);
        if (!sellerName) fail('Escriba el nombre del emisor tal como está en la SAT.');
        const afiliacionIVA = D.AFFILIATIONS.includes(data.afiliacionIVA) ? data.afiliacionIVA : (previousPublic.afiliacionIVA || 'GEN');
        const tipoPersoneria = D.text(data.tipoPersoneria != null ? data.tipoPersoneria : previousPublic.tipoPersoneria, 4);
        if (tipoPersoneria && !/^\d{3,4}$/.test(tipoPersoneria)) fail('El tipo de personería es un código de 3 o 4 números.');

        const rawBranch = data.branch || previousPublic.branch || {};
        const branch = {
            code: String(Math.trunc(Number(rawBranch.code)) || 1),
            name: D.text(rawBranch.name, 200), address: D.text(rawBranch.address, 200), postalCode: D.text(rawBranch.postalCode, 10),
            municipio: D.text(rawBranch.municipio, 80), departamento: D.text(rawBranch.departamento, 80)
        };
        if (!branch.address) fail('Escriba la dirección del establecimiento.');

        const rawDocs = data.docs || previousPublic.docs || {};
        const docs = {};
        Object.keys(D.DOC_TYPES).forEach((type) => {
            const entry = rawDocs[type] || {};
            const frases = D.normalizePhrases(entry.frases);
            docs[type] = { enabled: entry.enabled === true && frases.length > 0, frases };
        });
        if (!Object.values(docs).some((d) => d.enabled)) fail('Active al menos un tipo de documento con sus frases.');
        if (docs.RDON.enabled && !tipoPersoneria) fail('El recibo por donación exige el tipo de personería del emisor.');
        // Sin afiliacion al IVA el emisor solo emite recibos, por su tipo de personeria
        if (afiliacionIVA === D.NO_IVA && !tipoPersoneria) fail('Sin afiliación al IVA hace falta el tipo de personería del emisor.');
        if (afiliacionIVA === D.NO_IVA && docs.FACT.enabled) fail('Un emisor sin afiliación al IVA no emite facturas: desactive la Factura.');

        const quota = Math.max(0, Math.min(1000000, Math.trunc(Number(data.quota != null ? data.quota : previousPublic.quota)) || 0));
        const active = data.active != null ? data.active === true : previousPublic.active !== false;
        const stamp = new Date(now()).toISOString();

        // Si cambian las credenciales o el ambiente, el token guardado ya no sirve
        const sameLogin = previousPrivate.password === password && previousPrivate.username === username
            && previousPrivate.taxId === taxId && previousPrivate.env === env;
        const secret = { env, taxId, username, password, updatedAt: stamp };
        if (sameLogin && previousPrivate.token) { secret.token = previousPrivate.token; secret.tokenExp = previousPrivate.tokenExp; }
        await privateRef(condominioId).set(secret);
        await publicRef(condominioId).set({
            env, taxId, sellerName, afiliacionIVA, tipoPersoneria, branch, docs, quota, active, configured: true,
            updatedAt: stamp, updatedBy: actor.id, updatedByName: actor.name
        });
        return { ok: true };
    }

    // El logo del emisor para el PDF (solo el Master). data.logo: { data: 'data:image/png;base64,...', width, height } o null
    // para quitarlo. La pantalla ya lo manda reducido; aqui solo se comprueba que sea un PNG de tamano razonable.
    async function saveLogo(condominioId, data, actor) {
        const condo = await db.doc(`condominios/${condominioId}`).get();
        if (!condo.exists) fail('El condominio no existe.', 'not-found');
        const logo = data && data.logo;
        if (logo == null) {
            await logoRef(condominioId).delete();
            return { ok: true, removed: true };
        }
        const image = typeof logo.data === 'string' ? logo.data : '';
        if (image.length > MAX_LOGO) fail('El logo es demasiado grande. Use una imagen más pequeña.');
        if (!LOGO_DATA.test(image)) fail('El logo debe ser una imagen PNG.');
        const width = Math.trunc(Number(logo.width));
        const height = Math.trunc(Number(logo.height));
        if (!(width >= 16 && width <= 2000 && height >= 16 && height <= 2000)) fail('El tamaño del logo no es válido.');
        await logoRef(condominioId).set({ data: image, width, height, updatedAt: new Date(now()).toISOString(), updatedBy: actor.id, updatedByName: actor.name });
        return { ok: true };
    }

    async function loadEmitter(condominioId) {
        const [pub, priv] = await Promise.all([publicRef(condominioId).get(), privateRef(condominioId).get()]);
        if (!pub.exists || !priv.exists) fail('La facturación electrónica todavía no está configurada para este condominio.', 'failed-precondition');
        const emitter = { ...pub.data(), ...priv.data() };
        if (!emitter.taxId || !emitter.username || !emitter.password) fail('Faltan las credenciales de Digifact.', 'failed-precondition');
        if (emitter.env === 'simulado' && !allowSimulated) fail('Ambiente no válido.', 'failed-precondition');
        return emitter;
    }

    // ── Digifact ──
    async function http(url, options) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 45000);
        try {
            const res = await fetchImpl(url, { ...options, signal: controller.signal });
            const body = await res.json().catch(() => ({}));
            return { status: res.status, ok: res.ok, body };
        } finally { clearTimeout(timer); }
    }
    async function token(condominioId, emitter, force) {
        if (emitter.env === 'simulado') return 'SIMULADO';
        if (!force && emitter.token && emitter.tokenExp > now() + 2 * 3600 * 1000) return emitter.token;
        const username = `GT.${D.pad12(emitter.taxId)}.${emitter.username}`;
        const res = await http(`${D.baseUrl(emitter.env)}/login/get_token`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: username, Password: emitter.password })
        });
        const value = res.body && res.body.Token;
        if (!res.ok || !value) {
            const detail = D.text(res.body && (res.body.response || res.body.message), 200);
            fail(`Digifact rechazó el usuario ${username}${detail ? `: ${detail}` : ` (respuesta ${res.status})`}.`, 'failed-precondition');
        }
        emitter.token = value;
        emitter.tokenExp = now() + TOKEN_DAYS * 86400000;
        await privateRef(condominioId).set({ token: value, tokenExp: emitter.tokenExp }, { merge: true });
        return value;
    }
    // Llama a Digifact con el token guardado; con un 401 pide otro y reintenta una sola vez
    async function call(condominioId, emitter, request) {
        let res = await request(await token(condominioId, emitter, false));
        if (res.status === 401) res = await request(await token(condominioId, emitter, true));
        return res;
    }
    const query = (emitter, extra) => new URLSearchParams({ TAXID: D.pad12(emitter.taxId), ...extra, USERNAME: emitter.username }).toString();

    async function testConnection(condominioId) {
        const emitter = await loadEmitter(condominioId);
        if (emitter.env === 'simulado') return { ok: true, env: emitter.env };
        try {
            await token(condominioId, emitter, true);
            return { ok: true, env: emitter.env };
        } catch (error) {
            if (error && error.userCode) return { ok: false, env: emitter.env, error: error.message };
            logger.warn('fel: no se pudo probar la conexion', { message: error && error.message });
            return { ok: false, env: emitter.env, error: 'No se pudo conectar con Digifact.' };
        }
    }

    // Nombre de un contribuyente por su NIT (para llenar el receptor)
    async function lookupNit(condominioId, nit) {
        if (!D.validNit(nit)) fail('El NIT no es válido: revise los números y el dígito verificador.');
        const emitter = await loadEmitter(condominioId);
        const clean = D.cleanNit(nit);
        if (emitter.env === 'simulado') return { ok: true, nit: clean, name: `CONTRIBUYENTE DE PRUEBA ${clean}` };
        const url = `${D.baseUrl(emitter.env)}/Shared?${query(emitter, { DATA1: 'SHARED_GETINFONITcom', DATA2: `NIT|${clean}`, COUNTRY: 'GT' })}`;
        const res = await call(condominioId, emitter, (auth) => http(url, { headers: { Authorization: auth } }));
        const item = res.body && Array.isArray(res.body.RESPONSE) ? res.body.RESPONSE[0] : null;
        const name = D.text(item && item.NOMBRE, 200).replace(/\s*,\s*/g, ' ').replace(/\s+/g, ' ').trim();
        return name ? { ok: true, nit: clean, name } : { ok: false, nit: clean, name: '' };
    }

    // ── Emitir ──
    // input: { requestId, docType, items, buyer, observaciones, residentId }. requestId lo crea el navegador una vez por
    // documento: repetir la llamada (doble clic, reintento de la red) no emite dos veces.
    async function issue(condominioId, input, actor) {
        const requestId = String(input.requestId || '');
        if (!REQUEST_ID.test(requestId)) fail('Solicitud no válida.');
        const emitter = await loadEmitter(condominioId);
        if (emitter.active === false) fail('La facturación electrónica está desactivada para este condominio.', 'failed-precondition');
        const docConfig = (emitter.docs || {})[input.docType];
        if (!D.DOC_TYPES[input.docType] || !docConfig || !docConfig.enabled) fail('Ese tipo de documento no está habilitado para este emisor.', 'failed-precondition');

        const startedAt = now();
        const reference = `SISDEL-${requestId.replace(/[^A-Za-z0-9]/g, '').slice(0, 24).toUpperCase()}`;
        const issuedAt = D.guatemalaDateTime(startedAt);
        const built = D.buildDte(emitter, input, { reference, issuedAt });

        const ref = invoiceRef(condominioId, requestId);
        const base = {
            id: requestId, docType: input.docType, env: emitter.env, reference, issuedAt,
            sellerTaxId: emitter.taxId, sellerName: emitter.sellerName, branchCode: String((emitter.branch || {}).code || '1'),
            // Foto del establecimiento y de las frases con que se emitio: el PDF de un documento viejo no cambia si despues
            // se edita la conexion
            branch: branchSnapshot(emitter.branch), frases: D.normalizePhrases(docConfig.frases),
            buyer: built.buyer, items: built.items, total: built.total, tax: built.tax, currency: 'GTQ',
            observaciones: D.text(input.observaciones, 500), residentId: D.text(input.residentId, 100) || null,
            emittedBy: actor.id, emittedByName: actor.name, createdAt: new Date(startedAt).toISOString()
        };
        // Candado: un solo intento a la vez por documento
        const existing = await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            const current = snap.exists ? snap.data() : null;
            if (current && current.status === 'certified') return current;
            if (current && current.status === 'canceled') fail('Ese documento ya fue anulado.', 'failed-precondition');
            if (current && current.status === 'processing' && startedAt - Date.parse(current.createdAt) < PROCESSING_MS) {
                fail('Ese documento ya se está emitiendo. Espere un momento.', 'already-exists');
            }
            if (current && current.status === 'uncertain' && input.force !== true) {
                fail('No se supo si el intento anterior se certificó. Revíselo en Digifact antes de emitirlo de nuevo.', 'failed-precondition');
            }
            tx.set(ref, { ...base, status: 'processing' });
            return null;
        });
        if (existing) return { ok: true, repeated: true, id: requestId, authNumber: existing.authNumber, serial: existing.serial, number: existing.number, total: existing.total };

        let result;
        let httpStatus = 200;
        try {
            if (emitter.env === 'simulado') {
                result = simulatedCertify(built, requestId);
            } else {
                const url = `${D.baseUrl(emitter.env)}/v2/transform/nuc_json?${query(emitter, {})}&FORMAT=PDF`;
                const res = await call(condominioId, emitter, (auth) => http(url, {
                    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth }, body: JSON.stringify(built.dte)
                }));
                result = res.body;
                httpStatus = res.status;
            }
        } catch (error) {
            if (error && error.userCode) { // no llego a enviarse (credenciales): se puede reintentar
                await ref.set({ status: 'failed', error: error.message, failedAt: new Date(now()).toISOString() }, { merge: true });
                throw error;
            }
            // Se envio y no hubo respuesta: no se sabe si quedo certificado
            logger.error('fel: Digifact no respondio al emitir', { condominioId, requestId, message: error && error.message });
            return uncertain(ref, requestId);
        }
        // Un error del servidor de Digifact sin explicacion tampoco dice si el documento quedo certificado
        const unexplained = !result || (result.code == null && !result.message && !result.authNumber);
        if (httpStatus >= 500 && unexplained) {
            logger.error('fel: Digifact respondio con un error sin detalle al emitir', { condominioId, requestId, httpStatus });
            return uncertain(ref, requestId);
        }

        if (!D.certified(result)) {
            const message = D.providerMessage(result, 'Digifact no certificó el documento.');
            await ref.set({ status: 'failed', error: message, providerCode: result && result.code != null ? String(result.code) : null, failedAt: new Date(now()).toISOString() }, { merge: true });
            return { ok: false, id: requestId, message };
        }

        const pdf = typeof result.responseData3 === 'string' && result.responseData3.length <= MAX_PDF ? result.responseData3 : null;
        const done = {
            status: 'certified', authNumber: String(result.authNumber), serial: D.text(result.batch, 40), number: D.text(result.serial, 40),
            certifiedAt: D.text(result.issuedTimeStamp, 40) || issuedAt, hasPdf: !!pdf, error: null
        };
        const batch = db.batch();
        batch.set(ref, done, { merge: true });
        if (pdf) batch.set(db.doc(`condominios/${condominioId}/facturas/${requestId}/archivos/pdf`), { data: pdf, createdAt: new Date(now()).toISOString() });
        const bucket = emitter.env === 'prod' ? 'emitidos' : 'pruebas';
        batch.set(usageRef(condominioId, startedAt), { [bucket]: FieldValue.increment(1), [`${bucket}_${input.docType}`]: FieldValue.increment(1), updatedAt: new Date(now()).toISOString() }, { merge: true });
        await batch.commit();
        logger.info('fel: documento certificado', { condominioId, requestId, docType: input.docType, env: emitter.env, total: built.total });
        return { ok: true, id: requestId, authNumber: done.authNumber, serial: done.serial, number: done.number, total: built.total, pdfBase64: pdf };
    }

    async function uncertain(ref, requestId) {
        await ref.set({ status: 'uncertain', error: 'Digifact no respondió. Revise en Digifact si el documento se certificó.', failedAt: new Date(now()).toISOString() }, { merge: true });
        return { ok: false, uncertain: true, id: requestId, message: 'Digifact no respondió. Antes de emitirlo de nuevo, revise en Digifact si este documento se certificó.' };
    }

    // ── Anular ──
    async function cancel(condominioId, input, actor) {
        const id = String(input.id || '');
        if (!REQUEST_ID.test(id)) fail('Documento no válido.');
        const reason = D.text(input.reason, 255);
        if (reason.length < 5) fail('Escriba el motivo de la anulación.');
        const ref = invoiceRef(condominioId, id);
        const snap = await ref.get();
        if (!snap.exists) fail('El documento no existe.', 'not-found');
        const doc = snap.data();
        if (doc.status === 'canceled') return { ok: true, repeated: true };
        if (doc.status !== 'certified') fail('Solo se anula un documento certificado.', 'failed-precondition');
        const emitter = await loadEmitter(condominioId);
        if (emitter.env !== doc.env) fail('El documento se emitió en otro ambiente que el configurado ahora.', 'failed-precondition');

        let result;
        if (emitter.env === 'simulado') {
            result = { Codigo: 1, Mensaje: 'Anulado (simulado)' };
        } else {
            const body = {
                Taxid: D.pad12(emitter.taxId).replace(/^0+/, ''), Autorizacion: doc.authNumber, IdReceptor: doc.buyer.taxId,
                FechaEmisionDocumentoAnular: String(doc.issuedAt).slice(0, 19), MotivoAnulacion: reason, Username: emitter.username
            };
            const url = `${D.baseUrl(emitter.env)}/CancelFelGT`;
            const res = await call(condominioId, emitter, (auth) => http(url, {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth }, body: JSON.stringify(body)
            }));
            result = res.body;
        }
        if (!D.canceled(result)) return { ok: false, message: D.providerMessage(result, 'Digifact no anuló el documento.') };

        const stamp = new Date(now()).toISOString();
        const batch = db.batch();
        batch.set(ref, { status: 'canceled', canceledAt: stamp, cancelReason: reason, canceledBy: actor.id, canceledByName: actor.name }, { merge: true });
        const bucket = emitter.env === 'prod' ? 'anulados' : 'pruebas_anuladas';
        batch.set(usageRef(condominioId, now()), { [bucket]: FieldValue.increment(1), updatedAt: stamp }, { merge: true });
        await batch.commit();
        logger.info('fel: documento anulado', { condominioId, id, env: emitter.env });
        return { ok: true };
    }

    return { saveConfig, saveLogo, testConnection, lookupNit, issue, cancel };
}

function branchSnapshot(branch) {
    const b = branch || {};
    return {
        code: String(b.code || '1'), name: D.text(b.name, 200), address: D.text(b.address, 200), postalCode: D.text(b.postalCode, 10),
        municipio: D.text(b.municipio, 80), departamento: D.text(b.departamento, 80)
    };
}

// Certificacion de mentira (solo en el emulador): para probar la pantalla sin credenciales ni documentos reales
function simulatedCertify(built, requestId) {
    if (/RECHAZAR/.test(built.items[0].description)) return { code: 9, message: 'Documento rechazado (simulado)', description: 'La descripción pide rechazarlo' };
    const hex = Buffer.from(requestId).toString('hex').toUpperCase().padEnd(32, '0').slice(0, 32);
    const authNumber = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
    const pdf = Buffer.from(`%PDF-1.4\n% Documento simulado ${authNumber} total ${built.total.toFixed(2)}\n%%EOF\n`).toString('base64');
    return { code: 1, message: 'Simulado', authNumber, batch: hex.slice(0, 8), serial: String(parseInt(hex.slice(8, 16), 16)), issuedTimeStamp: '', responseData3: pdf };
}

module.exports = { createFel, REQUEST_ID };
