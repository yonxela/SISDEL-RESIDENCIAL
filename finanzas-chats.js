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
   ═══════════════════════════════════════════════════════════════ */

const SisdelFinanzasChats = (() => {
    const MAX_CHATS = 1000;
    const MAX_MESSAGES = 400;

    function start(condoId) {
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
            watchMessages, send, markRead, loadHistory, loadMedia,
            messageIndex, loadMessageIndex, searchMessages, snippet, messageText,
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
    // Los mensajes que coinciden con lo escrito (palabras en cualquier orden, cada una el principio de una palabra del mensaje; si
    // ninguno coincide asi, la parte escrita en cualquier lugar, desde 3 letras). Primero los que traen la FRASE tal cual (dos o mas
    // palabras seguidas), despues el resto; dentro de cada grupo, del mas nuevo al mas viejo. Menos de 2 letras o cifras: nada.
    // entries: [{ chat, messages }] -> { results: [{ chat, message, shown, extra, phrase }], tokens }
    function searchMessages(entries, text, B) {
        const q = B.query(text);
        const joined = q.tokens.join(' ');
        if (joined.replace(/ /g, '').length < 2) return { results: [], tokens: q.tokens };
        const all = [];
        (entries || []).forEach((e) => (e && e.messages || []).forEach((m) => {
            if (!m || m.duplicateOf || m.placeholder) return;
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

    return { start, searchMessages, snippet, messageText };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SisdelFinanzasChats;
