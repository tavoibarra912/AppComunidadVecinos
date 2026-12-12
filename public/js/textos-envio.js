// Plantillas de los textos que la plataforma envía por email/SMS/WhatsApp.
// Placeholders: {{plataforma}}, {{titulo}}, {{texto}}, {{comunidad}}, {{fecha}}, {{enlace}}.

export const TEXTOS_DEFECTO = {
  emailAvisoAsunto: "Nueva publicación en {{plataforma}}",
  emailAvisoCuerpo:
    "{{texto}}\n\nAccede a {{plataforma}} y abre Comunicación para consultar los detalles.",
  smsAviso: "{{titulo}}. Accede en {{plataforma}} y abre Comunicación para consultar los detalles.",
  whatsappAviso:
    "{{titulo}}. Accede en {{plataforma}} y abre Comunicación para consultar los detalles.",
  emailRecordatorioAsunto: "Recordatorio: {{titulo}}",
  recordatorioTexto:
    "Recordatorio: {{titulo}} inicia el {{fecha}}. Accede en {{plataforma}} y abre Comunicación para consultar los detalles.",
  emailRecuperacionAsunto: "Recuperar tu contraseña de {{plataforma}}",
  emailRecuperacionTexto:
    "Solicitaste recuperar tu contraseña de {{plataforma}}. Abre este enlace (válido durante 30 minutos y para un solo uso):\n\n{{enlace}}\n\nSi no lo solicitaste, ignora este correo. Tu contraseña no ha cambiado.",
  emailInvitacionAsunto: "Activá tu cuenta en {{plataforma}}",
  emailInvitacionTexto:
    "Hola {{nombre}}:\n\nTe invitaron a activar tu cuenta de {{perfil}} en {{plataforma}}{{comunidad}}.\n\nTu usuario es: {{usuario}}\n\nDefine tu propia contraseña y completa tus datos desde este enlace (válido durante {{horas}} horas y para un solo uso):\n\n{{enlace}}\n\nEste mensaje no contiene ninguna contraseña.\n\nSoporte: {{soporte}}\n\nSi no esperabas esta invitación, ignora este correo.",
  emailVerificacionAsunto: "Verifica tu cuenta en {{plataforma}}",
  emailVerificacionTexto:
    "Hola {{nombre}}:\n\nHas creado una cuenta en {{plataforma}} con el usuario {{usuario}}. Para activarla, abre este enlace (válido durante {{horas}} horas y para un solo uso):\n\n{{enlace}}\n\nSi no creaste esta cuenta, ignora este correo y no se activará.",
  smsInvitacion:
    "{{plataforma}}: activa tu cuenta (usuario {{usuario}}) en {{enlace}} — caduca en {{horas}} h. Soporte: {{soporte}}",
  whatsappInvitacion:
    "{{plataforma}}: activa tu cuenta (usuario {{usuario}}) en {{enlace}} — caduca en {{horas}} h. Soporte: {{soporte}}",
  pruebaTexto: "Mensaje de prueba de la configuración de envíos de {{plataforma}}.",
  cambioAsunto: "Cambio en {{perfil}} — {{plataforma}}",
  cambioCuerpo:
    "El usuario {{usuario}} actualizó el perfil de {{perfil}} ({{comunidad}}) el {{fecha}}.\n\nCambios realizados:\n{{cambios}}\n\n— {{plataforma}}",
};

export function textosDe(ajustes) {
  return { ...TEXTOS_DEFECTO, ...(ajustes?.textos || {}) };
}

export function nombreDe(ajustes) {
  return ajustes?.marca?.nombre || "la plataforma";
}

export function aplicarPlantilla(plantilla, valores = {}) {
  return String(plantilla || "").replace(/\{\{\s*(\w+)\s*\}\}/g, (_, clave) => {
    const valor = valores[clave];
    return valor === undefined || valor === null ? "" : String(valor);
  });
}
