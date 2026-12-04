// Facturacion electronica FEL con Digifact: las funciones que llama la pantalla (facturar.html, facturacion-ui.js).
// La logica esta en core.js y el armado del documento en digifact.js. Todo son funciones invocables (callables).
// - Configurar, cargar el logo y probar la conexion: solo el Master (el socio de Digifact da de alta a cada emisor y carga sus credenciales).
// - Emitir y buscar un NIT: privilegio facturas.emitir. Anular: facturas.anular. El historial se lee con facturas.ver (reglas).
// La contraseña y el token viven en _privado/fel/emisores/{condominio}: nunca salen del servidor.
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { logger } = require('firebase-functions/v2');
const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../firebase');
const privilegios = require('../privilegios');
const rateLimit = require('../rateLimit');
const { ROLES } = require('../util');
const { createFel } = require('./core');

const ISSUE_LIMIT = { max: 120, windowMs: 10 * 60 * 1000 };
const LOOKUP_LIMIT = { max: 90, windowMs: 10 * 60 * 1000 };
const CANCEL_LIMIT = { max: 20, windowMs: 10 * 60 * 1000 };

const fel = createFel({
    db, FieldValue, logger,
    fetchImpl: (url, options) => fetch(url, options),
    // El emisor "simulado" (sin Digifact) solo existe en el emulador, para probar la pantalla
    allowSimulated: process.env.FUNCTIONS_EMULATOR === 'true'
});

const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);

// Quien llama: el Master (dice sobre que condominio) o un usuario activo del condominio con el privilegio
async function authorize(request, key) {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sesión requerida');
    const { uid, token } = request.auth;
    if (token.role === ROLES.MASTER) {
        const condominioId = request.data && request.data.condominioId;
        if (!validId(condominioId)) throw new HttpsError('invalid-argument', 'Falta el condominio');
        return { uid, condominioId, master: true, actor: { id: 'master', name: 'Master' } };
    }
    const condominioId = token.condominioId;
    if (!key || !validId(condominioId)) throw new HttpsError('permission-denied', 'Sin permisos');
    const me = await db.doc(`condominios/${condominioId}/usuarios/${uid}`).get();
    const allowed = me.exists && me.data().active !== false && privilegios.has(me.data().role, me.data().privilegios, key);
    if (!allowed) throw new HttpsError('permission-denied', 'Su usuario no tiene permiso para esta operación de facturación.');
    return { uid, condominioId, master: false, actor: { id: uid, name: me.data().name || '' } };
}

async function limited(bucket, uid, limit) {
    if (await rateLimit.isBlocked(bucket, uid, limit)) throw new HttpsError('resource-exhausted', 'Demasiadas operaciones seguidas. Espere unos minutos.');
    await rateLimit.hit(bucket, uid, limit);
}

function wrap(name, options, handler) {
    return onCall(options, async (request) => {
        try {
            return await handler(request, request.data || {});
        } catch (error) {
            if (error instanceof HttpsError) throw error;
            if (error && error.userCode) throw new HttpsError(error.userCode, error.message);
            logger.error(`fel: ${name} fallo`, { message: error && error.message });
            throw new HttpsError('internal', 'No se pudo completar. Intente de nuevo.');
        }
    });
}

// Guardar la conexion de un condominio (credenciales y datos del emisor). Solo el Master. No devuelve nada secreto.
const felSaveConfig = wrap('felSaveConfig', { timeoutSeconds: 30 }, async (request, data) => {
    const who = await authorize(request, null);
    return fel.saveConfig(who.condominioId, data, who.actor);
});

// Guardar o quitar el logo del emisor para el PDF. Solo el Master.
const felSaveLogo = wrap('felSaveLogo', { timeoutSeconds: 30 }, async (request, data) => {
    const who = await authorize(request, null);
    return fel.saveLogo(who.condominioId, data, who.actor);
});

// Probar las credenciales guardadas (pide un token nuevo a Digifact). Solo el Master.
const felTestConnection = wrap('felTestConnection', { timeoutSeconds: 60 }, async (request) => {
    const who = await authorize(request, null);
    return fel.testConnection(who.condominioId);
});

const felLookupNit = wrap('felLookupNit', { timeoutSeconds: 60 }, async (request, data) => {
    const who = await authorize(request, 'facturas.emitir');
    await limited('fel_nit', who.uid, LOOKUP_LIMIT);
    return fel.lookupNit(who.condominioId, data.nit);
});

const felIssue = wrap('felIssue', { timeoutSeconds: 120 }, async (request, data) => {
    const who = await authorize(request, 'facturas.emitir');
    await limited('fel_emitir', who.uid, ISSUE_LIMIT);
    return fel.issue(who.condominioId, data, who.actor);
});

const felCancel = wrap('felCancel', { timeoutSeconds: 120 }, async (request, data) => {
    const who = await authorize(request, 'facturas.anular');
    await limited('fel_anular', who.uid, CANCEL_LIMIT);
    return fel.cancel(who.condominioId, data, who.actor);
});

module.exports = { felSaveConfig, felSaveLogo, felTestConnection, felLookupNit, felIssue, felCancel };
