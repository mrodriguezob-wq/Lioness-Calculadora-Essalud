const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "25mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    hasKey: Boolean(process.env.GEMINI_API_KEY),
    hasLoginUrl: Boolean(process.env.APPS_SCRIPT_LOGIN_URL)
  });
});

const EXCLUIDOS_PATRONES = [
  /bono\s*(de\s*)?especialidad/i,
  /bono\s*(por\s*)?productividad/i,
  /bono\s*no\s*remunerativo/i,
  /dif\.?\s*encargo\s*plaza/i,
  /bono\s*incremento\s*nr/i,
  /aguinaldo/i,
  /vacaciones/i
];

// Bancos, financieras, cooperativas y préstamos (solo lectura, no comprables en fórmula)
const BANCOS_PRESTAMOS_PATRONES = [
  /banco/i,
  /\bbcp\b/i,
  /\bbbva\b/i,
  /continental/i,
  /interbank/i,
  /scotiabank/i,
  /pres\.?\s*fia/i,
  /prest\.?\s*fia/i,
  /pr[eé]stamo/i,
  /\bprest\b/i,
  /\bcoop\b/i,
  /cooperativa/i,
  /san\s*jorge/i,
  /famenssalud/i,
  /caja\s/i,
  /financiera/i,
  /cr[eé]dito/i
];

// Descuentos de Ley (restan antes del 40%)
const LEY_PATRONES = [
  /\bafp\b/i,
  /\bonp\b/i,
  /ap\.?\s*oblig/i,
  /com\.?\s*porcen/i,
  /seguros?\s*afp/i,
  /renta\s*5ta/i,
  /retenci[oó]n\s*judicial/i
];

// Descuentos de terceros no comprables / facultativos (restan después del 40%)
const TERCEROS_NO_COMPRABLES_PATRONES = [
  /sind/i,
  /sutaessalud/i,
  /\bcut\b/i,
  /federaci[oó]n/i,
  /\basoc/i,
  /col\.?\s*de/i,
  /colegio/i,
  /cuota\s*extra/i,
  /besfa/i,
  /aport\s*f\.?i\.?a/i
];

function clasificarItems(items = []) {
  const resultado = [];
  for (const it of items) {
    const codigo = String(it.codigo || "").trim();
    const concepto = String(it.concepto || "").trim();
    const monto = Number(String(it.monto ?? "0").replace(/[^\d.-]/g, "")) || 0;
    const tipo = String(it.tipo || "").toLowerCase() === "descuento" ? "descuento" : "ingreso";
    if (!concepto || monto <= 0) continue;

    let categoria = "permanente_asumible";
    if (tipo === "ingreso") {
      if (EXCLUIDOS_PATRONES.some((r) => r.test(concepto))) categoria = "ingreso_excluido";
      else if (/guardia|hora\s*extra/i.test(concepto)) categoria = "variable";
      else categoria = "permanente_asumible";
    } else {
      const textoMatch = `${codigo} ${concepto}`;
      if (LEY_PATRONES.some((r) => r.test(textoMatch))) {
        categoria = "descuento_ley";
      } else if (TERCEROS_NO_COMPRABLES_PATRONES.some((r) => r.test(textoMatch))) {
        categoria = "descuento_facultativo";
      } else if (BANCOS_PRESTAMOS_PATRONES.some((r) => r.test(textoMatch))) {
        categoria = "banco_lectura";
      } else {
        categoria = "descuento_facultativo";
      }
    }

    resultado.push({
      id: `${tipo}-${codigo || resultado.length}-${resultado.length}`,
      codigo,
      concepto,
      monto: Number(monto.toFixed(2)),
      tipo,
      categoria,
      incluir:
        categoria === "permanente_asumible" ||
        categoria === "variable" ||
        categoria === "descuento_ley" ||
        categoria === "descuento_facultativo"
    });
  }
  return resultado;
}

function extraerJsonSeguro(texto) {
  const limpio = String(texto || "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(limpio);
  } catch (_) {
    const match = limpio.match(/\{[\s\S]*\}/);
    if (!match) return null;
    return JSON.parse(match[0]);
  }
}

app.post("/api/login", async (req, res) => {
  try {
    const scriptUrl = (process.env.APPS_SCRIPT_LOGIN_URL || "").trim();
    if (!scriptUrl) {
      return res.status(500).json({
        ok: false,
        error: "Falta configurar APPS_SCRIPT_LOGIN_URL en Render."
      });
    }

    const usuario = String(req.body?.usuario || "").trim();
    const clave = String(req.body?.clave || "").trim();
    if (!usuario || !clave) {
      return res.status(400).json({ ok: false, error: "Ingresa usuario y clave." });
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20000);

    const resp = await fetch(scriptUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({ usuario, clave })
    });
    clearTimeout(timeoutId);

    const raw = await resp.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch (_) {
      return res.status(502).json({ ok: false, error: "Respuesta inválida del servidor de login." });
    }

    if (!resp.ok || !data?.ok) {
      return res.status(401).json({ ok: false, error: data?.error || "Credenciales inválidas." });
    }

    return res.json({ ok: true, user: data.user });
  } catch (err) {
    const msg =
      err?.name === "AbortError"
        ? "Tiempo de espera agotado al validar usuario."
        : (err?.message || "Error en login.");
    return res.status(500).json({ ok: false, error: msg });
  }
});

app.post("/api/leer-boleta", async (req, res) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ ok: false, error: "Falta configurar GEMINI_API_KEY en Render." });
    }

    const { archivoBase64 } = req.body || {};
    if (!archivoBase64 || typeof archivoBase64 !== "string" || !archivoBase64.startsWith("data:")) {
      return res.status(400).json({ ok: false, error: "Archivo inválido." });
    }

    const commaIdx = archivoBase64.indexOf(",");
    if (commaIdx === -1) {
      return res.status(400).json({ ok: false, error: "Formato base64 incompleto." });
    }

    const meta = archivoBase64.slice(0, commaIdx);
    const base64Data = archivoBase64.slice(commaIdx + 1);
    const mimeType = (meta.match(/data:([^;]+);base64/) || [])[1] || "image/jpeg";

    const prompt = [
      "Analiza esta boleta de pago de EsSalud (Perú). Puede ser foto o PDF.",
      "Devuelve EXCLUSIVAMENTE un JSON válido con: nombre, dni, periodo, items: [{ codigo, concepto, monto, tipo }].",
      "Solo filas de Ingresos y Descuentos (sin aportes del empleador ni totales). Sin duplicar copias."
    ].join("\n");

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 45000);

    const geminiModel = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
    const apiEndpoint = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(geminiModel) + ":generateContent";
    const url = apiEndpoint + "?key=" + encodeURIComponent(apiKey.trim());

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: base64Data } }
          ]
        }],
        generationConfig: { responseMimeType: "application/json" }
      })
    });
    clearTimeout(timeoutId);

    const rawBody = await response.text();
    if (!response.ok) {
      return res.status(502).json({
        ok: false,
        error: `Gemini respondió ${response.status}: ${rawBody.slice(0, 180)}`
      });
    }

    const geminiJson = extraerJsonSeguro(rawBody);
    const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const parsed = extraerJsonSeguro(rawText);

    if (!parsed || !Array.isArray(parsed.items)) {
      return res.status(422).json({ ok: false, error: "No se pudieron extraer conceptos de la boleta." });
    }

    return res.json({
      ok: true,
      nombre: String(parsed.nombre || "").trim(),
      dni: String(parsed.dni || "").replace(/\D/g, "").slice(0, 8),
      periodo: String(parsed.periodo || "").trim(),
      items: clasificarItems(parsed.items)
    });
  } catch (err) {
    const msg = err?.name === "AbortError" ? "Tiempo de espera agotado al leer la boleta." : (err?.message || "Error procesando la boleta.");
    return res.status(500).json({ ok: false, error: msg });
  }
});

app.listen(PORT, () => console.log(`Servidor activo en puerto ${PORT}`));
