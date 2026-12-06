// Catálogo de servidor: filtra la visibilidad antes de enviar artículos o metadatos al cliente.
export const helpCategories = [
  { id: "general", label: "Ayuda general" },
  { id: "propietarios", label: "Propietarios" },
  { id: "inquilinos", label: "Inquilinos" },
  { id: "gestion", label: "Gestión de comunidades" },
  { id: "administracion", label: "Administración" },
];

export const helpArticles = [
  {
    id: "por-que-no-veo-una-seccion",
    title: "¿Por qué no veo una sección o un artículo?",
    summary: "Qué comprobar si falta algo en el menú, en tu perfil o en el Centro de ayuda.",
    category: "general",
    type: "faq",
    status: "published",
    visibility: { general: true },
    body: [
      {
        heading: "Comprueba con qué cuenta has entrado",
        paragraphs: [
          "Abre el menú de usuario y entra en «Mi perfil». Allí puedes comprobar tu nombre de usuario y consultar los enlaces a las fichas que estén vinculadas a tu cuenta y que puedas abrir.",
          "Si esperabas ver un dato o una ficha y no aparece, contacta con la administración de tu comunidad e indica qué falta. No envíes tu contraseña.",
        ],
      },
      {
        heading: "Busca por el nombre de la tarea",
        paragraphs: [
          "En el Centro de ayuda, prueba con términos concretos, como «contraseña» o «mis datos». Los resultados solo incluyen los artículos disponibles para tu cuenta. Compartir un enlace no da acceso a un artículo que no te corresponde.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "cambiar-o-recuperar-contrasena",
    title: "Cambiar o recuperar mi contraseña",
    summary: "Qué hacer si todavía puedes iniciar sesión o si has olvidado tu contraseña.",
    category: "general",
    type: "faq",
    status: "published",
    visibility: { general: true },
    body: [
      {
        heading: "Si todavía puedes entrar",
        paragraphs: [
          "Abre el menú de usuario y elige «Cambiar contraseña». Introduce la contraseña actual y confirma la nueva. Al guardar se cierran las sesiones de la cuenta; vuelve a iniciar sesión con la nueva contraseña.",
        ],
      },
      {
        heading: "Si no puedes entrar",
        paragraphs: [
          "En la pantalla de acceso, si aparece «Olvidé mi contraseña», indica el correo de tu cuenta. La respuesta no confirma si existe una cuenta con ese correo. Revisa también la carpeta de correo no deseado.",
          "El enlace solo se puede usar una vez y caduca a los 30 minutos. Si pediste varios, utiliza el más reciente. Si la opción no aparece o no recibes el mensaje, contacta con la administración de tu comunidad.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "privacidad-y-datos-de-mi-cuenta",
    title: "Consultar el aviso de privacidad y descargar mis datos",
    summary:
      "Dónde consultar el aviso, descargar una copia de tus datos o pedir la baja de tu cuenta.",
    category: "general",
    type: "guia",
    status: "published",
    visibility: { general: true },
    body: [
      {
        heading: "Aviso y copia de tus datos",
        paragraphs: [
          "Entra en «Mi perfil» → «Privacidad y datos». Abre «Aviso de privacidad» para saber qué datos se tratan, con qué finalidad y durante cuánto tiempo se conservan. Puedes consultar la versión vigente y las anteriores.",
          "«Descargar mis datos» guarda un archivo JSON con los datos personales que la aplicación tiene asociados a tu cuenta. Guárdalo en un lugar privado; puede contener información personal.",
        ],
      },
      {
        heading: "Baja de la cuenta",
        paragraphs: [
          "Usa «Solicitar baja de mi cuenta» y confirma tu contraseña actual. Enviar la solicitud no elimina la cuenta de inmediato. Puedes consultar su estado y cancelarla mientras esté pendiente.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "reportar-un-error",
    title: "Reportar un error de la aplicación",
    summary: "Cómo enviar un reporte con los pasos necesarios para repetir el problema.",
    category: "general",
    type: "tutorial",
    status: "published",
    visibility: { general: true },
    body: [
      {
        heading: "Describe qué ocurrió",
        paragraphs: [
          "Con la sesión iniciada, abre «Reportar un error» desde el botón con forma de insecto. Escribe un título breve e indica en qué pantalla estabas, qué hiciste, qué esperabas y qué ocurrió. Si apareció un mensaje, copia el texto que no contenga datos personales.",
        ],
      },
      {
        heading: "Revisa antes de enviar",
        paragraphs: [
          "Si una captura ayuda a explicar el fallo, recórtala u oculta antes los datos personales. No adjuntes contratos, justificantes bancarios ni documentos de identidad, y no incluyas contraseñas.",
          "Tras enviar el formulario, espera a que se confirme el envío. Si ves un error, revisa el mensaje del formulario antes de volver a intentarlo.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "consultar-mis-cuotas",
    title: "Consultar mis cuotas y descargar un extracto",
    summary:
      "Cómo localizar tus recibos y distinguir lo que está pagado de lo que queda pendiente.",
    category: "propietarios",
    type: "guia",
    status: "published",
    visibility: { permissions: ["fee:read"], roles: ["user"] },
    body: [
      {
        heading: "Localiza el recibo",
        paragraphs: [
          "Abre «Mis cuotas». Allí se reúnen los recibos de los perfiles de propietario vinculados a tu cuenta. Distingue entre cuotas ordinarias, derramas (cuotas extraordinarias) y servicios, y usa los filtros de periodo, estado o inmueble para acotar la lista.",
        ],
      },
      {
        heading: "Comprueba el vencimiento y el saldo",
        paragraphs: [
          "Abre el recibo para revisar el importe, el vencimiento y los cobros que se le han aplicado. Usa «Descargar extracto del recibo» para guardar sus datos en un archivo CSV.",
          "Si no ves un recibo, revisa primero la pestaña y los filtros. Si sigue sin aparecer, consulta a la administración si el recibo ya se emitió y si tu ficha está vinculada correctamente.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "enviar-justificante-de-pago",
    title: "Enviar un justificante de pago",
    summary: "Cómo adjuntar el comprobante a un recibo pendiente y entender su estado de revisión.",
    category: "propietarios",
    type: "tutorial",
    status: "published",
    visibility: { permissions: ["fee:read"], roles: ["user"] },
    body: [
      {
        heading: "Adjunta el archivo al recibo correcto",
        paragraphs: [
          "En «Mis cuotas», abre el recibo con saldo pendiente. Comprueba el inmueble y el periodo. En «Justificantes», selecciona un archivo PDF, JPG, PNG o WebP de hasta 10 MB y pulsa «Enviar justificante para revisión».",
        ],
      },
      {
        heading: "Un justificante aceptado no significa que el recibo esté pagado",
        paragraphs: [
          "Puedes consultar en el recibo si quedó pendiente de revisión, si fue aceptado para comprobación bancaria o si fue rechazado. Aportar el archivo no hace ningún pago ni cambia el saldo por sí solo: el saldo se actualiza cuando se registra el cobro.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "actualizar-datos-de-propietario",
    title: "Actualizar mis datos de propietario",
    summary:
      "Dónde corregir los datos personales de tu ficha y qué hacer si el inmueble no es correcto.",
    category: "propietarios",
    type: "guia",
    status: "published",
    visibility: { permissions: ["owner:read", "owner:edit"], roles: ["user"] },
    body: [
      {
        heading: "Edita tu ficha de propietario",
        paragraphs: [
          "Entra en «Mi Perfil» desde la navegación principal y abre «Editar mis datos personales» en tu ficha. Corrige los datos que sean necesarios, como el teléfono o la dirección, y guarda los cambios. El menú de usuario muestra los datos de acceso; no es el formulario de la ficha de propietario.",
        ],
      },
      {
        heading: "Si la unidad o la titularidad no coincide",
        paragraphs: [
          "La titularidad y los vínculos a los inmuebles son de solo lectura al editar tus datos. Si falta una unidad o ves un vínculo incorrecto, pide a la administración de tu comunidad que lo revise.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "consultar-mi-contrato-de-alquiler",
    title: "Consultar mi contrato de alquiler",
    summary:
      "Dónde ver tu ficha de inquilino y qué acceso puedes conservar al finalizar el contrato.",
    category: "inquilinos",
    type: "guia",
    status: "published",
    visibility: { permissions: ["tenant:read"], roles: ["user"], profile: "tenant" },
    body: [
      {
        heading: "Abre la ficha vinculada a tu cuenta",
        paragraphs: [
          "Desde el menú de usuario, entra en «Mi perfil» y pulsa «Ver contrato» junto a tu nombre. En la ficha puedes consultar las fechas y el estado del alquiler. Si también tienes permiso para ver documentos, revisa los archivos disponibles en «Documentación».",
          "Si debería aparecer un contrato vigente y no lo ves, pide a la administración de tu comunidad que compruebe el vínculo con tu cuenta y las fechas de la ficha.",
        ],
      },
      {
        heading: "Cuando finaliza el contrato",
        paragraphs: [
          "El contrato finalizado deja de darte acceso a la comunidad y al inmueble. Puedes seguir viendo tu ficha en el historial si tu rol conserva ese acceso. El historial no recupera el acceso a la comunidad por el contrato anterior.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "configurar-y-emitir-cuotas-ordinarias",
    title: "Configurar y emitir cuotas ordinarias",
    summary: "Cómo guardar el acuerdo aprobado y revisar los recibos antes de emitir un periodo.",
    category: "gestion",
    type: "tutorial",
    status: "published",
    visibility: { permissions: ["fee:manage"] },
    body: [
      {
        heading: "Guarda el acuerdo aprobado",
        paragraphs: [
          "En «Cuotas», selecciona la comunidad y abre «Cuotas ordinarias» → «Configurar acuerdo». En «Nuevo acuerdo», indica el importe anual aprobado, la periodicidad, la fecha de aplicación, el día de vencimiento y la referencia al acuerdo.",
          "Si el reparto es por coeficientes, deben sumar el 100 %. Si es por importes anuales por inmueble, deben sumar el importe anual aprobado. Los cambios del acuerdo no alteran los recibos ya emitidos.",
        ],
      },
      {
        heading: "Revisa la vista previa",
        paragraphs: [
          "Pulsa «Emitir recibos» y selecciona el mes inicial del periodo. Comprueba los inmuebles, los importes, el vencimiento y cualquier aviso antes de confirmar. Si cambias el mes, vuelve a generar la vista previa.",
          "Emitir recibos no hace cargos bancarios. Comprueba que el periodo figura en la lista después de confirmar.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "registrar-cobros-y-revisar-justificantes",
    title: "Registrar cobros y revisar justificantes",
    summary:
      "Cómo separar la revisión del comprobante del registro de un movimiento bancario confirmado.",
    category: "gestion",
    type: "guia",
    status: "published",
    visibility: { permissions: ["fee:manage"] },
    body: [
      {
        heading: "Revisa el justificante en su recibo",
        paragraphs: [
          "Selecciona la comunidad en «Cuotas» y abre el recibo correspondiente. En «Justificantes», revisa si el archivo corresponde al recibo y deja una nota al comunicar el resultado si hace falta aclararlo. Aceptar el justificante no registra el pago.",
        ],
      },
      {
        heading: "Registra el movimiento confirmado",
        paragraphs: [
          "Cuando el movimiento esté confirmado, abre «Registrar cobro o anticipo». Comprueba el pagador, el importe, la fecha y el medio de pago. Antes de guardar, revisa a qué recibos se aplica el importe y si queda saldo a favor.",
          "Si la aplicación avisa de un posible duplicado, compáralo con el movimiento bancario antes de confirmar.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "administrar-roles-y-permisos",
    title: "Administrar roles y permisos",
    summary:
      "Cómo revisar y modificar los permisos de un rol sin conceder más acceso del necesario.",
    category: "administracion",
    type: "documentacion",
    status: "published",
    visibility: { permissions: ["admin:roles"] },
    body: [
      {
        heading: "Configura el rol para las tareas que debe cubrir",
        paragraphs: [
          "Abre «Administración» → «Roles/Permisos». Usa «Nuevo rol» para crear uno o edita un rol existente. Revisa los permisos por grupo y distingue entre consultar datos, modificarlos y exportarlos; son acciones diferentes.",
          "Guarda solo los permisos necesarios. Al modificar un rol existente cambias el acceso de las cuentas a las que está asignado. Los roles del sistema no se pueden renombrar ni eliminar.",
        ],
      },
      {
        heading: "Comprueba el permiso y el ámbito",
        paragraphs: [
          "Para explicar por qué una cuenta ve o no un registro, comprueba el permiso de esa acción y el alcance que le corresponda. La administración de comunidad está limitada a las comunidades asignadas; para una cuenta de residente también cuentan sus vínculos de propietario o inquilino.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
  {
    id: "publicar-aviso-de-privacidad",
    title: "Publicar y consultar versiones del aviso de privacidad",
    summary:
      "Dónde revisar las aceptaciones y cómo publicar una nueva versión sin cambiar las anteriores.",
    category: "administracion",
    type: "documentacion",
    status: "published",
    visibility: { permissions: ["admin:users"] },
    body: [
      {
        heading: "Consulta las aceptaciones",
        paragraphs: [
          "Entra en «Administración» → «Usuarios» → «Aviso de privacidad y aceptaciones». Revisa la versión vigente y usa los filtros de la tabla para distinguir las cuentas que la han aceptado de las que tienen la aceptación pendiente.",
        ],
      },
      {
        heading: "Publica una nueva versión",
        paragraphs: [
          "Abre «Publicar una versión nueva». Introduce el resumen de cambios y el texto completo del aviso. Usa «Vista previa» para revisar el resultado y pulsa «Publicar versión» cuando esté listo.",
          "Una versión publicada no se puede editar. Para corregirla, publica otra versión. Las anteriores y sus aceptaciones se conservan.",
        ],
      },
    ],
    author: "Equipo de la aplicación",
    createdAt: "2026-12-06",
    updatedAt: "2026-12-06",
  },
];
