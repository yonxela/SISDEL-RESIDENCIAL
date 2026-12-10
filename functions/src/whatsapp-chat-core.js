// Chat de WhatsApp con los residentes (OIKOS > Chats WhatsApp; pedido del dueno el 2026-11-17).
// Logica sin firebase: la base (Firestore de admin) y el proveedor de WhatsApp entran por parametro, asi se prueba con
// el emulador y un WhatsApp de mentira (scripts/test-whatsapp-chat.mjs). Las funciones estan en whatsapp-chat.js.
//
// Como funciona:
//   - UltraMsg avisa al servidor (webhook) de cada mensaje que entra (message_received), de cada mensaje que sale del
//     numero, desde SISDEL, desde los recordatorios o desde el telefono (message_create), y de cada palomita (message_ack:
//     enviado, entregado, leido). El aviso trae una clave secreta (_privado/whatsapp.webhookToken) que pone
//     scripts/whatsapp-webhook.mjs al activarlo.
//   - Cada telefono se busca entre los usuarios de todos los condominios (normalizePhone, el mismo de los recordatorios):
//     el chat se guarda en condominios/{c}/whatsapp_chats/{telefono} con sus mensajes en wa_mensajes. Un telefono que no
//     es de nadie queda en whatsapp_sin_asignar (solo el master lo lee). Nada se borra.
//   - Con el WhatsApp OFICIAL de Meta (Cloud API) el aviso llega al mismo lugar con otro formato (parseMeta): mensajes que
//     entran y palomitas (sent, delivered, read, failed); Meta firma cada aviso con la clave de la aplicacion (lo verifica
//     whatsapp-chat.js). Cada chat recuerda por que canal escribio el residente (channel: 'meta' o 'ultramsg') y se le
//     contesta por ese. Por Meta un mensaje libre solo se puede mandar hasta 24 horas despues del ultimo mensaje del
//     residente (WINDOW_MS); despues, solo con plantilla aprobada (Recordatorios). Las palomitas de mensajes que no estan en
//     ningun chat (p. ej. los recordatorios con plantilla) quedan en whatsapp_estados/{id} para quien los quiera seguir.
//   - Contestar: OIKOS manda el texto y el chat (o el residente); el servidor toma el telefono del chat o de la ficha del
//     residente, nunca uno que mande el navegador: asi nadie usa el numero del condominio para escribir a cualquiera.
//     El mensaje se guarda "en cola" antes de enviarlo y, cuando UltraMsg avisa que salio, se le pone su id de WhatsApp
//     (por la referencia que se le manda, o por el mismo texto al mismo telefono) y sus palomitas.
const crypto = require('crypto');
const { normalizePhone } = require('./rondas/avisos');
// Una plantilla del WhatsApp oficial gasta un lugar del limite de Meta por 24 horas (ver meta-tope.js)
const metaTope = require('./meta-tope');

const MAX_TEXT = 4096;
const INDEX_TTL_MS = 5 * 60 * 1000;
const MATCH_WINDOW_MS = 30 * 60 * 1000;   // un mensaje enviado desde SISDEL se reconoce en el aviso hasta 30 min despues
const HISTORY_LIMIT = 60;
const WINDOW_MS = 24 * 60 * 60 * 1000;   // Meta: mensaje libre solo hasta 24 h despues del ultimo mensaje del residente
const META_ACK = { sent: 'server', delivered: 'device', read: 'read', failed: 'failed' };
// Orden de las palomitas: nunca se baja (un aviso viejo que llega tarde no quita el "leido")
const ACK_RANK = { failed: -1, '': 0, pending: 0, server: 1, device: 2, read: 3, played: 4 };
const ACKS = new Set(['pending', 'server', 'device', 'read', 'played', 'failed']);

function fail(code, message) {
    return Object.assign(new Error(message), { userCode: code });
}

const text = (value, max) => String(value == null ? '' : value).slice(0, max);
const isoOf = (seconds, fallback) => {
    const n = Number(seconds);
    if (Number.isFinite(n) && n > 1e9) return new Date((n > 1e12 ? n : n * 1000)).toISOString();
    return fallback;
};
function normAck(value) {
    const v = String(value == null ? '' : value).toLowerCase();
    if (ACKS.has(v)) return v;
    if (v === 'error' || v === 'failed' || v === '-1') return 'failed';
    return '';
}
const ackRank = (a) => (a in ACK_RANK ? ACK_RANK[a] : 0);
// Una palomita nueva vale si sube; "fallo" vale sobre en cola o enviado (no sobre entregado o leido, ni sobre otro fallo)
const ackImproves = (prev, next) => (next === 'failed' ? prev !== 'failed' && ackRank(prev) < ACK_RANK.device : ackRank(next) > ackRank(prev));
const safeUrl = (u) => (/^https:\/\/[^\s"'<>]+$/i.test(String(u || '')) ? String(u).slice(0, 2000) : '');

// ── Archivos del chat (pedido del usuario el 2026-12-03: "agregar opcion de adjuntar archivo o imagen") ──
// OIKOS manda el archivo en base64 con su tipo y nombre; aqui se revisa que el contenido sea de verdad de ese tipo (no un
// programa con nombre de PDF), se guarda una COPIA en el chat (nada se borra: Meta borra los suyos a los 30 dias) y sale por
// el WhatsApp del condominio con lo escrito como pie. La copia va en partes de 900 KB (un documento de Firestore llega a 1 MB):
// wa_archivos/{idDelMensaje} con sus datos y wa_archivos/{id}__0, __1... con los bytes. Las reglas no dejan leerla desde el
// navegador: OIKOS la pide con loadChatMedia, que tambien baja (y guarda) las imagenes y archivos que manda el residente por Meta.
const FILE_MAX_BYTES = 5 * 1024 * 1024;     // lo que se manda (Meta acepta imagenes de hasta 5 MB)
const VIEW_MAX_BYTES = 8 * 1024 * 1024;     // lo que se baja de Meta para verlo en OIKOS
const PART_BYTES = 900 * 1024;
const CAPTION_MAX = 1024;                   // el pie de un archivo en WhatsApp
const FILES_COL = 'wa_archivos';
const isOle = (b) => b.length > 8 && b.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1';   // .doc, .xls, .ppt
const isZip = (b) => b.length > 4 && b.subarray(0, 4).toString('hex') === '504b0304';           // .docx, .xlsx, .pptx
const CHAT_FILE_TYPES = {
    'image/jpeg': { kind: 'image', ext: 'jpg', ok: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    'image/png': { kind: 'image', ext: 'png', ok: (b) => b.length > 8 && b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' },
    'application/pdf': { kind: 'document', ext: 'pdf', ok: (b) => b.length > 5 && b.subarray(0, 5).toString('latin1') === '%PDF-' },
    'application/msword': { kind: 'document', ext: 'doc', ok: isOle },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { kind: 'document', ext: 'docx', ok: isZip },
    'application/vnd.ms-excel': { kind: 'document', ext: 'xls', ok: isOle },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { kind: 'document', ext: 'xlsx', ok: isZip },
    'application/vnd.ms-powerpoint': { kind: 'document', ext: 'ppt', ok: isOle },
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': { kind: 'document', ext: 'pptx', ok: isZip },
    'text/plain': { kind: 'document', ext: 'txt', ok: (b) => b.length > 0 && !b.includes(0) }
};
const FILE_TYPES_TEXT = 'imágenes JPG o PNG, PDF, Word, Excel, PowerPoint y texto';
// { buffer, mime, kind, fileName } o lanza un error que se le muestra a la persona
function decodeChatFile(file) {
    if (!file || typeof file !== 'object') throw fail('invalid-argument', 'Archivo inválido.');
    const mime = String(file.mime || '').toLowerCase().split(';')[0].trim();
    const type = Object.prototype.hasOwnProperty.call(CHAT_FILE_TYPES, mime) ? CHAT_FILE_TYPES[mime] : null;
    if (!type) throw fail('invalid-argument', `Ese tipo de archivo no se puede mandar por WhatsApp. Se aceptan ${FILE_TYPES_TEXT}.`);
    const data = String(file.data || '').replace(/^data:[^;,]*;base64,/, '').replace(/\s+/g, '');
    if (!data || data.length > Math.ceil(FILE_MAX_BYTES * 4 / 3) + 8 || !/^[A-Za-z0-9+/]+=*$/.test(data)) throw fail('invalid-argument', 'El archivo pasa de 5 MB o no llegó completo.');
    const buffer = Buffer.from(data, 'base64');
    if (!buffer.length || buffer.length > FILE_MAX_BYTES) throw fail('invalid-argument', 'El archivo pasa de 5 MB o no llegó completo.');
    if (!type.ok(buffer)) throw fail('invalid-argument', 'El contenido del archivo no corresponde a su tipo: no se envió.');
    let fileName = String(file.name || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!fileName) fileName = `${type.kind === 'image' ? 'imagen' : 'archivo'}.${type.ext}`;
    return { buffer, mime, kind: type.kind, fileName };
}
const filesOf = (chatRef) => chatRef.collection(FILES_COL);
// Las escrituras de la copia de un archivo: [[ref, datos], ...]
function fileWrites(chatRef, msgId, info, buffer) {
    const col = filesOf(chatRef);
    const parts = Math.max(1, Math.ceil(buffer.length / PART_BYTES));
    const head = { ...info, msgId, size: buffer.length, parts, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
    const out = [[col.doc(msgId), head]];
    for (let i = 0; i < parts; i++) out.push([col.doc(`${msgId}__${i}`), { msgId, index: i, bytes: buffer.subarray(i * PART_BYTES, (i + 1) * PART_BYTES) }]);
    return out;
}
// La copia guardada { buffer, mime, fileName } o null
async function readStoredFile(chatRef, msgId) {
    const col = filesOf(chatRef);
    const head = await col.doc(msgId).get();
    if (!head.exists) return null;
    const info = head.data() || {};
    const n = Math.max(1, Math.min(20, Number(info.parts) || 1));
    const parts = await Promise.all(Array.from({ length: n }, (_, i) => col.doc(`${msgId}__${i}`).get()));
    if (parts.some((p) => !p.exists || !p.data().bytes)) return null;
    const buffer = Buffer.concat(parts.map((p) => Buffer.from(p.data().bytes)));
    return { buffer, mime: String(info.mime || 'application/octet-stream'), fileName: String(info.fileName || '') };
}

// Telefono de un id de WhatsApp ('50255551234@c.us'). Grupos (@g.us), difusiones y estados no son chats de un residente.
function phoneOfJid(jid) {
    const s = String(jid || '').trim();
    if (!/@(c\.us|s\.whatsapp\.net)$/i.test(s)) return '';
    return normalizePhone(s.split('@')[0]);
}

// Id de documento a partir del id de WhatsApp (no puede llevar '/')
function docIdOf(waId) {
    const id = String(waId || '').replace(/\//g, '_').slice(0, 300);
    return id && id !== '.' && id !== '..' ? id : '';
}

// Huella de un mensaje enviado (telefono + texto): con ella se reconoce en el aviso de UltraMsg si no trae la referencia
function matchKeyOf(phone, body) {
    let h = 0x811c9dc5;
    const s = `${phone}|${String(body || '').trim()}`;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return `${phone}-${h.toString(16)}`;
}

// Un aviso de UltraMsg -> { kind: 'message' | 'ack' | 'ignore', ... }. UltraMsg manda
// { event_type, instanceId, data: { id, from, to, pushname, type, body, media, fromMe, ack, time } }.
function parseWebhook(body, nowIso) {
    const b = body && typeof body === 'object' ? body : {};
    const type = String(b.event_type || b.eventType || '');
    const d = b.data && typeof b.data === 'object' ? b.data : {};
    const fromMe = d.fromMe === true || d.fromMe === 'true';
    const phone = phoneOfJid(fromMe ? d.to : d.from);
    const id = text(d.id, 300);
    const instanceId = String(b.instanceId || '');
    if (type === 'message_ack') return { kind: 'ack', channel: 'ultramsg', instanceId, id, phone, fromMe, ack: normAck(d.ack) };
    if (type !== 'message_received' && type !== 'message_create') return { kind: 'ignore', instanceId, type };
    return {
        kind: 'message', channel: 'ultramsg', instanceId, id, phone, fromMe,
        type: text(d.type || 'chat', 30), body: text(d.body, MAX_TEXT), media: safeUrl(d.media), fileName: text(d.filename || d.fileName, 200),
        pushname: text(d.pushname, 100), at: isoOf(d.time != null ? d.time : d.timestamp, nowIso), ack: normAck(d.ack) || (fromMe ? 'server' : ''),
        referenceId: text(b.referenceId || d.referenceId, 100)
    };
}

// Un aviso de Meta (Cloud API) -> lista de eventos (un aviso puede traer varios mensajes y palomitas).
// { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { contacts, messages, statuses } }] }] }
// Los archivos de Meta no traen enlace (se piden con la clave): se guarda su id y el texto que los acompana.
function parseMeta(body, nowIso) {
    const events = [];
    const entries = body && Array.isArray(body.entry) ? body.entry : [];
    entries.forEach((entry) => (Array.isArray(entry && entry.changes) ? entry.changes : []).forEach((change) => {
        if (!change || change.field !== 'messages') return;
        const v = change.value || {};
        const names = new Map((Array.isArray(v.contacts) ? v.contacts : []).map((c) => [String(c && c.wa_id || ''), String(c && c.profile && c.profile.name || '')]));
        (Array.isArray(v.messages) ? v.messages : []).forEach((m) => {
            if (!m || !m.id) return;
            const t = String(m.type || 'text');
            let type = t;
            let msgBody = '';
            let mediaId = '';
            let fileName = '';
            if (t === 'text') { type = 'chat'; msgBody = m.text && m.text.body; }
            else if (['image', 'video', 'audio', 'document', 'sticker'].includes(t)) {
                const o = m[t] || {};
                msgBody = o.caption || '';
                mediaId = o.id || '';
                fileName = o.filename || '';
                if (t === 'audio' && o.voice) type = 'ptt';
            } else if (t === 'button') { type = 'chat'; msgBody = m.button && m.button.text; }
            else if (t === 'interactive') { type = 'chat'; const i = m.interactive || {}; msgBody = (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || ''; }
            else if (t === 'location') { const l = m.location || {}; msgBody = [l.name, l.address].filter(Boolean).join(' · ') || `${l.latitude}, ${l.longitude}`; }
            else if (t === 'reaction') { msgBody = (m.reaction && m.reaction.emoji) || ''; }
            else if (t === 'contacts') type = 'vcard';
            events.push({
                kind: 'message', channel: 'meta', id: text(m.id, 300), phone: normalizePhone(m.from), fromMe: false, type: text(type, 30),
                body: text(msgBody, MAX_TEXT), media: '', mediaId: text(mediaId, 200), fileName: text(fileName, 200),
                pushname: text(names.get(String(m.from)) || '', 100), at: isoOf(m.timestamp, nowIso), ack: '', referenceId: ''
            });
        });
        (Array.isArray(v.statuses) ? v.statuses : []).forEach((st) => {
            if (!st || !st.id || !META_ACK[st.status]) return;
            const e = Array.isArray(st.errors) && st.errors[0] ? st.errors[0] : null;
            events.push({
                kind: 'ack', channel: 'meta', id: text(st.id, 300), phone: normalizePhone(st.recipient_id), fromMe: true, ack: META_ACK[st.status],
                at: isoOf(st.timestamp, nowIso), error: e ? text(e.title || e.message || `error ${e.code}`, 200) : '',
                // El codigo de Meta (131049, 131026...): con el, OIKOS dice el motivo en claro y el servidor sabe si vale reenviar
                errorCode: e && Number.isInteger(Number(e.code)) && Number(e.code) > 0 ? Number(e.code) : null
            });
        });
    }));
    return events;
}
const isMeta = (body) => !!(body && body.object === 'whatsapp_business_account');

// ── Telefonos de todos los usuarios: telefono -> [{ condoId, userId, name, unit, role }] ──
async function buildPhoneIndex(db) {
    const index = new Map();
    const condos = await db.collection('condominios').get();
    for (const condo of condos.docs) {
        const users = await condo.ref.collection('usuarios').get();
        users.docs.forEach((u) => {
            const data = u.data();
            const phone = normalizePhone(data.phone);
            if (!phone) return;
            if (!index.has(phone)) index.set(phone, []);
            index.get(phone).push({ condoId: condo.id, userId: u.id, name: String(data.name || ''), unit: String(data.casa || ''), role: String(data.role || '') });
        });
    }
    return index;
}
// Cache del indice (se rehace cada 5 minutos o cuando un telefono no aparece y paso al menos un minuto)
let cached = { at: 0, index: null };
async function phoneIndex(db, { now = Date.now(), force = false } = {}) {
    if (!force && cached.index && now - cached.at < INDEX_TTL_MS) return cached.index;
    cached = { at: now, index: await buildPhoneIndex(db) };
    return cached.index;
}
async function matchesFor(db, phone, now = Date.now()) {
    let found = (await phoneIndex(db, { now })).get(phone);
    if (!found && now - cached.at > 60 * 1000) found = (await phoneIndex(db, { now, force: true })).get(phone);
    return found || [];
}

// Datos del chat que salen de los residentes con ese telefono en un condominio
function chatPeople(matches) {
    return {
        residentIds: matches.map((m) => m.userId),
        names: matches.map((m) => m.name).filter(Boolean),
        units: matches.map((m) => m.unit).filter(Boolean),
        roles: Array.from(new Set(matches.map((m) => m.role).filter(Boolean)))
    };
}

// Resumen del ultimo mensaje para la lista de chats
// Lo que dice la lista de chats: el texto o, sin texto, que es ("[Imagen]", el nombre del documento...)
const TYPE_LABELS = { image: 'Imagen', document: 'Documento', ptt: 'Nota de voz', audio: 'Audio', video: 'Video', sticker: 'Sticker', location: 'Ubicación', vcard: 'Contacto', reaction: 'Reacción' };
const typeLabel = (m) => (m.type === 'document' && m.fileName ? m.fileName : (TYPE_LABELS[m.type] || m.type));
const lastOf = (m) => ({ id: m.waId || m.ref || '', text: text(m.body || (m.type && m.type !== 'chat' ? `[${typeLabel(m)}]` : ''), 160), fromMe: !!m.fromMe, type: m.type || 'chat', ack: m.ack || '', at: m.at });

// ── Guardar un mensaje (entrante o saliente) en el chat de un condominio (o en whatsapp_sin_asignar) ──
// source: 'whatsapp' (aviso de UltraMsg) o 'historial' (traido al abrir el chat: no cuenta como no leido ni mueve el chat)
async function saveMessage({ db, chatRef, people, ev, nowIso, source = 'whatsapp' }) {
    const msgs = chatRef.collection('wa_mensajes');
    const docId = docIdOf(ev.id);
    return db.runTransaction(async (tx) => {
        const chat = await tx.get(chatRef);
        let ref = docId ? msgs.doc(docId) : msgs.doc();
        let existing = docId ? await tx.get(ref) : null;
        // Un mensaje enviado desde SISDEL ya tiene su documento (con otro id): se busca por su id de WhatsApp
        if (docId && !existing.exists) {
            const byWa = await tx.get(msgs.where('waId', '==', ev.id).limit(1));
            if (!byWa.empty) { ref = byWa.docs[0].ref; existing = byWa.docs[0]; }
        }
        // ...o, la primera vez, su documento "en cola": por la referencia o por telefono y texto
        let pending = null;
        if (ev.fromMe && (!existing || !existing.exists || existing.data().placeholder)) {
            if (ev.referenceId) {
                const byRef = await tx.get(msgs.doc(docIdOf(ev.referenceId)));
                if (byRef.exists && !byRef.data().waId) pending = byRef;
            }
            if (!pending) {
                const q = await tx.get(msgs.where('matchKey', '==', matchKeyOf(ev.phone, ev.body)).where('waId', '==', null).limit(5));
                pending = q.docs.find((d) => Date.parse(nowIso) - Date.parse(d.data().at || 0) < MATCH_WINDOW_MS) || null;
            }
            if (pending && (!existing || !existing.exists)) { ref = pending.ref; existing = pending; pending = null; }
        }
        const prev = existing && existing.exists ? existing.data() : null;
        const ack = prev && ackRank(prev.ack) >= ackRank(ev.ack) ? prev.ack : (ev.ack || (prev && prev.ack) || '');
        const msg = prev
            ? { waId: ev.id || prev.waId || null, ack, placeholder: false, updatedAt: nowIso }
            : {
                waId: ev.id || null, fromMe: !!ev.fromMe, type: ev.type || 'chat', body: ev.body || '', media: ev.media || '', fileName: ev.fileName || '',
                at: ev.at || nowIso, receivedAt: nowIso, ack, source, pushname: ev.pushname || '', channel: ev.channel || '', updatedAt: nowIso
            };
        if (!prev && ev.mediaId) msg.mediaId = ev.mediaId;
        // Un aviso de palomita que llego antes que el mensaje dejo un "borrador": se completa con lo que trae el mensaje
        if (prev && prev.placeholder) Object.assign(msg, { fromMe: !!ev.fromMe, type: ev.type || 'chat', body: ev.body || '', media: ev.media || '', fileName: ev.fileName || '', at: ev.at || prev.at, source });
        tx.set(ref, msg, { merge: true });
        // Su palomita llego antes que el mensaje (quedo un borrador con el id de WhatsApp) y el enviado desde SISDEL sigue
        // "en cola": se completa el borrador con los datos del enviado y este queda marcado como repetido (no se borra)
        if (pending && prev && prev.placeholder) {
            const p = pending.data();
            tx.set(ref, { source: p.source || 'sisdel', sentBy: p.sentBy || '', sentByName: p.sentByName || '', ref: p.ref || pending.id, at: p.at || msg.at }, { merge: true });
            tx.set(pending.ref, { duplicateOf: ref.id, waId: ev.id, updatedAt: nowIso }, { merge: true });
        }

        const old = chat.exists ? chat.data() : {};
        const inbound = !ev.fromMe && (!prev || prev.placeholder) && source !== 'historial';
        const at = msg.at || (prev && prev.at) || nowIso;
        const newer = !old.lastAt || String(at) >= String(old.lastAt);
        const full = { ...(prev || {}), ...msg };
        const chatData = { phone: ev.phone, ...people, updatedAt: nowIso };
        if (!chat.exists) Object.assign(chatData, { createdAt: nowIso, unread: 0 });
        if (newer && source !== 'historial') Object.assign(chatData, { lastAt: at, lastMessage: lastOf(full) });
        else if (!old.lastAt && source === 'historial') Object.assign(chatData, { lastAt: at, lastMessage: lastOf(full) });
        else if (old.lastMessage && full.waId && old.lastMessage.id === full.waId) chatData.lastMessage = { ...old.lastMessage, ack: full.ack };
        // El residente escribio: cuenta como no leido y su canal es por donde se le contesta (por Meta, hasta 24 h despues)
        if (inbound) Object.assign(chatData, { unread: (old.unread || 0) + 1, lastInboundAt: at, lastPushname: ev.pushname || old.lastPushname || '', ...(ev.channel ? { channel: ev.channel } : {}) });
        tx.set(chatRef, chatData, { merge: true });
        return { id: ref.id, duplicate: !!(prev && !prev.placeholder) };
    });
}

// ── Palomitas: se sube el estado del mensaje (nunca se baja). Si el mensaje aun no esta, queda un borrador. ──
async function saveAck({ db, chatRef, people, ev, nowIso, allowPlaceholder = true }) {
    const docId = docIdOf(ev.id);
    if (!docId || !ev.ack) return { updated: false };
    const msgs = chatRef.collection('wa_mensajes');
    return db.runTransaction(async (tx) => {
        let ref = msgs.doc(docId);
        let [snap, chat] = await Promise.all([tx.get(ref), tx.get(chatRef)]);
        // Un mensaje enviado desde SISDEL tiene otro id de documento: se busca por su id de WhatsApp
        if (!snap.exists) {
            const byWa = await tx.get(msgs.where('waId', '==', ev.id).limit(1));
            if (!byWa.empty) { ref = byWa.docs[0].ref; snap = byWa.docs[0]; }
        }
        const prev = snap.exists ? snap.data() : null;
        if (!prev && !allowPlaceholder) return { updated: false, missing: true };
        if (prev && !ackImproves(prev.ack, ev.ack)) return { updated: false };
        tx.set(ref, prev
            ? { ack: ev.ack, ackAt: nowIso, updatedAt: nowIso, ...(ev.ack === 'failed' && ev.error ? { error: ev.error } : {}), ...(ev.ack === 'failed' && ev.errorCode ? { errorCode: ev.errorCode } : {}) }
            : { waId: ev.id, fromMe: !!ev.fromMe, type: 'chat', body: '', at: nowIso, receivedAt: nowIso, ack: ev.ack, ackAt: nowIso, placeholder: true, source: 'whatsapp', updatedAt: nowIso }, { merge: true });
        if (!chat.exists) tx.set(chatRef, { phone: ev.phone, ...people, createdAt: nowIso, unread: 0, updatedAt: nowIso }, { merge: true });
        else if (chat.data().lastMessage && chat.data().lastMessage.id === ev.id) tx.set(chatRef, { lastMessage: { ...chat.data().lastMessage, ack: ev.ack }, updatedAt: nowIso }, { merge: true });
        return { updated: true, id: ref.id, existed: !!prev };
    });
}

// ── Un aviso del webhook: lo guarda en el chat de cada condominio donde vive ese telefono ──
// whatsapp (opcional): el proveedor, para reenviar con el aviso general lo que Meta no entrego con la plantilla corta
async function handleWebhook({ db, body, whatsapp = null, now = () => new Date() }) {
    const nowIso = now().toISOString();
    const events = isMeta(body) ? parseMeta(body, nowIso) : [parseWebhook(body, nowIso)];
    let handled = 0;
    let retried = 0;
    const condos = [];
    for (const ev of events) {
        const r = await handleEvent({ db, ev, nowIso, now, whatsapp });
        handled += r.handled;
        retried += r.retried || 0;
        condos.push(...(r.condos || []));
    }
    return { handled, kind: events.length === 1 ? events[0].kind : 'varios', condos, events: events.length, retried };
}
async function handleEvent({ db, ev, nowIso, now, whatsapp = null }) {
    if (ev.kind === 'ignore' || !ev.phone) return { handled: 0, kind: ev.kind, reason: ev.phone ? ev.type : 'sin telefono' };
    const matches = await matchesFor(db, ev.phone, now().getTime());
    const byCondo = new Map();
    matches.forEach((m) => { if (!byCondo.has(m.condoId)) byCondo.set(m.condoId, []); byCondo.get(m.condoId).push(m); });
    const targets = byCondo.size
        ? Array.from(byCondo.entries()).map(([condoId, list]) => ({ chatRef: db.doc(`condominios/${condoId}/whatsapp_chats/${ev.phone}`), people: chatPeople(list), condoId }))
        : [{ chatRef: db.doc(`whatsapp_sin_asignar/${ev.phone}`), people: { residentIds: [], names: [], units: [], roles: [] }, condoId: null }];
    let found = false;
    let retried = 0;
    for (const t of targets) {
        if (ev.kind === 'ack') {
            // Por Meta no llega el mensaje que sale (solo sus palomitas): no se deja borrador
            const r = await saveAck({ db, chatRef: t.chatRef, people: t.people, ev, nowIso, allowPlaceholder: ev.channel !== 'meta' });
            if (!r.missing) found = true;
            // Meta no entrego la plantilla corta del chat (es de tipo Marketing): se reenvia sola con el aviso general, que si llega
            if (r.updated && r.existed && t.condoId && ev.channel === 'meta' && ev.ack === 'failed' && ev.errorCode === MARKETING_BLOCK) {
                try {
                    const again = await retryAsGeneral({ db, whatsapp, condoId: t.condoId, chatRef: t.chatRef, msgId: r.id, phone: ev.phone, errorCode: ev.errorCode, now });
                    if (again.retried) retried++;
                } catch (e) { /* el mensaje queda como no entregado, con su motivo */ }
            }
        } else {
            await saveMessage({ db, chatRef: t.chatRef, people: t.people, ev, nowIso });
            found = true;
        }
    }
    // Palomita de un mensaje que no esta en ningun chat (p. ej. un recordatorio con plantilla): queda aparte, para seguirlo
    if (!found && ev.kind === 'ack') {
        const ref = db.doc(`whatsapp_estados/${docIdOf(ev.id)}`);
        await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            if (snap.exists && !ackImproves(snap.data().ack, ev.ack)) return;
            tx.set(ref, { waId: ev.id, ack: ev.ack, channel: ev.channel || '', phoneTail: ev.phone.slice(-4), at: ev.at || nowIso, error: ev.error || '', updatedAt: nowIso }, { merge: true });
        });
        return { handled: 0, kind: 'ack', condos: [], estado: true };
    }
    return { handled: targets.length, kind: ev.kind, condos: targets.map((t) => t.condoId), retried };
}

// ── Meta no entrego la plantilla corta del chat (pedido del usuario el 2026-12-10: "quiero saber por que no sale el mensaje") ──
// Fuera de las 24 horas del vecino, lo escrito en el chat sale dentro de la plantilla corta (mensaje_chat), que Meta solo aprobo como
// MARKETING. Meta no entrega plantillas de Marketing a numeros de Estados Unidos (+1) ni a quien ya recibio muchas promociones: las
// ACEPTA y despues avisa el fallo 131049 ("This message was not delivered to maintain healthy ecosystem engagement"). El aviso general
// (aviso_general, de Utilidad) si llega. Por eso: (1) al llegar ese fallo, el mensaje se reenvia UNA vez con el aviso general, en el
// mismo mensaje del chat (retry dice lo que paso); (2) el chat recuerda 30 dias que a ese telefono no le llega la corta
// (marketingBlockedAt) y los siguientes salen de una vez con la general; (3) a un numero +1 va siempre la general.
const MARKETING_BLOCK = 131049;
const MARKETING_BLOCK_MS = 30 * 24 * 60 * 60 * 1000;
const RETRY_MAX_AGE_MS = 6 * 60 * 60 * 1000;     // un fallo que llega muy tarde ya no se reenvia (el aviso perdio su momento)
// +1 y diez cifras: Estados Unidos, Canada y el Caribe (no se distingue el pais por el codigo de area: a todos, la general)
const isNanp = (phone) => /^1[2-9]\d{9}$/.test(String(phone || ''));
function marketingBlocked(chatData, phone, nowMs) {
    if (isNanp(phone)) return true;
    const at = Date.parse((chatData && chatData.marketingBlockedAt) || '');
    return Number.isFinite(at) && nowMs - at < MARKETING_BLOCK_MS;
}
async function retryAsGeneral({ db, whatsapp, condoId, chatRef, msgId, phone, errorCode, now = () => new Date() }) {
    const ref = chatRef.collection('wa_mensajes').doc(msgId);
    const nowIso = now().toISOString();
    await chatRef.set({ marketingBlockedAt: nowIso }, { merge: true });
    if (!whatsapp || typeof whatsapp.chatTemplate !== 'function') return { retried: false, reason: 'sin-proveedor' };
    // Un solo reintento por mensaje: se aparta dentro de una transaccion (Meta puede repetir el mismo aviso)
    const claimed = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const m = snap.exists ? snap.data() : null;
        if (!m || m.retry || m.deleted || m.ack !== 'failed' || m.source !== 'sisdel' || m.channel !== 'meta' || !m.template || !m.aviso || m.fileStored) return null;
        if (now().getTime() - Date.parse(m.at || 0) > RETRY_MAX_AGE_MS) return null;
        tx.set(ref, { retry: { status: 'enviando', at: nowIso, from: m.template, waId: m.waId || null, error: text(m.error, 200), errorCode } }, { merge: true });
        return m;
    });
    if (!claimed) return { retried: false, reason: 'no-aplica' };
    const giveUp = async (why) => { await ref.set({ retry: { status: 'fallo', sendError: text(why, 200) }, updatedAt: now().toISOString() }, { merge: true }); return { retried: false, reason: why }; };
    const config = await whatsapp.loadConfig();
    if (!config || !whatsapp.canChat(config)) return giveUp('El WhatsApp del condominio no está conectado');
    const [chat, condo] = await Promise.all([chatRef.get(), db.doc(`condominios/${condoId}`).get()]);
    const names = (chat.exists && chat.data().names) || [];
    const built = whatsapp.chatTemplate(config, { nombre: names[0] || 'vecino', condominio: condo.exists ? String(condo.data().name || '') : '', aviso: String(claimed.aviso).replace(/[\s.]+$/, '') || String(claimed.aviso) });
    const general = built && built.fallback ? built.fallback : null;
    if (!general || !general.tpl || general.tpl.name === claimed.template) return giveUp('No hay otra plantilla aprobada con que reenviarlo');
    let result = null;
    try { result = await whatsapp.sendChat(config, phone, claimed.aviso, msgId, 'meta', general, null); } catch (e) { result = { ok: false, error: e && e.message ? e.message : 'error' }; }
    if (!result || !result.ok) return giveUp((result && result.error) || 'WhatsApp no lo aceptó');
    const newId = text(result.id, 300);
    const doneIso = now().toISOString();
    await db.runTransaction(async (tx) => {
        const c = await tx.get(chatRef);
        tx.set(ref, {
            body: general.text, template: general.tpl.name, matchKey: matchKeyOf(phone, general.text), waId: newId || null, providerId: newId,
            ack: 'pending', error: '', errorCode: null, retry: { status: 'reenviado', to: general.tpl.name, doneAt: doneIso }, updatedAt: doneIso
        }, { merge: true });
        const last = c.exists ? c.data().lastMessage : null;
        if (last && claimed.waId && last.id === claimed.waId) tx.set(chatRef, { lastMessage: { ...last, id: newId, ack: 'pending', text: text(general.text, 160) }, updatedAt: doneIso }, { merge: true });
    });
    try { await metaTope.note(db, phone, { condominioId: condoId, source: 'chat', nowMs: now().getTime() }); } catch (e) { /* no importa */ }
    return { retried: true, id: newId, template: general.tpl.name };
}

// ── Enviar un mensaje desde OIKOS ──
// data: { chatId (telefono del chat) | residentId, text }. El telefono sale del chat o de la ficha del residente.
async function sendMessage({ db, whatsapp, condominioId, caller, data, now = () => new Date() }) {
    const body = String((data && data.text) || '').trim();
    // Un archivo o una imagen (con lo escrito como pie, que puede ir en blanco)
    const file = data && data.file ? decodeChatFile(data.file) : null;
    if (!body && !file) throw fail('invalid-argument', 'Escriba el mensaje.');
    if (body.length > MAX_TEXT) throw fail('invalid-argument', `El mensaje es muy largo (máximo ${MAX_TEXT} letras).`);
    if (file && body.length > CAPTION_MAX) throw fail('invalid-argument', `El texto que acompaña un archivo puede tener hasta ${CAPTION_MAX} letras.`);
    const condoRef = db.doc(`condominios/${condominioId}`);
    let phone = '';
    let resident = null;
    let chatData = null;
    if (data && data.residentId) {
        const user = await condoRef.collection('usuarios').doc(String(data.residentId)).get();
        if (!user.exists) throw fail('not-found', 'El residente no existe.');
        phone = normalizePhone(user.data().phone);
        if (!phone) throw fail('failed-precondition', 'Este residente no tiene un teléfono válido registrado.');
        resident = { condoId: condominioId, userId: user.id, name: String(user.data().name || ''), unit: String(user.data().casa || ''), role: String(user.data().role || '') };
        const chat = await condoRef.collection('whatsapp_chats').doc(phone).get();
        if (chat.exists) chatData = chat.data() || {};
    } else {
        phone = normalizePhone(data && data.chatId);
        if (!phone) throw fail('invalid-argument', 'Chat inválido.');
        const chat = await condoRef.collection('whatsapp_chats').doc(phone).get();
        if (!chat.exists) throw fail('not-found', 'Ese chat no es de este condominio.');
        chatData = chat.data() || {};
    }
    // Los residentes de este condominio con ese telefono (para el encabezado del chat), del indice en memoria
    const list = (await matchesFor(db, phone, now().getTime())).filter((m) => m.condoId === condominioId);
    if (resident && !list.some((m) => m.userId === resident.userId)) list.push(resident);
    const people = list.length ? chatPeople(list)
        : { residentIds: (chatData && chatData.residentIds) || [], names: (chatData && chatData.names) || [], units: (chatData && chatData.units) || [], roles: (chatData && chatData.roles) || [] };

    const config = await whatsapp.loadConfig();
    if (!config || !whatsapp.canChat(config)) throw fail('failed-precondition', 'El WhatsApp del condominio no está conectado para chatear.');
    // Con el WhatsApp OFICIAL activo (pedido del usuario el 2026-11-27: "que este chat sea del numero oficial y se le pueda escribir
    // directo a cualquier vecino") todo sale por el numero oficial, tambien los chats que empezaron por UltraMsg (ese numero lo
    // restringe WhatsApp). Sin el, se contesta por el canal por el que escribio el residente; un chat nuevo, por el del condominio.
    const official = whatsapp.defaultChannel(config) === 'meta';
    const channel = official ? 'meta' : ((chatData && chatData.channel) || whatsapp.defaultChannel(config));
    // Por Meta el mensaje libre solo vale hasta 24 horas despues del ultimo mensaje que el residente mando AL NUMERO OFICIAL. Fuera
    // de eso (o si nunca le escribio a ese numero), lo escrito sale dentro del aviso aprobado (aviso_general: "Hola {nombre}, la
    // administracion de {condominio} le informa: {lo escrito}. ..."); sin esa plantilla, como antes, no se puede
    let template = null;
    if (whatsapp.needsWindow(channel)) {
        const last = Date.parse((chatData && chatData.lastInboundAt) || '');
        const open = (chatData && chatData.channel) === 'meta' && Number.isFinite(last) && now().getTime() - last <= WINDOW_MS;
        // Un archivo es un mensaje libre: Meta no deja mandarlo dentro de una plantilla de aviso
        if (!open && file) throw fail('failed-precondition', 'Con el WhatsApp oficial solo se pueden mandar archivos e imágenes hasta 24 horas después del último mensaje del residente. Cuando él escriba, se le puede mandar; mientras tanto, use «Mi WhatsApp» y adjúntelo allá.');
        if (!open) {
            const condoSnap = await condoRef.get();
            const nombre = (resident && resident.name) || (people.names && people.names[0]) || 'vecino';
            template = typeof whatsapp.chatTemplate === 'function'
                ? whatsapp.chatTemplate(config, { nombre, condominio: condoSnap.exists ? String(condoSnap.data().name || '') : '', aviso: body.replace(/[\s.]+$/, '') || body })
                : null;
            if (!template) throw fail('failed-precondition', 'Con el WhatsApp oficial solo se le puede escribir libremente a un residente hasta 24 horas después de su último mensaje. Para escribirle ahora use un aviso con plantilla (Recordatorios); cuando él responda, se le contesta aquí.');
        }
    }
    // A este telefono Meta no le entrega la plantilla corta (es de tipo Marketing: un numero +1, o ya fallo hace poco con el 131049):
    // va de una vez el aviso general, que si llega (ver retryAsGeneral)
    if (template && template.fallback && marketingBlocked(chatData, phone, now().getTime())) template = template.fallback;
    // Lo que le llega al residente: con plantilla, el aviso ya lleno
    const shown = template ? template.text : body;

    const nowIso = now().toISOString();
    const chatRef = condoRef.collection('whatsapp_chats').doc(phone);
    const ref = chatRef.collection('wa_mensajes').doc();
    const msg = {
        waId: null, ref: ref.id, matchKey: matchKeyOf(phone, shown), fromMe: true, type: file ? file.kind : 'chat', body: shown, media: '', fileName: file ? file.fileName : '',
        at: nowIso, receivedAt: nowIso, ack: 'pending', source: 'sisdel', sentBy: caller.id, sentByName: caller.name || '', channel, updatedAt: nowIso,
        ...(template ? { template: template.tpl.name, aviso: body } : {}),
        ...(file ? { mime: file.mime, size: file.buffer.length, fileStored: true } : {})
    };
    await db.runTransaction(async (tx) => {
        const chat = await tx.get(chatRef);
        tx.set(ref, msg);
        // La copia del archivo queda en el chat con el mensaje (aunque WhatsApp no lo acepte: asi se sabe que se intento mandar)
        if (file) fileWrites(chatRef, ref.id, { mime: file.mime, fileName: file.fileName, kind: file.kind, source: 'sisdel', createdAt: nowIso, createdBy: { id: caller.id, name: caller.name || '' } }, file.buffer).forEach(([r, d]) => tx.set(r, d));
        tx.set(chatRef, { phone, ...people, ...(chat.exists ? {} : { createdAt: nowIso, unread: 0, channel }), lastAt: nowIso, lastMessage: lastOf(msg), updatedAt: nowIso }, { merge: true });
    });
    let result = null;
    try { result = await whatsapp.sendChat(config, phone, body, ref.id, channel, template, file); } catch (e) { result = { ok: false, error: e && e.message ? e.message : 'error' }; }
    if (!result || !result.ok) {
        const error = text((result && result.error) || 'WhatsApp no lo aceptó', 200);
        await ref.set({ ack: 'failed', error, updatedAt: now().toISOString() }, { merge: true });
        await chatRef.set({ lastMessage: { ...lastOf(msg), ack: 'failed' } }, { merge: true });
        return { ok: false, id: ref.id, chatId: phone, error };
    }
    // Meta no entrego la plantilla corta y salio la general: el chat guarda lo que de verdad le llego
    if (result.used && result.used.tpl) {
        await ref.set({ body: result.used.text, template: result.used.tpl.name, matchKey: matchKeyOf(phone, result.used.text), updatedAt: now().toISOString() }, { merge: true });
        msg.body = result.used.text;
    }
    // Una plantilla (fuera de las 24 horas del vecino) cuenta para el limite de Meta; si no se puede anotar, el mensaje ya salio
    if (template && channel === 'meta') {
        try { await metaTope.note(db, phone, { condominioId, source: 'chat', nowMs: now().getTime() }); } catch (e) { /* no importa */ }
    }
    // El id del archivo en Meta (lo guarda 30 dias): por si la copia no se pudiera leer
    if (file && result.mediaId) await ref.set({ mediaId: text(result.mediaId, 200) }, { merge: true });
    // Meta devuelve el id de WhatsApp al aceptar el mensaje: sus palomitas lo buscan por ese id
    if (channel === 'meta' && result.id) {
        await ref.set({ waId: text(result.id, 300), providerId: text(result.id, 300), updatedAt: now().toISOString() }, { merge: true });
        await chatRef.set({ lastMessage: { ...lastOf(msg), id: text(result.id, 300) } }, { merge: true });
    } else {
        await ref.set({ providerId: text(result.id, 100), updatedAt: now().toISOString() }, { merge: true });
    }
    return { ok: true, id: ref.id, chatId: phone, channel, ...(template ? { template: (result.used && result.used.tpl ? result.used.tpl : template.tpl).name } : {}) };
}

// ── Ver el archivo o la imagen de un mensaje: la copia guardada o, la primera vez, el de Meta (los que manda el residente
// llegan solo con su id; se bajan con la clave y se guarda una copia, porque Meta los borra a los 30 dias) ──
// Devuelve { ok, mime, fileName, data (base64) }, { ok, url } (un archivo de UltraMsg, que ya trae su enlace) o { ok: false, error }
async function loadMedia({ db, whatsapp, condominioId, data, now = () => new Date() }) {
    const phone = normalizePhone(data && data.chatId);
    const msgId = String((data && data.messageId) || '');
    if (!phone || !msgId || msgId.includes('/') || msgId.length > 300) throw fail('invalid-argument', 'Archivo inválido.');
    const chatRef = db.doc(`condominios/${condominioId}/whatsapp_chats/${phone}`);
    const msgSnap = await chatRef.collection('wa_mensajes').doc(msgId).get();
    if (!msgSnap.exists) throw fail('not-found', 'Ese mensaje no es de este condominio.');
    const m = msgSnap.data() || {};
    const stored = await readStoredFile(chatRef, msgId);
    if (stored) return { ok: true, mime: stored.mime, fileName: stored.fileName || m.fileName || '', data: stored.buffer.toString('base64') };
    if (m.mediaId && whatsapp && typeof whatsapp.downloadMedia === 'function') {
        const config = await whatsapp.loadConfig();
        const got = config ? await whatsapp.downloadMedia(config, m.mediaId, VIEW_MAX_BYTES) : { ok: false, error: 'El WhatsApp oficial no está conectado.' };
        if (!got || !got.ok) return { ok: false, reason: 'meta', error: text((got && got.error) || 'Meta no entregó el archivo.', 260) };
        const fileName = m.fileName || `${TYPE_LABELS[m.type] || 'Archivo'}`;
        try {
            const batch = db.batch();
            fileWrites(chatRef, msgId, { mime: got.mime, fileName, kind: m.type || '', source: 'meta', createdAt: now().toISOString() }, got.buffer).forEach(([r, d]) => batch.set(r, d));
            batch.set(msgSnap.ref, { fileStored: true, mime: text(got.mime, 100), size: got.buffer.length }, { merge: true });
            await batch.commit();
        } catch (e) { /* sin la copia, igual se muestra */ }
        return { ok: true, mime: got.mime, fileName, data: got.buffer.toString('base64') };
    }
    const url = safeUrl(m.media);
    if (url) return { ok: true, url, mime: String(m.mime || ''), fileName: String(m.fileName || '') };
    return { ok: false, reason: 'sin-archivo', error: 'Este mensaje no trae un archivo que se pueda ver.' };
}

// ── Marcar un chat como leido ──
async function markRead({ db, condominioId, caller, data, now = () => new Date() }) {
    const phone = normalizePhone(data && data.chatId);
    if (!phone) throw fail('invalid-argument', 'Chat inválido.');
    const ref = db.doc(`condominios/${condominioId}/whatsapp_chats/${phone}`);
    const snap = await ref.get();
    if (!snap.exists) throw fail('not-found', 'Ese chat no es de este condominio.');
    if ((snap.data().unread || 0) === 0) return { ok: true, changed: false };
    await ref.set({ unread: 0, readAt: now().toISOString(), readBy: caller.id, readByName: caller.name || '' }, { merge: true });
    return { ok: true, changed: true };
}

// ── Borrar un mensaje ENVIADO (pedido del usuario el 2026-12-10: "agregar opcion de borrar los mensajes enviados para todos o solo
// para usuario") ──
// Como en WhatsApp, dos alcances; NADA se borra de la base (el mensaje queda con quien lo borro y cuando, y se puede restaurar):
//   'yo'    : deja de verse solo para quien lo borra (hiddenFor.{su id}); los demas usuarios de la oficina lo siguen viendo.
//   'todos' : deja de verse en el chat para todos los usuarios de la oficina (deleted) y, en el telefono del vecino:
//             - un mensaje que no se envio (fallido) nunca le llego: no hay nada que retirar ('no-llego');
//             - uno que salio por UltraMsg se retira de su WhatsApp ("Se elimino este mensaje") si UltraMsg lo acepta ('retirado');
//             - uno que salio por el WhatsApp OFICIAL de Meta se queda en su telefono ('queda'): la Cloud API de Meta no tiene como
//               retirar un mensaje ya enviado (su referencia solo documenta enviar). La pantalla lo dice ANTES de borrar.
// data: { chatId, messageId, scope: 'yo' | 'todos', restore? }. canDeleteAll: el privilegio finanzas.whatsapp_chat_borrar.
const DELETE_LOG_MAX = 10;
const isVisible = (m) => !!m && !m.deleted && !m.duplicateOf && !m.placeholder;
async function deleteMessage({ db, whatsapp, condominioId, caller, data, canDeleteAll = false, now = () => new Date() }) {
    const phone = normalizePhone(data && data.chatId);
    const msgId = String((data && data.messageId) || '');
    const scope = String((data && data.scope) || '');
    const restore = !!(data && data.restore);
    if (!phone || !msgId || msgId.includes('/') || msgId.length > 300) throw fail('invalid-argument', 'Mensaje inválido.');
    if (scope !== 'yo' && scope !== 'todos') throw fail('invalid-argument', 'Elija si se borra solo para usted o para todos.');
    if (!caller || !caller.id) throw fail('permission-denied', 'Sesión requerida.');
    if (scope === 'todos' && !canDeleteAll) throw fail('permission-denied', 'Su usuario no puede borrar mensajes para todos. Pida ese privilegio al administrador.');
    const chatRef = db.doc(`condominios/${condominioId}/whatsapp_chats/${phone}`);
    const msgs = chatRef.collection('wa_mensajes');
    const ref = msgs.doc(msgId);
    const first = await ref.get();
    if (!first.exists) throw fail('not-found', 'Ese mensaje no es de este condominio.');
    if (!first.data().fromMe) throw fail('failed-precondition', 'Solo se pueden borrar los mensajes enviados.');
    const who = { id: String(caller.id), name: text(caller.name, 100) };

    if (scope === 'yo') {
        const nowIso = now().toISOString();
        const changed = await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            const m = snap.data() || {};
            const hidden = { ...(m.hiddenFor && typeof m.hiddenFor === 'object' ? m.hiddenFor : {}) };
            if (restore ? !hidden[who.id] : !!hidden[who.id]) return false;
            if (restore) delete hidden[who.id]; else hidden[who.id] = { at: nowIso, name: who.name };
            tx.update(ref, { hiddenFor: hidden, updatedAt: nowIso });
            tx.set(chatRef, { updatedAt: nowIso }, { merge: true });
            return true;
        });
        return { ok: true, scope, restored: restore, changed };
    }

    // Para todos. Primero, lo que se puede hacer en el telefono del vecino (fuera de la transaccion: llama al proveedor)
    const m0 = first.data();
    let onPhone = '';
    let phoneError = '';
    if (!restore && !m0.deleted) {
        if (m0.ack === 'failed') onPhone = 'no-llego';
        else if (m0.revokedAt) onPhone = 'retirado';
        else if ((m0.channel || '') === 'meta' || /^wamid\./.test(String(m0.waId || ''))) onPhone = 'queda';
        else if (m0.waId && whatsapp && typeof whatsapp.revokeMessage === 'function') {
            let r = null;
            try { const config = await whatsapp.loadConfig(); r = config ? await whatsapp.revokeMessage(config, String(m0.waId)) : { ok: false, error: 'El WhatsApp del condominio no está conectado' }; } catch (e) { r = { ok: false, error: e && e.message ? e.message : 'error' }; }
            onPhone = r && r.ok ? 'retirado' : 'queda';
            if (!r || !r.ok) phoneError = text((r && r.error) || 'WhatsApp no lo retiró', 200);
        } else onPhone = 'queda';
    }
    const nowIso = now().toISOString();
    const out = await db.runTransaction(async (tx) => {
        const [snap, chat, recent] = await Promise.all([tx.get(ref), tx.get(chatRef), tx.get(msgs.orderBy('at', 'desc').limit(25))]);
        const m = snap.data() || {};
        if (restore ? !m.deleted : !!m.deleted) return { changed: false, deleted: m.deleted || null };
        const log = (Array.isArray(m.deletedLog) ? m.deletedLog : []).slice(-(DELETE_LOG_MAX - 1));
        const deleted = restore ? null : { at: nowIso, byId: who.id, byName: who.name, phone: onPhone, ...(phoneError ? { phoneError } : {}) };
        const change = restore
            ? { deleted: null, deletedLog: [...log, { ...m.deleted, restoredAt: nowIso, restoredById: who.id, restoredByName: who.name }], updatedAt: nowIso }
            : { deleted, updatedAt: nowIso, ...(onPhone === 'retirado' && !m.revokedAt ? { revokedAt: nowIso } : {}) };
        tx.update(ref, change);
        // La lista de chats muestra el ultimo mensaje que se ve (no uno borrado para todos)
        const after = recent.docs.map((d) => (d.id === ref.id ? { ...d.data(), ...change } : d.data()));
        const top = after.find(isVisible) || null;
        const old = chat.exists ? chat.data() : {};
        tx.set(chatRef, {
            updatedAt: nowIso,
            ...(top ? { lastAt: top.at || old.lastAt || nowIso, lastMessage: lastOf(top) } : { lastMessage: { id: '', text: '', fromMe: true, type: 'chat', ack: '', at: old.lastAt || nowIso } })
        }, { merge: true });
        return { changed: true, deleted };
    });
    return { ok: true, scope, restored: restore, changed: out.changed, ...(restore ? {} : { phone: (out.deleted && out.deleted.phone) || onPhone, ...(phoneError && out.changed ? { phoneError } : {}) }) };
}

// ── Traer los mensajes de antes de un chat (los ultimos 60 que guarda UltraMsg) ──
async function loadHistory({ db, whatsapp, condominioId, data, now = () => new Date() }) {
    const phone = normalizePhone(data && data.chatId);
    if (!phone) throw fail('invalid-argument', 'Chat inválido.');
    const chatRef = db.doc(`condominios/${condominioId}/whatsapp_chats/${phone}`);
    const chat = await chatRef.get();
    if (!chat.exists) throw fail('not-found', 'Ese chat no es de este condominio.');
    const config = await whatsapp.loadConfig();
    if (!config || !whatsapp.canChat(config) || typeof whatsapp.chatHistory !== 'function') return { ok: false, saved: 0, reason: 'sin-proveedor' };
    // Meta no guarda los mensajes de antes: solo hay lo que llego por el aviso
    if ((chat.data().channel || whatsapp.defaultChannel(config)) === 'meta') return { ok: false, saved: 0, reason: 'meta' };
    let rows = [];
    try { rows = await whatsapp.chatHistory(config, phone, HISTORY_LIMIT); } catch (e) { return { ok: false, saved: 0, reason: 'sin-respuesta' }; }
    const nowIso = now().toISOString();
    const people = { residentIds: chat.data().residentIds || [], names: chat.data().names || [], units: chat.data().units || [], roles: chat.data().roles || [] };
    let saved = 0;
    for (const row of (Array.isArray(rows) ? rows : []).slice(-HISTORY_LIMIT)) {
        const ev = parseWebhook({ event_type: row.fromMe ? 'message_create' : 'message_received', data: row }, nowIso);
        if (ev.kind !== 'message' || ev.phone !== phone || !ev.id) continue;
        const r = await saveMessage({ db, chatRef, people, ev, nowIso, source: 'historial' });
        if (!r.duplicate) saved++;
    }
    await chatRef.set({ historyLoadedAt: nowIso }, { merge: true });
    return { ok: true, saved };
}

// ── Un mensaje que salio por otro lado (Recordatorios: el envio a todos o a un residente, por el WhatsApp oficial) ──
// Queda en el chat de ese vecino (pedido del usuario el 2026-11-27: "de los mensajes masivos, si el vecino responde, que se vea en
// este chat"): asi, cuando responde, se ve a que contesta. Con el id de Meta (wamid) sus palomitas lo encuentran. Nunca hace
// fallar el envio (quien llama ignora un error). Devuelve el id del mensaje en el chat o null.
async function recordOutgoing({ db, condominioId, phone, residentId, name, unit, text: body, waId, template, source = 'recordatorio', byName = '', channel = 'meta', now = () => new Date() }) {
    const p = normalizePhone(phone);
    if (!p || !condominioId || !body) return null;
    const nowIso = now().toISOString();
    const chatRef = db.doc(`condominios/${condominioId}/whatsapp_chats/${p}`);
    const msgs = chatRef.collection('wa_mensajes');
    const ref = waId ? msgs.doc(docIdOf(waId)) : msgs.doc();
    const msg = {
        waId: waId ? text(waId, 300) : null, ref: ref.id, fromMe: true, type: 'chat', body: text(body, MAX_TEXT), media: '', fileName: '',
        at: nowIso, receivedAt: nowIso, ack: 'pending', source, sentByName: text(byName, 100), channel, template: text(template || '', 100), updatedAt: nowIso
    };
    await db.runTransaction(async (tx) => {
        const chat = await tx.get(chatRef);
        const old = chat.exists ? chat.data() : {};
        tx.set(ref, msg, { merge: true });
        const fresh = chat.exists ? {} : {
            createdAt: nowIso, unread: 0, channel,
            residentIds: residentId ? [String(residentId)] : [], names: name ? [text(name, 120)] : [], units: unit ? [text(unit, 60)] : [], roles: ['vecino']
        };
        const newer = !old.lastAt || nowIso >= String(old.lastAt);
        tx.set(chatRef, { phone: p, ...fresh, ...(newer ? { lastAt: nowIso, lastMessage: { ...lastOf(msg), id: msg.waId || '' } } : {}), updatedAt: nowIso }, { merge: true });
    });
    return ref.id;
}

module.exports = {
    MAX_TEXT, ACK_RANK, WINDOW_MS, fail, normAck, phoneOfJid, docIdOf, matchKeyOf, parseWebhook, parseMeta, isMeta, buildPhoneIndex, phoneIndex, chatPeople,
    saveMessage, saveAck, handleWebhook, sendMessage, markRead, loadHistory, recordOutgoing, loadMedia, decodeChatFile, readStoredFile,
    deleteMessage, retryAsGeneral, marketingBlocked, MARKETING_BLOCK, MARKETING_BLOCK_MS,
    CHAT_FILE_TYPES, FILE_MAX_BYTES, PART_BYTES, CAPTION_MAX,
    _resetIndex: () => { cached = { at: 0, index: null }; }
};
