/* ═══════════════════════════════════════════════════════════════
   SISDEL - Catalogo de privilegios
   ───────────────────────────────────────────────────────────────
   Fuente unica de los privilegios que el administrador de cada condominio
   asigna por usuario. Se carga en el navegador (<script src="privilegios.js">)
   y en Node (functions/src/privilegios.js es una copia identica; la prueba
   scripts/test-privilegios.mjs falla si difieren).

   Modelo:
   - Cada rol trae unos privilegios por defecto (campo `roles` de las claves raiz).
     Esos son EXACTAMENTE los accesos que el rol tenia antes de existir este
     modulo: un usuario sin privilegios asignados no pierde ni gana nada.
   - Una clave raiz es un "paraguas" (por ejemplo finanzas.usar). Las acciones
     concretas de ese paraguas (finanzas.pagos.crear, ...) llevan `parent`: sin el
     paraguas no hay ninguna; con el paraguas vienen activas salvo que el
     administrador las quite. Asi quien ya tenia el privilegio amplio no pierde nada.
   - usuarios/{id}.privilegios guarda solo las diferencias:
     { clave: true } agrega un paraguas, { clave: false } quita un paraguas o una accion.
   - El rol `operador` no trae ninguno: es el personal "a la medida".
   - Las reglas de Firestore (firestore.rules, funciones pXxx generadas por
     scripts/generar-reglas-privilegios.mjs) leen ese mapa del documento del
     usuario, asi que aplica al instante y no depende del token.
   - `enforce`: 'reglas' = lo garantizan las reglas de Firestore o el servidor
     (aunque alguien use otra pagina o la consola); 'pantalla' = solo oculta o
     muestra botones y pestanas del navegador.
   ═══════════════════════════════════════════════════════════════ */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SisdelPrivilegios = factory();
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const ROLES = ['admin', 'policia', 'supervisor', 'auditor', 'vecino', 'operador'];

    const ROLE_LABELS = {
        master: 'Master', admin: 'Administrador', policia: 'Policía / Guardia', supervisor: 'Supervisor de rondas',
        auditor: 'Auditor', vecino: 'Vecino', operador: 'Operador (privilegios a la medida)'
    };

    // Cada clave: label (lo que ve el administrador), description, sub (subgrupo de la tarjeta), roles (quienes la tienen
    // por defecto: solo las claves raiz), parent (paraguas), requires (otras claves que necesita), sensitive (poder amplio:
    // asignar con cuidado), onlyRoles (solo ciertos roles pueden tenerla), enforce ('reglas' o 'pantalla').
    // Los padres van siempre antes que sus hijos (la tarjeta de gerente, con `handPicked`, se procesa al final: ver ITEMS).
    const GROUPS = [
        // ── Privilegios de gerente (pedido del dueno, 2026-11-18) ──
        // Lo que cambia lo que debe un residente o su historial: eliminar y finiquitar residentes, cambiarles el nombre, modificar
        // sus saldos (cargos, cuotas por mes, anular cargos), cambiar la fecha de un pago, anular pagos y egresos, ver las claves
        // y eliminar usuarios. Va PRIMERO en la pantalla. Solo lo tiene el usuario al que se le marca aqui, uno por uno: el
        // administrador lo trae (y se le puede quitar); a cualquier otro rol no se lo dan el paraguas, "Marcar todos" ni las
        // plantillas (`handPicked`: las acciones llevan autoRoles ['admin'] u optIn, y los paraguas se marcan a mano para
        // cualquier rol que no los traiga). Las reglas de Firestore los exigen todos (menos el reporte de descuentos de mora,
        // que es de pantalla: los datos los protege finanzas.ver).
        {
            id: 'gerente', title: 'Privilegios de gerente', handPicked: true,
            note: 'Solo los tiene el usuario al que se le marquen aquí, uno por uno: no los dan el acceso al Sistema Financiero, "Marcar todos" ni las plantillas. El administrador los trae y se le pueden quitar.',
            items: [
                { key: 'finanzas.residentes_eliminar', sub: 'Residentes', parent: 'finanzas.usar', label: 'Eliminar residentes', description: 'Quitar del Sistema Financiero a un residente que no tiene movimientos.', requires: ['finanzas.residentes_ver'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },
                { key: 'finanzas.residentes_finiquitar', sub: 'Residentes', parent: 'finanzas.usar', label: 'Finiquitar y reactivar residentes', description: 'Cerrar la relación con un residente (deja de cobrársele) o reactivarlo.', requires: ['finanzas.residentes_ver'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },
                { key: 'usuarios.vecinos_nombre', sub: 'Residentes', parent: 'usuarios.editar', label: 'Cambiar el nombre de los residentes', description: 'Corregir o cambiar el nombre de un residente, en el Sistema Financiero, en la ficha del vecino o en Rondas. Sin este privilegio el nombre se ve pero no se cambia (al registrar un residente nuevo sí se escribe).', requires: ['usuarios.ver'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },

                { key: 'finanzas.saldos_modificar', sub: 'Saldos', parent: 'finanzas.usar', label: 'Modificar saldos de residentes', description: 'Todo lo que cambia lo que debe un residente fuera de sus pagos: cargos especiales y multas, cuotas por mes, anular cargos y cuotas y corregir cuotas duplicadas (cada uno se puede quitar abajo). Registrar pagos y la Cuota del mes de todos no lo necesitan.', requires: ['finanzas.residentes_ver'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },
                { key: 'finanzas.cargos_crear', sub: 'Saldos', parent: 'finanzas.saldos_modificar', label: 'Crear cargos especiales y multas', description: 'Un cargo a todos los residentes o a uno solo, con el concepto que se elija.', requires: ['finanzas.contabilidad_ver'], sensitive: true, enforce: 'reglas' },
                { key: 'finanzas.cargos_anular', sub: 'Saldos', parent: 'finanzas.saldos_modificar', label: 'Anular cargos y cuotas', description: 'Anular una cuota o un cargo especial desde el estado de cuenta.', requires: ['finanzas.residentes_estado'], sensitive: true, enforce: 'reglas' },
                // optIn (pedido del dueno, 2026-11-16): empieza apagado para todos, tambien para el administrador; solo lo
                // tiene quien lo tenga marcado en Configuracion (al administrador se lo marca el Master)
                { key: 'finanzas.cuotas_meses', sub: 'Saldos', parent: 'finanzas.saldos_modificar', label: 'Cargar cuotas por mes a un residente', description: 'Elegir los meses que se le cobran al crear o editar un residente ("Cargar cuotas por mes"). Empieza apagado: solo lo tiene a quien se le marque aquí.', requires: ['finanzas.residentes_editar'], enforce: 'reglas', optIn: true },
                { key: 'finanzas.cuotas_corregir', sub: 'Saldos', parent: 'finanzas.saldos_modificar', label: 'Corregir cuotas duplicadas', description: 'Anular en bloque las cuotas repetidas.', requires: ['finanzas.residentes_ver'], sensitive: true, enforce: 'reglas' },
                // Actualizar saldo (pedido del usuario el 2026-11-27: "agregar opcion actualizar saldo de residente, con su explicacion
                // porque, y que pida una imagen para respaldar, disponible para el administrador y para los usuarios a quien se le
                // asigne"): se marca a mano (autoRoles: el administrador lo trae) y no cuelga de "Modificar saldos", como el descuento
                // de mora, para darlo solo. Las reglas exigen el motivo, el respaldo y quien lo hizo (balanceAdjustOk)
                { key: 'finanzas.saldos_ajustar', sub: 'Saldos', parent: 'finanzas.usar', label: 'Actualización de saldo de un residente', description: 'La opción «Actualización de saldo» del menú de cada residente y del estado de cuenta: escribir el saldo correcto (o cuánto sube o baja lo que debe), con el motivo y al menos una imagen de respaldo. No registra dinero; cada cambio queda con quién lo hizo, su motivo y su respaldo, y se puede anular.', requires: ['finanzas.residentes_estado'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },
                // Reporte gerencial: correccion de saldos (pedido del usuario el 2026-12-22: "disponible solo para el administrador general del
                // sistema y para usuarios a quienes se les habilite o deshabilite el privilegio"): se marca a mano (autoRoles: el administrador
                // lo trae y se le puede quitar). Es de pantalla: las correcciones son movimientos que lee quien lee Finanzas
                { key: 'finanzas.reportes_correcciones', sub: 'Saldos', parent: 'finanzas.usar', label: 'Reporte gerencial: corrección de saldos', description: 'Reportes > Gerencial > Corrección de saldos: cada actualización de saldo (y, si se elige, cada descuento de mora) con su fecha, el usuario que la hizo, el lote, el monto anterior, el monto ajustado, la diferencia, el motivo, el respaldo y si se anuló; por período, usuario o búsqueda, con gráfica, Imprimir, PDF, Excel y WhatsApp (sacarlo pide «Exportar e imprimir»).', requires: ['finanzas.ver', 'finanzas.reportes_exportar'], sensitive: true, enforce: 'pantalla', autoRoles: ['admin'] },

                { key: 'finanzas.pagos_fecha', sub: 'Pagos y egresos', parent: 'finanzas.usar', label: 'Cambiar la fecha de un pago al registrarlo', description: 'Registrar un pago con una fecha anterior a hoy (por ejemplo, una boleta de días atrás); la fecha cuenta para la mora. Sin este privilegio el pago queda con la fecha y la hora en que se registra.', requires: ['finanzas.pagos_registrar'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },
                { key: 'finanzas.pagos_anular', sub: 'Pagos y egresos', parent: 'finanzas.usar', label: 'Anular ingresos (pagos)', description: 'Anular un pago registrado por error (Contabilidad > Anular, o desde su detalle). El residente vuelve a deber ese monto y, si entró a una cuenta de Bancos, se quita de ella. Queda con su motivo y quién lo anuló; nunca se borra.', requires: ['finanzas.contabilidad_ver'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },
                // Corregir a que se aplico un pago (2026-12-11, pedido del usuario con Mario Diaz de Delco II: un pago "de noviembre"
                // se aplico a octubre y uno "de marbetes" a una cuota). Las reglas solo dejan cambiar el reparto (alloc, allocTo) y el
                // rastro allocFix (lista que solo crece, con quien, cuando y por que)
                { key: 'finanzas.pagos_aplicar', sub: 'Pagos y egresos', parent: 'finanzas.usar', label: 'Corregir a qué se aplicó un pago', description: 'En el detalle de un pago: «Corregir a qué se aplicó», marcar los meses o cargos a los que corresponde (por ejemplo, un pago de noviembre que se aplicó a octubre porque debía octubre). El monto, el residente, la fecha y el comprobante no cambian; queda el motivo, quién lo corrigió y cómo estaba antes.', requires: ['finanzas.contabilidad_ver', 'finanzas.residentes_estado'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },
                { key: 'finanzas.egresos_anular', sub: 'Pagos y egresos', parent: 'finanzas.usar', label: 'Anular egresos (gastos)', description: 'Anular un gasto registrado por error (Contabilidad > Anular, o desde su detalle). Si salió de una cuenta de Bancos, se devuelve a ella. Queda con su motivo y quién lo anuló; nunca se borra.', requires: ['finanzas.contabilidad_ver'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },

                // Descontar mora (pedido del dueno, 2026-11-18): la pestana Descontar mora del Ingreso y su reporte. Cada uno se marca
                // a mano (autoRoles: el administrador los trae); no cuelgan de "Modificar saldos" para que se den uno por uno
                { key: 'finanzas.mora_descontar', sub: 'Mora', parent: 'finanzas.usar', label: 'Descontar mora a un residente', description: 'La pestaña Descontar mora del Ingreso: quitar la mora de los meses que se marquen, o escribir un total que se descuenta de los meses más recientes con mora. Baja lo que debe el residente sin registrar dinero; cada descuento queda con su motivo y quién lo hizo, y se puede anular.', requires: ['finanzas.pagos_registrar', 'finanzas.residentes_estado'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },
                { key: 'finanzas.reportes_descuentos', sub: 'Mora', parent: 'finanzas.usar', label: 'Reporte de descuentos de mora', description: 'Cada descuento de mora: fecha, residente, meses, mora descontada, saldo antes y después, motivo y quién lo hizo, con gráfica, Imprimir, PDF, Excel y WhatsApp.', requires: ['finanzas.ver'], sensitive: true, enforce: 'pantalla', autoRoles: ['admin'] },

                { key: 'usuarios.codigos', sub: 'Claves y usuarios', label: 'Ver y cambiar las claves de acceso', description: 'Ver y reemplazar la clave (código de acceso) de los vecinos, guardias, auditores y supervisores; también muestra la clave de cada residente, bajo su nombre, en la lista de Residentes del Sistema Financiero. Equivale a poder entrar como cualquiera de ellos; los de administradores y operadores solo con Asignar privilegios.', roles: ['admin'], requires: ['usuarios.ver'], sensitive: true, enforce: 'reglas' },
                { key: 'usuarios.eliminar', sub: 'Claves y usuarios', label: 'Eliminar usuarios', description: 'Borrar usuarios (también vecinos) con su código, vehículos y visitas desde el panel de administración (necesita poder ver las claves).', roles: ['admin'], requires: ['usuarios.ver', 'usuarios.codigos'], sensitive: true, enforce: 'reglas' }
            ]
        },
        {
            id: 'usuarios', title: 'Usuarios y vecinos', items: [
                { key: 'usuarios.panel', sub: 'Acceso', label: 'Entrar al panel de administración', description: 'Abre admin.html: lista de usuarios, estadísticas y mensajes.', roles: ['admin'], requires: ['usuarios.ver'], enforce: 'pantalla' },
                { key: 'usuarios.estadisticas', sub: 'Acceso', parent: 'usuarios.panel', label: 'Ver las estadísticas del panel', description: 'Usuarios, vecinos, morosos y visitas de hoy, en la parte de arriba del panel.', enforce: 'pantalla' },
                { key: 'usuarios.ver', sub: 'Ver', label: 'Ver usuarios y vecinos', description: 'Consultar la lista de vecinos y personal (sin códigos de acceso).', roles: ['admin', 'policia', 'supervisor', 'auditor'], enforce: 'reglas' },
                { key: 'usuarios.contacto', sub: 'Ver', parent: 'usuarios.ver', label: 'Ver teléfono y correo', description: 'Los datos de contacto de cada usuario en las listas y el detalle.', enforce: 'pantalla' },
                { key: 'usuarios.pagos_ver', sub: 'Ver', parent: 'usuarios.ver', label: 'Ver el estado de pago', description: 'Si un vecino está al día o moroso, y el recuento de morosos.', enforce: 'pantalla' },
                { key: 'usuarios.crear', sub: 'Crear', label: 'Crear usuarios', description: 'Registrar vecinos con su código de acceso. Crear guardias, auditores, supervisores, administradores y operadores exige además Asignar privilegios (los guardias también los crea quien tiene Registrar guardias).', roles: ['admin'], requires: ['usuarios.ver'], enforce: 'reglas' },
                { key: 'guardias.crear', sub: 'Crear', label: 'Registrar guardias', description: 'Crear guardias (solo ese rol) y ver el código de acceso de los guardias; con él se puede entrar como cualquier guardia.', roles: ['admin', 'supervisor'], requires: ['usuarios.ver'], sensitive: true, enforce: 'reglas' },
                { key: 'usuarios.editar', sub: 'Editar', label: 'Editar usuarios', description: 'Cambiar nombre, casa, teléfono y cargo de un usuario.', roles: ['admin'], requires: ['usuarios.ver'], enforce: 'reglas' },
                { key: 'usuarios.estado', sub: 'Editar', parent: 'usuarios.editar', label: 'Activar o desactivar usuarios', description: 'Un usuario desactivado no puede entrar hasta que se vuelva a activar.', sensitive: true, enforce: 'reglas' },
                { key: 'usuarios.pago', sub: 'Editar', parent: 'usuarios.editar', label: 'Cambiar el estado de pago', description: 'Marcar a un vecino como moroso o al día a mano (con la mora automática lo calcula el Sistema Financiero).', sensitive: true, enforce: 'reglas' },
                { key: 'usuarios.ficha', sub: 'Editar', parent: 'usuarios.editar', label: 'Botón Editar de la ficha del vecino', description: 'La ventana del vecino se abre en solo lectura y este botón la desbloquea. Además deja ver y cambiar los datos del propietario (nombre, NIT, dirección, DPI y observaciones) aunque no use el Sistema Financiero. El agua, el cobro y las cuotas siguen pidiendo sus privilegios del Sistema Financiero.', sensitive: true, enforce: 'reglas' },
                { key: 'usuarios.actualizaciones', sub: 'Editar', parent: 'usuarios.editar', label: 'Revisar y aplicar la actualización de datos de los vecinos', description: 'Los vecinos confirman o corrigen su lote, teléfono, correo, NIT y DPI en su portal; esos datos quedan en una lista y no cambian la base hasta que la administración los revisa y los aplica con su propia clave. Al aplicarlos se cambia el lote, el teléfono y el correo del vecino y los datos de su ficha (NIT, DPI, propietario y dirección).', requires: ['usuarios.ver', 'usuarios.ficha'], sensitive: true, enforce: 'reglas' },
                { key: 'usuarios.emergencia', sub: 'Editar', parent: 'usuarios.editar', label: 'Editar contactos de emergencia de vecinos', description: 'Los familiares a quienes avisa el botón de pánico de un vecino.', enforce: 'reglas' },
                // Ver y cambiar codigos y eliminar usuarios estan en la tarjeta "Privilegios de gerente" (al final de GROUPS)
                { key: 'usuarios.privilegios', sub: 'Privilegios', label: 'Asignar privilegios', description: 'Cambiar los privilegios de otros usuarios y crear, editar o eliminar administradores y operadores. Equivale a control total del condominio: darlo solo a administradores de confianza. Solo puede tenerlo un administrador o un operador.', roles: ['admin'], onlyRoles: ['admin', 'operador'], requires: ['usuarios.ver', 'usuarios.editar'], sensitive: true, enforce: 'reglas' },
                { key: 'plantillas.gestionar', sub: 'Privilegios', parent: 'usuarios.privilegios', label: 'Crear, editar y borrar plantillas', description: 'Las plantillas de privilegios propias del condominio (las del sistema no se pueden cambiar).', enforce: 'reglas' }
            ]
        },
        {
            id: 'mensajes', title: 'Mensajes', items: [
                { key: 'mensajes.recibir', sub: 'Recibir', label: 'Recibir mensajes', description: 'Leer los avisos que la administración manda a su grupo y marcarlos como leídos.', roles: ['admin', 'policia', 'supervisor', 'auditor', 'vecino', 'operador'], enforce: 'reglas' },
                { key: 'mensajes.enviar', sub: 'Enviar', label: 'Enviar mensajes', description: 'Escribir avisos para vecinos y guardias en Administración > Mensajes. El botón «Mensajes masivos» de Finanzas es otro privilegio: «Mensajes masivos a los residentes».', roles: ['admin'], enforce: 'reglas' },
                { key: 'mensajes.eliminar', sub: 'Enviar', parent: 'mensajes.enviar', label: 'Borrar mensajes enviados', description: 'Quitar un aviso ya enviado.', enforce: 'reglas' },
                { key: 'mensajes.historial', sub: 'Historial', label: 'Ver todos los mensajes', description: 'Leer los mensajes enviados a cualquier grupo, no solo los propios.', roles: ['admin', 'auditor'], enforce: 'reglas' }
            ]
        },
        {
            id: 'visitas', title: 'Visitas y vehículos', items: [
                { key: 'visitas.ver', sub: 'Ver', label: 'Ver visitas', description: 'Consultar las visitas de todos los vecinos.', roles: ['admin', 'policia', 'auditor'], enforce: 'reglas' },
                { key: 'vehiculos.ver', sub: 'Ver', parent: 'visitas.ver', label: 'Ver vehículos', description: 'Consultar las placas y marbetes de todos los vecinos.', enforce: 'reglas' },
                { key: 'visitas.gestionar', sub: 'Administrar', label: 'Administrar visitas y vehículos', description: 'Acceso a crear, editar y borrar visitas y vehículos de cualquier vecino.', roles: ['admin'], requires: ['visitas.ver', 'vehiculos.ver'], enforce: 'reglas' },
                { key: 'visitas.crear', sub: 'Administrar', parent: 'visitas.gestionar', label: 'Crear visitas', description: 'Registrar una visita a nombre de cualquier vecino.', enforce: 'reglas' },
                { key: 'visitas.editar', sub: 'Administrar', parent: 'visitas.gestionar', label: 'Editar visitas', description: 'Cambiar los datos de una visita.', enforce: 'reglas' },
                { key: 'visitas.eliminar', sub: 'Administrar', parent: 'visitas.gestionar', label: 'Borrar visitas', description: 'Quitar visitas del registro.', sensitive: true, enforce: 'reglas' },
                { key: 'vehiculos.crear', sub: 'Administrar', parent: 'visitas.gestionar', label: 'Registrar vehículos', description: 'Agregar placas a un vecino, al crearlo o después.', enforce: 'reglas' },
                { key: 'vehiculos.editar', sub: 'Administrar', parent: 'visitas.gestionar', label: 'Editar vehículos', description: 'Cambiar los datos de un vehículo.', enforce: 'reglas' },
                { key: 'vehiculos.eliminar', sub: 'Administrar', parent: 'visitas.gestionar', label: 'Quitar vehículos', description: 'Borrar placas de un vecino.', sensitive: true, enforce: 'reglas' },
                { key: 'garita.historial_borrar', sub: 'Administrar', parent: 'visitas.gestionar', label: 'Borrar el historial de la cámara', description: 'Quitar lecturas del historial de accesos de la cámara.', sensitive: true, enforce: 'reglas' }
            ]
        },
        {
            id: 'garita', title: 'Garita y cámara', items: [
                { key: 'garita.operar', sub: 'Operar la garita', label: 'Operar la garita', description: 'Abre garita.html: verificar vecinos y registrar ingresos.', roles: ['admin', 'policia'], requires: ['usuarios.ver', 'visitas.ver', 'vehiculos.ver'], enforce: 'pantalla' },
                { key: 'garita.escanear', sub: 'Operar la garita', parent: 'garita.operar', label: 'Usar el escáner QR', description: 'Abrir la cámara del dispositivo para leer códigos QR de visitas y marbetes.', enforce: 'pantalla' },
                { key: 'garita.verificar', sub: 'Operar la garita', parent: 'garita.operar', label: 'Verificar un código a mano', description: 'Escribir el código de acceso, la placa o el QR para validar a una persona (lo valida el servidor).', enforce: 'reglas' },
                { key: 'garita.ingreso', sub: 'Operar la garita', parent: 'garita.operar', label: 'Registrar ingresos', description: 'Confirmar el ingreso de una visita, un vehículo o un residente.', enforce: 'reglas' },
                { key: 'garita.salida', sub: 'Operar la garita', parent: 'garita.operar', label: 'Registrar salidas', description: 'Confirmar la salida de una visita, un vehículo o un residente.', enforce: 'reglas' },
                { key: 'garita.visitas_dia', sub: 'Operar la garita', parent: 'garita.operar', label: 'Ver las visitas del día', description: 'La lista de visitas esperadas hoy, con su botón Validar.', enforce: 'pantalla' },
                { key: 'garita.lector', sub: 'Operar la garita', parent: 'garita.operar', label: 'Usar el escáner manual (lector de pistola)', description: 'Leer marbetes, pases de visita y claves con un lector de códigos USB, sin tocar la pantalla: muestra el marbete y registra el ingreso solo.', enforce: 'pantalla' },
                { key: 'garita.configurar', sub: 'Operar la garita', parent: 'garita.operar', label: 'Configurar la Central de Monitoreo', description: 'El botón Configuración de la Central de Monitoreo (garita.html): escáner manual, tiempo del marbete en pantalla, sonido, pantalla completa y la sirena de esta computadora (se guarda en la computadora de la garita).', enforce: 'pantalla' },
                { key: 'garita.camara', sub: 'Cámara de placas', label: 'Ver el historial de la cámara', description: 'Consultar los accesos y lecturas de la cámara de placas.', roles: ['admin', 'policia', 'auditor'], enforce: 'reglas' },
                { key: 'garita.vivo', sub: 'Cámara de placas', parent: 'garita.camara', label: 'Recibir avisos en vivo de la cámara', description: 'Aviso y pantalla grande cada vez que la cámara lee una placa.', enforce: 'pantalla' },
                { key: 'garita.historial', sub: 'Cámara de placas', parent: 'garita.camara', label: 'Ver el historial de accesos del día', description: 'Los últimos ingresos del día en la garita.', enforce: 'pantalla' }
            ]
        },
        {
            id: 'vecino', title: 'Panel del vecino', items: [
                { key: 'vecino.visitas', sub: 'Visitas', label: 'Crear pases de visita', description: 'El vecino genera y cancela los pases de sus visitas.', roles: ['vecino'], enforce: 'reglas' },
                { key: 'vecino.temporal', sub: 'Visitas', parent: 'vecino.visitas', label: 'Crear accesos temporales', description: 'Un pase válido por varios días para un invitado.', enforce: 'reglas' },
                { key: 'vecino.compartir', sub: 'Visitas', parent: 'vecino.visitas', label: 'Compartir y descargar el pase', description: 'Enviar el pase por WhatsApp o descargarlo como imagen.', enforce: 'pantalla' },
                { key: 'vecino.historial', sub: 'Visitas', label: 'Ver sus visitas recientes', description: 'La lista de sus visitas y su estado.', roles: ['vecino'], enforce: 'reglas' },
                { key: 'vecino.vehiculos', sub: 'Vehículos', label: 'Registrar sus vehículos', description: 'El vecino registra sus vehículos.', roles: ['vecino'], enforce: 'reglas' },
                { key: 'vecino.vehiculos_quitar', sub: 'Vehículos', parent: 'vecino.vehiculos', label: 'Quitar sus vehículos', description: 'El vecino borra un vehículo registrado.', enforce: 'reglas' },
                { key: 'vecino.marbete', sub: 'Vehículos', parent: 'vecino.vehiculos', label: 'Ver y descargar su marbete', description: 'El pase vehicular con su código QR.', enforce: 'pantalla' },
                { key: 'vecino.ficha', sub: 'Mis datos', label: 'Ver y editar su ficha', description: 'En su panel, el vecino ve su ficha (casa, fase, contacto, propietario y agua del lote) y con el botón Editar cambia su teléfono, su correo y los datos del propietario (nombre, NIT, dirección y DPI). No cambia su nombre, su casa, el agua ni lo que se le cobra.', roles: ['vecino'], enforce: 'reglas' },
                { key: 'vecino.contactos', sub: 'Emergencia', label: 'Editar sus contactos de emergencia', description: 'Los familiares a quienes avisa su botón de pánico.', roles: ['vecino'], enforce: 'reglas' },
                { key: 'panico.activar', sub: 'Emergencia', label: 'Usar el botón de pánico', description: 'Enviar una alerta de pánico a la garita y a la administración.', roles: ['vecino', 'policia', 'supervisor'], enforce: 'reglas' },
                { key: 'panico.cancelar', sub: 'Emergencia', parent: 'panico.activar', label: 'Cancelar su alerta', description: 'El vecino anula su alerta de pánico mientras siga activa.', enforce: 'reglas' },
                // Pedido del usuario el 2026-11-24: encender o apagar, para TODOS los vecinos del condominio, lo que el vecino hace al entrar
                // con su clave (su marbete y los pases de sus visitas). Configuracion > Panel del vecino (vecino-config-ui.js)
                { key: 'vecino.configurar', sub: 'Configurar (para todos los vecinos)', label: 'Encender o apagar el marbete y los pases de visita del vecino', description: 'Configuración > Panel del vecino: decide, para todos los vecinos del condominio, si al entrar con su clave pueden ver y descargar el marbete de sus vehículos y si pueden generar pases de visita (y accesos temporales). Apagado vale aunque el vecino tenga el privilegio. También fija los límites de los pases (máximo de acompañantes por pase y pases por día para cada vecino), en Finanzas > Configuración. Solo un administrador o un operador puede tenerlo.', roles: ['admin'], onlyRoles: ['admin', 'operador'], sensitive: true, enforce: 'reglas' }
            ]
        },
        {
            id: 'panico', title: 'Alertas de pánico', items: [
                { key: 'panico.ver', sub: 'Ver', label: 'Ver alertas de pánico', description: 'Ver las alertas activas y su historial.', roles: ['admin', 'policia', 'supervisor', 'auditor'], enforce: 'reglas' },
                { key: 'panico.contactos', sub: 'Ver', parent: 'panico.ver', label: 'Ver los contactos de emergencia', description: 'Los familiares registrados por los vecinos.', enforce: 'reglas' },
                { key: 'panico.avisos', sub: 'Ver', parent: 'panico.ver', label: 'Recibir avisos y sirena', description: 'La barra roja y el sonido cuando llega una alerta nueva.', enforce: 'pantalla' },
                { key: 'panico.atender', sub: 'Atender', label: 'Atender alertas de pánico', description: 'Marcar las alertas como atendidas.', roles: ['admin', 'policia', 'supervisor'], requires: ['panico.ver'], enforce: 'reglas' },
                { key: 'panico.resolver', sub: 'Atender', parent: 'panico.atender', label: 'Resolver alertas de pánico', description: 'Cerrar una alerta con sus notas.', enforce: 'reglas' },
                { key: 'panico.configurar', sub: 'Configurar', label: 'Configurar el botón de pánico', description: 'Configuración > Botón de pánico: los teléfonos de la garita y de la PNC que reciben cada alerta, el título y las indicaciones de su aviso, lo que se les dice a los familiares y la firma; y enviarles un mensaje de prueba. El interruptor «Vecinos usarán botón de pánico» de esa pestaña pide además «Activar o apagar el botón de pánico de los vecinos».', roles: ['admin'], sensitive: true, enforce: 'reglas' }
            ]
        },
        {
            id: 'finanzas', title: 'Sistema Financiero (OIKOS)', items: [
                { key: 'finanzas.ver', sub: 'Acceso', label: 'Leer datos financieros', description: 'Leer cuotas, cargos, pagos y egresos (solo lectura). Las reglas dejan leer los datos a quien lo tiene; qué pantallas ve en OIKOS lo decide cada privilegio de abajo.', roles: ['admin', 'auditor'], enforce: 'reglas' },
                { key: 'finanzas.usar', sub: 'Acceso', label: 'Usar el Sistema Financiero', description: 'Abre finanzas.html. Con él vienen todas las pantallas y acciones de abajo; se pueden quitar una por una. Para registrar residentes nuevos o cambiar sus datos desde ahí también necesita Crear usuarios y Editar usuarios.', roles: ['admin'], requires: ['finanzas.ver', 'usuarios.ver'], sensitive: true, enforce: 'reglas' },

                { key: 'finanzas.tablero_ver', sub: 'Tablero', parent: 'finanzas.usar', label: 'Ver el tablero', description: 'Saldo en caja, total de ingresos y gastos, gráfica de tendencia y alerta de residentes en mora.', requires: ['finanzas.ver'], enforce: 'pantalla' },

                { key: 'finanzas.residentes_ver', sub: 'Residentes', parent: 'finanzas.usar', label: 'Ver residentes', description: 'La lista de residentes con su saldo y mora, y el buscador.', requires: ['finanzas.ver'], enforce: 'pantalla' },
                { key: 'finanzas.residentes_datos', sub: 'Residentes', parent: 'finanzas.usar', label: 'Ver DPI, lote y observaciones', description: 'Las columnas y campos de datos personales del residente (el DPI viaja con los datos financieros: esto solo lo oculta en pantalla).', requires: ['finanzas.residentes_ver'], sensitive: true, enforce: 'pantalla' },
                { key: 'finanzas.residentes_estado', sub: 'Residentes', parent: 'finanzas.usar', label: 'Ver estado de cuenta y detalle de movimientos', description: 'Abrir el estado de cuenta de un residente y el detalle de cada movimiento.', requires: ['finanzas.residentes_ver'], enforce: 'pantalla' },
                { key: 'finanzas.residentes_crear', sub: 'Residentes', parent: 'finanzas.usar', label: 'Registrar residentes nuevos', description: 'Crea también al vecino en SISDEL con su código de acceso (que se muestra al guardar): equivale a poder entrar como ese vecino.', requires: ['finanzas.residentes_ver', 'usuarios.crear'], sensitive: true, enforce: 'reglas' },
                { key: 'finanzas.residentes_editar', sub: 'Residentes', parent: 'finanzas.usar', label: 'Editar residentes (edición total)', description: 'Cambiar todos los datos del residente en el Sistema Financiero: teléfono, correo, fase, lote, tipo de propiedad, Airbnb, datos del propietario (nombre, NIT, dirección, DPI y observaciones) y el agua del lote (el nombre pide además «Cambiar el nombre de los residentes»). Para que alguien solo corrija el NIT y el teléfono, quítele este y márquele «Editar residentes: solo NIT, teléfono, lote o casa y Airbnb».', requires: ['finanzas.residentes_ver', 'usuarios.editar'], enforce: 'reglas' },
                // Pedido del usuario el 2026-12-11: una edicion LIMITADA, por seguridad ("con esta segunda edicion el usuario solo podra editar si
                // es Airbnb, lote o casa, NIT y numero de telefono, no podra cambiar ninguno de los demas datos"). Empieza apagada para todos
                // (optIn): se marca a mano, usuario por usuario. Con la edicion total no hace falta. Lo exigen las reglas (finanzas_residentes y
                // el telefono del vecino en usuarios), finanzas-sync.js (residentNeeds) y la pantalla (finanzas-bloqueo.js)
                { key: 'finanzas.residentes_editar_limitado', sub: 'Residentes', parent: 'finanzas.usar', label: 'Editar residentes: solo NIT, teléfono, lote o casa y Airbnb', description: 'Edición limitada del residente, por seguridad: solo cambia su teléfono, si la propiedad es «Solo lote» o «Casa con lote», si la casa está en Airbnb (con su encargado) y el NIT. El nombre, el número de lote, la fase, el correo, los demás datos del propietario (nombre, dirección, DPI y observaciones) y el agua se ven pero no se cambian. Empieza apagado: solo lo tiene a quien se le marque aquí (con «Editar residentes (edición total)» no hace falta).', requires: ['finanzas.residentes_ver'], enforce: 'reglas', optIn: true },
                // Finiquitar y eliminar residentes estan en la tarjeta "Privilegios de gerente"
                { key: 'finanzas.residentes_contactar', sub: 'Residentes', parent: 'finanzas.usar', label: 'Mensajes masivos a los residentes', description: 'El botón «Mensajes masivos» de Residentes en Finanzas (y «Contactar» de cada residente): escribir a los residentes por WhatsApp, uno por uno o a todos desde el WhatsApp del condominio (lo envía el servidor, de a poco), o por garita.app (a cada uno en su campana de Mensajes). Viene con «Usar el Sistema Financiero»: para que alguien no lo tenga, desmárquelo aquí. No es «Enviar mensajes» de la tarjeta Mensajes.', requires: ['finanzas.residentes_ver'], enforce: 'reglas' },
                // Pedido del usuario el 2026-11-28 (plantilla PROGRAMA SEGURIDAD): "Generar codigo boton de panico" del menu de cada residente era del
                // privilegio de mensajes; ahora tiene el suyo para dar solo eso (quien ya tenia "Mensajes a los residentes" lo sigue viendo)
                { key: 'finanzas.residentes_panico', sub: 'Residentes', parent: 'finanzas.usar', label: 'Generar el código del botón de pánico', description: 'La opción «Generar código botón de pánico» del menú de cada residente: la tarjeta con su QR para imprimir, descargar en PDF, copiar el enlace o enviarlo por WhatsApp. No da acceso a los mensajes a los residentes (quien tiene «Mensajes a los residentes» también la ve). Entregar la clave con el QR pide además ver las claves de acceso.', requires: ['finanzas.residentes_ver'], enforce: 'pantalla' },
                // Marbete general del propietario (pedido del usuario el 2026-12-31): sin placas, para identificar al propietario en la garita.
                // Crear su codigo QR es crear una identificacion que la garita acepta: solo lo trae el administrador; a los demas se les marca
                { key: 'finanzas.marbete_general', sub: 'Residentes', parent: 'finanzas.usar', label: 'Marbete general del propietario', description: 'Generar, imprimir y enviar el marbete general de cada residente: no lleva placas y sirve para identificar al propietario en la garita (al leerlo solo se ve un nombre, un apellido y el lote). Está en «Marbete general» del menú de cada residente y en Mensajes masivos (para enviarlo por WhatsApp hace falta también «Mensajes masivos a los residentes»). Quien lo tiene crea los códigos del QR.', requires: ['finanzas.residentes_ver'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },

                // optIn (pedido del usuario el 2026-12-08: "eliminar boton Cuota del mes y mostrar solo a usuarios a quien se le autorice
                // ese privilegio"): empieza APAGADO para todos, tambien para el administrador; solo lo tiene a quien se le marque
                { key: 'finanzas.cuotas_mes', sub: 'Cuotas y cargos', parent: 'finanzas.usar', label: 'Cuota del mes: aplicarla a todos los residentes', description: 'El botón Cuota del mes de Residentes y la generación automática de cuotas: carga la cuota de un mes a todos los residentes. Con el cobro manual activado en Configuración, cada vez pide la clave de quien la aplica. Empieza apagado para todos, también para el administrador: solo lo tiene a quien se le marque aquí (al administrador se lo marca el Master).', requires: ['finanzas.residentes_ver'], sensitive: true, enforce: 'reglas', optIn: true },
                // Cargos y multas, cuotas por mes, anular cargos y corregir cuotas duplicadas cuelgan de "Modificar saldos de
                // residentes", en la tarjeta "Privilegios de gerente"

                { key: 'finanzas.contabilidad_ver', sub: 'Contabilidad', parent: 'finanzas.usar', label: 'Ver la contabilidad', description: 'La lista de pagos y egresos con sus filtros y detalle.', requires: ['finanzas.ver'], enforce: 'pantalla' },
                { key: 'finanzas.comprobantes', sub: 'Contabilidad', parent: 'finanzas.usar', label: 'Imprimir y descargar comprobantes', description: 'El comprobante de un ingreso o egreso y la imagen del documento adjunto.', requires: ['finanzas.contabilidad_ver'], enforce: 'pantalla' },

                { key: 'finanzas.pagos_registrar', sub: 'Pagos', parent: 'finanzas.usar', label: 'Registrar pagos', description: 'Registrar el pago de un residente, con su documento y observaciones.', requires: ['finanzas.contabilidad_ver'], enforce: 'reglas' },

                { key: 'finanzas.egresos_registrar', sub: 'Egresos', parent: 'finanzas.usar', label: 'Registrar egresos', description: 'Registrar un gasto del condominio, con su categoría y documento.', requires: ['finanzas.contabilidad_ver'], enforce: 'reglas' },
                // Cambiar la fecha de un pago y anular pagos y egresos estan en la tarjeta "Privilegios de gerente"

                { key: 'finanzas.reportes_ingresos', sub: 'Reportes', parent: 'finanzas.usar', label: 'Reporte de ingresos por período', description: 'Ingresos por mes con el detalle de cada uno.', requires: ['finanzas.ver'], enforce: 'pantalla' },
                { key: 'finanzas.reportes_morosos', sub: 'Reportes', parent: 'finanzas.usar', label: 'Reporte de morosos', description: 'Residentes en mora y meses adeudados, y las listas de al día y morosos.', requires: ['finanzas.ver'], enforce: 'pantalla' },
                // Pedido del usuario el 2026-11-30: el modulo de Presupuesto de MULTISYS, ANUAL y MENSUAL (ver 'Presupuesto' en CLAUDE.md)
                { key: 'finanzas.reportes_presupuesto', sub: 'Reportes', parent: 'finanzas.usar', label: 'Reporte de gastos contra el presupuesto', description: 'Por categoría, lo presupuestado, lo gastado, lo que queda y su semáforo, del mes o del año, con gráfica, Imprimir, PDF, Excel y WhatsApp.', requires: ['finanzas.presupuesto_ver'], enforce: 'pantalla' },
                { key: 'finanzas.reportes_gastos', sub: 'Reportes', parent: 'finanzas.usar', label: 'Reporte de gastos por categoría', description: 'En qué se gasta el dinero del condominio.', requires: ['finanzas.ver'], enforce: 'pantalla' },
                { key: 'finanzas.reportes_libro', sub: 'Reportes', parent: 'finanzas.usar', label: 'Estado de cuenta general', description: 'El libro cronológico de pagos y egresos con saldo acumulado.', requires: ['finanzas.ver'], enforce: 'pantalla' },
                { key: 'finanzas.reportes_resumen', sub: 'Reportes', parent: 'finanzas.usar', label: 'Reporte financiero mensual o por período', description: 'Ingresos netos, gastos y balance, con su resumen para WhatsApp.', requires: ['finanzas.contabilidad_ver'], enforce: 'pantalla' },
                { key: 'finanzas.reportes_marbetes', sub: 'Reportes', parent: 'finanzas.usar', label: 'Reporte de marbetes por fase', description: 'Los vehículos de los vecinos agrupados por fase (lote o casa, residente, placa, marca, color y código del marbete) para imprimir y entregar los marbetes, con sus calcomanías con código QR. Quien la usa también registra las placas de un vecino y le gestiona visitas (menú de cada residente: «Gestionar visita»), por eso marcarla marca también «Registrar vehículos» y «Crear visitas» (solo esas dos, sin editar ni borrar nada).', requires: ['finanzas.ver', 'vehiculos.ver', 'vehiculos.crear', 'visitas.crear'], sensitive: true, enforce: 'pantalla' },
                // Pedido del usuario el 2026-11-24: las visitas que autorizo cada vecino, con su ingreso y su salida (los pases los leen
                // las reglas con visitas.ver; este privilegio solo muestra el reporte en Finanzas > Reportes)
                { key: 'finanzas.reportes_visitas', sub: 'Reportes', parent: 'finanzas.usar', label: 'Reporte de visitas autorizadas por residente', description: 'Los pases de visita que autorizó cada vecino: fecha, hora, visitante, placa, tiempo autorizado, cuándo ingresó y cuándo salió del condominio; por vecino, fecha o visitante, con búsqueda por nombre o placa e Imprimir, PDF, Excel y WhatsApp.', requires: ['finanzas.ver', 'visitas.ver'], sensitive: true, enforce: 'pantalla' },
                { key: 'finanzas.reportes_exportar', sub: 'Reportes', parent: 'finanzas.usar', label: 'Exportar e imprimir', description: 'Descargar o imprimir reportes, estados de cuenta y listas en PDF o Excel: saca datos del sistema.', requires: ['finanzas.ver'], sensitive: true, enforce: 'pantalla' },

                { key: 'finanzas.bancos_ver', sub: 'Bancos', parent: 'finanzas.usar', label: 'Ver bancos', description: 'Las cuentas bancarias con su saldo y sus movimientos (el menú Bancos y el saldo en bancos del tablero). Los pagos y gastos que se registran entran solos a la cuenta favorita. Solo lo trae el administrador: a cualquier otro usuario hay que marcárselo.', requires: ['finanzas.ver'], autoRoles: ['admin'], enforce: 'pantalla' },
                { key: 'finanzas.bancos_cuentas', sub: 'Bancos', parent: 'finanzas.usar', label: 'Abrir y editar cuentas bancarias', description: 'Abrir una cuenta (banco, número, tipo, moneda y saldo de inicio), cambiar sus datos y corregir su saldo de inicio (con su motivo; queda en la bitácora). La cuenta favorita solo la cambia el administrador con su código.', requires: ['finanzas.bancos_ver'], autoRoles: ['admin'], sensitive: true, enforce: 'reglas' },
                { key: 'finanzas.bancos_movimientos', sub: 'Bancos', parent: 'finanzas.usar', label: 'Registrar movimientos bancarios', description: 'Depósitos, retiros, transferencias entre cuentas, cheques, comisiones, intereses y ajustes.', requires: ['finanzas.bancos_ver'], autoRoles: ['admin'], enforce: 'reglas' },
                { key: 'finanzas.bancos_anular', sub: 'Bancos', parent: 'finanzas.usar', label: 'Anular movimientos bancarios', description: 'Anular un movimiento registrado a mano (queda con su motivo; nunca se borra).', requires: ['finanzas.bancos_ver'], autoRoles: ['admin'], sensitive: true, enforce: 'reglas' },

                { key: 'finanzas.presupuesto_ver', sub: 'Presupuesto', parent: 'finanzas.usar', label: 'Ver el presupuesto', description: 'El presupuesto anual y el de cada mes por categoría de gasto, comparado con lo gastado y con su semáforo (verde, amarillo y rojo), y su tarjeta en el tablero.', requires: ['finanzas.ver'], enforce: 'pantalla' },
                { key: 'finanzas.presupuesto_editar', sub: 'Presupuesto', parent: 'finanzas.usar', label: 'Definir y cambiar el presupuesto', description: 'Escribir el presupuesto del año y el de cada mes por categoría, agregar líneas y copiar el año anterior. Cada cambio queda en la bitácora y nada se borra. Solo lo trae el administrador: a cualquier otro hay que marcárselo.', requires: ['finanzas.presupuesto_ver'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },

                { key: 'finanzas.config_ver', sub: 'Configuración', parent: 'finanzas.usar', label: 'Ver la configuración', description: 'La pantalla de configuración con la cuota, el cobro y los conceptos.', requires: ['finanzas.ver'], enforce: 'pantalla' },
                { key: 'finanzas.config_general', sub: 'Configuración', parent: 'finanzas.usar', label: 'Cambiar nombre, idioma, moneda y tema', description: 'Estos datos son comunes a todos los usuarios del condominio.', requires: ['finanzas.config_ver'], enforce: 'reglas' },
                { key: 'finanzas.config_cuota', sub: 'Configuración', parent: 'finanzas.usar', label: 'Cambiar la cuota y el cobro', description: 'Cuota mensual, día de cobro, días de gracia y cobro automático o manual: decide lo que se cobra y quién está en mora.', requires: ['finanzas.config_ver'], sensitive: true, enforce: 'reglas' },
                { key: 'finanzas.config_conceptos', sub: 'Configuración', parent: 'finanzas.usar', label: 'Editar los conceptos frecuentes', description: 'Los conceptos de ingresos y egresos que se repiten.', requires: ['finanzas.config_ver'], enforce: 'reglas' },

                { key: 'finanzas.deshacer', sub: 'Datos', parent: 'finanzas.usar', label: 'Deshacer y rehacer', description: 'Los botones Deshacer y Rehacer (y Ctrl+Z): quitan el alta de un cargo o una cuota o devuelven una anulación, solo de movimientos hechos en las últimas 2 horas. Un pago o un egreso solo se anula con su privilegio de gerente.', requires: ['finanzas.ver'], sensitive: true, enforce: 'reglas' },
                // Chat de WhatsApp con los residentes (pedido del dueno, 2026-11-17): paraguas propio, del administrador por defecto;
                // a cualquier otro usuario se le da en Configuracion. Las reglas solo dejan leer; escribe el servidor (whatsapp-chat.js).
                { key: 'finanzas.whatsapp_chat', sub: 'WhatsApp', label: 'Chat de WhatsApp con residentes', description: 'La pantalla Chats WhatsApp de OIKOS: ver las conversaciones con los residentes (lo que se les envió, si les llegó y si lo leyeron, y lo que respondieron) y contestarles desde el WhatsApp del condominio. Son conversaciones privadas.', roles: ['admin'], sensitive: true, enforce: 'reglas' },
                // Borrar un mensaje enviado para TODOS (pedido del usuario el 2026-12-10): deja de verse en el chat para todos los usuarios
                // de la oficina y, si salio por UltraMsg, se retira del WhatsApp del vecino. Lo exige el servidor (deleteChatMessage).
                // "Solo para mi" no lo necesita: basta el chat. Nada se borra de la base (queda quien lo borro y se puede restaurar).
                { key: 'finanzas.whatsapp_chat_borrar', sub: 'WhatsApp', parent: 'finanzas.whatsapp_chat', label: 'Borrar mensajes del chat para todos', description: 'En Chats WhatsApp, borrar un mensaje enviado «para todos»: deja de verse en el chat para todos los usuarios de la oficina y, donde WhatsApp lo permite, se retira del teléfono del vecino. Queda anotado quién lo borró y se puede restaurar. Borrar «solo para mí» no necesita este privilegio. Viene con el chat de WhatsApp: para que alguien no lo tenga, desmárquelo aquí.', sensitive: true, enforce: 'reglas' },
            ]
        },
        {
            id: 'rondas', title: 'Rondas de vigilancia (RONDIN)', items: [
                { key: 'rondas.ver', sub: 'Acceso', label: 'Ver el panel de rondas', description: 'Abre RONDIN en solo lectura: rutas, turnos, rondas, incidentes y posición de los guardias. Con él vienen todas las pantallas de lectura de abajo.', roles: ['admin', 'supervisor', 'auditor'], requires: ['usuarios.ver'], enforce: 'reglas' },
                { key: 'rondas.gestionar', sub: 'Acceso', label: 'Administrar rondas', description: 'Crear rutas y asignaciones, atender alertas, manejar drones y la configuración. Con él vienen todas las acciones de administración de abajo.', roles: ['admin', 'supervisor'], requires: ['rondas.ver'], enforce: 'reglas' },
                { key: 'rondas.patrullar', sub: 'Acceso', label: 'Patrullar', description: 'La vista del guardia en el teléfono. Con él vienen todas las acciones de patrulla de abajo.', roles: ['policia', 'supervisor'], requires: ['usuarios.ver'], enforce: 'reglas' },

                { key: 'rondas.panel_ver', sub: 'Panel y reportes', parent: 'rondas.ver', label: 'Ver el panel principal', description: 'Los indicadores, el cumplimiento por guardia y la actividad reciente.', enforce: 'pantalla' },
                { key: 'rondas.reportes_ver', sub: 'Panel y reportes', parent: 'rondas.panel_ver', label: 'Ver la inteligencia operativa', description: 'El ranking de guardias, la salud de las rutas, la tendencia semanal y las recomendaciones.', enforce: 'pantalla' },
                { key: 'rondas.reportes_imprimir', sub: 'Panel y reportes', parent: 'rondas.reportes_ver', label: 'Imprimir el reporte semanal', description: 'El reporte del Director General con el desempeño del personal y los incidentes.', sensitive: true, enforce: 'pantalla' },

                { key: 'rondas.rutas_ver', sub: 'Rutas y puntos de control', parent: 'rondas.ver', label: 'Ver rutas y puntos', description: 'El menú Ruta de Monitoreo con sus rutas y puntos de control.', enforce: 'reglas' },
                { key: 'rondas.rutas_crear', sub: 'Rutas y puntos de control', parent: 'rondas.gestionar', label: 'Crear y editar rutas', description: 'La ruta con su nombre, color y descripción.', requires: ['rondas.rutas_ver'], enforce: 'reglas' },
                { key: 'rondas.rutas_eliminar', sub: 'Rutas y puntos de control', parent: 'rondas.gestionar', label: 'Eliminar rutas', description: 'Desactivar una ruta: deja de patrullarse.', requires: ['rondas.rutas_ver'], sensitive: true, enforce: 'reglas' },
                { key: 'rondas.puntos_crear', sub: 'Rutas y puntos de control', parent: 'rondas.gestionar', label: 'Agregar puntos de control', description: 'Un punto nuevo con su ubicación y radio.', requires: ['rondas.rutas_ver'], enforce: 'reglas' },
                { key: 'rondas.puntos_editar', sub: 'Rutas y puntos de control', parent: 'rondas.gestionar', label: 'Renombrar puntos de control', description: 'Cambiar el nombre de un punto.', requires: ['rondas.rutas_ver'], enforce: 'reglas' },
                { key: 'rondas.puntos_eliminar', sub: 'Rutas y puntos de control', parent: 'rondas.gestionar', label: 'Eliminar puntos de control', description: 'Quitar un punto de la ruta.', requires: ['rondas.rutas_ver'], sensitive: true, enforce: 'reglas' },

                { key: 'rondas.asignaciones_ver', sub: 'Asignaciones', parent: 'rondas.ver', label: 'Ver la programación de cobertura', description: 'Qué guardia cubre cada ruta y en qué fechas.', enforce: 'reglas' },
                { key: 'rondas.asignaciones_crear', sub: 'Asignaciones', parent: 'rondas.gestionar', label: 'Asignar guardias a rutas', description: 'Programar el turno de un guardia (12 horas, 24x24 o personalizado).', requires: ['rondas.asignaciones_ver', 'rondas.guardias_ver'], enforce: 'reglas' },
                { key: 'rondas.asignaciones_editar', sub: 'Asignaciones', parent: 'rondas.gestionar', label: 'Editar asignaciones', description: 'Cambiar fechas, horarios o guardia de una asignación.', requires: ['rondas.asignaciones_ver', 'rondas.guardias_ver'], enforce: 'reglas' },
                { key: 'rondas.asignaciones_eliminar', sub: 'Asignaciones', parent: 'rondas.gestionar', label: 'Quitar asignaciones', description: 'Borrar una asignación (se borra el registro).', requires: ['rondas.asignaciones_ver'], sensitive: true, enforce: 'reglas' },

                { key: 'rondas.monitoreo_ver', sub: 'Monitoreo en vivo', parent: 'rondas.ver', label: 'Ver el mapa en vivo', description: 'La posición de los guardias en el mapa (es información de ubicación del personal).', sensitive: true, enforce: 'reglas' },
                { key: 'rondas.monitoreo_historial', sub: 'Monitoreo en vivo', parent: 'rondas.monitoreo_ver', label: 'Ver el historial de ubicaciones', description: 'Dónde estuvo cada guardia en las últimas horas.', sensitive: true, enforce: 'reglas' },
                { key: 'rondas.recorridos_ver', sub: 'Monitoreo en vivo', parent: 'rondas.ver', label: 'Ver visitas a puntos (línea de tiempo, visitas y mapa)', description: 'Qué puntos se marcaron, quién y a qué hora.', enforce: 'reglas' },

                { key: 'rondas.drones_ver', sub: 'Rondín Air (drones)', parent: 'rondas.ver', label: 'Ver Rondín Air', description: 'La pantalla de drones y su última telemetría.', enforce: 'reglas' },
                { key: 'rondas.drones_operar', sub: 'Rondín Air (drones)', parent: 'rondas.gestionar', label: 'Operar y despachar drones', description: 'Los comandos del dron y el despliegue automático cuando suena un pánico.', requires: ['rondas.drones_ver'], sensitive: true, enforce: 'reglas' },
                { key: 'rondas.drones_registrar', sub: 'Rondín Air (drones)', parent: 'rondas.gestionar', label: 'Registrar drones', description: 'Dar de alta un dron.', requires: ['rondas.drones_ver'], enforce: 'reglas' },

                { key: 'rondas.alertas_ver', sub: 'Alertas', parent: 'rondas.ver', label: 'Ver las alertas de rondas', description: 'El menú Alertas, la campana y los avisos de turno iniciado, punto visitado o abandono.', enforce: 'reglas' },
                { key: 'rondas.alertas_atender', sub: 'Alertas', parent: 'rondas.gestionar', label: 'Marcar alertas como atendidas', description: 'El botón de palomita de cada alerta.', requires: ['rondas.alertas_ver'], enforce: 'reglas' },
                { key: 'rondas.alertas_eliminar', sub: 'Alertas', parent: 'rondas.gestionar', label: 'Borrar alertas', description: 'Quitar una alerta del panel (borra evidencia).', requires: ['rondas.alertas_ver'], sensitive: true, enforce: 'reglas' },

                { key: 'rondas.incidentes_ver', sub: 'Incidentes', parent: 'rondas.ver', label: 'Ver incidentes', description: 'El menú Incidentes y los avisos de incidente nuevo.', enforce: 'reglas' },
                { key: 'rondas.incidentes_resolver', sub: 'Incidentes', parent: 'rondas.gestionar', label: 'Resolver y cerrar incidentes', description: 'Cambiar el estado de un incidente.', requires: ['rondas.incidentes_ver'], enforce: 'reglas' },
                { key: 'rondas.incidentes_reportar', sub: 'Incidentes', parent: 'rondas.patrullar', label: 'Reportar incidentes', description: 'El botón Reportar Incidente del guardia, con su foto.', enforce: 'reglas' },

                { key: 'rondas.guardias_ver', sub: 'Guardias y supervisores', parent: 'rondas.ver', label: 'Ver la lista de guardias', description: 'El menú Guardias con su estado y teléfono.', enforce: 'pantalla' },
                { key: 'rondas.guardias_expediente', sub: 'Guardias y supervisores', parent: 'rondas.guardias_ver', label: 'Ver el expediente del guardia', description: 'Sangre, edad, dirección, alergias y contacto de emergencia (datos personales y de salud: esto solo lo oculta en pantalla).', sensitive: true, enforce: 'pantalla' },
                { key: 'rondas.supervisores_ver', sub: 'Guardias y supervisores', parent: 'rondas.ver', label: 'Ver supervisores', description: 'El menú Supervisores con los guardias que tiene cada uno.', enforce: 'pantalla' },
                { key: 'rondas.supervisores_asignar', sub: 'Guardias y supervisores', parent: 'rondas.gestionar', label: 'Asignar guardias a supervisores', description: 'Poner o quitar a un guardia del equipo de un supervisor.', requires: ['rondas.supervisores_ver', 'rondas.guardias_ver'], enforce: 'reglas' },

                { key: 'rondas.vecinos_ver', sub: 'Vecinos y ajustes', parent: 'rondas.ver', label: 'Ver los vecinos en RONDIN', description: 'El menú Vecinos con sus contactos de emergencia (datos personales).', sensitive: true, enforce: 'pantalla' },
                { key: 'rondas.ajustes_ver', sub: 'Vecinos y ajustes', parent: 'rondas.ver', label: 'Ver la configuración de rondas', description: 'El menú Configuración.', enforce: 'pantalla' },
                { key: 'rondas.ajustes_panicovecinos', sub: 'Vecinos y ajustes', parent: 'rondas.gestionar', label: 'Activar o apagar el botón de pánico de los vecinos', description: 'El interruptor «Vecinos usarán botón de pánico» de Configuración > Botón de pánico (antes en Rondas > Configuración): con él los vecinos ven el botón y en Rondas aparece el menú Vecinos. También guarda el país y el logo de RONDIN.', requires: ['rondas.ajustes_ver'], sensitive: true, enforce: 'reglas' },

                { key: 'rondas.patrulla_iniciar', sub: 'Vista del guardia (patrulla)', parent: 'rondas.patrullar', label: 'Iniciar turno y ronda', description: 'El botón Iniciar Ronda, con su foto y ubicación.', enforce: 'reglas' },
                { key: 'rondas.patrulla_terminar', sub: 'Vista del guardia (patrulla)', parent: 'rondas.patrullar', label: 'Terminar ronda y turno', description: 'El botón Terminar Ronda.', enforce: 'reglas' },
                { key: 'rondas.patrulla_marcar', sub: 'Vista del guardia (patrulla)', parent: 'rondas.patrullar', label: 'Marcar puntos de control', description: 'Confirmar la visita a cada punto de la ruta.', enforce: 'reglas' },
                { key: 'rondas.patrulla_rastrear', sub: 'Vista del guardia (patrulla)', parent: 'rondas.patrullar', label: 'Compartir la ubicación durante el turno', description: 'Si se quita, el guardia no aparece en el mapa en vivo.', sensitive: true, enforce: 'reglas' }
            ]
        },
        {
            id: 'auditoria', title: 'Auditoría', items: [
                { key: 'auditoria.ver', sub: 'Acceso', label: 'Entrar al panel de auditoría', description: 'Abre auditor.html. Cada pestaña pide además su privilegio de lectura de los datos.', roles: ['auditor'], enforce: 'pantalla' },
                { key: 'auditoria.usuarios', sub: 'Pestañas', parent: 'auditoria.ver', label: 'Pestaña Usuarios', description: 'La lista de usuarios del condominio (necesita Ver usuarios).', enforce: 'pantalla' },
                { key: 'auditoria.visitas', sub: 'Pestañas', parent: 'auditoria.ver', label: 'Pestaña Visitas', description: 'Las visitas por rango de fechas (necesita Ver visitas).', enforce: 'pantalla' },
                { key: 'auditoria.vehiculos', sub: 'Pestañas', parent: 'auditoria.ver', label: 'Pestaña Vehículos', description: 'Las placas y marbetes de todos los vecinos (necesita Ver vehículos).', enforce: 'pantalla' },
                { key: 'auditoria.accesos', sub: 'Pestañas', parent: 'auditoria.ver', label: 'Pestaña Accesos', description: 'El historial de la cámara y la garita por rango de fechas (necesita Ver el historial de la cámara).', enforce: 'pantalla' },
                { key: 'auditoria.mensajes', sub: 'Pestañas', parent: 'auditoria.ver', label: 'Pestaña Mensajes', description: 'Todos los mensajes enviados (necesita Ver todos los mensajes).', enforce: 'pantalla' },
                { key: 'auditoria.reportes', sub: 'Pestañas', parent: 'auditoria.ver', label: 'Pestaña Reportes', description: 'El reporte por rango de fechas con gráficas y tablas (necesita ver usuarios, visitas y accesos).', enforce: 'pantalla' },
                { key: 'auditoria.imprimir', sub: 'Reportes', parent: 'auditoria.ver', label: 'Imprimir y descargar en PDF', description: 'Los botones Imprimir y Descargar PDF del reporte.', enforce: 'pantalla' },
                { key: 'auditoria.exportar', sub: 'Exportar', label: 'Exportar reportes', description: 'Los botones Exportar a Excel y Enviar por WhatsApp del reporte del panel de auditoría: sacan datos del sistema.', roles: ['auditor'], requires: ['auditoria.ver'], sensitive: true, enforce: 'pantalla' },
                { key: 'auditoria.exportar_accesos', sub: 'Exportar', parent: 'auditoria.exportar', label: 'Excel con los accesos completos', description: 'Las lecturas de la cámara y los ingresos del rango.', enforce: 'pantalla' },
                { key: 'auditoria.exportar_visitas', sub: 'Exportar', parent: 'auditoria.exportar', label: 'Excel con las visitas completas', description: 'Las visitas del rango con quién las autorizó.', enforce: 'pantalla' },
                { key: 'auditoria.exportar_usuarios', sub: 'Exportar', parent: 'auditoria.exportar', label: 'Excel con la lista de usuarios', description: 'La lista de usuarios con teléfono, correo y estado de pago.', sensitive: true, enforce: 'pantalla' }
            ]
        },
        {
            id: 'reportes', title: 'Reportes del administrador', items: [
                { key: 'reportes.ver', sub: 'Acceso', label: 'Abrir el panel de Reportes', description: 'El botón Reportes del panel de administración. Cada sección pide además su privilegio y los de lectura de los datos que muestra.', roles: ['admin'], requires: ['usuarios.ver'], enforce: 'pantalla' },
                { key: 'reportes.garita', sub: 'Secciones', parent: 'reportes.ver', label: 'Reportes de garita', description: 'Ingresos y salidas de vecinos y de visitas por período, placas, horas pico y visitas dentro (necesita ver visitas y el historial de la cámara).', requires: ['visitas.ver', 'garita.camara'], enforce: 'pantalla' },
                { key: 'reportes.morosos', sub: 'Secciones', parent: 'reportes.ver', label: 'Listado de morosos a la fecha', description: 'Los vecinos en mora hoy, con su casa y los días de atraso (necesita ver el estado de pago).', requires: ['usuarios.pagos_ver'], enforce: 'pantalla' },
                { key: 'reportes.finanzas', sub: 'Secciones', parent: 'reportes.ver', label: 'Accesos a los reportes de Finanzas', description: 'Atajos a los reportes del Sistema Financiero; cada uno sigue pidiendo su privilegio de Finanzas.', requires: ['finanzas.usar'], enforce: 'pantalla' },
                { key: 'reportes.rondas', sub: 'Secciones', parent: 'reportes.ver', label: 'Acceso a los reportes de Rondas', description: 'Atajo al panel y al reporte semanal de RONDIN (necesita ver el panel de Rondas).', requires: ['rondas.panel_ver'], enforce: 'pantalla' },
                { key: 'reportes.panico_qr', sub: 'Secciones', parent: 'reportes.ver', label: 'QR de pánico de los vecinos', description: 'Imprimir o descargar en PDF una tarjeta por vecino con su QR de pánico, su lote y su nombre, para la puerta o el carro. El QR no lleva el código de acceso: la primera vez el vecino vincula su teléfono con su código (o ve su clave una vez si la entrega de claves está activada).', enforce: 'pantalla' },
                // El interruptor "Entrega de claves con el QR" del reporte (pedido del usuario el 2026-11-22): lo exige el servidor
                // (panicCodeDelivery, generalOn / generalOff). Solo lo trae el administrador; a cualquier otro hay que marcarselo
                { key: 'reportes.panico_entrega', sub: 'Secciones', parent: 'reportes.panico_qr', label: 'Activar o desactivar la entrega de claves con el QR', description: 'El interruptor de Reportes > QR de pánico: mientras está activado, el QR de cada vecino que nunca recibió su clave se la muestra una vez, también en los QR ya pegados en puertas o carros. Necesita ver las claves de acceso.', requires: ['usuarios.codigos'], sensitive: true, enforce: 'reglas', autoRoles: ['admin'] },
                { key: 'reportes.exportar', sub: 'Exportar', parent: 'reportes.ver', label: 'Imprimir, PDF, WhatsApp y Excel', description: 'Imprimir los reportes, descargarlos en PDF, enviarlos por WhatsApp y exportarlos a Excel: saca datos del sistema.', sensitive: true, enforce: 'pantalla' }
            ]
        },
        // ── Facturacion electronica FEL (SAT) con Digifact: facturar.html ──
        // Desde el 2026-12-09 la trae el ADMINISTRADOR (pedido del usuario: "estoy entrando como administrador principal, si me
        // tiene que permitir ver y reimprimir recibos de SAT"); a los demas usuarios la marca el Master o el administrador. La
        // conexion con Digifact la carga solo el Master: sin ella no se emite nada y las paginas no muestran Facturar ni el recibo
        // SAT. Emitir y anular los exige el servidor (functions/src/fel); el historial, las reglas. Quien recibe el paraguas puede
        // emitir y anular salvo que se le quiten.
        {
            id: 'facturacion', title: 'Facturación electrónica (FEL)', items: [
                { key: 'facturas.ver', sub: 'Acceso', label: 'Abrir Facturación y ver el historial', description: 'La página Facturar: los documentos electrónicos emitidos por el condominio (facturas y recibos certificados ante la SAT), su PDF y el contador del mes. Solo sirve en un condominio con la conexión a Digifact configurada. El administrador lo trae; a los demás se les marca.', roles: ['admin'], sensitive: true, enforce: 'reglas' },
                { key: 'facturas.emitir', sub: 'Documentos', parent: 'facturas.ver', label: 'Emitir facturas y recibos', description: 'Certificar un documento ante la SAT con el NIT del condominio y buscar el nombre de un NIT. Cada documento emitido tiene validez fiscal.', sensitive: true, enforce: 'reglas' },
                { key: 'facturas.anular', sub: 'Documentos', parent: 'facturas.ver', label: 'Anular facturas y recibos', description: 'Anular ante la SAT un documento ya certificado, con su motivo. No se deshace.', sensitive: true, enforce: 'reglas' }
            ]
        }
    ];

    // La tarjeta de gerente va primero en la pantalla, pero sus claves cuelgan de paraguas de otras tarjetas (finanzas.usar,
    // usuarios.editar): el motor (padres antes que hijos) procesa las tarjetas `handPicked` al final
    const ITEMS = [...GROUPS.filter((g) => !g.handPicked), ...GROUPS.filter((g) => g.handPicked)]
        .flatMap((g) => g.items.map((i) => ({ ...i, group: g.id, groupTitle: g.title, ...(g.handPicked ? { handPicked: true } : {}) })));
    // Sin prototipo: una clave como "constructor" no existe en el catalogo
    const BY_KEY = Object.assign(Object.create(null), Object.fromEntries(ITEMS.map((i) => [i.key, i])));
    const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
    const KEYS = ITEMS.map((i) => i.key);

    // ── Paraguas (parent) ──
    // Una clave con `parent` es una accion concreta dentro de otra mas amplia (el "paraguas"). Reglas:
    //  - el paraguas es la puerta: sin el paraguas no hay ninguna de sus acciones;
    //  - con el paraguas, cada accion viene activa salvo que el administrador la quite ({ clave: false });
    //  - los roles por defecto se declaran solo en el paraguas raiz: las acciones los heredan.
    // Asi quien ya tenia el privilegio amplio (por rol o por la asignacion del administrador) conserva todo lo que
    // ese privilegio permitia, y las acciones nuevas se pueden quitar una por una.
    // Excepcion: una accion `optIn` empieza APAGADA (ningun rol la trae): solo vale con { clave: true } guardado en el
    // usuario, y no la encienden el paraguas, "Marcar todo" ni las plantillas: se marca a mano, usuario por usuario.
    // Otra excepcion: una accion con `autoRoles` (pedido del dueno, 2026-11-17: finiquitar y eliminar residentes) la traen
    // por defecto SOLO esos roles (el administrador, que puede quitarsela con { clave: false }); para cualquier otro rol
    // empieza APAGADA aunque tenga el paraguas: solo vale con { clave: true } guardado en el usuario (como una optIn), y
    // no la encienden el paraguas, "Marcar todo" ni las plantillas de ese rol: se marca a mano, usuario por usuario.
    // La tarjeta "Privilegios de gerente" (`handPicked`) junta lo que solo se marca a mano: cada accion suya lleva autoRoles u
    // optIn, o cuelga de otra de la misma tarjeta (las de "Modificar saldos"), y un paraguas suyo (ver claves, eliminar
    // usuarios) se marca a mano para todo rol que no lo traiga por defecto.
    // Los padres van antes que sus hijos en el catalogo (se verifica al cargar).
    ITEMS.forEach((item, index) => {
        if (item.parent && !(BY_KEY[item.parent] && KEYS.indexOf(item.parent) < index)) throw new Error(`privilegios: ${item.key} necesita su paraguas ${item.parent} definido antes`);
        if (item.optIn && (!item.parent || item.roles)) throw new Error(`privilegios: ${item.key} es optIn y solo puede ser una accion sin roles`);
        if (item.autoRoles && (!item.parent || item.roles || item.optIn || !Array.isArray(item.autoRoles) || !item.autoRoles.length)) throw new Error(`privilegios: ${item.key} lleva autoRoles y solo puede ser una accion sin roles ni optIn`);
        if (item.handPicked && item.parent && !item.optIn && !item.autoRoles && !BY_KEY[item.parent].handPicked) throw new Error(`privilegios: ${item.key} esta en la tarjeta de gerente y debe marcarse a mano (autoRoles u optIn) o colgar de otra de la tarjeta`);
        let root = item;
        while (root.parent) root = BY_KEY[root.parent];
        item.root = root.key;
        item.defaultRoles = item.optIn ? [] : item.autoRoles ? (root.roles || []).filter((r) => item.autoRoles.includes(r)) : (root.roles || []);
        item.depth = item.parent ? BY_KEY[item.parent].depth + 1 : 0;
    });
    const CHILDREN = Object.assign(Object.create(null), Object.fromEntries(KEYS.map((k) => [k, ITEMS.filter((i) => i.parent === k).map((i) => i.key)])));
    const descendantsOf = (key) => (CHILDREN[key] || []).flatMap((c) => [c, ...descendantsOf(c)]);
    // Las acciones optIn no se encienden en bloque (paraguas, "Marcar todo", plantillas): solo a mano
    const isOptIn = (key) => !!(BY_KEY[key] && BY_KEY[key].optIn);
    // Para ese rol la accion empieza apagada y solo vale marcada a mano: una optIn siempre; una con autoRoles, todo rol que
    // no sea de la lista. Sin rol (un conjunto que no se sabe para quien es), toda accion que algun rol deba marcar a mano.
    // Un paraguas de la tarjeta de gerente (ver claves, eliminar usuarios) ya solo lo tiene quien lo trae por su rol o lo
    // tiene marcado: para los demas roles tampoco se enciende en bloque.
    const markOnlyItem = (item, role) => !!item && (!!item.optIn
        || (!!item.autoRoles && (role === undefined || !item.autoRoles.includes(role)))
        || (!!item.handPicked && !item.parent && (role === undefined || !(item.roles || []).includes(role))));
    const explicitFor = (key, role) => markOnlyItem(BY_KEY[key], role);
    // Lo que se enciende en bloque con un paraguas: sus acciones, salvo las que se marcan a mano y todo lo que cuelga de ellas
    // (las de "Modificar saldos" llegan solo con el)
    const bulkDescendantsOf = (key, role) => (CHILDREN[key] || []).filter((c) => !explicitFor(c, role)).flatMap((c) => [c, ...bulkDescendantsOf(c, role)]);
    const ancestorsOf = (key) => (BY_KEY[key] && BY_KEY[key].parent ? [...ancestorsOf(BY_KEY[key].parent), BY_KEY[key].parent] : []);
    // Para ese rol no se enciende en bloque ("Marcar todos", plantillas): se marca a mano o cuelga de una que se marca a mano
    const handOnly = (key, role) => explicitFor(key, role) || ancestorsOf(key).some((a) => explicitFor(a, role));

    // Algunos privilegios solo los puede tener ciertos roles (onlyRoles, en el paraguas raiz): asignarlos a otro rol no tiene efecto
    const allowedFor = (key, role) => {
        if (!BY_KEY[key]) return false;
        const only = BY_KEY[BY_KEY[key].root].onlyRoles;
        return !only || only.includes(role);
    };

    // Paginas y quien puede abrirlas. `any`: basta con una clave; `role`: solo ese rol.
    // El orden es el de preferencia cuando el login busca a donde mandar a un usuario.
    const PAGES = [
        { page: 'admin.html', label: 'Administración', any: ['usuarios.panel'] },
        { page: 'garita.html', label: 'Monitoreo', any: ['garita.operar'] }, // la Central de Monitoreo (corto: cabe en el encabezado de los paneles)
        { page: 'auditor.html', label: 'Auditoría', any: ['auditoria.ver'] },
        { page: 'finanzas.html', label: 'Finanzas', any: ['finanzas.usar'] },
        { page: 'facturar.html', label: 'Facturar', any: ['facturas.ver'] },
        { page: 'rondin/', label: 'Rondas', any: ['rondas.ver', 'rondas.patrullar'] },
        { page: 'vecino.html', label: 'Mi panel', role: 'vecino' }
    ];

    // Pagina de inicio de cada rol (el operador no tiene: va a la primera que le corresponda)
    const ROLE_HOME = { admin: 'admin.html', policia: 'garita.html', supervisor: 'rondin/', auditor: 'auditor.html', vecino: 'vecino.html' };

    // Plantillas del sistema: conjuntos completos de claves (paraguas y acciones), con el rol sugerido.
    // Cada condominio puede crear las suyas (condominios/{id}/plantillas_privilegios).
    const tree = (...keys) => keys.flatMap((k) => [k, ...bulkDescendantsOf(k)]);
    const adminKeys = ITEMS.filter((i) => i.defaultRoles.includes('admin')).map((i) => i.key);
    const vecinoKeys = ITEMS.filter((i) => i.defaultRoles.includes('vecino')).map((i) => i.key);
    const policiaKeys = ITEMS.filter((i) => i.defaultRoles.includes('policia')).map((i) => i.key);
    const without = (list, ...drop) => list.filter((k) => !drop.includes(k) && !drop.some((d) => ancestorsOf(k).includes(d)));
    const TEMPLATES = [
        {
            id: 'sys-secretaria', name: 'Secretaria / oficina', role: 'operador', system: true,
            description: 'Atiende vecinos: los registra y edita, manda mensajes y ve visitas y alertas.',
            claves: [
                ...tree('usuarios.panel', 'usuarios.ver', 'usuarios.crear'), 'usuarios.editar', 'usuarios.ficha', 'usuarios.emergencia',
                'mensajes.recibir', ...tree('mensajes.enviar'), 'mensajes.historial',
                ...tree('visitas.ver'), 'visitas.gestionar', 'visitas.crear', 'visitas.editar', 'vehiculos.crear', 'vehiculos.editar',
                'panico.ver', 'panico.contactos'
            ]
        },
        {
            id: 'sys-contador', name: 'Contador / tesorero', role: 'operador', system: true,
            description: 'Solo el Sistema Financiero (residentes, pagos, egresos y reportes) y los datos de los vecinos que necesita. Los privilegios de gerente (cargos y saldos, anular, cambiar fechas y nombres, eliminar) se le marcan aparte.',
            // Sin el reporte de marbetes ni el de visitas: piden ver los vehiculos y las visitas de los vecinos, que el contador no necesita
            claves: [...tree('usuarios.ver'), 'usuarios.crear', 'usuarios.editar', 'usuarios.ficha', 'mensajes.recibir', ...without(tree('finanzas.ver', 'finanzas.usar'), 'finanzas.reportes_marbetes', 'finanzas.reportes_visitas')]
        },
        {
            id: 'sys-programa-seguridad', name: 'PROGRAMA SEGURIDAD', role: 'operador', system: true,
            description: 'En Residentes de Finanzas solo genera, imprime, descarga en PDF y envia por WhatsApp los marbetes y los codigos del boton de panico, y agrega las placas de los vehiculos de los vecinos. Nada mas: sin cobros, saldos, mensajes, visitas ni edicion de residentes.',
            // Exacto (no `tree`): ver los vecinos y su contacto, ver y REGISTRAR vehiculos (la placa se agrega desde la ventana del marbete), el reporte de
            // marbetes, exportar (imprimir, PDF y WhatsApp) y el codigo del boton de panico. "Registrar vehiculos" cuelga del paraguas de administrar visitas y
            // vehiculos: queda solo esa accion (editar, borrar y crear visitas quedan en false). Sin "Crear visitas" aunque el reporte de marbetes lo pida en la
            // pantalla de privilegios: la plantilla da solo lo que se pidio (exceptRequires)
            claves: ['usuarios.ver', 'usuarios.contacto', 'visitas.ver', 'vehiculos.ver', 'visitas.gestionar', 'vehiculos.crear', 'mensajes.recibir',
                'finanzas.ver', 'finanzas.usar', 'finanzas.residentes_ver', 'finanzas.reportes_marbetes', 'finanzas.reportes_exportar', 'finanzas.residentes_panico'],
            exceptRequires: ['visitas.crear']
        },
        {
            id: 'sys-jefe-seguridad', name: 'Jefe de seguridad', role: 'operador', system: true,
            description: 'Garita, cámara y rondas: opera y administra la vigilancia y registra guardias.',
            claves: [
                'usuarios.ver', 'guardias.crear', ...tree('visitas.ver'), 'mensajes.recibir',
                ...tree('garita.operar', 'garita.camara'), ...tree('panico.activar'), ...tree('panico.ver', 'panico.atender'),
                ...tree('rondas.ver', 'rondas.gestionar', 'rondas.patrullar')
            ]
        },
        {
            id: 'sys-garitero', name: 'Garitero (solo garita)', role: 'operador', system: true,
            description: 'Opera la garita y atiende alertas, sin acceso a rondas ni a la administración.',
            claves: ['usuarios.ver', ...tree('visitas.ver'), 'mensajes.recibir', ...tree('garita.operar', 'garita.camara'), ...tree('panico.ver', 'panico.atender')]
        },
        {
            // Pedido del usuario el 2026-11-25 ("crear plantilla en Control de Monitoreo sin el boton de Rondas para asignar a usuarios
            // de garita"): los usuarios de garita son guardias (rol policia) y el Garitero de arriba es de operador, que la pestana
            // Plantillas no deja aplicar a un guardia. Es lo que trae el guardia SIN rondas: sin el boton "Rondas" del encabezado ni el
            // acceso a RONDIN, y sin "Usar el boton de panico", que el guardia solo tiene dentro de RONDIN. Lo demas de la Central de
            // Monitoreo queda igual (lector, ingresos y salidas, visitas, camara, su configuracion y las alertas de panico)
            id: 'sys-central-monitoreo', name: 'Central de Monitoreo (guardia, sin rondas)', role: 'policia', system: true,
            description: 'El guardia de la garita: opera la Central de Monitoreo (lector de marbetes, ingresos y salidas, visitas del día y cámara) y atiende las alertas de pánico, sin el botón Rondas ni el acceso a RONDIN.',
            claves: without(policiaKeys, 'rondas.ver', 'rondas.patrullar', 'panico.activar')
        },
        {
            // Pedido del usuario el 2026-11-30 ("agregame un guardia RONDIN, tendra boton de panico como parte de sus privilegios"; habia
            // creado a GUARDIA 1 como operador sin privilegios y no podia entrar). Es la otra mitad del guardia de siempre: la PATRULLA
            // en el telefono (RONDIN: iniciar y terminar turno y ronda, marcar los puntos, reportar incidentes, compartir su ubicacion)
            // con su BOTON DE PANICO, que el guardia tiene dentro de RONDIN, y la alarma de RONDIN cuando un vecino u otro guardia
            // presiona el suyo (panico.ver; atender = marcarla atendida). Sin la Central de Monitoreo (para eso, "Central de Monitoreo"),
            // sin cerrar alertas (lo hace la central) ni los contactos de los familiares. Es de operador: un operador con "Patrullar"
            // aparece en RONDIN como guardia (sisdel-api.js `inRondin`) y se le asignan rutas como a cualquiera
            id: 'sys-guardia-rondin', name: 'Guardia RONDIN (rondas y botón de pánico)', role: 'operador', system: true,
            description: 'El guardia que patrulla con el teléfono: entra directo a Rondas (RONDIN), inicia y termina su turno y su ronda, marca los puntos de control, reporta incidentes y comparte su ubicación. Tiene su BOTÓN DE PÁNICO en la pantalla del guardia y recibe en Rondas la alarma cuando un vecino u otro guardia presiona el suyo. Sin la Central de Monitoreo ni la administración.',
            claves: ['usuarios.ver', 'mensajes.recibir', ...tree('rondas.patrullar'), ...tree('panico.activar'), 'panico.ver', 'panico.avisos', 'panico.atender']
        },
        {
            id: 'sys-consulta', name: 'Consulta (solo lectura)', role: 'operador', system: true,
            description: 'Ve usuarios, visitas, accesos, mensajes y los reportes de garita en el panel de administración, sin modificar nada.',
            claves: [
                ...tree('usuarios.panel', 'usuarios.ver'), ...tree('visitas.ver'), 'garita.camara', 'garita.historial', 'mensajes.recibir',
                'mensajes.historial', 'panico.ver', 'panico.contactos', 'reportes.ver', 'reportes.garita'
            ]
        },
        {
            id: 'sys-cajero', name: 'Cajero (cobra pagos)', role: 'operador', system: true,
            description: 'Solo registra y consulta pagos de los residentes en el Sistema Financiero, con sus comprobantes. No anula ni ve la configuración.',
            claves: [
                'usuarios.ver', 'mensajes.recibir', 'finanzas.ver', 'finanzas.usar', 'finanzas.residentes_ver', 'finanzas.residentes_estado',
                'finanzas.contabilidad_ver', 'finanzas.comprobantes', 'finanzas.pagos_registrar', 'finanzas.reportes_morosos'
            ]
        },
        {
            id: 'sys-auditor-financiero', name: 'Auditor financiero (solo lectura)', role: 'operador', system: true,
            description: 'Ve todo el Sistema Financiero y exporta reportes, sin registrar, anular ni cambiar nada.',
            claves: [
                'usuarios.ver', 'mensajes.recibir', 'finanzas.ver', 'finanzas.usar', 'finanzas.tablero_ver', 'finanzas.residentes_ver', 'finanzas.residentes_datos',
                'finanzas.residentes_estado', 'finanzas.contabilidad_ver', 'finanzas.comprobantes', 'finanzas.reportes_ingresos', 'finanzas.reportes_morosos',
                'finanzas.reportes_gastos', 'finanzas.reportes_libro', 'finanzas.reportes_resumen', 'finanzas.reportes_exportar', 'finanzas.presupuesto_ver',
                'finanzas.reportes_presupuesto', 'finanzas.config_ver'
            ]
        },
        {
            id: 'sys-vigilancia-consulta', name: 'Vigilancia (solo lectura)', role: 'operador', system: true,
            description: 'Ve las rondas, el mapa en vivo, los incidentes y las alertas, sin modificar nada.',
            claves: ['usuarios.ver', 'mensajes.recibir', ...tree('rondas.ver'), 'panico.ver']
        },
        {
            id: 'sys-fiscalizador', name: 'Fiscalizador (vecino, solo lectura)', role: 'vecino', system: true,
            description: 'Un vecino que conserva su panel y además consulta los reportes del condominio sin poder cambiar nada: auditoría (usuarios, visitas, vehículos, accesos, mensajes y reportes) y Sistema Financiero (tablero, residentes sin DPI, estado de cuenta, contabilidad y reportes). En pantalla no muestra teléfonos, correos ni DPI; las reglas le niegan los códigos de acceso y los contactos de emergencia.',
            claves: [
                ...vecinoKeys,
                'usuarios.ver', 'usuarios.pagos_ver', 'visitas.ver', 'vehiculos.ver', 'garita.camara', 'garita.historial', 'mensajes.historial',
                ...tree('auditoria.ver'), 'auditoria.exportar', 'auditoria.exportar_accesos', 'auditoria.exportar_visitas',
                'finanzas.ver', 'finanzas.usar', 'finanzas.tablero_ver', 'finanzas.residentes_ver', 'finanzas.residentes_estado', 'finanzas.contabilidad_ver',
                'finanzas.comprobantes', 'finanzas.reportes_ingresos', 'finanzas.reportes_morosos', 'finanzas.reportes_gastos', 'finanzas.reportes_libro',
                'finanzas.reportes_resumen', 'finanzas.reportes_exportar', 'finanzas.presupuesto_ver', 'finanzas.reportes_presupuesto', 'finanzas.config_ver'
            ]
        },
        {
            id: 'sys-admin-delegado', name: 'Administrador delegado', role: 'admin', system: true,
            description: 'Administra el día a día pero no asigna privilegios, no ve ni cambia códigos de acceso y no elimina usuarios.',
            claves: without(adminKeys, 'usuarios.privilegios', 'usuarios.codigos', 'usuarios.eliminar', 'reportes.panico_entrega')
        },
        {
            id: 'sys-admin-sin-finanzas', name: 'Administrador sin finanzas', role: 'admin', system: true,
            description: 'Administrador completo, salvo el Sistema Financiero.',
            claves: without(adminKeys, 'finanzas.ver', 'finanzas.usar', 'reportes.finanzas', 'finanzas.whatsapp_chat')
        }
    ];
    // Privilegios por defecto de un rol: los raiz segun `roles` y, con ellos, todas sus acciones
    function defaultsOf(role) {
        const out = {};
        ITEMS.forEach((i) => { if (i.defaultRoles.includes(role) && allowedFor(i.key, role)) out[i.key] = true; });
        return out;
    }

    function cleanOverrides(overrides) {
        const out = {};
        if (!overrides || typeof overrides !== 'object') return out;
        Object.keys(overrides).forEach((k) => { if (BY_KEY[k] && hasOwn(overrides, k) && typeof overrides[k] === 'boolean') out[k] = overrides[k]; });
        return out;
    }

    // Valor de una clave dada su cadena de paraguas: raiz = asignacion o rol; accion = paraguas activo y no quitada
    function resolve(role, own, key, memo) {
        if (key in memo) return memo[key];
        const item = BY_KEY[key];
        let value;
        if (!allowedFor(key, role)) value = false;
        else if (item.parent) value = resolve(role, own, item.parent, memo) && (markOnlyItem(item, role) ? own[key] === true : own[key] !== false);
        else value = key in own ? own[key] : item.roles.includes(role);
        memo[key] = value;
        return value;
    }

    // Privilegios efectivos de un usuario: { clave: true|false } para todas las claves del catalogo
    function effective(role, overrides) {
        if (role === 'master') return Object.fromEntries(KEYS.map((k) => [k, true]));
        const own = cleanOverrides(overrides);
        const memo = {};
        const out = {};
        KEYS.forEach((k) => { out[k] = resolve(role, own, k, memo); });
        return out;
    }

    function has(role, overrides, key) {
        if (role === 'master') return true;
        if (!BY_KEY[key]) return false;
        return resolve(role, cleanOverrides(overrides), key, {});
    }

    // De un conjunto completo de claves activas (arreglo, Set o { clave: bool }) a las diferencias con el rol.
    // Las acciones de un paraguas apagado no se guardan (no hacen falta); las de un paraguas encendido solo
    // se guardan si estan quitadas.
    function toOverrides(role, wanted) {
        const list = Array.isArray(wanted) ? wanted
            : wanted instanceof Set ? [...wanted]
                : Object.keys(wanted || {}).filter((k) => wanted[k] === true);
        const set = new Set(list);
        const out = {};
        const shown = {};
        KEYS.forEach((k) => {
            const item = BY_KEY[k];
            const want = set.has(k) && allowedFor(k, role);
            if (item.parent) {
                if (!shown[item.parent]) { shown[k] = false; return; }
                // Una accion que ese rol debe marcar a mano (optIn, o con autoRoles para otro rol) solo se guarda si esta marcada; las demas, solo si estan quitadas
                if (markOnlyItem(item, role) ? want : !want) out[k] = want;
                shown[k] = want;
            } else {
                if (want !== item.roles.includes(role)) out[k] = want;
                shown[k] = want;
            }
        });
        return out;
    }

    // Cambia una clave en un conjunto (Set) respetando el paraguas y las dependencias:
    //  - al activar: se activan su paraguas y lo que necesita; con { children: true } tambien todas sus acciones
    //  - al quitar: se quitan sus acciones y lo que depende de ella
    // Devuelve el mismo Set.
    function toggle(set, key, on, options = {}) {
        const item = BY_KEY[key];
        if (!item) return set;
        if (on) {
            set.add(key);
            if (item.parent) toggle(set, item.parent, true);
            (item.requires || []).forEach((r) => toggle(set, r, true));
            if (options.children) bulkDescendantsOf(key, options.role).forEach((d) => toggle(set, d, true, { role: options.role }));
        } else {
            set.delete(key);
            (CHILDREN[key] || []).forEach((c) => { if (set.has(c)) toggle(set, c, false); });
            ITEMS.filter((i) => (i.requires || []).includes(key)).forEach((i) => { if (set.has(i.key)) toggle(set, i.key, false); });
        }
        return set;
    }

    // Claves que se activan o quitan en cascada al cambiar `key` (para avisar al administrador)
    function cascade(set, key, on, options = {}) {
        const before = new Set(set);
        const after = toggle(new Set(set), key, on, options);
        return KEYS.filter((k) => k !== key && before.has(k) !== after.has(k));
    }

    // Plantillas guardadas antes de las acciones (solo traen el paraguas): se amplian con todas sus acciones,
    // que es lo que el paraguas permitia. Si la plantilla ya nombra acciones, se respeta tal cual.
    function expandTemplate(claves, role) {
        const set = new Set((claves || []).filter((k) => BY_KEY[k]));
        [...set].forEach((k) => {
            const kids = CHILDREN[k] || [];
            if (kids.length && !kids.some((c) => set.has(c))) bulkDescendantsOf(k, role).forEach((d) => set.add(d));
        });
        return [...set];
    }

    function canEnter(role, overrides, entry) {
        if (role === 'master') return false;
        if (entry.role) return entry.role === role;
        return entry.any.some((k) => has(role, overrides, k));
    }

    // Paginas a las que puede entrar el usuario, en orden de preferencia (la de su rol primero)
    function pagesFor(role, overrides) {
        const open = PAGES.filter((p) => canEnter(role, overrides, p));
        const home = ROLE_HOME[role];
        return home ? [...open.filter((p) => p.page === home), ...open.filter((p) => p.page !== home)] : open;
    }

    // A donde mandar al usuario al entrar (null si no tiene acceso a ninguna pagina)
    function landing(role, overrides) {
        const pages = pagesFor(role, overrides);
        return pages.length ? pages[0].page : null;
    }

    function itemOf(key) { return BY_KEY[key] || null; }

    function sensitiveKeys() { return ITEMS.filter((i) => i.sensitive).map((i) => i.key); }

    // Plantilla del sistema o personalizada por id
    function templateById(id, custom) {
        return TEMPLATES.concat(custom || []).find((t) => t.id === id) || null;
    }

    // Claves de una plantilla: las del sistema son exactas; las propias guardadas antes de las acciones se amplian.
    // Las acciones optIn nunca vienen en una plantilla, ni las de autoRoles para un rol que no sea de la lista, ni los
    // privilegios de gerente que ese rol no trae (ni lo que cuelga de ellos): se marcan a mano, usuario por usuario.
    // `role` es el rol de quien recibe la plantilla (sin el, el rol sugerido de la plantilla).
    function templateKeys(template, role) {
        const forRole = role || template.role;
        const keys = template.system ? (template.claves || []).filter((k) => BY_KEY[k]) : expandTemplate(template.claves, forRole);
        return keys.filter((k) => !handOnly(k, forRole));
    }

    return {
        ROLES, ROLE_LABELS, GROUPS, ITEMS, KEYS, PAGES, ROLE_HOME, TEMPLATES,
        defaultsOf, cleanOverrides, effective, has, allowedFor, toOverrides, toggle, cascade,
        canEnter, pagesFor, landing, itemOf, sensitiveKeys, templateById, templateKeys, expandTemplate, isOptIn, explicitFor, handOnly,
        childrenOf: (key) => (CHILDREN[key] || []).slice(), descendantsOf, ancestorsOf
    };
}));
