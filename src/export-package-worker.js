import { parentPort, workerData } from "node:worker_threads";
import JSZip from "jszip";

try {
  const zip = new JSZip();
  for (const file of workerData.files) zip.file(file.path, file.content);
  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
    platform: "UNIX",
  });
  if (buffer.length > workerData.maxBytes)
    parentPort.postMessage({
      error: "El paquete supera el tamaño permitido. Acota el ámbito.",
      status: 413,
    });
  else parentPort.postMessage({ buffer });
} catch {
  parentPort.postMessage({
    error: "No se pudo comprimir el paquete. Inténtalo de nuevo.",
    status: 500,
  });
}
