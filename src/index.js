import { startBot } from './bot.js';
import { config } from './config.js';

console.log('Iniciando Bot...');
console.log(
  `Pacote: "${config.stickerPackName}" | Autor: "${config.stickerAuthor}" | Modo: ${config.fitMode} | Máx vídeo: ${config.maxVideoSeconds}s | Exige comando: ${config.requireCommand}`
);

startBot().catch((err) => {
  console.error('Falha fatal ao iniciar o bot:', err);
  process.exit(1);
});
