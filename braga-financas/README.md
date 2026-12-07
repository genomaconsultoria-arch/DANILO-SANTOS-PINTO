# Braga Finanças · Fluxo de Caixa (Grupo Braga)

App de fluxo de caixa do Grupo Braga, desenvolvido pela Genoma Consultoria.

- **No ar:** https://blueviolet-chicken-940588.hostingersite.com/braga/
- **Base compartilhada:** MySQL na Hostinger (`api.php`). Todos os aparelhos veem os mesmos dados; atualiza sozinho a cada 20 s.
- **Acessos (PIN):** Master (Genoma), Gestor e Financeiro. O Financeiro só vê e lança despesas. 5 PINs errados bloqueiam o IP por 15 min.
- **Importar:** planilha (XLSX/XLS/CSV), NF-e e NFS-e (XML), extrato OFX, PDF (boleto, nota, extrato), QR Code de Pix/NFC-e e linha digitável de boleto. Tudo passa por uma conferência editável, com sugestão de plano de contas pelo histórico e aviso de duplicados.
- **Histórico:** o painel mostra as últimas alterações de todos os usuários.

## Arquivos
- `index.html`: o app. Sem `api.php` (ex.: prévia no Claude), funciona em modo local com `dados.json`.
- `api.php`: API PHP + MySQL. Cria as tabelas e carrega `dados/seed.json` (cópia de `dados.json`) na primeira chamada.
- `dados/config.php`: credenciais do banco e PINs iniciais. **Não vai para o Git**; modelo em `dados/config.exemplo.php`. A pasta `dados/` é bloqueada por `.htaccess`.
- `vendor/`: leitores de PDF (pdf.js), QR Code (jsQR) e Excel (SheetJS), hospedados junto com o app.
- `assets/`: logotipo oficial da Genoma Consultoria.
