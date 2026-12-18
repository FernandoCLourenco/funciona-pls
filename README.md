# Proxy Janitor AI -> NVIDIA NIM (Kimi K3.1 Pro)

Um servidorzinho Node.js que recebe pedidos no formato OpenAI vindos do Janitor AI e os repassa para a API gratuita da NVIDIA (`integrate.api.nvidia.com`).

Ele resolve os problemas mais comuns dessa ligação:

- CORS (o Janitor roda no navegador e a NVIDIA bloqueia chamadas diretas)
- Streaming (resposta aparecendo palavra por palavra)
- Remoção do `reasoning_content` do Kimi, que quebra ou polui a resposta no Janitor
- Nome do modelo: o Janitor pode mandar `kimi-k3.1-pro` e o proxy troca pelo ID real do NIM
- Proteção da sua chave: você usa uma senha do proxy, não a chave da NVIDIA

## 1. Pegue sua chave da NVIDIA

1. Entre em https://build.nvidia.com e faça login (conta NVIDIA Developer, gratuita).
2. Abra a página do modelo `kimi-k3.1-pro` e clique em **Get API Key** / **Build with this NIM**.
3. Copie a chave (começa com `nvapi-`).
4. No exemplo de código da página, confira o valor de `model`. Se for diferente de `moonshotai/kimi-k3.1-pro`, use esse valor em `NVIDIA_MODEL`.

## 2. Teste no seu computador (opcional)

Precisa do Node 18 ou mais novo.

```bash
npm install
export NVIDIA_API_KEY=nvapi-xxxx
export PROXY_ACCESS_KEY=minha-senha
npm start
```

Em outro terminal:

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer minha-senha" \
  -H "Content-Type: application/json" \
  -d '{"model":"kimi-k3.1-pro","messages":[{"role":"user","content":"Oi!"}]}'
```

## 3. Publique na internet (o Janitor precisa de uma URL pública)

### Render (gratuito)

1. Suba esta pasta para um repositório no GitHub (sem o arquivo `.env`).
2. Em https://render.com: **New > Web Service** e escolha o repositório.
3. Configure:
   - Runtime: Node
   - Build Command: `npm install`
   - Start Command: `npm start`
4. Em **Environment**, cadastre:
   - `NVIDIA_API_KEY` = sua chave `nvapi-...`
   - `PROXY_ACCESS_KEY` = uma senha longa inventada por você
   - `NVIDIA_MODEL` = `moonshotai/kimi-k3.1-pro`
5. Faça o deploy. Você receberá uma URL como `https://seu-proxy.onrender.com`.

Observação: no plano gratuito do Render o serviço "dorme" após alguns minutos sem uso, e a primeira mensagem depois disso pode demorar cerca de 1 minuto. Railway, Fly.io ou uma VPS pequena não têm esse problema (ou têm de forma menor).

Evite Vercel/Netlify Functions: o limite de tempo das funções costuma cortar respostas longas de modelos de raciocínio.

## 4. Configure no Janitor AI

Dentro de um chat: **API Settings** (ícone de configurações) > aba **Proxy**.

| Campo | Valor |
|---|---|
| Model | `kimi-k3.1-pro` |
| Proxy URL | `https://seu-proxy.onrender.com/v1/chat/completions` |
| API Key | o valor de `PROXY_ACCESS_KEY` |

Salve, clique em **Check API Key/Model** e recarregue a página. Os nomes exatos dos campos podem variar um pouco conforme atualizações do site.

## Variáveis de ambiente

| Variável | Para que serve | Padrão |
|---|---|---|
| `NVIDIA_API_KEY` | Sua chave da NVIDIA | (obrigatória com `PROXY_ACCESS_KEY`) |
| `PROXY_ACCESS_KEY` | Senha do proxy (vai no campo API Key do Janitor) | vazio = modo repasse |
| `NVIDIA_MODEL` | ID do modelo no NIM | `moonshotai/kimi-k3.1-pro` |
| `FORCE_MODEL` | Sempre usar `NVIDIA_MODEL`, ignorando o que o Janitor enviar | `false` |
| `STRIP_REASONING` | Remover o raciocínio das respostas | `true` |
| `DEFAULT_MAX_TOKENS` | `max_tokens` quando o Janitor não enviar | `4096` |
| `MAX_TEMPERATURE` | Limita a temperatura | sem limite |
| `STRIP_PARAMS` | Parâmetros a remover do pedido, separados por vírgula | vazio |
| `EXTRA_BODY` | JSON extra mesclado no pedido (ex.: ajustes de raciocínio) | `{}` |
| `TIMEOUT_MS` | Tempo máximo por requisição | `600000` |

Sem `PROXY_ACCESS_KEY`, o proxy funciona em modo repasse: você coloca a chave `nvapi-...` direto no campo API Key do Janitor e nada fica guardado no servidor. Só use esse modo se preferir; o modo protegido é mais seguro para a sua chave.

## Problemas comuns

- **401**: o API Key do Janitor não bate com `PROXY_ACCESS_KEY`.
- **404 / model not found vindo da NVIDIA**: o ID em `NVIDIA_MODEL` está errado. Copie o de "Get Code" na página do modelo.
- **400 reclamando de algum parâmetro**: coloque o nome dele em `STRIP_PARAMS`.
- **429**: o endpoint gratuito tem limite de requisições por minuto. Espere um pouco ou envie mensagens mais espaçadas.
- **Resposta vazia ou muito curta**: o modelo gastou os tokens pensando. Aumente `DEFAULT_MAX_TOKENS` ou o limite de resposta no Janitor.
- **Demora para a primeira palavra**: normal em modelos de raciocínio, e no Render gratuito pode ser o serviço acordando.
