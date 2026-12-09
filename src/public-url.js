const fail = (message, status = 503) => Object.assign(new Error(message), { status });

/**
 * Origen público de la aplicación para enlaces enviados por correo o mensaje.
 * Exige el origen HTTPS configurado (HTTP solo en localhost de desarrollo) y
 * nunca acepta credenciales, rutas, query ni hash en la configuración.
 */
export function publicAppUrl() {
  const configured =
    process.env.APP_PUBLIC_URL ||
    (process.env.NODE_ENV !== "production"
      ? `http://localhost:${process.env.PORT || 3000}`
      : undefined);
  let url;
  try {
    url = new URL(configured);
  } catch {
    throw fail("Configura APP_PUBLIC_URL para habilitar los enlaces públicos.", 503);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    (url.protocol !== "https:" &&
      !(process.env.NODE_ENV !== "production" && local && url.protocol === "http:"))
  )
    throw fail(
      "APP_PUBLIC_URL debe ser el origen HTTPS de la aplicación (HTTP solo en localhost de desarrollo).",
      503,
    );
  return url;
}
