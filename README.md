# SISDEL Comunities (garita.app)

Control de acceso para condominios: panel master, administrador, vecino y garita con cámara LPR.
Cada administrador decide, usuario por usuario, qué módulos y acciones puede ver o usar su personal (ver "Privilegios por usuario").

## Roles

| Rol | Página | Alcance |
| --- | --- | --- |
| `master` | `master.html` | Todos los condominios. |
| `admin` | `admin.html` | Su condominio: usuarios, códigos, vehículos, visitas y mensajes. |
| `policia` | `garita.html` | Central de Monitoreo (antes Control Garita): verifica códigos y QR, lee marbetes con el escáner manual (lector USB), registra ingresos y salidas. |
| `vecino` | `vecino.html` | Sus visitas, vehículos y mensajes. |
| `admin` (finanzas) | `finanzas.html` | Sistema Financiero del condominio (OIKOS): cuotas, ingresos, egresos, estados de cuenta y reportes. |
| `supervisor` | `rondin/` | SISDEL RONDÍN: rutas de monitoreo, guardias en vivo, Rondín Air, alertas, incidentes y vecinos. El admin entra como Director General y el auditor en solo lectura. |
| `policia` (rondas) | `rondin/` | Rondín Móvil: iniciar ronda con foto y GPS, puntos de control, incidentes y botón de pánico. |
| `auditor` | `auditor.html` | Lee todo su condominio menos los códigos de acceso; no puede escribir. Reportes por rango de fechas con exportación CSV e impresión. |
| `operador` | la primera página que le toque | Personal a la medida (secretaria, contador, jefe de seguridad...). Empieza sin ningún privilegio: el administrador le asigna lo que necesite. |

El rol da los privilegios por defecto y la página de inicio. Encima de eso, el administrador puede ampliar o restringir cada usuario.

## Privilegios por usuario

Idea tomada del módulo de Configuración de MULTISYS (catálogo de privilegios por módulo, plantillas y editor por tarjetas), adaptada a SISDEL.

- **Catálogo:** `privilegios.js` (145 privilegios agrupados por módulo: SISDEL, Sistema Financiero y RONDIN; ninguna opción queda sin privilegio). Es la fuente única: lo cargan las páginas y `functions/src/privilegios.js` es una copia idéntica (una prueba falla si difieren).
- **Paraguas y acciones:** hay 30 paraguas (los 26 de siempre, tres de lectura de mensajes y del vecino y `reportes.ver`) y 115 acciones que cuelgan de uno (`parent` en el catálogo, hasta cuatro niveles). Sin el paraguas no hay ninguna acción; con él vienen todas, salvo las que el administrador quite (`{ "finanzas.pagos_anular": false }`). Así quien ya tenía el privilegio amplio no pierde nada, y el administrador puede ir quitando de a una. Las acciones heredan los roles por defecto de su paraguas. En el editor, al marcar una acción se marca su paraguas y lo que necesita (`requires`), y al quitarla se quitan las que dependen de ella.
- **Cada rol trae los suyos por defecto** y son exactamente los accesos que el rol ya tenía. Un usuario sin privilegios asignados no pierde ni gana nada.
- **Lo que asigna el administrador se guarda en `usuarios/{id}.privilegios`**, solo las diferencias con su rol: `{ "finanzas.usar": false }` quita un privilegio, `{ "visitas.gestionar": true }` lo agrega. Vacío = los del rol.
- **Las reglas de Firestore lo leen del documento del usuario** (como ya hacían con `role` y `active`): el cambio aplica al instante, sin volver a iniciar sesión, y no depende del token. Las funciones `pXxx` de `firestore.rules` llevan los roles por defecto de cada clave; `scripts/test-privilegios.mjs` verifica que coincidan con el catálogo.
- **Las páginas muestran solo lo permitido** (`SISDEL.can('clave')`, `SISDEL.requireAuth([], 'pagina.html')`). Lo que se oculta en pantalla también lo bloquean las reglas, salvo lo marcado *Pantalla* en la tabla de abajo.
- **Reglas generadas:** las funciones `pXxx` de `firestore.rules` (una por clave que las reglas aplican) las genera `cd scripts && npm run reglas` a partir del catálogo; la prueba falla si están desactualizadas. Un paraguas se lee con `can(c, clave, roles)` y una acción con `pParaguas(c) && childOk(c, clave)`.
- **El login manda a cada usuario a la página que le toca**: la de su rol y, si el administrador se la quitó, la primera a la que sí puede entrar. Un usuario sin acceso a ninguna página no entra.
- **Quién cambia privilegios:** `usuarios.privilegios` (por defecto solo `admin`; solo un administrador o un operador puede tenerlo) y el master. Nadie cambia los suyos. Crear, editar o eliminar administradores y operadores también exige `usuarios.privilegios`. Con `usuarios.crear` solo se registran vecinos (los guardias, con `guardias.crear`); auditor, supervisor, administrador y operador exigen además `usuarios.privilegios`, porque quien crea una cuenta conoce su código.
- **Códigos de acceso:** un código nuevo solo puede apuntar a un usuario que se crea en la misma escritura (salvo `usuarios.codigos`), así nadie "secuestra" la cuenta de otro. Quien ve códigos no ve los de administradores y operadores sin `usuarios.privilegios`.
- **Eliminar usuarios** también borra sus visitas, vehículos y códigos, y solo en esa misma operación: `usuarios.eliminar` no sirve para vaciar el registro de visitas.
- **Plantillas:** `privilegios.js` trae once del sistema (Secretaria, Contador, Jefe de seguridad, Garitero, Consulta, Cajero, Auditor financiero, Vigilancia de consulta, Fiscalizador, Administrador delegado, Administrador sin finanzas); cada condominio guarda las suyas en `plantillas_privilegios`. Las plantillas guardadas antes de las acciones (solo con el paraguas) se amplían con todas sus acciones al aplicarlas.
- **Fiscalizador:** plantilla para un **vecino** (rol `vecino`, sigue entrando a su panel con todo lo suyo) que además consulta los reportes en solo lectura: la auditoría (usuarios, visitas, vehículos, accesos, mensajes y reportes) y el Sistema Financiero (tablero, residentes sin DPI, estado de cuenta, contabilidad y reportes). No escribe nada ni asigna privilegios. En el formulario de usuario nuevo se elige la plantilla y el rol queda en vecino; desde `vecino.html` ve botones hacia Auditoría y Finanzas, y desde la auditoría puede volver a Mi panel. Teléfonos, correos y DPI se ocultan en pantalla (las reglas dejan leer los usuarios y los datos financieros a quien tiene `usuarios.ver` o `finanzas.ver`); los códigos de acceso y los contactos de emergencia sí los niegan las reglas.

Dónde se usa: en `admin.html`, botón **Configuración** (`admin.html#configuracion`): pestañas Usuarios (lista con filtro por rol y Agregar Usuario), Privilegios (usuarios a la izquierda, tarjetas por módulo a la derecha, plantillas y Guardar / Descartar) y Plantillas (las del sistema en solo lectura; las del condominio se crean, editan y borran); el escudo de cada usuario del panel abre el mismo editor en una ventana. También en `master.html`, y en `garita.html`, `auditor.html`, `vecino.html`, `finanzas.html` y `rondin/` (ver `rondin/js/sisdel-api.js`).

<!-- BEGIN tabla-privilegios (scripts/generar-tabla-privilegios.mjs) -->

177 privilegios: 35 paraguas y 142 acciones. **Garantía** dice quién hace cumplir cada uno: *Reglas* = las reglas de Firestore (o el servidor) lo rechazan aunque se salten la pantalla; *Pantalla* = solo oculta o bloquea en la interfaz (lectura de datos que las reglas no separan por campo).

### Privilegios de gerente

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `finanzas.residentes_eliminar` | Eliminar residentes **(sensible)**. Quitar del Sistema Financiero a un residente que no tiene movimientos. | los de su paraguas | Reglas |
| `finanzas.residentes_finiquitar` | Finiquitar y reactivar residentes **(sensible)**. Cerrar la relación con un residente (deja de cobrársele) o reactivarlo. | los de su paraguas | Reglas |
| `usuarios.vecinos_nombre` | Cambiar el nombre de los residentes **(sensible)**. Corregir o cambiar el nombre de un residente, en el Sistema Financiero, en la ficha del vecino o en Rondas. Sin este privilegio el nombre se ve pero no se cambia (al registrar un residente nuevo sí se escribe). | los de su paraguas | Reglas |
| `finanzas.saldos_modificar` | Modificar saldos de residentes **(sensible)**. Todo lo que cambia lo que debe un residente fuera de sus pagos: cargos especiales y multas, cuotas por mes, anular cargos y cuotas y corregir cuotas duplicadas (cada uno se puede quitar abajo). Registrar pagos y la Cuota del mes de todos no lo necesitan. | los de su paraguas | Reglas |
| `finanzas.cargos_crear` | Crear cargos especiales y multas **(sensible)**. Un cargo a todos los residentes o a uno solo, con el concepto que se elija. | los de su paraguas | Reglas |
| `finanzas.cargos_anular` | Anular cargos y cuotas **(sensible)**. Anular una cuota o un cargo especial desde el estado de cuenta. | los de su paraguas | Reglas |
| `finanzas.cuotas_meses` | Cargar cuotas por mes a un residente. Elegir los meses que se le cobran al crear o editar un residente ("Cargar cuotas por mes"). Empieza apagado: solo lo tiene a quien se le marque aquí. | los de su paraguas | Reglas |
| `finanzas.cuotas_corregir` | Corregir cuotas duplicadas **(sensible)**. Anular en bloque las cuotas repetidas. | los de su paraguas | Reglas |
| `finanzas.saldos_ajustar` | Actualización de saldo de un residente **(sensible)**. La opción «Actualización de saldo» del menú de cada residente y del estado de cuenta: escribir el saldo correcto (o cuánto sube o baja lo que debe), con el motivo y al menos una imagen de respaldo. No registra dinero; cada cambio queda con quién lo hizo, su motivo y su respaldo, y se puede anular. | los de su paraguas | Reglas |
| `finanzas.reportes_correcciones` | Reporte gerencial: corrección de saldos **(sensible)**. Reportes > Gerencial > Corrección de saldos: cada actualización de saldo (y, si se elige, cada descuento de mora) con su fecha, el usuario que la hizo, el lote, el monto anterior, el monto ajustado, la diferencia, el motivo, el respaldo y si se anuló; por período, usuario o búsqueda, con gráfica, Imprimir, PDF, Excel y WhatsApp (sacarlo pide «Exportar e imprimir»). | los de su paraguas | Pantalla |
| `finanzas.pagos_fecha` | Cambiar la fecha de un pago al registrarlo **(sensible)**. Registrar un pago con una fecha anterior a hoy (por ejemplo, una boleta de días atrás); la fecha cuenta para la mora. Sin este privilegio el pago queda con la fecha y la hora en que se registra. | los de su paraguas | Reglas |
| `finanzas.pagos_anular` | Anular ingresos (pagos) **(sensible)**. Anular un pago registrado por error (Contabilidad > Anular, o desde su detalle). El residente vuelve a deber ese monto y, si entró a una cuenta de Bancos, se quita de ella. Queda con su motivo y quién lo anuló; nunca se borra. | los de su paraguas | Reglas |
| `finanzas.pagos_aplicar` | Corregir a qué se aplicó un pago **(sensible)**. En el detalle de un pago: «Corregir a qué se aplicó», marcar los meses o cargos a los que corresponde (por ejemplo, un pago de noviembre que se aplicó a octubre porque debía octubre). El monto, el residente, la fecha y el comprobante no cambian; queda el motivo, quién lo corrigió y cómo estaba antes. | los de su paraguas | Reglas |
| `finanzas.egresos_anular` | Anular egresos (gastos) **(sensible)**. Anular un gasto registrado por error (Contabilidad > Anular, o desde su detalle). Si salió de una cuenta de Bancos, se devuelve a ella. Queda con su motivo y quién lo anuló; nunca se borra. | los de su paraguas | Reglas |
| `finanzas.mora_descontar` | Descontar mora a un residente **(sensible)**. La pestaña Descontar mora del Ingreso: quitar la mora de los meses que se marquen, o escribir un total que se descuenta de los meses más recientes con mora. Baja lo que debe el residente sin registrar dinero; cada descuento queda con su motivo y quién lo hizo, y se puede anular. | los de su paraguas | Reglas |
| `finanzas.reportes_descuentos` | Reporte de descuentos de mora **(sensible)**. Cada descuento de mora: fecha, residente, meses, mora descontada, saldo antes y después, motivo y quién lo hizo, con gráfica, Imprimir, PDF, Excel y WhatsApp. | los de su paraguas | Pantalla |
| `usuarios.codigos` | Ver y cambiar las claves de acceso **(sensible)**. Ver y reemplazar la clave (código de acceso) de los vecinos, guardias, auditores y supervisores; también muestra la clave de cada residente, bajo su nombre, en la lista de Residentes del Sistema Financiero. Equivale a poder entrar como cualquiera de ellos; los de administradores y operadores solo con Asignar privilegios. | `admin` | Reglas |
| `usuarios.eliminar` | Eliminar usuarios **(sensible)**. Borrar usuarios (también vecinos) con su código, vehículos y visitas desde el panel de administración (necesita poder ver las claves). | `admin` | Reglas |

### Usuarios y vecinos

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `usuarios.panel` | Entrar al panel de administración. Abre admin.html: lista de usuarios, estadísticas y mensajes. | `admin` | Pantalla |
| `usuarios.estadisticas` | Ver las estadísticas del panel. Usuarios, vecinos, morosos y visitas de hoy, en la parte de arriba del panel. | los de su paraguas | Pantalla |
| `usuarios.ver` | Ver usuarios y vecinos. Consultar la lista de vecinos y personal (sin códigos de acceso). | `admin`, `policia`, `supervisor`, `auditor` | Reglas |
| `usuarios.contacto` | Ver teléfono y correo. Los datos de contacto de cada usuario en las listas y el detalle. | los de su paraguas | Pantalla |
| `usuarios.pagos_ver` | Ver el estado de pago. Si un vecino está al día o moroso, y el recuento de morosos. | los de su paraguas | Pantalla |
| `usuarios.crear` | Crear usuarios. Registrar vecinos con su código de acceso. Crear guardias, auditores, supervisores, administradores y operadores exige además Asignar privilegios (los guardias también los crea quien tiene Registrar guardias). | `admin` | Reglas |
| `guardias.crear` | Registrar guardias **(sensible)**. Crear guardias (solo ese rol) y ver el código de acceso de los guardias; con él se puede entrar como cualquier guardia. | `admin`, `supervisor` | Reglas |
| `usuarios.editar` | Editar usuarios. Cambiar nombre, casa, teléfono y cargo de un usuario. | `admin` | Reglas |
| `usuarios.estado` | Activar o desactivar usuarios **(sensible)**. Un usuario desactivado no puede entrar hasta que se vuelva a activar. | los de su paraguas | Reglas |
| `usuarios.pago` | Cambiar el estado de pago **(sensible)**. Marcar a un vecino como moroso o al día a mano (con la mora automática lo calcula el Sistema Financiero). | los de su paraguas | Reglas |
| `usuarios.ficha` | Botón Editar de la ficha del vecino **(sensible)**. La ventana del vecino se abre en solo lectura y este botón la desbloquea. Además deja ver y cambiar los datos del propietario (nombre, NIT, dirección, DPI y observaciones) aunque no use el Sistema Financiero. El agua, el cobro y las cuotas siguen pidiendo sus privilegios del Sistema Financiero. | los de su paraguas | Reglas |
| `usuarios.actualizaciones` | Revisar y aplicar la actualización de datos de los vecinos **(sensible)**. Los vecinos confirman o corrigen su lote, teléfono, correo, NIT y DPI en su portal; esos datos quedan en una lista y no cambian la base hasta que la administración los revisa y los aplica con su propia clave. Al aplicarlos se cambia el lote, el teléfono y el correo del vecino y los datos de su ficha (NIT, DPI, propietario y dirección). | los de su paraguas | Reglas |
| `usuarios.emergencia` | Editar contactos de emergencia de vecinos. Los familiares a quienes avisa el botón de pánico de un vecino. | los de su paraguas | Reglas |
| `usuarios.privilegios` | Asignar privilegios **(sensible)**. Cambiar los privilegios de otros usuarios y crear, editar o eliminar administradores y operadores. Equivale a control total del condominio: darlo solo a administradores de confianza. Solo puede tenerlo un administrador o un operador. | `admin` | Reglas |
| `plantillas.gestionar` | Crear, editar y borrar plantillas. Las plantillas de privilegios propias del condominio (las del sistema no se pueden cambiar). | los de su paraguas | Reglas |

### Mensajes

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `mensajes.recibir` | Recibir mensajes. Leer los avisos que la administración manda a su grupo y marcarlos como leídos. | `admin`, `policia`, `supervisor`, `auditor`, `vecino`, `operador` | Reglas |
| `mensajes.enviar` | Enviar mensajes. Escribir avisos para vecinos y guardias en Administración > Mensajes. El botón «Mensajes masivos» de Finanzas es otro privilegio: «Mensajes masivos a los residentes». | `admin` | Reglas |
| `mensajes.eliminar` | Borrar mensajes enviados. Quitar un aviso ya enviado. | los de su paraguas | Reglas |
| `mensajes.historial` | Ver todos los mensajes. Leer los mensajes enviados a cualquier grupo, no solo los propios. | `admin`, `auditor` | Reglas |

### Visitas y vehículos

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `visitas.ver` | Ver visitas. Consultar las visitas de todos los vecinos. | `admin`, `policia`, `auditor` | Reglas |
| `vehiculos.ver` | Ver vehículos. Consultar las placas y marbetes de todos los vecinos. | los de su paraguas | Reglas |
| `visitas.gestionar` | Administrar visitas y vehículos. Acceso a crear, editar y borrar visitas y vehículos de cualquier vecino. | `admin` | Reglas |
| `visitas.crear` | Crear visitas. Registrar una visita a nombre de cualquier vecino. | los de su paraguas | Reglas |
| `visitas.editar` | Editar visitas. Cambiar los datos de una visita. | los de su paraguas | Reglas |
| `visitas.eliminar` | Borrar visitas **(sensible)**. Quitar visitas del registro. | los de su paraguas | Reglas |
| `vehiculos.crear` | Registrar vehículos. Agregar placas a un vecino, al crearlo o después. | los de su paraguas | Reglas |
| `vehiculos.editar` | Editar vehículos. Cambiar los datos de un vehículo. | los de su paraguas | Reglas |
| `vehiculos.eliminar` | Quitar vehículos **(sensible)**. Borrar placas de un vecino. | los de su paraguas | Reglas |
| `garita.historial_borrar` | Borrar el historial de la cámara **(sensible)**. Quitar lecturas del historial de accesos de la cámara. | los de su paraguas | Reglas |

### Garita y cámara

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `garita.operar` | Operar la garita. Abre garita.html: verificar vecinos y registrar ingresos. | `admin`, `policia` | Pantalla |
| `garita.escanear` | Usar el escáner QR. Abrir la cámara del dispositivo para leer códigos QR de visitas y marbetes. | los de su paraguas | Pantalla |
| `garita.verificar` | Verificar un código a mano. Escribir el código de acceso, la placa o el QR para validar a una persona (lo valida el servidor). | los de su paraguas | Reglas |
| `garita.ingreso` | Registrar ingresos. Confirmar el ingreso de una visita, un vehículo o un residente. | los de su paraguas | Reglas |
| `garita.salida` | Registrar salidas. Confirmar la salida de una visita, un vehículo o un residente. | los de su paraguas | Reglas |
| `garita.visitas_dia` | Ver las visitas del día. La lista de visitas esperadas hoy, con su botón Validar. | los de su paraguas | Pantalla |
| `garita.lector` | Usar el escáner manual (lector de pistola). Leer marbetes, pases de visita y claves con un lector de códigos USB, sin tocar la pantalla: muestra el marbete y registra el ingreso solo. | los de su paraguas | Pantalla |
| `garita.configurar` | Configurar la Central de Monitoreo. El botón Configuración de la Central de Monitoreo (garita.html): escáner manual, tiempo del marbete en pantalla, sonido, pantalla completa y la sirena de esta computadora (se guarda en la computadora de la garita). | los de su paraguas | Pantalla |
| `garita.camara` | Ver el historial de la cámara. Consultar los accesos y lecturas de la cámara de placas. | `admin`, `policia`, `auditor` | Reglas |
| `garita.vivo` | Recibir avisos en vivo de la cámara. Aviso y pantalla grande cada vez que la cámara lee una placa. | los de su paraguas | Pantalla |
| `garita.historial` | Ver el historial de accesos del día. Los últimos ingresos del día en la garita. | los de su paraguas | Pantalla |

### Panel del vecino

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `vecino.visitas` | Crear pases de visita. El vecino genera y cancela los pases de sus visitas. | `vecino` | Reglas |
| `vecino.temporal` | Crear accesos temporales. Un pase válido por varios días para un invitado. | los de su paraguas | Reglas |
| `vecino.compartir` | Compartir y descargar el pase. Enviar el pase por WhatsApp o descargarlo como imagen. | los de su paraguas | Pantalla |
| `vecino.historial` | Ver sus visitas recientes. La lista de sus visitas y su estado. | `vecino` | Reglas |
| `vecino.vehiculos` | Registrar sus vehículos. El vecino registra sus vehículos. | `vecino` | Reglas |
| `vecino.vehiculos_quitar` | Quitar sus vehículos. El vecino borra un vehículo registrado. | los de su paraguas | Reglas |
| `vecino.marbete` | Ver y descargar su marbete. El pase vehicular con su código QR. | los de su paraguas | Pantalla |
| `vecino.ficha` | Ver y editar su ficha. En su panel, el vecino ve su ficha (casa, fase, contacto, propietario y agua del lote) y con el botón Editar cambia su teléfono, su correo y los datos del propietario (nombre, NIT, dirección y DPI). No cambia su nombre, su casa, el agua ni lo que se le cobra. | `vecino` | Reglas |
| `vecino.contactos` | Editar sus contactos de emergencia. Los familiares a quienes avisa su botón de pánico. | `vecino` | Reglas |
| `panico.activar` | Usar el botón de pánico. Enviar una alerta de pánico a la garita y a la administración. | `vecino`, `policia`, `supervisor` | Reglas |
| `panico.cancelar` | Cancelar su alerta. El vecino anula su alerta de pánico mientras siga activa. | los de su paraguas | Reglas |
| `vecino.configurar` | Encender o apagar el marbete y los pases de visita del vecino **(sensible)**. Configuración > Panel del vecino: decide, para todos los vecinos del condominio, si al entrar con su clave pueden ver y descargar el marbete de sus vehículos y si pueden generar pases de visita (y accesos temporales). Apagado vale aunque el vecino tenga el privilegio. También fija los límites de los pases (máximo de acompañantes por pase y pases por día para cada vecino), en Finanzas > Configuración. Solo un administrador o un operador puede tenerlo. | `admin` | Reglas |

### Alertas de pánico

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `panico.ver` | Ver alertas de pánico. Ver las alertas activas y su historial. | `admin`, `policia`, `supervisor`, `auditor` | Reglas |
| `panico.contactos` | Ver los contactos de emergencia. Los familiares registrados por los vecinos. | los de su paraguas | Reglas |
| `panico.avisos` | Recibir avisos y sirena. La barra roja y el sonido cuando llega una alerta nueva. | los de su paraguas | Pantalla |
| `panico.atender` | Atender alertas de pánico. Marcar las alertas como atendidas. | `admin`, `policia`, `supervisor` | Reglas |
| `panico.resolver` | Resolver alertas de pánico. Cerrar una alerta con sus notas. | los de su paraguas | Reglas |
| `panico.configurar` | Configurar el botón de pánico **(sensible)**. Configuración > Botón de pánico: los teléfonos de la garita y de la PNC que reciben cada alerta, el título y las indicaciones de su aviso, lo que se les dice a los familiares y la firma; y enviarles un mensaje de prueba. El interruptor «Vecinos usarán botón de pánico» de esa pestaña pide además «Activar o apagar el botón de pánico de los vecinos». | `admin` | Reglas |

### Sistema Financiero (OIKOS)

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `finanzas.ver` | Leer datos financieros. Leer cuotas, cargos, pagos y egresos (solo lectura). Las reglas dejan leer los datos a quien lo tiene; qué pantallas ve en OIKOS lo decide cada privilegio de abajo. | `admin`, `auditor` | Reglas |
| `finanzas.usar` | Usar el Sistema Financiero **(sensible)**. Abre finanzas.html. Con él vienen todas las pantallas y acciones de abajo; se pueden quitar una por una. Para registrar residentes nuevos o cambiar sus datos desde ahí también necesita Crear usuarios y Editar usuarios. | `admin` | Reglas |
| `finanzas.tablero_ver` | Ver el tablero. Saldo en caja, total de ingresos y gastos, gráfica de tendencia y alerta de residentes en mora. | los de su paraguas | Pantalla |
| `finanzas.residentes_ver` | Ver residentes. La lista de residentes con su saldo y mora, y el buscador. | los de su paraguas | Pantalla |
| `finanzas.residentes_datos` | Ver DPI, lote y observaciones **(sensible)**. Las columnas y campos de datos personales del residente (el DPI viaja con los datos financieros: esto solo lo oculta en pantalla). | los de su paraguas | Pantalla |
| `finanzas.residentes_estado` | Ver estado de cuenta y detalle de movimientos. Abrir el estado de cuenta de un residente y el detalle de cada movimiento. | los de su paraguas | Pantalla |
| `finanzas.residentes_crear` | Registrar residentes nuevos **(sensible)**. Crea también al vecino en SISDEL con su código de acceso (que se muestra al guardar): equivale a poder entrar como ese vecino. | los de su paraguas | Reglas |
| `finanzas.residentes_editar` | Editar residentes (edición total). Cambiar todos los datos del residente en el Sistema Financiero: teléfono, correo, fase, lote, tipo de propiedad, Airbnb, datos del propietario (nombre, NIT, dirección, DPI y observaciones) y el agua del lote (el nombre pide además «Cambiar el nombre de los residentes»). Para que alguien solo corrija el NIT y el teléfono, quítele este y márquele «Editar residentes: solo NIT, teléfono, lote o casa y Airbnb». | los de su paraguas | Reglas |
| `finanzas.residentes_editar_limitado` | Editar residentes: solo NIT, teléfono, lote o casa y Airbnb. Edición limitada del residente, por seguridad: solo cambia su teléfono, si la propiedad es «Solo lote» o «Casa con lote», si la casa está en Airbnb (con su encargado) y el NIT. El nombre, el número de lote, la fase, el correo, los demás datos del propietario (nombre, dirección, DPI y observaciones) y el agua se ven pero no se cambian. Empieza apagado: solo lo tiene a quien se le marque aquí (con «Editar residentes (edición total)» no hace falta). | los de su paraguas | Reglas |
| `finanzas.residentes_contactar` | Mensajes masivos a los residentes. El botón «Mensajes masivos» de Residentes en Finanzas (y «Contactar» de cada residente): escribir a los residentes por WhatsApp, uno por uno o a todos desde el WhatsApp del condominio (lo envía el servidor, de a poco), o por garita.app (a cada uno en su campana de Mensajes). Viene con «Usar el Sistema Financiero»: para que alguien no lo tenga, desmárquelo aquí. No es «Enviar mensajes» de la tarjeta Mensajes. | los de su paraguas | Reglas |
| `finanzas.residentes_panico` | Generar el código del botón de pánico. La opción «Generar código botón de pánico» del menú de cada residente: la tarjeta con su QR para imprimir, descargar en PDF, copiar el enlace o enviarlo por WhatsApp. No da acceso a los mensajes a los residentes (quien tiene «Mensajes a los residentes» también la ve). Entregar la clave con el QR pide además ver las claves de acceso. | los de su paraguas | Pantalla |
| `finanzas.marbete_general` | Marbete general del propietario **(sensible)**. Generar, imprimir y enviar el marbete general de cada residente: no lleva placas y sirve para identificar al propietario en la garita (al leerlo solo se ve un nombre, un apellido y el lote). Está en «Marbete general» del menú de cada residente y en Mensajes masivos (para enviarlo por WhatsApp hace falta también «Mensajes masivos a los residentes»). Quien lo tiene crea los códigos del QR. | los de su paraguas | Reglas |
| `finanzas.cuotas_mes` | Cuota del mes: aplicarla a todos los residentes **(sensible)**. El botón Cuota del mes de Residentes y la generación automática de cuotas: carga la cuota de un mes a todos los residentes. Con el cobro manual activado en Configuración, cada vez pide la clave de quien la aplica. Empieza apagado para todos, también para el administrador: solo lo tiene a quien se le marque aquí (al administrador se lo marca el Master). | los de su paraguas | Reglas |
| `finanzas.contabilidad_ver` | Ver la contabilidad. La lista de pagos y egresos con sus filtros y detalle. | los de su paraguas | Pantalla |
| `finanzas.comprobantes` | Imprimir y descargar comprobantes. El comprobante de un ingreso o egreso y la imagen del documento adjunto. | los de su paraguas | Pantalla |
| `finanzas.pagos_registrar` | Registrar pagos. Registrar el pago de un residente, con su documento y observaciones. | los de su paraguas | Reglas |
| `finanzas.egresos_registrar` | Registrar egresos. Registrar un gasto del condominio, con su categoría y documento. | los de su paraguas | Reglas |
| `finanzas.reportes_ingresos` | Reporte de ingresos por período. Ingresos por mes con el detalle de cada uno. | los de su paraguas | Pantalla |
| `finanzas.reportes_morosos` | Reporte de morosos. Residentes en mora y meses adeudados, y las listas de al día y morosos. | los de su paraguas | Pantalla |
| `finanzas.reportes_presupuesto` | Reporte de gastos contra el presupuesto. Por categoría, lo presupuestado, lo gastado, lo que queda y su semáforo, del mes o del año, con gráfica, Imprimir, PDF, Excel y WhatsApp. | los de su paraguas | Pantalla |
| `finanzas.reportes_gastos` | Reporte de gastos por categoría. En qué se gasta el dinero del condominio. | los de su paraguas | Pantalla |
| `finanzas.reportes_libro` | Estado de cuenta general. El libro cronológico de pagos y egresos con saldo acumulado. | los de su paraguas | Pantalla |
| `finanzas.reportes_resumen` | Reporte financiero mensual o por período. Ingresos netos, gastos y balance, con su resumen para WhatsApp. | los de su paraguas | Pantalla |
| `finanzas.reportes_marbetes` | Reporte de marbetes por fase **(sensible)**. Los vehículos de los vecinos agrupados por fase (lote o casa, residente, placa, marca, color y código del marbete) para imprimir y entregar los marbetes, con sus calcomanías con código QR. Quien la usa también registra las placas de un vecino y le gestiona visitas (menú de cada residente: «Gestionar visita»), por eso marcarla marca también «Registrar vehículos» y «Crear visitas» (solo esas dos, sin editar ni borrar nada). | los de su paraguas | Pantalla |
| `finanzas.reportes_visitas` | Reporte de visitas autorizadas por residente **(sensible)**. Los pases de visita que autorizó cada vecino: fecha, hora, visitante, placa, tiempo autorizado, cuándo ingresó y cuándo salió del condominio; por vecino, fecha o visitante, con búsqueda por nombre o placa e Imprimir, PDF, Excel y WhatsApp. | los de su paraguas | Pantalla |
| `finanzas.reportes_exportar` | Exportar e imprimir **(sensible)**. Descargar o imprimir reportes, estados de cuenta y listas en PDF o Excel: saca datos del sistema. | los de su paraguas | Pantalla |
| `finanzas.bancos_ver` | Ver bancos. Las cuentas bancarias con su saldo y sus movimientos (el menú Bancos y el saldo en bancos del tablero). Los pagos y gastos que se registran entran solos a la cuenta favorita. Solo lo trae el administrador: a cualquier otro usuario hay que marcárselo. | los de su paraguas | Pantalla |
| `finanzas.bancos_cuentas` | Abrir y editar cuentas bancarias **(sensible)**. Abrir una cuenta (banco, número, tipo, moneda y saldo de inicio), cambiar sus datos y corregir su saldo de inicio (con su motivo; queda en la bitácora). La cuenta favorita solo la cambia el administrador con su código. | los de su paraguas | Reglas |
| `finanzas.bancos_movimientos` | Registrar movimientos bancarios. Depósitos, retiros, transferencias entre cuentas, cheques, comisiones, intereses y ajustes. | los de su paraguas | Reglas |
| `finanzas.bancos_anular` | Anular movimientos bancarios **(sensible)**. Anular un movimiento registrado a mano (queda con su motivo; nunca se borra). | los de su paraguas | Reglas |
| `finanzas.presupuesto_ver` | Ver el presupuesto. El presupuesto anual y el de cada mes por categoría de gasto, comparado con lo gastado y con su semáforo (verde, amarillo y rojo), y su tarjeta en el tablero. | los de su paraguas | Pantalla |
| `finanzas.presupuesto_editar` | Definir y cambiar el presupuesto **(sensible)**. Escribir el presupuesto del año y el de cada mes por categoría, agregar líneas y copiar el año anterior. Cada cambio queda en la bitácora y nada se borra. Solo lo trae el administrador: a cualquier otro hay que marcárselo. | los de su paraguas | Reglas |
| `finanzas.config_ver` | Ver la configuración. La pantalla de configuración con la cuota, el cobro y los conceptos. | los de su paraguas | Pantalla |
| `finanzas.config_general` | Cambiar nombre, idioma, moneda y tema. Estos datos son comunes a todos los usuarios del condominio. | los de su paraguas | Reglas |
| `finanzas.config_cuota` | Cambiar la cuota y el cobro **(sensible)**. Cuota mensual, día de cobro, días de gracia y cobro automático o manual: decide lo que se cobra y quién está en mora. | los de su paraguas | Reglas |
| `finanzas.config_conceptos` | Editar los conceptos frecuentes. Los conceptos de ingresos y egresos que se repiten. | los de su paraguas | Reglas |
| `finanzas.deshacer` | Deshacer y rehacer **(sensible)**. Los botones Deshacer y Rehacer (y Ctrl+Z): quitan el alta de un cargo o una cuota o devuelven una anulación, solo de movimientos hechos en las últimas 2 horas. Un pago o un egreso solo se anula con su privilegio de gerente. | los de su paraguas | Reglas |
| `finanzas.whatsapp_chat` | Chat de WhatsApp con residentes **(sensible)**. La pantalla Chats WhatsApp de OIKOS: ver las conversaciones con los residentes (lo que se les envió, si les llegó y si lo leyeron, y lo que respondieron) y contestarles desde el WhatsApp del condominio. Son conversaciones privadas. | `admin` | Reglas |
| `finanzas.whatsapp_chat_borrar` | Borrar mensajes del chat para todos **(sensible)**. En Chats WhatsApp, borrar un mensaje enviado «para todos»: deja de verse en el chat para todos los usuarios de la oficina y, donde WhatsApp lo permite, se retira del teléfono del vecino. Queda anotado quién lo borró y se puede restaurar. Borrar «solo para mí» no necesita este privilegio. Viene con el chat de WhatsApp: para que alguien no lo tenga, desmárquelo aquí. | los de su paraguas | Reglas |

### Rondas de vigilancia (RONDIN)

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `rondas.ver` | Ver el panel de rondas. Abre RONDIN en solo lectura: rutas, turnos, rondas, incidentes y posición de los guardias. Con él vienen todas las pantallas de lectura de abajo. | `admin`, `supervisor`, `auditor` | Reglas |
| `rondas.gestionar` | Administrar rondas. Crear rutas y asignaciones, atender alertas, manejar drones y la configuración. Con él vienen todas las acciones de administración de abajo. | `admin`, `supervisor` | Reglas |
| `rondas.patrullar` | Patrullar. La vista del guardia en el teléfono. Con él vienen todas las acciones de patrulla de abajo. | `policia`, `supervisor` | Reglas |
| `rondas.panel_ver` | Ver el panel principal. Los indicadores, el cumplimiento por guardia y la actividad reciente. | los de su paraguas | Pantalla |
| `rondas.reportes_ver` | Ver la inteligencia operativa. El ranking de guardias, la salud de las rutas, la tendencia semanal y las recomendaciones. | los de su paraguas | Pantalla |
| `rondas.reportes_imprimir` | Imprimir el reporte semanal **(sensible)**. El reporte del Director General con el desempeño del personal y los incidentes. | los de su paraguas | Pantalla |
| `rondas.rutas_ver` | Ver rutas y puntos. El menú Ruta de Monitoreo con sus rutas y puntos de control. | los de su paraguas | Reglas |
| `rondas.rutas_crear` | Crear y editar rutas. La ruta con su nombre, color y descripción. | los de su paraguas | Reglas |
| `rondas.rutas_eliminar` | Eliminar rutas **(sensible)**. Desactivar una ruta: deja de patrullarse. | los de su paraguas | Reglas |
| `rondas.puntos_crear` | Agregar puntos de control. Un punto nuevo con su ubicación y radio. | los de su paraguas | Reglas |
| `rondas.puntos_editar` | Renombrar puntos de control. Cambiar el nombre de un punto. | los de su paraguas | Reglas |
| `rondas.puntos_eliminar` | Eliminar puntos de control **(sensible)**. Quitar un punto de la ruta. | los de su paraguas | Reglas |
| `rondas.asignaciones_ver` | Ver la programación de cobertura. Qué guardia cubre cada ruta y en qué fechas. | los de su paraguas | Reglas |
| `rondas.asignaciones_crear` | Asignar guardias a rutas. Programar el turno de un guardia (12 horas, 24x24 o personalizado). | los de su paraguas | Reglas |
| `rondas.asignaciones_editar` | Editar asignaciones. Cambiar fechas, horarios o guardia de una asignación. | los de su paraguas | Reglas |
| `rondas.asignaciones_eliminar` | Quitar asignaciones **(sensible)**. Borrar una asignación (se borra el registro). | los de su paraguas | Reglas |
| `rondas.monitoreo_ver` | Ver el mapa en vivo **(sensible)**. La posición de los guardias en el mapa (es información de ubicación del personal). | los de su paraguas | Reglas |
| `rondas.monitoreo_historial` | Ver el historial de ubicaciones **(sensible)**. Dónde estuvo cada guardia en las últimas horas. | los de su paraguas | Reglas |
| `rondas.recorridos_ver` | Ver visitas a puntos (línea de tiempo, visitas y mapa). Qué puntos se marcaron, quién y a qué hora. | los de su paraguas | Reglas |
| `rondas.drones_ver` | Ver Rondín Air. La pantalla de drones y su última telemetría. | los de su paraguas | Reglas |
| `rondas.drones_operar` | Operar y despachar drones **(sensible)**. Los comandos del dron y el despliegue automático cuando suena un pánico. | los de su paraguas | Reglas |
| `rondas.drones_registrar` | Registrar drones. Dar de alta un dron. | los de su paraguas | Reglas |
| `rondas.alertas_ver` | Ver las alertas de rondas. El menú Alertas, la campana y los avisos de turno iniciado, punto visitado o abandono. | los de su paraguas | Reglas |
| `rondas.alertas_atender` | Marcar alertas como atendidas. El botón de palomita de cada alerta. | los de su paraguas | Reglas |
| `rondas.alertas_eliminar` | Borrar alertas **(sensible)**. Quitar una alerta del panel (borra evidencia). | los de su paraguas | Reglas |
| `rondas.incidentes_ver` | Ver incidentes. El menú Incidentes y los avisos de incidente nuevo. | los de su paraguas | Reglas |
| `rondas.incidentes_resolver` | Resolver y cerrar incidentes. Cambiar el estado de un incidente. | los de su paraguas | Reglas |
| `rondas.incidentes_reportar` | Reportar incidentes. El botón Reportar Incidente del guardia, con su foto. | los de su paraguas | Reglas |
| `rondas.guardias_ver` | Ver la lista de guardias. El menú Guardias con su estado y teléfono. | los de su paraguas | Pantalla |
| `rondas.guardias_expediente` | Ver el expediente del guardia **(sensible)**. Sangre, edad, dirección, alergias y contacto de emergencia (datos personales y de salud: esto solo lo oculta en pantalla). | los de su paraguas | Pantalla |
| `rondas.supervisores_ver` | Ver supervisores. El menú Supervisores con los guardias que tiene cada uno. | los de su paraguas | Pantalla |
| `rondas.supervisores_asignar` | Asignar guardias a supervisores. Poner o quitar a un guardia del equipo de un supervisor. | los de su paraguas | Reglas |
| `rondas.vecinos_ver` | Ver los vecinos en RONDIN **(sensible)**. El menú Vecinos con sus contactos de emergencia (datos personales). | los de su paraguas | Pantalla |
| `rondas.ajustes_ver` | Ver la configuración de rondas. El menú Configuración. | los de su paraguas | Pantalla |
| `rondas.ajustes_panicovecinos` | Activar o apagar el botón de pánico de los vecinos **(sensible)**. El interruptor «Vecinos usarán botón de pánico» de Configuración > Botón de pánico (antes en Rondas > Configuración): con él los vecinos ven el botón y en Rondas aparece el menú Vecinos. También guarda el país y el logo de RONDIN. | los de su paraguas | Reglas |
| `rondas.patrulla_iniciar` | Iniciar turno y ronda. El botón Iniciar Ronda, con su foto y ubicación. | los de su paraguas | Reglas |
| `rondas.patrulla_terminar` | Terminar ronda y turno. El botón Terminar Ronda. | los de su paraguas | Reglas |
| `rondas.patrulla_marcar` | Marcar puntos de control. Confirmar la visita a cada punto de la ruta. | los de su paraguas | Reglas |
| `rondas.patrulla_rastrear` | Compartir la ubicación durante el turno **(sensible)**. Si se quita, el guardia no aparece en el mapa en vivo. | los de su paraguas | Reglas |

### Auditoría

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `auditoria.ver` | Entrar al panel de auditoría. Abre auditor.html. Cada pestaña pide además su privilegio de lectura de los datos. | `auditor` | Pantalla |
| `auditoria.usuarios` | Pestaña Usuarios. La lista de usuarios del condominio (necesita Ver usuarios). | los de su paraguas | Pantalla |
| `auditoria.visitas` | Pestaña Visitas. Las visitas por rango de fechas (necesita Ver visitas). | los de su paraguas | Pantalla |
| `auditoria.vehiculos` | Pestaña Vehículos. Las placas y marbetes de todos los vecinos (necesita Ver vehículos). | los de su paraguas | Pantalla |
| `auditoria.accesos` | Pestaña Accesos. El historial de la cámara y la garita por rango de fechas (necesita Ver el historial de la cámara). | los de su paraguas | Pantalla |
| `auditoria.mensajes` | Pestaña Mensajes. Todos los mensajes enviados (necesita Ver todos los mensajes). | los de su paraguas | Pantalla |
| `auditoria.reportes` | Pestaña Reportes. El reporte por rango de fechas con gráficas y tablas (necesita ver usuarios, visitas y accesos). | los de su paraguas | Pantalla |
| `auditoria.imprimir` | Imprimir y descargar en PDF. Los botones Imprimir y Descargar PDF del reporte. | los de su paraguas | Pantalla |
| `auditoria.exportar` | Exportar reportes **(sensible)**. Los botones Exportar a Excel y Enviar por WhatsApp del reporte del panel de auditoría: sacan datos del sistema. | `auditor` | Pantalla |
| `auditoria.exportar_accesos` | Excel con los accesos completos. Las lecturas de la cámara y los ingresos del rango. | los de su paraguas | Pantalla |
| `auditoria.exportar_visitas` | Excel con las visitas completas. Las visitas del rango con quién las autorizó. | los de su paraguas | Pantalla |
| `auditoria.exportar_usuarios` | Excel con la lista de usuarios **(sensible)**. La lista de usuarios con teléfono, correo y estado de pago. | los de su paraguas | Pantalla |

### Reportes del administrador

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `reportes.ver` | Abrir el panel de Reportes. El botón Reportes del panel de administración. Cada sección pide además su privilegio y los de lectura de los datos que muestra. | `admin` | Pantalla |
| `reportes.garita` | Reportes de garita. Ingresos y salidas de vecinos y de visitas por período, placas, horas pico y visitas dentro (necesita ver visitas y el historial de la cámara). | los de su paraguas | Pantalla |
| `reportes.morosos` | Listado de morosos a la fecha. Los vecinos en mora hoy, con su casa y los días de atraso (necesita ver el estado de pago). | los de su paraguas | Pantalla |
| `reportes.finanzas` | Accesos a los reportes de Finanzas. Atajos a los reportes del Sistema Financiero; cada uno sigue pidiendo su privilegio de Finanzas. | los de su paraguas | Pantalla |
| `reportes.rondas` | Acceso a los reportes de Rondas. Atajo al panel y al reporte semanal de RONDIN (necesita ver el panel de Rondas). | los de su paraguas | Pantalla |
| `reportes.panico_qr` | QR de pánico de los vecinos. Imprimir o descargar en PDF una tarjeta por vecino con su QR de pánico, su lote y su nombre, para la puerta o el carro. El QR no lleva el código de acceso: la primera vez el vecino vincula su teléfono con su código (o ve su clave una vez si la entrega de claves está activada). | los de su paraguas | Pantalla |
| `reportes.panico_entrega` | Activar o desactivar la entrega de claves con el QR **(sensible)**. El interruptor de Reportes > QR de pánico: mientras está activado, el QR de cada vecino que nunca recibió su clave se la muestra una vez, también en los QR ya pegados en puertas o carros. Necesita ver las claves de acceso. | los de su paraguas | Reglas |
| `reportes.exportar` | Imprimir, PDF, WhatsApp y Excel **(sensible)**. Imprimir los reportes, descargarlos en PDF, enviarlos por WhatsApp y exportarlos a Excel: saca datos del sistema. | los de su paraguas | Pantalla |

### Facturación electrónica (FEL)

| Privilegio | Qué permite | Por defecto | Garantía |
| --- | --- | --- | --- |
| `facturas.ver` | Abrir Facturación y ver el historial **(sensible)**. La página Facturar: los documentos electrónicos emitidos por el condominio (facturas y recibos certificados ante la SAT), su PDF y el contador del mes. Solo sirve en un condominio con la conexión a Digifact configurada. El administrador lo trae; a los demás se les marca. | `admin` | Reglas |
| `facturas.emitir` | Emitir facturas y recibos **(sensible)**. Certificar un documento ante la SAT con el NIT del condominio y buscar el nombre de un NIT. Cada documento emitido tiene validez fiscal. | los de su paraguas | Reglas |
| `facturas.anular` | Anular facturas y recibos **(sensible)**. Anular ante la SAT un documento ya certificado, con su motivo. No se deshace. | los de su paraguas | Reglas |

<!-- END tabla-privilegios -->

### Cómo se hace cumplir en el Sistema Financiero (OIKOS) y en RONDIN

OIKOS (`finanzas/`) y RONDIN (`rondin/`) nacieron como copias de MULTISYS y RONDIN, y desde 2026-11-09 se mantienen solo en este repo. Los privilegios se aplican desde fuera (`finanzas.html`, `finanzas-bloqueo.js`, `rondin/js/sisdel-api.js`), sin ensuciar su código. Cada privilegio se aplica en capas:

| Capa | Qué hace | Dónde | ¿Es seguridad? |
| --- | --- | --- | --- |
| Reglas de Firestore | Rechazan la escritura por colección, tipo de movimiento, campos que cambian y operación (puntos agregados, quitados o renombrados...) | `firestore.rules` | **Sí** |
| Filtro de subida (OIKOS) | Descarta lo que el usuario no puede escribir y deja la copia local igual que la nube (sin datos fantasma) | `finanzas-sync.js` | Ayuda (la barrera real son las reglas) |
| Bloqueo de pantalla (OIKOS) | Oculta menús y botones, bloquea clics, formularios y atajos, redirige a la primera pantalla permitida | `finanzas-bloqueo.js`, `finanzas.html` | No |
| Tabla de rutas y pantallas (RONDIN) | `route()` devuelve 403 si falta el privilegio de la ruta; oculta menús y botones; lista blanca de pantallas | `rondin/js/privilegios-rondin.js`, `rondin/js/sisdel-api.js` | Parcial (cubre la API del cliente, no la consola de Firestore) |

Lo que **garantizan las reglas** (columna *Reglas* de la tabla): ver datos financieros (`finanzas.ver`), registrar pagos, egresos, cargos y cuotas (cada tipo de movimiento con su privilegio), anular (por tipo) y deshacer, editar, finiquitar o eliminar residentes, y la configuración (cuota y cobro, datos generales y conceptos por separado); y en RONDIN las rutas, los puntos de control, las asignaciones, las alertas, los incidentes, los drones, la configuración, la patrulla (iniciar, marcar, terminar, compartir la ubicación) y ver el mapa en vivo y el historial de ubicaciones.

Lo que **solo oculta la pantalla** (columna *Pantalla*): ver el tablero, la lista de residentes, el DPI y el lote (viajan con los datos financieros), el estado de cuenta, la contabilidad, cada reporte y su exportación o impresión, la configuración en solo lectura, y en RONDIN el panel, los reportes, el expediente del guardia y las pantallas de lectura. Las reglas leen los datos financieros o de rondas completos a quien tiene `finanzas.ver` o `rondas.ver`: un usuario técnico podría leerlos desde la consola. Separarlos exigiría guardarlos en documentos distintos.

Detalles que conviene saber:

- **Deshacer** (`finanzas.deshacer`, sensible) solo alcanza movimientos hechos en las últimas 2 horas (reglas y filtro de subida): sin ese límite anularía cualquier movimiento aunque no se tenga "anular pagos".
- **Cuotas manuales:** el botón Cuota del mes, los meses de un residente y un cargo con concepto de cuota escriben el mismo tipo de movimiento y las reglas no los distinguen entre sí; basta cualquiera de los tres privilegios. Las cuotas automáticas (`auto: true`) exigen "Cobrar la cuota del mes". Si OIKOS las genera al abrir para alguien sin ese privilegio, el filtro las descarta en silencio.
- **Registrar un pago** también re-sella al residente y avanza el contador de recibos: las reglas admiten esas escrituras operativas (solo `updated_at`, `receiptCounter`, `chargedMonths`...) a quien use el Sistema Financiero.
- **Residente nuevo desde OIKOS** crea también al vecino con su código (`finanzas.residentes_crear` requiere `usuarios.crear`); el toast muestra el código, así que es sensible.
- **Deshacer y otras PCs:** la pila de Deshacer se vacía cuando llega un cambio de otro equipo o del servidor (antes, deshacer anulaba sin querer un pago registrado en otra PC o las cuotas que el servidor generó de madrugada).
- **Números de recibo:** cada PC parte del mayor número ya emitido en los movimientos, así que una PC con el contador atrasado no repite números; dos PCs sin conexión al mismo tiempo todavía podrían coincidir.
- **Fechas:** los filtros por fecha y las agrupaciones por mes de todos los reportes usan el día del calendario local de Guatemala (las fechas se guardan en UTC: un pago de las 7 pm ya no cae en el día siguiente).
- **Montos:** pagos, egresos y cargos nacen con un monto mayor que cero; lo exigen OIKOS, el filtro de subida y las reglas (un "pago" negativo sería un cargo escondido).
- **Reporte de morosos** parte del saldo real del residente y reparte los pagos sobre todos sus cargos vivos (cuotas de cualquier año y cargos especiales); el total coincide con su saldo. **Estado de cuenta** muestra el saldo anterior al rango y el saldo final real.
- **Sin desglose no hay cuota:** si se borran los montos del desglose la cuota queda en 0 y no se cobra nada (antes se cobraban Q500 por defecto).
- **Sincronización:** cada subida lleva solo los campos que cambiaron en este equipo (un finiquito o un cambio de cuota hecho en otra PC ya no se pisa con una copia vieja), un reintento conserva lo que se sabía de la nube, y un vecino que este equipo ya vio en la nube no se vuelve a crear desde una copia local pendiente si lo eliminaron.
- **Vecino quitado del Sistema Financiero** (eliminado en OIKOS): deja de cobrársele y, si estaba moroso, vuelve a "al día" para la garita.

Para agregar un privilegio: una entrada en `privilegios.js` (con `parent` si es una acción, `requires` si depende de otro, `enforce` y sus roles por defecto si es paraguas), copiar el archivo a `functions/src/privilegios.js`, `cd scripts && npm run reglas` (regenera las funciones `pXxx`) y usar la función en la regla que corresponda; mostrar u ocultar lo que corresponda en la página (`finanzas-bloqueo.js`, `rondin/js/privilegios-rondin.js` o la propia página), regenerar la tabla de este README con `node scripts/generar-tabla-privilegios.mjs` y subir la versión (`?v=`) de los scripts que cambiaron en los HTML. `cd scripts && npm test` avisa si algo no coincide.

## Cuota mensual desglosada

En **Sistema Financiero > Configuración** la cuota mensual se escribe por conceptos: **mantenimiento, agua, recolección de basura, electricidad y otros**. La Cuota Mensual es la suma (no se escribe a mano). Al cobrar la cuota, sea automática, con «Cuota del mes» o desde un residente, queda **una sola línea** cuya descripción nombra solo los conceptos que tienen monto y el mes al que corresponde la cuota (por ejemplo, para octubre de 2026):

| Mantenimiento | Agua | Basura | Resultado |
| --- | --- | --- | --- |
| 400 | 100 | | `Por aporte para mantenimiento y servicio de agua correspondiente a octubre de 2026 Q 500.00` |
| 500 | | | `Por aporte para mantenimiento correspondiente a octubre de 2026 Q 500.00` |
| 300 | 100 | 50 | `Por aporte para mantenimiento, servicio de agua y recolección de basura correspondiente a octubre de 2026 Q 450.00` |

El mes es el de la cuota, no el día en que se registra: la cuota de octubre cobrada en noviembre dice octubre. El detalle del movimiento muestra además cada concepto con su monto. Las cuotas ya cobradas conservan su descripción (las cobradas con desglose antes de este cambio se corrigen con `scripts/cuotas-con-mes.mjs`, que solo cambia el texto); sin desglose configurado la cuota sigue llamándose «Cuota - Mes Año». Cambiar el desglose es un privilegio de la cuota (`finanzas.config_cuota`).

## Datos: respaldo, rastro y condominios grandes

Principio: toda la información vive en el servidor (Firestore), nada se borra y todo cambio deja rastro.

**Rastro (bitácora).** Cada alta, cambio o eliminación de `usuarios`, `vehiculos`, `finanzas_residentes`, `finanzas_movimientos`, `finanzas_config`, `finanzas_bancos` y `finanzas_bancos_movs` queda anotada por el servidor en `condominios/{c}/bitacora`: quién lo hizo, cuándo (hora del servidor), qué documento y el valor de antes y de después de cada campo. Lo eliminado queda con su contenido completo; anular y devolver una anulación quedan como `anular` y `restaurar`. Nadie puede escribirla, cambiarla ni borrarla desde una pantalla. La leen el master, quien asigna privilegios y quien puede ver a la vez usuarios, vehículos y finanzas (el auditor). Todavía no tiene pantalla: se consulta con

```bash
cd scripts && GOOGLE_CLOUD_QUOTA_PROJECT=sisdel-datacenter node ver-bitacora.mjs --condo=<id> --target=prod
```

(`--doc=<id>` muestra todo lo que le pasó a un documento; sin `--target=prod` lee el emulador.)

**Nada se borra.** Un movimiento se anula (`deleted: true`, con motivo y fecha). Al deshacer una anulación la nube recibe `deleted: false` y `restored_at`, y conserva el motivo y la fecha de la anulación. Lo mismo al deshacer la eliminación o el finiquito de un residente.

**Condominios grandes.** Los datos de OIKOS viven en la memoria de `finanzas.html`; cada equipo guarda una copia de los movimientos en IndexedDB solo para abrir rápido (se borra al cerrar sesión) y, al abrir, pide solo lo que cambió según el sello del servidor (`server_at`). Lo que no alcanzó a subir por falta de conexión queda anotado en el equipo al instante y se sube solo al volver; si el navegador no permite guardar nada, al salir se avisa. Medido en el emulador con 719 residentes (Chrome en una Mac; `scripts/seed-carga-grande.mjs` y `medir-carga-grande.mjs`):

| | Antes, 6 meses | Después, 24 meses | Después, 60 meses |
| --- | --- | --- | --- |
| Movimientos | 8 146 | 34 142 | 86 059 |
| Primera apertura (baja todo) | 3,7 s | 6,6 s | 30 s |
| Siguientes aperturas | 3,7 s | 0,5 s | 0,7 s |
| Tablero / lista de residentes | 0,77 s / 0,76 s | 0,02 s / 0,02 s | 0,04 s / 0,02 s |
| Cuota del mes a 719 (calcular + guardar) | 2,9 s + 2,6 s | 0,9 s + 1,6 s | 3,2 s + 2,2 s |
| Memoria en uso | 114 MB | 33 MB | 54 MB |

Antes, con 24 meses no abría (y con el almacenamiento lleno, registrar un pago fallaba sin avisar). Con los mismos datos, la versión anterior y la nueva dan exactamente las mismas cifras (`scripts/cifras-oikos.mjs`). No se probó en Safari de iPhone.

**Protección de la base (activada el 2026-11-15).** Producción tiene:

- Recuperación a cualquier momento de los últimos 7 días (antes solo 1 hora).
- Protección contra el borrado de la base completa.
- Respaldo diario (se guarda 14 días) y respaldo semanal, los domingos (se guarda 14 semanas).

La protección contra borrado cuida la base entera, no cada documento: un documento borrado o cambiado por error se recupera con la recuperación de 7 días o con un respaldo. Para recuperar, se restaura en una base **nueva** (nunca encima de la actual) y desde ahí se copia lo necesario; lo hace una persona con permiso sobre el proyecto. Comprobar el estado:

```bash
gcloud firestore databases describe --database='(default)' --project=sisdel-datacenter --format="yaml(pointInTimeRecoveryEnablement,deleteProtectionState,versionRetentionPeriod)"
```

```bash
gcloud firestore backups list --project=sisdel-datacenter
```

Los respaldos y el historial de 7 días se cobran por espacio guardado; con el tamaño actual de la base es poco, pero conviene mirar la alerta de 5 USD al mes después de la primera semana.

**Al publicar este cambio.** Primero reglas y functions, después el front. Luego, con un cambio de prueba (por ejemplo editar el teléfono de un vecino), comprobar con `ver-bitacora.mjs` que la anotación trae el nombre de quien lo hizo: en el emulador el evento no trae la sesión real, así que ese dato solo se puede comprobar en producción.

## Stack

- **Frontend:** HTML + Vanilla JS, sin build. SDK de Firebase por CDN.
- **Base de datos:** Firestore, proyecto `sisdel-datacenter`.
- **Backend:** Cloud Functions (Node 22) en `functions/`.
- **Login:** código de acceso validado en el servidor, que entrega un token de Firebase Auth.

## Estructura de datos

```
condominios/{condoId}
    usuarios/{userId}               rol, datos, `cargo` y `privilegios` (solo las diferencias con su rol)
    plantillas_privilegios/{id}     plantillas de privilegios del condominio (nombre, rol sugerido, claves)
    visitas/{visitId}
    vehiculos/{vehicleId}
    mensajes/{msgId}                mensajes de la administración (push: false = sin aviso al celular; pushResult = a cuántos teléfonos llegó, lo escribe el servidor)
    camera_logs/{logId}
    salidas/{id}                    salidas de vecinos (vehículo o residente) que registra la garita; las de las visitas van en `visitas.exitedAt`
    accesos/{id}                    REGISTRO de ingresos y salidas (solo se agrega, nunca se cambia ni se borra): un registro con campos propios por cada movimiento de un vecino, su vehículo o una visita (`accesos.js`)
    finanzas_residentes/{userId}    datos financieros del vecino (DPI, NIT, direccion, agua del lote, mismo dueno, lote, notas, finiquito)
    finanzas_movimientos/{id}       cargos, pagos y egresos del Sistema Financiero (`server_at`: sello que pone el servidor en cada cambio)
    finanzas_respaldos/{id}         imagenes de respaldo de una Actualizacion de saldo (una por documento; no se cambian ni se borran)
    finanzas_intentos/{id}          lo que se intento guardar de cada pago o gasto (aparte del movimiento, sin la foto) y las revisiones del Control de recibos (rev_<numero>); solo se agrega
    finanzas_config/oikos_settings  cuota, dia de cobro, moneda
    finanzas_config/bancos          historial de la cuenta favorita de Bancos (solo lo escribe el servidor: setFavoriteBank)
    finanzas_bancos/{id}            cuentas bancarias (banco, numero, tipo, moneda, saldo y fecha de apertura; el saldo no se guarda; historyFrom = desde que dia recibe los pagos y gastos registrados antes de abrirla, historyRule = cuales: pagos, gastos, solo los registrados en Finanzas, solo con foto)
    finanzas_bancos_movs/{id}       movimientos bancarios hechos a mano (depositos, retiros, transferencias, cheques, comisiones...; se anulan, no se borran)
    whatsapp_chats/{telefono}       chat de WhatsApp con un residente (nombres, lotes, ultimo mensaje, no leidos); lo escribe solo el servidor
      wa_mensajes/{id}              cada mensaje que entra o sale, con sus palomitas (en cola, enviado, entregado, leido); no se borran
    fel_config/emisor               emisor de facturación electrónica (NIT, establecimiento, documentos y frases; sin credenciales); lo escribe solo el servidor
    fel_config/logo                 logo del emisor para el PDF de sus documentos (PNG en grises); lo escribe solo el servidor
    facturas/{id}                   documento electrónico emitido con Digifact (estado, receptor, líneas, autorización) y su PDF en archivos/pdf; lo escribe solo el servidor
    fel_uso/{AAAA-MM}               contador de documentos electrónicos del mes
    bitacora/{id}                   rastro de cada cambio a usuarios, vehiculos y Sistema Financiero: quien, cuando y el valor de antes y de despues (solo la escribe el servidor)
    rondas_config/general           configuracion de RONDIN (boton de panico de vecinos)
    rondas_personal/{userId}        expediente del guardia (DPI, sangre, supervisor)
    rondas_rutas/{id}               rutas con sus puntos de control
    rondas_asignaciones/{id}        que guardia patrulla que ruta y cuando
    rondas_turnos/{id}              turnos (check-in y check-out con GPS y foto)
    rondas_rondas/{id}              cada vuelta a la ruta, con su puntaje
    rondas_visitas/{id}             puntos marcados (no se editan)
    rondas_en_vivo/{userId}         posicion actual de cada guardia
    rondas_ubicaciones/{id}         historial de posiciones (30 dias)
    rondas_incidentes/{id}          incidentes reportados en ronda
    rondas_alertas/{id}             alertas del panel de RONDIN (90 dias)
    rondas_fotos/{id}               fotos comprimidas de turnos e incidentes
    rondas_drones/{id}              Rondin Air: drones y su ultima telemetria
    alertas_panico/{id}             boton de panico de vecinos y guardias
    emergencia/{userId}             contactos de emergencia del vecino
    panico_dispositivos/{huella}    telefonos vinculados al QR de panico de cada vecino (solo el servidor)
    ingreso_dispositivos/{huella}   ingreso facil: la llave publica del telefono de cada usuario (Face ID, huella o PIN) o la huella de su ingreso recordado (solo el servidor)
    panico_config/general           Configuracion > Boton de panico: telefonos de la garita y la PNC que reciben cada alerta y los textos del aviso (panico.configurar; con bitacora)
    panico_config/entregas          entrega general de claves con el QR de panico (solo el servidor)
    push_dispositivos/{huella}      telefonos con los avisos al celular activados (direccion del servicio de avisos y llaves; solo el servidor)
codigos/{codigo}            índice único código -> usuario
mensajes_globales/{msgId}   mensajes del master para todos
camera_logs_huerfanos/      lecturas de cámara sin condominio válido
whatsapp_sin_asignar/       mensajes de WhatsApp de números que no son de ningún usuario (solo el master los lee)
whatsapp_estados/           palomitas de WhatsApp de mensajes que no están en ningún chat (p. ej. recordatorios con plantilla); solo el master
_privado/                   solo servidor (huella del código master, límites de intentos, llaves de los avisos al celular en _privado/push, sello de los retos del ingreso fácil en _privado/ingreso)
```

Los códigos de acceso no se guardan dentro del usuario. Así un guardia o un vecino no puede leer el código del administrador.

## Archivos

| Archivo | Qué hace |
| --- | --- |
| `firebase-client.js` | Conexión a Firebase. En localhost usa los emuladores. |
| `sisdel-core.js` | Capa de datos y sesión. Las páginas solo usan `SISDEL.*`. |
| `privilegios.js`, `functions/src/privilegios.js` | Catálogo de privilegios (copia idéntica en las functions). |
| `privilegios-ui.js` | Editor de privilegios por tarjetas, con paraguas y acciones (admin.html y master.html). |
| `firestore.rules` | Permisos por privilegio (con los del rol por defecto) y por condominio. |
| `functions/src/auth.js` | Login (con destino según privilegios) y verificación de códigos en garita. |
| `functions/src/anpr/` | Webhook de la cámara LPR. |
| `rondin/` | SISDEL RONDÍN con su diseño; `rondin/js/sisdel-api.js` lo conecta con la base de SISDEL. |
| `rondas-core.js`, `panico-alertas.js` | Botón de pánico del vecino y alertas de pánico en garita y admin. |
| `panico-boton.js` | El botón de pánico de mantener presionado (círculo que se llena; al terminar dice ALERTA ENVIADA), el mismo en el portal del vecino y en el QR de pánico. |
| `panico-prueba.js` | La prueba del botón de pánico, "Prueba: todo sin novedad": lo que ve el vecino punto por punto (llegó, su ubicación, la recibió la pantalla de la garita, el WhatsApp) y "funciona al 100 %"; en el portal del vecino y en el QR de pánico. |
| `sisdel-actualizaciones.js` | Actualización de datos de los vecinos (lógica pura, UMD): limpia, compara y valida el lote, teléfono, correo, NIT y DPI que el vecino escribe en su portal, arma la solicitud y calcula lo que se aplica. Lo cargan `vecino.html` y `admin.html`. |
| `actualizaciones-ui.js` | La lista de la administración (`admin.html`): solicitudes de los vecinos por revisar, comparación "en el sistema / escribió el vecino", aplicar con la clave del administrador (la verifica el servidor), rechazar con motivo, imprimir, PDF y Excel. |
| `gps-ayuda.js` | Botón "Activar ubicación" y la ayuda para activarla según el teléfono (portal del vecino y QR de pánico). |
| `panico.html`, `panico-qr.js`, `functions/src/panico-qr.js` | QR de pánico por vecino: la tarjeta que se imprime en Reportes, la página que abre al escanearla y las funciones que vinculan el teléfono y envían la alerta. `vendor/qrcode-generator-1.4.4.js` (MIT) dibuja el QR en el navegador. |
| `avisos-push.js`, `avisos-ui.js`, `sw-avisos.js`, `functions/src/avisos-push.js` | Avisos en el celular (notificaciones push): el vecino los activa en su portal (campana) y cada mensaje de la administración le aparece en el teléfono aunque tenga garita.app cerrado. `manifest.webmanifest` e `icono-app-*.png` dejan agregar garita.app a la pantalla de inicio (en el iPhone los avisos solo llegan así). |
| `functions/src/rondas/` | Avisos de pánico por WhatsApp y limpieza diaria de rondas. |
| `functions/src/finanzas/` | Mora automática: cuotas del mes y estado de pago de cada vecino según el Sistema Financiero. |
| `finanzas/` | Sistema Financiero (OIKOS), que se mantiene aquí. `finanzas/sisdel-cuotas.js` arma el desglose de la cuota (`functions/src/finanzas/cuotas.js` es su copia idéntica). |
| `finanzas.html`, `finanzas-sync.js` | Abren OIKOS dentro de SISDEL y sincronizan sus datos con Firestore (con el filtro de subida por privilegios). Los movimientos se bajan por páginas la primera vez y después solo los que cambiaron. |
| `finanzas-datos.js` | Dónde viven los datos de OIKOS en el navegador: la memoria que comparte con `finanzas.html` y la copia del equipo en IndexedDB (ya no localStorage). |
| `functions/src/finanzas/sello.js` | Sello del servidor (`server_at`) de cada movimiento: con él cada equipo pide solo lo que cambió. |
| `functions/src/bitacora/` | Bitácora: el rastro, en el servidor, de cada cambio a usuarios, vehículos y Sistema Financiero. Se consulta con `scripts/ver-bitacora.mjs`. |
| `finanzas-bloqueo.js` | Privilegios dentro de OIKOS: oculta y bloquea en pantalla lo que el usuario no puede usar. |
| `rondin/js/privilegios-rondin.js` | Qué privilegio exige cada ruta, pantalla y botón de RONDIN. |
| `scripts/` | Pruebas, datos de prueba, generadores (`npm run reglas`, `generar-tabla-privilegios.mjs`) y migración. No se publican. |

## Desarrollo local

```bash
firebase emulators:start --only auth,firestore,functions,hosting
```

```bash
cd scripts && npm run seed && npm test
```

`npm test` corre once archivos sin emuladores (privilegios y páginas, exportación de reportes, sincronización financiera, datos de OIKOS en memoria, carreras de la sincronización, bloqueo de pantalla de OIKOS, desglose de la cuota, mora, bitácora, limpieza de rondas y privilegios de RONDIN) y tres contra los emuladores (`test-purga.mjs`: borrado total; `test-finanzas-nube.mjs`: la sincronización financiera entre varios equipos, la copia del equipo, el sello del servidor y la bitácora; `test-emulator.mjs`: login, reglas por rol, privilegios por usuario y por acción, cámara, finanzas y rondas). Con los emuladores arriba: `npm run seed` antes de cada corrida (el login se bloquea tras muchos intentos fallidos). Si una prueba dice que los disparadores de functions no responden, reiniciar los emuladores.

`npm run test:navegador` (no entra en `npm test`: necesita Chrome) prueba el Sistema Financiero en un navegador de verdad: los formularios de OIKOS, deshacer, la cuota del mes, cambios sin conexión, la copia de la versión anterior y el borrado al cerrar sesión.

Luego abrir http://127.0.0.1:5050. Los códigos de prueba están en `scripts/dev-seed.json`.

## Deploy

Siempre desde `main`, uno a la vez.

```bash
firebase deploy --only firestore,functions,hosting
```

Cuando cambian a la vez reglas, functions y front (como el sello del servidor y la bitácora): primero `firebase deploy --only firestore:rules,functions`, después el push a `main` (Vercel publica el front). Las reglas y functions nuevas son compatibles con el front anterior; al revés no.

## Cámara LPR

La cámara envía a `https://garita.app/api/lpr?condominioId=<id del condominio>`.
También se aceptan `/api/anpr`, `/LAPI/*` y `/NotificationInfo/*`.

Decisión de la cámara (`functions/src/anpr/decide.js`): vehículo registrado de un vecino al día abre; moroso con gracia abre con aviso; moroso sin gracia, vecino desactivado o eliminado no abre. Un pase de visita vale lo que vale el vecino que lo dio: si ese vecino está moroso sin gracia o inactivo, su visita tampoco abre (así nadie registra su propia placa como "visita"). La coincidencia parcial de placas exige al menos 6 caracteres. Cada condominio puede tener una **clave secreta de cámara**: se fija con `cd scripts && npm run camera-key -- --condo=<id> --target=prod --generate` (muestra la clave una sola vez y guarda solo su huella en `_privado/camaras/claves/{id}`) y se configura en la cámara como `https://garita.app/api/lpr?condominioId=<id>&key=<clave>` (o encabezado `X-Camera-Key`). Con clave, la cámara de ese condominio solo entra con ella (`--quitar` la vuelve a abrir, `--ver` dice si tiene); sin clave sigue entrando como antes. Sin clave, cualquiera que conozca el id del condominio puede mandarle placas: no abre la puerta, pero consume pases pendientes y llena el historial.

Salidas: la garita (`garita.salida`) confirma la salida de una visita que ya ingresó (`visitas/{id}.exitedAt`, el estado sigue siendo `entered`; una visita está dentro si ingresó y no salió después de ese ingreso) y la de un vecino por marbete o código (`salidas/{id}` con `kind` `vehiculo` o `residente`). Las reglas solo dejan agregar la hora de salida a una visita que ya ingresó y no dejan editar una salida registrada. La cámara solo lee entradas.

Registro de ingresos y salidas (`accesos/{id}`, módulo `accesos.js`, pedido del dueño el 2026-11-20: "cada vez que un vecino ingresa o sale, y lo mismo las visitas, debe quedar guardado en una base de datos para generar reportes"). Cada ingreso y cada salida es UN registro con campos fijos, no texto suelto: `at` (instante) y `day` (día en hora de Guatemala), `direction` (`entrada` | `salida`), `kind` (`residente` = el vecino por su código, `vehiculo` = su placa o marbete, `visita`), `via` (`camara` | `qr` | `codigo` escrito | `lista` de visitas del día | `lector` = lector de códigos USB de la garita), `outcome` (`autorizado` | `aviso_mora` | `denegado`), el vecino (`userId`, `name`, `casa`, `fase`; en una visita, quien la autoriza), `plate`, `vehicleId`, la visita (`visitId`, `visitorName`, `visitType`), `moroso`, `reason`, y quien lo registró (`guardId`, `guardName`; vacío si fue la cámara) y `source` (`garita` | `camara`). Lo escribe la garita con cada confirmación de ingreso o salida (`garita.html`, función `logAccess`) y la cámara de placas con cada lectura (la función `anprWebhook`: cada lectura es una entrada, también las denegadas y las de placas que no son de nadie). Antes el ingreso de un vecino solo quedaba como texto en el historial de la cámara (la placa `RESIDENTE` y un motivo escrito), a una visita solo se le guardaba la última hora de ingreso y de salida (un acceso temporal que entra cada día perdía las anteriores) y no se sabía qué guardia lo había registrado. Las reglas (`match /accesos`) piden `garita.ingreso` para un ingreso y `garita.salida` para una salida, que `guardId` sea quien está conectado y los campos y textos de la lista; no dejan cambiar ni borrar (ni al administrador ni al master); se lee con `garita.camara`. Los registros anteriores al 2026-11-20 siguen solo en `camera_logs`, `salidas` y `visitas`: este registro empieza el día que se publica. El reporte **Registro de ingresos y salidas** (Reportes > Garita y accesos) lo muestra por período, con Imprimir, PDF, Excel y WhatsApp.

Reportes del administrador (`admin.html#reportes`, botón **Reportes** junto a Configuración, `reportes-ui.js`): un catálogo en acordeón, como el módulo de Reportes de MULTISYS (las categorías arrancan cerradas, se abre una a la vez y cada reporte se abre con «Volver al catálogo»). Garita y accesos (resumen por día, ingresos y salidas de vecinos, visitas del período, horas con más ingresos, placas con más ingresos, placas denegadas y visitas por casa, con el mismo rango de fechas), Morosos (morosos a la fecha), Finanzas (OIKOS) (accesos directos a sus reportes: ingresos, gastos por categoría, morosos con meses adeudados, estado de cuenta general y reporte financiero; se abren con `finanzas.html#reportes/<reporte>` y OIKOS sigue calculando las cifras) y Rondas (RONDIN) (acceso al panel y al reporte semanal). Todo reporte propio ofrece **Imprimir, Descargar PDF, Enviar por WhatsApp y Exportar a Excel** (`reportes-export.js`; también el reporte del panel del auditor). El Excel es un `.xlsx` real (una hoja por tabla), el PDF trae el encabezado del condominio y numeración de páginas, y WhatsApp envía un resumen en texto (para el documento completo, PDF o Excel). Cada categoría pide su privilegio `reportes.*` y los de lectura de sus datos; los cuatro botones los da `reportes.exportar` (en el auditor, imprimir y PDF son `auditoria.imprimir`; WhatsApp y Excel, `auditoria.exportar`).

En la garita (`garita.html`): un pase QR vale solo su día (o su rango, si es temporal) y una sola vez; un marbete o código de un vecino desactivado no abre; la verificación manual de códigos (`verifyAccessCode`) solo confirma vecinos, nunca códigos de guardias o administradores, y admite 60 intentos cada 10 minutos por usuario.
