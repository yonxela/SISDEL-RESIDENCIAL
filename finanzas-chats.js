/* ═══════════════════════════════════════════════════════════════
   SISDEL - Chat de WhatsApp con los residentes: datos en Firestore
   ───────────────────────────────────────────────────────────────
   finanzas.html lo arranca (si el usuario tiene finanzas.whatsapp_chat) y OIKOS lo usa desde su iframe
   (window.parent.sisdelChats). Escucha en tiempo real la lista de chats del condominio (whatsapp_chats, el mas reciente
   primero) y los mensajes del chat abierto (wa_mensajes). No escribe nada en la base: enviar, marcar como leido y traer
   los mensajes de antes los hace el servidor (functions/src/whatsapp-chat.js), que toma el telefono del chat o de la
   ficha del residente, nunca uno que mande el navegador.
   Busqueda (2026-12-03): lee los mensajes de todos los chats la primera vez que se busca y los guarda en la memoria de la pagina
   (solo vuelve a leer los chats que cambiaron); searchMessages y snippet son la logica pura de la busqueda.
   Borrar (2026-12-10): un mensaje enviado se borra "solo para mi" (hiddenFor.{mi id}) o "para todos" (deleted); lo hace el
   servidor (deleteChatMessage) y nada se borra de la base: hiddenBy dice si un mensaje esta borrado para quien mira.
   errorInfo dice en claro por que WhatsApp no entrego un mensaje (Meta responde en ingles y con un codigo).
   ═══════════════════════════════════════════════════════════════ */

const SisdelFinanzasChats = (() => {
    const MAX_CHATS = 1000;
    const MAX_MESSAGES = 400;

    // opts: { uid: quien mira (para lo que borro "solo para mi"), canDeleteAll: puede borrar para todos (finanzas.whatsapp_chat_borrar) }
    function start(condoId, opts) {
        const me = { uid: String((opts && opts.uid) || ''), canDeleteAll: !!(opts && opts.canDeleteAll) };
        const fb = window.sisdelFirebase;
        const chatsCol = fb.db.collection('condominios').doc(condoId).collection('whatsapp_chats');
        const state = { chats: [], unread: 0, ready: false, error: null };
        const listeners = new Set();
        const emit = () => listeners.forEach((cb) => { try { cb(state); } catch (error) { console.error('chats: aviso a la pantalla', error); } });
        const stopList = chatsCol.orderBy('lastAt', 'desc').limit(MAX_CHATS).onSnapshot((snap) => {
            state.chats = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
            state.unread = state.chats.reduce((sum, c) => sum + (c.unread > 0 ? 1 : 0), 0);
            state.ready = true;
            state.error = null;
            emit();
        }, (error) => {
            console.error('chats: no se pudo leer la lista', error);
            state.error = 'No se pudieron leer los chats. Revise su conexión.';
            state.ready = true;
            emit();
        });

        // Mensajes de un chat (los ultimos 400, del mas viejo al mas nuevo). Devuelve la funcion para dejar de escuchar.
        function watchMessages(chatId, cb) {
            return chatsCol.doc(String(chatId)).collection('wa_mensajes').orderBy('at').limitToLast(MAX_MESSAGES).onSnapshot((snap) => {
                cb(snap.docs.map((d) => ({ ...d.data(), id: d.id })), null);
            }, (error) => {
                console.error('chats: no se pudieron leer los mensajes', error);
                cb(null, error);
            });
        }

        const call = (name, data) => fb.functions.httpsCallable(name)(data).then((r) => r.data);
        // target: { chatId } o { residentId }. file (opcional, desde el 2026-12-03): { name, mime, data (base64) }: una imagen o un
        // archivo que sale con el texto como pie (el servidor revisa su tipo de verdad y guarda una copia en el chat)
        const send = (target, text, file) => call('sendChatMessage', { ...target, text: String(text || ''), ...(file ? { file: { name: String(file.name || ''), mime: String(file.mime || ''), data: String(file.data || '') } } : {}) });
        const markRead = (chatId) => call('markChatRead', { chatId: String(chatId) });
        const loadHistory = (chatId) => call('loadChatHistory', { chatId: String(chatId) });
        // La imagen o el archivo de un mensaje: { ok, mime, fileName, data (base64) } o { ok, url } o { ok: false, error }
        const loadMedia = (chatId, messageId) => call('loadChatMedia', { chatId: String(chatId), messageId: String(messageId) });
        // Borrar un mensaje enviado: scope 'yo' (deja de verse solo para quien lo borra) o 'todos' (para toda la oficina y, donde
        // WhatsApp lo permite, del telefono del vecino). restore: true lo vuelve a mostrar. Devuelve { ok, scope, changed, phone }
        const deleteMessage = (chatId, messageId, scope, restore) => call('deleteChatMessage', { chatId: String(chatId), messageId: String(messageId), scope: String(scope || ''), restore: !!restore });

        // ── Busqueda en los mensajes (pedido del usuario el 2026-12-03: "busqueda de palabra o frase en cualquier mensaje recibido o
        // enviado, nombres de vecinos o numeros de telefono") ──
        // Firestore no busca dentro de un texto: la primera vez que se busca, se leen los mensajes de cada chat (los mismos 400 ultimos
        // que se ven al abrirlo, de a INDEX_WORKERS chats a la vez) y quedan en la memoria de esta pagina. Despues solo se vuelven a leer
        // los chats que cambiaron (otro lastAt o updatedAt en la lista, que llega en tiempo real). Solo lee: nada se escribe.
        const INDEX_WORKERS = 8;
        const index = { byChat: Object.create(null), loading: null, done: 0, total: 0, error: null };   // id del chat -> { version, messages }
        const versionOf = (c) => `${c.lastAt || ''}|${c.updatedAt || ''}`;
        const staleChats = () => state.chats.filter((c) => { const e = index.byChat[c.id]; return !e || e.version !== versionOf(c); });
        // Lo que hay: los chats con sus mensajes (en el orden de la lista), si ya esta todo leido y como va la lectura
        function messageIndex() {
            const entries = [];
            state.chats.forEach((c) => { const e = index.byChat[c.id]; if (e) entries.push({ chat: c, messages: e.messages }); });
            return { entries, complete: state.ready && !staleChats().length, loading: !!index.loading, done: index.done, total: index.total, error: index.error };
        }
        // Lee los chats que faltan o cambiaron. Devuelve { changed: cuantos se leyeron }; mientras lee, onProgress(messageIndex())
        function loadMessageIndex(onProgress) {
            if (index.loading) return index.loading;
            const stale = staleChats();
            if (!stale.length) return Promise.resolve({ changed: 0 });
            index.total = stale.length;
            index.done = 0;
            index.error = null;
            let next = 0;
            const worker = async () => {
                while (next < stale.length) {
                    const c = stale[next++];
                    try {
                        const snap = await chatsCol.doc(String(c.id)).collection('wa_mensajes').orderBy('at').limitToLast(MAX_MESSAGES).get();
                        index.byChat[c.id] = { version: versionOf(c), messages: snap.docs.map((d) => ({ ...d.data(), id: d.id })) };
                    } catch (error) {
                        console.error('chats: no se pudieron leer los mensajes para buscar', error);
                        index.error = 'No se pudieron leer los mensajes de algunos chats. Revise su conexión.';
                    }
                    index.done++;
                    if (typeof onProgress === 'function') { try { onProgress(messageIndex()); } catch (e) { /* la pantalla */ } }
                }
            };
            index.loading = Promise.all(Array.from({ length: Math.min(INDEX_WORKERS, stale.length) }, worker))
                .then(() => ({ changed: stale.length }))
                .finally(() => { index.loading = null; });
            return index.loading;
        }

        return {
            available: true,
            state,
            subscribe(cb) { listeners.add(cb); cb(state); return () => listeners.delete(cb); },
            watchMessages, send, markRead, loadHistory, loadMedia, deleteMessage,
            uid: me.uid, canDeleteAll: me.canDeleteAll,
            hiddenBy: (m) => hiddenBy(m, me.uid), errorInfo,
            messageIndex, loadMessageIndex, snippet, messageText,
            // La busqueda no trae lo que este usuario ya no ve (borrado para todos o solo para el)
            searchMessages: (entries, text, B) => searchMessages(entries, text, B, { uid: me.uid }),
            stop() { try { stopList(); } catch (e) { /* ya detenido */ } listeners.clear(); }
        };
    }

    // ── Logica pura de la busqueda (sin la base; se prueba en scripts/test-chats-busqueda.mjs). B = SisdelBusqueda ──
    // El texto de un mensaje en que se busca: lo que se ve en la burbuja (lo escrito, si salio dentro de una plantilla de Meta) y,
    // aparte, el texto completo que le llego y el nombre de un archivo
    function messageText(m) {
        const msg = m || {};
        const shown = msg.fromMe && msg.template && msg.aviso ? msg.aviso : msg.body;
        const extra = [msg.fromMe && msg.template && msg.aviso ? msg.body : '', msg.fileName].filter(Boolean).join(' ');
        return { shown: String(shown || ''), extra: String(extra || '') };
    }
    // ── Borrados (2026-12-10) ── '' si el mensaje se ve; 'todos' si se borro para todos; 'yo' si lo borro solo quien mira
    function hiddenBy(m, uid) {
        const msg = m || {};
        if (msg.deleted) return 'todos';
        return uid && msg.hiddenFor && typeof msg.hiddenFor === 'object' && msg.hiddenFor[uid] ? 'yo' : '';
    }

    // ── Por que no llego un mensaje, en claro (pedido del usuario el 2026-12-10: "quiero saber por que no sale el mensaje") ──
    // Meta responde en ingles y con un codigo (su lista oficial de codigos de error). errorInfo(m) devuelve null si el mensaje no fallo o
    // { code (o 0), text (el motivo en espanol), detail (lo que dijo WhatsApp, para soporte), known (si se reconocio el motivo) }.
    const META_ERRORS = {
        131049: 'Meta no lo entregó. Fuera de las 24 horas del vecino, lo escrito sale como un mensaje oficial de tipo «Marketing», y Meta no entrega ese tipo a los números de Estados Unidos (+1) ni a quien ya recibió muchas promociones. No es un bloqueo del número del condominio.',
        131026: 'No se pudo entregar: ese número no tiene WhatsApp, no ha aceptado los términos nuevos de WhatsApp o usa una versión muy antigua. Revise el teléfono en la ficha del residente.',
        131047: 'Pasaron más de 24 horas desde el último mensaje del vecino: solo se le puede escribir con un mensaje oficial (plantilla).',
        131050: 'El vecino pidió en su WhatsApp no recibir mensajes de promoción de este número.',
        131048: 'Meta limitó por un rato los envíos de este número (muchos mensajes seguidos). Intente más tarde.',
        131056: 'Se enviaron demasiados mensajes seguidos a este mismo número. Espere unos minutos y vuelva a enviarlo.',
        130429: 'Se enviaron demasiados mensajes a la vez. Espere un momento y vuelva a enviarlo.',
        130472: 'Meta no lo entregó: ese número está en una prueba de Meta que limita los mensajes de promoción.',
        131042: 'Meta no lo envió por un problema con el método de pago de la cuenta de WhatsApp del sistema.',
        131031: 'La cuenta de WhatsApp del sistema está restringida por Meta.',
        131045: 'El número de WhatsApp del sistema no está bien registrado en Meta.',
        133010: 'El número de WhatsApp del sistema no está registrado en Meta.',
        131057: 'La cuenta de WhatsApp del sistema está en mantenimiento. Intente más tarde.',
        131051: 'WhatsApp no acepta ese tipo de mensaje.',
        131053: 'WhatsApp no pudo subir el archivo. Pruebe con otro formato o con un archivo más liviano.',
        132000: 'El mensaje oficial (plantilla) no coincide con el aprobado por Meta.',
        132001: 'El mensaje oficial (plantilla) no está aprobado por Meta en ese idioma.',
        132015: 'Meta pausó el mensaje oficial (plantilla) por baja calidad.',
        132016: 'Meta desactivó el mensaje oficial (plantilla) por baja calidad.',
        131000: 'WhatsApp tuvo un error y no lo envió. Vuelva a enviarlo.'
    };
    // El codigo: el que guardo el servidor, el de "Meta (131026): ..." (un rechazo al enviar) o el que se reconoce por su texto
    function errorCodeOf(m) {
        const direct = Number(m && m.errorCode);
        if (Number.isInteger(direct) && direct > 0) return direct;
        const raw = String((m && m.error) || '');
        const inText = raw.match(/^Meta \((\d{3,7})\)/);
        if (inText) return Number(inText[1]);
        if (/healthy ecosystem engagement/i.test(raw)) return 131049;
        if (/^Message undeliverable/i.test(raw)) return 131026;
        if (/^Re-engagement message/i.test(raw)) return 131047;
        return 0;
    }
    function errorInfo(m) {
        const msg = m || {};
        if (msg.ack !== 'failed') return null;
        const detail = String(msg.error || '');
        const code = errorCodeOf(msg);
        const known = Object.prototype.hasOwnProperty.call(META_ERRORS, code);
        let text = known ? META_ERRORS[code] : (detail || 'WhatsApp no lo aceptó.');
        if (code === 131049) {
            const retry = msg.retry || null;
            text += retry && retry.status === 'fallo'
                ? ' Se intentó reenviar como aviso general y tampoco salió' + (retry.sendError ? ' (' + retry.sendError + ')' : '') + '.'
                : ' Vuelva a escribirlo: ahora el sistema lo envía como aviso general, que sí llega.';
        }
        return { code, text, detail: known ? detail + (code ? ' (código ' + code + ')' : '') : '', known };
    }

    // Los mensajes que coinciden con lo escrito (palabras en cualquier orden, cada una el principio de una palabra del mensaje; si
    // ninguno coincide asi, la parte escrita en cualquier lugar, desde 3 letras). Primero los que traen la FRASE tal cual (dos o mas
    // palabras seguidas), despues el resto; dentro de cada grupo, del mas nuevo al mas viejo. Menos de 2 letras o cifras: nada.
    // entries: [{ chat, messages }] -> { results: [{ chat, message, shown, extra, phrase }], tokens }
    // opts.uid: quien busca (no salen los mensajes borrados para todos ni los que esa persona borro solo para ella)
    function searchMessages(entries, text, B, opts) {
        const q = B.query(text);
        const joined = q.tokens.join(' ');
        if (joined.replace(/ /g, '').length < 2) return { results: [], tokens: q.tokens };
        const uid = String((opts && opts.uid) || '');
        const all = [];
        (entries || []).forEach((e) => (e && e.messages || []).forEach((m) => {
            if (!m || m.duplicateOf || m.placeholder || hiddenBy(m, uid)) return;
            const t = messageText(m);
            if (t.shown || t.extra) all.push({ chat: e.chat, message: m, shown: t.shown, extra: t.extra });
        }));
        const run = (loose) => all.map((x) => {
            if (!B.score(q, [x.shown, x.extra], loose)) return null;
            const folded = ` ${B.fold(`${x.shown} ${x.extra}`).replace(/ +/g, ' ')}`;
            return { ...x, phrase: q.tokens.length > 1 && folded.includes(` ${joined}`) };
        }).filter(Boolean);
        let results = run(false);
        if (!results.length) results = run(true);
        results.sort((a, b) => (Number(b.phrase) - Number(a.phrase)) || String(b.message.at || '').localeCompare(String(a.message.at || '')));
        return { results, tokens: q.tokens };
    }
    // Un pedazo del texto alrededor de lo que se busco (como mucho `width` letras, con "…" donde se corta)
    function snippet(text, search, B, width) {
        const max = width || 110;
        const src = String(text == null ? '' : text).normalize('NFC').replace(/\s+/g, ' ').trim();
        if (src.length <= max) return src;
        const folded = B.fold(src);
        let at = -1;
        B.query(search).tokens.forEach((t) => { const i = folded.indexOf(t); if (i >= 0 && (at < 0 || i < at)) at = i; });
        if (at < 0) return `${src.slice(0, max - 1).trim()}…`;
        let start = Math.max(0, at - 35);
        const end = Math.min(src.length, start + max);
        if (end - start < max) start = Math.max(0, end - max);
        return `${start > 0 ? '…' : ''}${src.slice(start, end).trim()}${end < src.length ? '…' : ''}`;
    }

    return { start, searchMessages, snippet, messageText, hiddenBy, errorInfo, errorCodeOf, META_ERRORS };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SisdelFinanzasChats;
