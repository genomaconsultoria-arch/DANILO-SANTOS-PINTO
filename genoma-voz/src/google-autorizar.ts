/**
 * Gera o GOOGLE_REFRESH_TOKEN para conectar o Google Agenda da sua conta.
 * Uso: preencha GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET no .env e rode `npm run google:autorizar`
 * no seu computador (precisa de navegador). No Google Cloud, o cliente OAuth deve ter o
 * URI de redirecionamento http://localhost:53682/callback (ou ser do tipo "App para computador").
 */
import http from "node:http";
import { OAuth2Client } from "google-auth-library";
import { config } from "./config.js";

const REDIRECT = "http://localhost:53682/callback";
if (!config.google.clientId || !config.google.clientSecret) {
  console.error("Preencha GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET no .env primeiro.");
  process.exit(1);
}
const cliente = new OAuth2Client(config.google.clientId, config.google.clientSecret, REDIRECT);
const url = cliente.generateAuthUrl({
  access_type: "offline",
  prompt: "consent",
  scope: ["https://www.googleapis.com/auth/calendar"],
});
console.log(`\n1) Abra este link no navegador e autorize com a conta da agenda:\n\n${url}\n`);

const servidor = http.createServer(async (req, res) => {
  const codigo = new URL(req.url ?? "/", REDIRECT).searchParams.get("code");
  if (!codigo) return res.end("Aguardando autorização...");
  try {
    const { tokens } = await cliente.getToken(codigo);
    res.end("Pronto! Pode fechar esta aba e voltar ao terminal.");
    console.log(`2) Copie para o .env:\n\nGOOGLE_REFRESH_TOKEN=${tokens.refresh_token}\n`);
  } catch (err) {
    res.end("Falhou. Veja o terminal.");
    console.error(err);
  }
  servidor.close();
});
servidor.listen(53682);
