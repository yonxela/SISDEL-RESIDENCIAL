// WhatsApp OFICIAL de Meta (Cloud API) con plantillas aprobadas. No importa firebase: se prueba con scripts/test-meta-estado.mjs.
//
// Por que existe: con UltraMsg el numero es un WhatsApp "normal" conectado por QR y WhatsApp lo bloqueo por mandar cientos de
// mensajes a contactos nuevos (temporary_block, 2026-11-17). Con la API oficial el numero es de una cuenta de empresa y los avisos
// masivos van con PLANTILLAS aprobadas por Meta: un texto fijo con huecos ({{1}}, {{2}}...) que se llenan con los datos de cada
// residente. Un mensaje libre solo se puede mandar a quien escribio en las ultimas 24 horas.
//
// Configuracion (en _privado/whatsapp, solo la lee el servidor; se carga con scripts/set-whatsapp.mjs y
// scripts/set-whatsapp-plantillas.mjs):
//   metaToken, metaPhoneId            claves de Meta (secretas)
//   channel: 'meta'                   manda SOLO por Meta (sin caer a UltraMsg); sin esto todo sigue como antes
//   metaTemplates: { mora, general, estado, marbete }  { name, language, params: ['nombre', 'casa', ...], body, header? }  (no secretas)
//   La de estado (estado_cuenta, pedido del usuario el 2026-11-30) lleva un DOCUMENTO arriba (header: 'document'): el estado de
//   cuenta en PDF de cada vecino, que OIKOS arma y el servidor sube a Meta antes de mandar (uploadMedia + sendTemplateWithDocument).
const TIMEOUT_MS = 10000;
const API = 'https://graph.facebook.com/v21.0';
// Datos de cada residente que una plantilla puede usar (los mismos {nombre}, {casa}... de los mensajes de OIKOS) y `aviso`: el texto
// que la administracion escribe en OIKOS para Mensajes varios (pedido del usuario el 2026-11-25: convocatorias, cortes de agua,
// cobros...), que va dentro de una plantilla con un hueco para el (aviso_general)
// `fecha`: el dia del estado de cuenta (30/11/2026), para la plantilla del estado de cuenta en PDF
const VARIABLES = ['nombre', 'casa', 'saldo', 'cuotas', 'mora', 'condominio', 'aviso', 'fecha'];
// Las plantillas de los avisos enviadas a Meta el 2026-11-25 (Utilidad, espanol), con el dato de cada hueco
const DEFAULT_TEMPLATES = {
    mora: {
        name: 'aviso_mora', language: 'es', params: ['nombre', 'condominio', 'casa', 'saldo'],
        body: 'Hola {{1}}, le saluda la administración de {{2}}. Le recordamos que su lote {{3}} tiene un saldo pendiente de {{4}}. Si ya realizó su pago, se lo agradecemos y puede ignorar este mensaje.'
    },
    general: {
        name: 'aviso_general', language: 'es', params: ['nombre', 'condominio', 'aviso'],
        body: 'Hola {{1}}, la administración de {{2}} le informa: {{3}}. Si tiene alguna duda, comuníquese con la administración de su residencial.'
    },
    // La del ESTADO DE CUENTA EN PDF (pedido del usuario el 2026-11-30: "enviar estado de cuenta a cada vecino en un mensaje automatico
    // como un archivo PDF"): Utilidad, con el PDF de cada vecino como documento arriba del texto. Se crea en Meta con
    // set-whatsapp-plantillas.mjs --crear-estado y, aprobada, se carga con --estado
    estado: {
        name: 'estado_cuenta', language: 'es', header: 'document', params: ['nombre', 'condominio', 'casa', 'fecha', 'saldo'],
        body: 'Hola {{1}}, la administración de {{2}} le envía el estado de cuenta de su propiedad {{3}} al {{4}}, en el archivo adjunto. Saldo pendiente: {{5}}. Si ya realizó su pago, se lo agradecemos y puede ignorar este mensaje.'
    },
    // La del MARBETE GENERAL EN PDF (pedido del usuario el 2026-12-31: el marbete del propietario sin placas, para identificarse en la
    // garita): Utilidad, con el PDF de cada vecino como documento arriba. Se crea en Meta con set-whatsapp-plantillas.mjs
    // --crear-marbete y, aprobada, se carga con --marbete. El mismo texto que manda OIKOS sin plantilla (REM_MARBETE_TEXT)
    marbete: {
        name: 'marbete_sin_placas_de_vehiculos', language: 'es', header: 'document', params: ['nombre', 'condominio', 'casa'],
        body: 'Hola {{1}}, la administración de {{2}} le envía el marbete general de su propiedad {{3}} en el archivo adjunto. Preséntelo en la garita para identificarse como propietario.'
    },
    // La del CHAT de OIKOS (enviada el 2026-11-27, Marketing: como Utilidad Meta la rechazaba): lo escrito en el chat, corto, como
    // un mensaje normal, para escribirle a un vecino fuera de las 24 horas. Se carga con set-whatsapp-plantillas.mjs --chat
    chat: {
        name: 'mensaje_chat', language: 'es', params: ['condominio', 'aviso'],
        body: 'Mensaje de la administración de {{1}}: {{2}}. Puede responder a este chat.'
    }
};

const usesMeta = (config) => !!(config && config.channel === 'meta' && config.metaToken && config.metaPhoneId);

// Una plantilla valida o null. `params` dice que dato va en {{1}}, {{2}}...; `body` es el texto aprobado en Meta (para mostrarlo).
// `variables`: los datos que puede usar (los de un residente; las alertas de panico usan los suyos, panico-meta.js)
function normalizeTemplate(raw, variables = VARIABLES) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim();
    if (!/^[a-z0-9_]{1,200}$/.test(name)) return null;
    const language = String(raw.language || 'es').trim() || 'es';
    const params = Array.isArray(raw.params) ? raw.params.map((p) => String(p).trim().toLowerCase()) : [];
    if (params.some((p) => !variables.includes(p))) return null;
    // Una plantilla con un documento arriba (el estado de cuenta en PDF): cada envio lleva su archivo
    return { name, language, params, body: String(raw.body || ''), ...(raw.header === 'document' ? { header: 'document' } : {}) };
}
// Plantilla de un tipo de aviso: 'mora' (mensaje por morosidad), 'varios' (mensajes varios: la general), 'estado' (el estado de
// cuenta en PDF) o 'marbete' (el marbete general en PDF): las dos de PDF solo valen si su plantilla lleva el documento arriba
function templateFor(config, mode) {
    const key = mode === 'varios' ? 'general' : mode === 'estado' ? 'estado' : mode === 'marbete' ? 'marbete' : 'mora';
    const tpl = normalizeTemplate(config && config.metaTemplates && config.metaTemplates[key]);
    if ((key === 'estado' || key === 'marbete') && tpl && tpl.header !== 'document') return null;
    return tpl;
}
// Meta rechaza parametros vacios, con saltos de linea, tabuladores o mas de 4 espacios seguidos
const cleanParam = (v) => String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 1000) || '-';
const templateParams = (tpl, vars) => tpl.params.map((key) => cleanParam(vars && vars[key]));
// El texto que le llega al residente: el cuerpo de la plantilla con sus datos
const renderTemplate = (tpl, params) => String(tpl.body || '').replace(/\{\{(\d+)\}\}/g, (_, n) => (params[Number(n) - 1] != null ? params[Number(n) - 1] : ''));
// Cuantos huecos {{n}} tiene un texto (debe coincidir con los datos de la plantilla)
function bodyParamCount(body) {
    const numbers = [...String(body || '').matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    return numbers.length ? Math.max(...numbers) : 0;
}

// document: { id, filename } (el archivo ya subido a Meta) para una plantilla con un documento arriba
function buildTemplatePayload(to, tpl, params, document) {
    const components = [];
    if (document && document.id) components.push({ type: 'header', parameters: [{ type: 'document', document: { id: String(document.id), filename: String(document.filename || 'documento.pdf') } }] });
    if (params.length) components.push({ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) });
    return { messaging_product: 'whatsapp', to, type: 'template', template: { name: tpl.name, language: { code: tpl.language }, components } };
}
// El nombre del archivo como lo ve el vecino en WhatsApp: sin barras ni caracteres raros, con .pdf
function cleanFileName(name) {
    const base = String(name || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'documento';
    return /\.pdf$/i.test(base) ? base : `${base}.pdf`;
}
// El nombre de cualquier archivo del chat (imagen, PDF, Word, Excel...): limpio y con su propia extension
function cleanAnyFileName(name) {
    return String(name || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'archivo';
}

async function post(config, payload, fetchImpl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const res = await fetchImpl(`${API}/${encodeURIComponent(config.metaPhoneId)}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${config.metaToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) return { ok: true, id: data && data.messages && data.messages[0] ? data.messages[0].id : null };
        const e = (data && data.error) || {};
        return { ok: false, code: e.code || res.status, error: String(e.error_user_msg || e.message || `HTTP ${res.status}`).slice(0, 300) };
    } catch (error) {
        return { ok: false, code: 0, error: 'Meta no respondió' };
    } finally {
        clearTimeout(timer);
    }
}
// { ok, id } o { ok: false, code, error }. Nunca lleva el token.
const sendTemplate = (config, to, tpl, params, fetchImpl = fetch) => post(config, buildTemplatePayload(to, tpl, params), fetchImpl);

// Sube un archivo a Meta (POST /{numero}/media) y devuelve { ok, id } (Meta lo guarda 30 dias) o { ok: false, code, error }.
// file: { buffer, fileName, mime }. Espera mas que un mensaje: un PDF tarda en subir.
async function uploadMedia(config, file, fetchImpl = fetch) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS * 3);
    try {
        const mime = file.mime || 'application/pdf';
        const form = new FormData();
        form.append('messaging_product', 'whatsapp');
        form.append('type', mime);
        form.append('file', new Blob([file.buffer], { type: mime }), mime === 'application/pdf' ? cleanFileName(file.fileName) : cleanAnyFileName(file.fileName));
        const res = await fetchImpl(`${API}/${encodeURIComponent(config.metaPhoneId)}/media`, {
            method: 'POST', headers: { Authorization: `Bearer ${config.metaToken}` }, body: form, signal: controller.signal
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data && data.id) return { ok: true, id: String(data.id) };
        const e = (data && data.error) || {};
        return { ok: false, code: e.code || res.status, error: `No se pudo subir el archivo: ${String(e.error_user_msg || e.message || `HTTP ${res.status}`).slice(0, 260)}` };
    } catch (error) {
        return { ok: false, code: 0, error: 'Meta no respondió al subir el archivo' };
    } finally {
        clearTimeout(timer);
    }
}
// Una plantilla con un documento arriba: sube el archivo y manda la plantilla con el. { ok, id } o { ok: false, code, error }
async function sendTemplateWithDocument(config, to, tpl, params, file, fetchImpl = fetch) {
    const up = await uploadMedia(config, file, fetchImpl);
    if (!up.ok) return up;
    return post(config, buildTemplatePayload(to, tpl, params, { id: up.id, filename: cleanFileName(file.fileName) }), fetchImpl);
}
// Una imagen o un archivo del CHAT (pedido del usuario el 2026-12-03: "agregar opcion de adjuntar archivo o imagen"). Solo vale dentro
// de las 24 horas del residente (es un mensaje libre: no hay plantilla para archivos sueltos). kind: 'image' (JPEG o PNG, hasta 5 MB)
// o 'document' (PDF, Word, Excel, PowerPoint o texto). Sube el archivo y lo manda con su texto (caption).
// { ok, id, mediaId } o { ok: false, code, error }. Nunca lleva el token.
async function sendMedia(config, to, file, caption, fetchImpl = fetch) {
    const up = await uploadMedia(config, file, fetchImpl);
    if (!up.ok) return up;
    const kind = file.kind === 'image' ? 'image' : 'document';
    const media = { id: up.id };
    const text = String(caption || '').trim().slice(0, 1024);
    if (text) media.caption = text;
    if (kind === 'document') media.filename = cleanAnyFileName(file.fileName);
    const r = await post(config, { messaging_product: 'whatsapp', to, type: kind, [kind]: media }, fetchImpl);
    return r.ok ? { ...r, mediaId: up.id } : r;
}
// Baja un archivo de Meta por su id (los que mandan los residentes llegan solo con su id: el enlace pide la clave y vence pronto).
// Dos pasos: GET /{id} da el enlace, el tipo y el tamano; GET al enlace (con la clave) da el archivo. maxBytes: lo que se acepta.
// { ok, buffer, mime, size } o { ok: false, code, error }. Nunca lleva el token.
async function downloadMedia(config, mediaId, maxBytes, fetchImpl = fetch) {
    const id = String(mediaId || '');
    if (!/^[A-Za-z0-9_.-]{1,200}$/.test(id)) return { ok: false, code: 0, error: 'Archivo inválido' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS * 3);
    try {
        const auth = { Authorization: `Bearer ${config.metaToken}` };
        const res = await fetchImpl(`${API}/${encodeURIComponent(id)}`, { headers: auth, signal: controller.signal });
        const info = await res.json().catch(() => ({}));
        if (!res.ok || !info || !info.url) {
            const e = (info && info.error) || {};
            return { ok: false, code: e.code || res.status, error: String(e.error_user_msg || e.message || 'Meta ya no tiene ese archivo (los guarda unos 30 días)').slice(0, 260) };
        }
        if (Number(info.file_size) > maxBytes) return { ok: false, code: 0, error: 'El archivo es demasiado grande para verlo aquí' };
        if (!/^https:\/\//i.test(String(info.url))) return { ok: false, code: 0, error: 'Meta devolvió un enlace inválido' };
        const file = await fetchImpl(String(info.url), { headers: { ...auth, 'User-Agent': 'SISDEL/1.0' }, signal: controller.signal });
        if (!file.ok) return { ok: false, code: file.status, error: `Meta no entregó el archivo (HTTP ${file.status})` };
        const buffer = Buffer.from(await file.arrayBuffer());
        if (buffer.length > maxBytes) return { ok: false, code: 0, error: 'El archivo es demasiado grande para verlo aquí' };
        const type = String(info.mime_type || (file.headers && file.headers.get ? file.headers.get('content-type') : '') || 'application/octet-stream');
        return { ok: true, buffer, mime: type.split(';')[0].trim(), size: buffer.length };
    } catch (error) {
        return { ok: false, code: 0, error: 'Meta no respondió al pedir el archivo' };
    } finally {
        clearTimeout(timer);
    }
}
const sendText = (config, to, message, fetchImpl = fetch) => post(config, { messaging_product: 'whatsapp', to, type: 'text', text: { preview_url: true, body: message } }, fetchImpl);

// Limite de Meta: cuantas PERSONAS DISTINTAS pueden recibir mensajes iniciados por la empresa (plantillas fuera de las 24 h del
// cliente) en 24 horas moviles. Desde octubre de 2025 es del portafolio comercial (lo comparten todos sus numeros): 250 sin
// verificar el negocio y 2,000 al verificarlo; despues sube solo (10,000, 100,000, sin limite) si se usa la mitad con buena calidad.
const TIER_LIMITS = { TIER_50: 50, TIER_250: 250, TIER_1K: 1000, TIER_2K: 2000, TIER_10K: 10000, TIER_100K: 100000, TIER_UNLIMITED: Infinity };
const limitOfTier = (tier) => (Object.prototype.hasOwnProperty.call(TIER_LIMITS, tier) ? TIER_LIMITS[tier] : null);

// El numero de la cuenta de empresa: { connected: true | false | null, state, provider: 'meta', quality, name, number, tier, limit }
async function connection(config, fetchImpl = fetch) {
    if (!usesMeta(config)) return { connected: null, state: 'sin-estado', provider: 'meta' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const res = await fetchImpl(`${API}/${encodeURIComponent(config.metaPhoneId)}?fields=display_phone_number,verified_name,quality_rating,status,messaging_limit_tier`, {
            headers: { Authorization: `Bearer ${config.metaToken}` }, signal: controller.signal
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
            const code = data && data.error && data.error.code;
            if (code === 190) return { connected: false, state: 'token-invalido', provider: 'meta' };
            return { connected: null, state: 'sin-respuesta', provider: 'meta' };
        }
        const status = String((data && data.status) || '');
        if (!status) return { connected: null, state: 'sin-respuesta', provider: 'meta' };
        return {
            connected: status === 'CONNECTED' || status === 'FLAGGED', state: status.toLowerCase(), provider: 'meta',
            quality: String(data.quality_rating || ''), name: String(data.verified_name || ''), number: String(data.display_phone_number || ''),
            tier: String(data.messaging_limit_tier || ''), limit: limitOfTier(String(data.messaging_limit_tier || ''))
        };
    } catch (error) {
        return { connected: null, state: 'sin-respuesta', provider: 'meta' };
    } finally {
        clearTimeout(timer);
    }
}

function describeConnection(conn) {
    const state = conn && conn.state ? conn.state : 'desconocido';
    if (state === 'token-invalido') return 'WhatsApp no está conectado (Meta): el token de acceso venció o no es válido. Pida al programador que cargue uno nuevo (scripts/set-whatsapp.mjs).';
    return `WhatsApp no está conectado (Meta, estado: ${state}). Revise el número en el Administrador de WhatsApp de Meta: puede estar restringido, desconectado o pendiente de verificación.`;
}

module.exports = {
    VARIABLES, DEFAULT_TEMPLATES, usesMeta, normalizeTemplate, templateFor, templateParams, renderTemplate, bodyParamCount, cleanParam,
    buildTemplatePayload, sendTemplate, sendText, connection, describeConnection, TIER_LIMITS, limitOfTier,
    cleanFileName, cleanAnyFileName, uploadMedia, sendTemplateWithDocument, sendMedia, downloadMedia
};
