/**
 * Simulador por texto: converse com o agente no terminal, sem telefone e sem Twilio.
 * Uso: npm run simular -- <id-da-campanha> [arquivo-contato.json]
 */
import fs from "node:fs";
import readline from "node:readline/promises";
import { carregarCampanha, ContatoSchema } from "./campanha.js";
import { criarLigacao, salvarLigacao } from "./armazenamento.js";
import { Agente } from "./agente.js";
import { textoAbertura } from "./prompt.js";

const [idCampanha, arquivoContato] = process.argv.slice(2);
if (!idCampanha) {
  console.error("Uso: npm run simular -- <id-da-campanha> [arquivo-contato.json]");
  process.exit(1);
}

const campanha = carregarCampanha(idCampanha);
const contato = ContatoSchema.parse(
  arquivoContato
    ? JSON.parse(fs.readFileSync(arquivoContato, "utf8"))
    : { nome: "Cliente Teste", telefone: "+5511900000000", dados: {} },
);
const ligacao = criarLigacao(campanha.id, contato);
const abertura = textoAbertura(campanha, contato);
const agente = new Agente({ campanha, ligacao, canal: "voz", abertura });
ligacao.transcricao.push({ quem: "agente", texto: abertura, em: new Date().toISOString() });

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log(`\n— Simulação da campanha "${campanha.id}" (${campanha.tipo}). Digite "sair" para terminar. —\n`);
console.log(`${campanha.agente.nome}: ${abertura}\n`);

while (true) {
  const fala = (await rl.question("Você: ")).trim();
  if (!fala) continue;
  if (fala.toLowerCase() === "sair") break;
  ligacao.transcricao.push({ quem: "cliente", texto: fala, em: new Date().toISOString() });
  process.stdout.write(`${campanha.agente.nome}: `);
  const resposta = await agente.responder(fala, (t) => process.stdout.write(t));
  process.stdout.write("\n\n");
  ligacao.transcricao.push({ quem: "agente", texto: resposta, em: new Date().toISOString() });
  if (agente.ctx.acoes.transferirPara) console.log(`[transferiria para ${agente.ctx.acoes.transferirPara}]`);
  if (agente.ctx.acoes.encerrar) {
    console.log("[ligação encerrada pelo agente]");
    break;
  }
}
rl.close();
ligacao.status = "finalizada";
salvarLigacao(ligacao);
console.log(`\nResultado: ${ligacao.resultado}${ligacao.resumo ? ` — ${ligacao.resumo}` : ""}`);
console.log("Eventos:", ligacao.eventos.map((e) => e.tipo).join(", ") || "nenhum");
console.log(`Registro salvo em data/ligacoes/${ligacao.id}.json`);
