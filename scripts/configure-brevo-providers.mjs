import { db } from "../src/db.js";
import { providers, saveProviders } from "../src/delivery-providers.js";

const env = process.env.CONFIG_ENV || "local";
if (!["local", "production"].includes(env)) {
  console.error("CONFIG_ENV debe ser 'local' o 'production'");
  process.exit(1);
}

const force = process.env.FORCE_CONFIGURE === "1";

const smtpUser = process.env.BREVO_SMTP_USER;
const smtpPass = process.env.BREVO_SMTP_PASS;
const smtpFrom = process.env.BREVO_SMTP_FROM || "c21492001@smtp-brevo.com";
const smsApiKey = process.env.BREVO_SMS_API_KEY;
const smsFrom = process.env.BREVO_SMS_FROM || "COMUNIDAD";

const missing = [];
if (!smtpUser) missing.push("BREVO_SMTP_USER");
if (!smtpPass) missing.push("BREVO_SMTP_PASS");
if (!smsApiKey) missing.push("BREVO_SMS_API_KEY");
if (missing.length) {
  console.error(`Faltan variables de entorno: ${missing.join(", ")}`);
  process.exit(1);
}

// Idempotencia: si ya hay proveedores configurados y no se fuerza, no sobrescribir.
const current = providers(true);
const alreadyConfigured =
  current.smtp.hasSecret || current.sms.hasSecret || current.whatsapp.hasSecret;
if (alreadyConfigured && !force) {
  console.log(`[${env}] Ya existen proveedores configurados en la base de datos.`);
  console.log("  Usá FORCE_CONFIGURE=1 para sobrescribir.");
  process.exit(0);
}

const config = {
  smtp: {
    enabled: true,
    provider: "smtp",
    host: "smtp-relay.brevo.com",
    port: 587,
    secure: false,
    user: smtpUser,
    from: smtpFrom,
    fromName: "Gestión de Comunidades",
    password: smtpPass,
  },
  sms: {
    enabled: true,
    provider: "brevo",
    accountSid: "",
    from: smsFrom,
    token: smsApiKey,
  },
  whatsapp: {
    enabled: false,
    provider: "brevo",
    accountSid: "",
    from: "",
    contentSid: "",
    token: "",
  },
};

try {
  const result = saveProviders(config);
  console.log(`[${env}] Proveedores de comunicación configurados:`);
  console.log(`  SMTP: ${result.smtp.enabled ? "habilitado" : "deshabilitado"} (${result.smtp.provider})`);
  console.log(`  SMS: ${result.sms.enabled ? "habilitado" : "deshabilitado"} (${result.sms.provider})`);
  console.log(`  WhatsApp: ${result.whatsapp.enabled ? "habilitado" : "deshabilitado"} (${result.whatsapp.provider})`);
  console.log(`[${env}] Listo. Las credenciales quedaron cifradas en la base de datos local.`);
} catch (error) {
  console.error(`[${env}] Error configurando proveedores:`, error.message);
  process.exit(1);
}
