# Bot de Figurinhas para WhatsApp

Bot de WhatsApp construído em Node.js com [`@whiskeysockets/baileys`](https://github.com/WhiskeySockets/Baileys) que converte **fotos, vídeos e GIFs** enviados diretamente no chat ou a partir de links do **X (Twitter)** e **Instagram** em figurinhas estáticas e animadas.

## Recursos

- **Mídia direta no WhatsApp**: cria figurinhas a partir de fotos, vídeos, GIFs e arquivos de imagem/vídeo/GIF enviados diretamente na conversa (na legenda ou respondendo à mídia com `!fig`).
- **Links do X (Twitter)**: suporta `x.com`, `twitter.com`, `mobile.twitter.com`, `fxtwitter.com`, `vxtwitter.com`, `fixupx.com` e links encurtados `t.co`.
- **Links do Instagram (posts e Reels públicos)**: suporta `instagram.com/p/...`, `/reel/...`, `/reels/...`, `/tv/...` e seleção de carrossel via `?img_index=N` (com fallback entre GraphQL, embed, página pública e proxies OG). Posts privados, Stories ou bloqueados por login podem exigir `INSTAGRAM_COOKIE` opcional no `.env`.
- **Fotos**: converte para figurinha WebP 512×512 (`< 100 KB`) com fundo transparente (ou recortado).
- **Vídeos e GIFs**: converte para figurinha animada WebP 512×512 (`< 500 KB`) com compressão adaptativa via FFmpeg (`ffmpeg-static`, sem precisar instalar FFmpeg manualmente no sistema).
- **Seleção de mídia específica**: links como `.../status/123456/photo/2` (X) ou `.../p/ABC123/?img_index=2` (Instagram) geram apenas a mídia escolhida; links do post inteiro geram todas as mídias do post (até 4).
- **Tags opcionais na mensagem**:
  - `#crop` ou `#cortar`: preenche o quadrado 512×512 cortando as bordas.
  - `#estender`, `#esticar`, `#stretch` ou `#fill`: estica a mídia para preencher 512×512 sem cortar nem deixar bordas transparentes.
  - `#full`: mantém a mídia inteira com fundo transparente.
- **Metadados EXIF**: nome do pacote e autor configuráveis no `.env` (suporta `{user}` para usar automaticamente o nome de quem pediu a figurinha).
- **Fallback automático**: consulta `api.fxtwitter.com`, `api.vxtwitter.com` e `cdn.syndication.twimg.com`.

## Pré-requisitos

- **Node.js 20+**

## Instalação

1. Instale as dependências (caso ainda não tenha feito):
   ```bash
   npm install
   ```

2. (Opcional) Crie o arquivo `.env` a partir de `.env.example` para personalizar nome do pacote, autor, duração máxima e permissões:
   ```bash
   cp .env.example .env
   ```

## Como usar

1. Inicie o bot:
   ```bash
   npm start
   ```

2. Escaneie o **QR Code** que aparecerá no terminal usando o WhatsApp do seu celular (*Configurações > Aparelhos conectados > Conectar aparelho*).

3. Com `REQUIRE_COMMAND=true` no `.env` (padrão), envie `!fig` (ou `!figurinha` / `!sticker`) na legenda de uma foto/vídeo/GIF, junto com um link do X (Twitter) ou Instagram, ou respondendo a uma mídia/link com `!fig`. Se quiser gerar automaticamente ao enviar a mídia ou o link sem comando, defina `REQUIRE_COMMAND=false` no `.env`.

## Comandos no WhatsApp

- `!fig`, `!figurinha` ou `!sticker`: cria a figurinha a partir da mídia enviada na mensagem, da mídia/link respondido ou do link do X / Instagram na mensagem. Quando `REQUIRE_COMMAND=false`, enviar a mídia ou o link diretamente já cria a figurinha automaticamente.
- `!ajuda` ou `!help`: exibe as instruções de uso.
- `!ping`: confirma se o bot está ativo.
- `!jid`: exibe o JID da conversa ou grupo atual (para copiar e colar em `ALLOWED_JIDS` no `.env`).

## Testes

Execute os testes automatizados (incluindo conversão real de imagem e vídeo para WebP com EXIF):

```bash
npm test
```
