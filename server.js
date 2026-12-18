// Proxy OpenAI-compatível: Janitor AI  ->  NVIDIA NIM (Kimi K3.1 Pro)
import express from "express";
import cors from "cors";

// ---------- Configuração (via variáveis de ambiente) ----------
const PORT = process.env.PORT || 3000;

// Endpoint OpenAI-compatível da NVIDIA
const NVIDIA_BASE_URL = (process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1").replace(/\/+$/, "");

// Sua chave da NVIDIA (nvapi-...). Só é usada se PROXY_ACCESS_KEY estiver definida.
const NVIDIA_API_KEY = process.env.NVIDIA_API_KEY || "";

// Senha do SEU proxy. Você a coloca no campo "API Key" do Janitor AI.
// Assim, ninguém que descobrir a URL consegue gastar sua chave da NVIDIA.
const PROXY_ACCESS_KEY = process.env.PROXY_ACCESS_KEY || "";

// ID do modelo no NIM. Confirme em build.nvidia.com > modelo > "Get Code".
const DEFAULT_MODEL = process.env.NVIDIA_MODEL || "moonshotai/kimi-k3.1-pro";

// Se "true", ignora o nome do modelo enviado pelo Janitor e usa sempre DEFAULT_MODEL.
const FORCE_MODEL = process.env.FORCE_MODEL === "true";

// Remove o "raciocínio" (reasoning_content) das respostas. O Janitor não sabe exibir isso.
const STRIP_REASONING = process.env.STRIP_REASONING !== "false";

// max_tokens padrão quando o Janitor não envia nenhum
const DEFAULT_MAX_TOKENS = parseInt(process.env.DEFAULT_MAX_TOKENS || "4096", 10);

// Limite opcional de temperatura (ex.: 1). Vazio = sem limite.
const MAX_TEMPERATURE = process.env.MAX_TEMPERATURE ? parseFloat(process.env.MAX_TEMPERATURE) : null;

// Parâmetros que você quer remover do pedido, separados por vírgula (ex.: "top_k,repetition_penalty")
const STRIP_PARAMS = (process.env.STRIP_PARAMS || "").split(",").map((s) => s.trim()).filter(Boolean);

// JSON extra mesclado no corpo do pedido (ex.: '{"chat_template_kwargs":{"thinking":false}}')
let EXTRA_BODY = {};
try {
  if (process.env.EXTRA_BODY) EXTRA_BODY = JSON.parse(process.env.EXTRA_BODY);
} catch (e) {
  console.error("EXTRA_BODY não é um JSON válido, ignorando:", e.message);
}

// Tempo máximo de uma requisição (modelos de raciocínio podem demorar)
const TIMEOUT_MS = parseInt(process.env.TIMEOUT_MS || "600000", 10);

// ---------- App ----------
const app = express();
// Sem "allowedHeaders": o pacote cors devolve exatamente os cabeçalhos pedidos no preflight.
// (O curinga "*" NÃO cobre o cabeçalho Authorization nos navegadores e causa "Failed to fetch".)
app.use(cors({ origin: "*", methods: ["GET", "POST", "OPTIONS"], maxAge: 86400 }));
app.use(express.json({ limit: "50mb" }));

app.get("/", (_req, res) => {
  res.json({ status: "ok", service: "janitor-nim-proxy", model: DEFAULT_MODEL });
});

app.get(["/v1/models", "/models"], (_req, res) => {
  res.json({
    object: "list",
    data: [{ id: "kimi-k3.1-pro", object: "model", created: 0, owned_by: "moonshotai" }],
  });
});

function resolveKey(req) {
  const bearer = (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (PROXY_ACCESS_KEY) {
    if (bearer !== PROXY_ACCESS_KEY) return { error: "Chave de acesso do proxy inválida." };
    if (!NVIDIA_API_KEY) return { error: "O servidor está sem NVIDIA_API_KEY configurada." };
    return { key: NVIDIA_API_KEY };
  }
  // Modo repasse: usa a chave nvapi-... que você colocou no Janitor
  if (!bearer) return { error: "Informe sua chave da NVIDIA no campo API Key." };
  return { key: bearer };
}

function resolveModel(requested) {
  if (FORCE_MODEL || !requested) return DEFAULT_MODEL;
  const name = String(requested).trim();
  if (name.includes("/")) return name; // já é um ID completo do NIM
  if (name.toLowerCase() === "kimi-k3.1-pro") return DEFAULT_MODEL;
  return DEFAULT_MODEL;
}

function buildBody(input) {
  const body = { ...(input || {}) };
  body.model = resolveModel(body.model);
  if (!body.max_tokens && !body.max_completion_tokens) body.max_tokens = DEFAULT_MAX_TOKENS;
  if (MAX_TEMPERATURE !== null && typeof body.temperature === "number") {
    body.temperature = Math.min(body.temperature, MAX_TEMPERATURE);
  }
  for (const p of STRIP_PARAMS) delete body[p];
  return { ...body, ...EXTRA_BODY };
}

function stripReasoning(obj) {
  for (const choice of obj.choices || []) {
    for (const k of ["delta", "message"]) {
      const part = choice[k];
      if (!part) continue;
      delete part.reasoning_content;
      delete part.reasoning;
      // Mantém o chunk válido (e a conexão "viva") quando só havia raciocínio nele
      if (k === "delta" && !("content" in part) && !part.role && !part.tool_calls) part.content = "";
    }
  }
}

function transformSSELine(line) {
  if (!STRIP_REASONING || !line.startsWith("data:")) return line;
  const payload = line.slice(5).trim();
  if (!payload || payload === "[DONE]") return line;
  try {
    const obj = JSON.parse(payload);
    stripReasoning(obj);
    return "data: " + JSON.stringify(obj);
  } catch {
    return line;
  }
}

function sendError(res, status, message, type = "proxy_error") {
  if (res.headersSent) return res.end();
  res.status(status).json({ error: { message, type, code: status } });
}

app.post(["/v1/chat/completions", "/chat/completions"], async (req, res) => {
  const auth = resolveKey(req);
  if (auth.error) return sendError(res, 401, auth.error, "auth_error");

  const body = buildBody(req.body);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  res.on("close", () => {
    clearTimeout(timer);
    if (!res.writableEnded) controller.abort(); // cliente desconectou
  });

  console.log(`[${new Date().toISOString()}] -> ${body.model} stream=${!!body.stream} msgs=${(body.messages || []).length}`);

  let upstream;
  try {
    upstream = await fetch(`${NVIDIA_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.key}`,
        "Content-Type": "application/json",
        Accept: body.stream ? "text/event-stream" : "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    return sendError(res, 502, `Falha ao falar com a NVIDIA: ${e.message}`);
  }

  if (!upstream.ok) {
    const text = await upstream.text();
    console.error(`NVIDIA respondeu ${upstream.status}: ${text.slice(0, 500)}`);
    try {
      return res.status(upstream.status).json(JSON.parse(text));
    } catch {
      return sendError(res, upstream.status, text || upstream.statusText, "upstream_error");
    }
  }

  // ----- Resposta sem streaming -----
  if (!body.stream) {
    try {
      const data = await upstream.json();
      if (STRIP_REASONING) stripReasoning(data);
      return res.json(data);
    } catch (e) {
      return sendError(res, 502, `Resposta inválida da NVIDIA: ${e.message}`);
    }
  }

  // ----- Resposta com streaming (SSE) -----
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for await (const chunk of upstream.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) res.write(transformSSELine(line) + "\n");
    }
    if (buffer) res.write(transformSSELine(buffer) + "\n");
  } catch (e) {
    if (e.name !== "AbortError") console.error("Erro no stream:", e.message);
  }
  res.end();
});

// Erros de parse do JSON de entrada etc.
app.use((err, _req, res, _next) => {
  console.error(err.message);
  sendError(res, err.status || 500, err.message);
});

app.listen(PORT, () => {
  console.log(`Proxy rodando na porta ${PORT}`);
  console.log(`Modelo: ${DEFAULT_MODEL} | Modo: ${PROXY_ACCESS_KEY ? "protegido (PROXY_ACCESS_KEY)" : "repasse da chave do cliente"}`);
  if (PROXY_ACCESS_KEY && !NVIDIA_API_KEY) console.warn("AVISO: defina NVIDIA_API_KEY.");
});
