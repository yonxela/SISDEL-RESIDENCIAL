// ═══════════════════════════════════════════════════════════════
// SISDEL Comunities - Cloud Functions
// ═══════════════════════════════════════════════════════════════
const { setGlobalOptions } = require('firebase-functions/v2');

// Las funciones corren con la cuenta de servicio de Firebase Admin: ya tiene permiso
// para leer Firestore y para firmar los tokens de login, sin tocar permisos del proyecto.
const PROJECT_ID = process.env.GCLOUD_PROJECT || 'sisdel-datacenter';

setGlobalOptions({
    region: 'us-central1',
    maxInstances: 10,
    serviceAccount: `firebase-adminsdk-fbsvc@${PROJECT_ID}.iam.gserviceaccount.com`
});

const { login, verifyAccessCode, confirmOwnCode } = require('./src/auth');
// Ingreso facil: entrar con el Face ID, la huella o el PIN del telefono (o, el vecino sin nada de eso, con la clave recordada)
const { easyLogin } = require('./src/ingreso-facil');
const { deleteCondominio, renameCondominio, renameAdmin } = require('./src/condominios');
// Bancos: cambiar la cuenta favorita con el codigo del administrador (src/bancos.js)
const { setFavoriteBank } = require('./src/bancos');
const { anprWebhook } = require('./src/anpr/webhook');
const { startReminderCampaign, stageReminderFiles, controlReminderCampaign, sendReminderTest, sendReminderOne, sendAccessCode, checkWhatsAppConnection, reconcileReminderCampaign, resendReminderCampaign, processReminderQueue } = require('./src/recordatorios');
// Chat de WhatsApp con los residentes (src/whatsapp-chat.js): aviso de UltraMsg y funciones de OIKOS
const { whatsappWebhook, sendChatMessage, markChatRead, loadChatHistory, loadChatMedia, deleteChatMessage } = require('./src/whatsapp-chat');
const { onFinanceMovement, onFinanceSettings, dailyFinance } = require('./src/finanzas');
const { onPanicCreated, dailyRondas } = require('./src/rondas');
// QR de panico por vecino (panico.html): vincular el telefono con su codigo y enviar la alerta; la oficina entrega la clave
// con el QR (se ve una sola vez) (src/panico-qr.js)
const { linkPanicDevice, panicDevice, panicCodeDelivery, panicCodeReveal } = require('./src/panico-qr');
// Audio de doble via entre la garita y el vecino que pidio ayuda (src/panico-audio.js)
const { panicAudio } = require('./src/panico-audio');
// Configuracion > Boton de panico: mensaje de prueba a los telefonos de la garita y la PNC (src/panico-config.js)
const { testPanicNotice } = require('./src/panico-config');
// Avisos en el celular (notificaciones push): registrar el telefono del vecino y avisarle cada mensaje de la administracion
// aunque tenga garita.app cerrado; Finanzas manda a cada residente su mensaje por garita.app (src/avisos-push.js)
const { pushDevice, onMessagePush, residentMessages } = require('./src/avisos-push');
// Bitacora: rastro de cada cambio a usuarios, vehiculos y Sistema Financiero (ver src/bitacora.js)
const { auditUsers, auditVehicles, auditFinanceResidents, auditFinanceMovements, auditFinanceSettings, auditBankAccounts, auditBankMovements, auditBudgets, auditPanicConfig, auditVecinoConfig, auditOwnerMarbetes } = require('./src/bitacora');

// Facturacion electronica FEL con Digifact (facturar.html)
const { felSaveConfig, felSaveLogo, felTestConnection, felLookupNit, felIssue, felCancel } = require('./src/fel');

module.exports = {
    login, verifyAccessCode, confirmOwnCode, easyLogin, deleteCondominio, renameCondominio, renameAdmin, setFavoriteBank, anprWebhook,
    startReminderCampaign, stageReminderFiles, controlReminderCampaign, sendReminderTest, sendReminderOne, sendAccessCode, checkWhatsAppConnection, reconcileReminderCampaign, resendReminderCampaign, processReminderQueue,
    whatsappWebhook, sendChatMessage, markChatRead, loadChatHistory, loadChatMedia, deleteChatMessage,
    onFinanceMovement, onFinanceSettings, dailyFinance,
    onPanicCreated, dailyRondas, linkPanicDevice, panicDevice, panicCodeDelivery, panicCodeReveal, testPanicNotice, panicAudio,
    pushDevice, onMessagePush, residentMessages,
    auditUsers, auditVehicles, auditFinanceResidents, auditFinanceMovements, auditFinanceSettings, auditBankAccounts, auditBankMovements, auditBudgets, auditPanicConfig, auditVecinoConfig, auditOwnerMarbetes,
    felSaveConfig, felSaveLogo, felTestConnection, felLookupNit, felIssue, felCancel
};
