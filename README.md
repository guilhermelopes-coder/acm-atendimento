# ACM Atendimento

Painel de atendimento multicanal da ACM (unidades **Lapa** e **Ilha**), com **WhatsApp**, **Facebook Messenger**, **Instagram Direct** e **Chat do Site**.
Roda em **Node.js + PostgreSQL**, hospedado no **Railway** e com o código no **GitHub**.

## Funcionalidades
- Menu automático: o cliente escolhe a **unidade** e depois o **departamento daquela unidade**
- **Lapa e Ilha separadas**: cada unidade tem os seus departamentos (em ordem alfabética, numerados nessa ordem no menu) e os seus atendentes. O atendente só vê e atende as conversas das unidades dos departamentos em que está cadastrado; o administrador vê todas.
- Fila e distribuição automática para o atendente disponível com menos conversas
- Respostas rápidas (digite `/`), transferência entre setores, finalização com **pesquisa de satisfação (1 a 5)**
- Anexos de até 3 MB (PDF, documentos, áudio, imagem e vídeo), guardados no banco
- Histórico e log de cada conversa
- **Três perfis de acesso**:
  | Perfil | Atendimentos | Transferir | Relatórios | Automações e Usuários |
  |---|---|---|---|---|
  | Administrador | todas as unidades | para departamento **e** escolhendo o atendente | sim | sim |
  | Supervisor(a) | das suas unidades | para departamento **e** escolhendo/trocando o atendente | sim (das suas unidades) | não |
  | Atendente | das suas unidades | só para departamento (distribuição automática) | não | não |
- Relatórios com filtros (período, departamento, canal e unidade) e exportação em CSV
- Quadro **"Aguardando atendimento — últimas 24 horas"** no topo do relatório: quantas conversas estão na fila agora, espera média, maior espera, quantas passaram de 24 h e a lista por ordem de espera (clique para abrir a conversa)
- Administração: automações, respostas rápidas, atendentes (login e senha) e departamentos
- **Chat do Site**: widget para colar em qualquer site com uma linha de código
- **Modo demonstração** com dados fictícios: `https://SEU-ENDERECO/?demo=1`

## Endereços
| Caminho | Uso |
|---|---|
| `/` | Painel da equipe (pede login) |
| `/?demo=1` | Demonstração com dados fictícios |
| `/chat.html` | Página pública com o Chat do Site |
| `/widget.js` | Widget para colar em outro site |
| `/webhooks/whatsapp` | Webhook do WhatsApp Cloud API |
| `/webhooks/meta` | Webhook do Messenger e do Instagram |
| `/health` | Verificação de saúde (usada pelo Railway) |

## Variáveis de ambiente
| Variável | Obrigatória | Descrição |
|---|---|---|
| `DATABASE_URL` | sim | No Railway: `${{Postgres.DATABASE_URL}}` |
| `SESSION_SECRET` | sim | Texto aleatório longo para assinar as sessões |
| `ADMIN_EMAIL` / `ADMIN_SENHA` | sim (1ª vez) | Cria o primeiro administrador quando o banco não tem nenhum |
| `ADMIN_NOME` | não | Nome do primeiro administrador |
| `WEBHOOK_VERIFY_TOKEN` | p/ Meta | Palavra-chave que você informa na Meta ao cadastrar os webhooks |
| `WHATSAPP_TOKEN` / `WHATSAPP_PHONE_ID` | p/ WhatsApp | Token permanente e Phone Number ID do WhatsApp Cloud API |
| `META_PAGE_TOKEN` | p/ FB/IG | Token da Página do Facebook (com o Instagram profissional vinculado) |
| `META_APP_SECRET` | recomendado | Valida a assinatura dos webhooks da Meta |
| `PUBLIC_URL` | não | Endereço público (se não definido, usa o domínio do Railway) |

Sem os tokens da Meta o sistema funciona normalmente (Chat do Site e painel). As respostas para WhatsApp, Facebook e Instagram ficam só registradas no painel até os tokens serem configurados.

## Rodar localmente
```bash
npm install
DATABASE_URL=postgres://usuario:senha@localhost:5432/acm \
SESSION_SECRET=troque-isto ADMIN_EMAIL=voce@acmrio.org.br ADMIN_SENHA=SenhaForte123 \
npm start
# em outro terminal, com o servidor rodando:
BASE=http://localhost:3000 ADMIN_EMAIL=voce@acmrio.org.br ADMIN_SENHA=SenhaForte123 WEBHOOK_VERIFY_TOKEN=... npm test
```
As tabelas são criadas sozinhas na primeira inicialização.

## Publicar no Railway
1. No Railway: **New Project → Deploy from GitHub repo** → escolha este repositório.
2. No mesmo projeto: **+ New → Database → PostgreSQL**.
3. No serviço do app, em **Variables**, defina `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `SESSION_SECRET`, `ADMIN_EMAIL`, `ADMIN_SENHA` e `WEBHOOK_VERIFY_TOKEN`.
4. Em **Settings → Networking → Generate Domain** para ter o endereço público.
5. Cada `git push` na branch `main` publica de novo sozinho.

## Ligar os canais da Meta
No app da Meta (developers.facebook.com):
- **WhatsApp → Configuração → Webhook**: URL `https://SEU-ENDERECO/webhooks/whatsapp`, token = `WEBHOOK_VERIFY_TOKEN`, assinar `messages`.
- **Messenger → Webhooks** e **Instagram → Webhooks**: URL `https://SEU-ENDERECO/webhooks/meta`, mesmo token, assinar `messages`.
- Permissões: `whatsapp_business_messaging`, `pages_messaging`, `instagram_manage_messages`.
- Informe a URL da sua Política de Privacidade.

> No WhatsApp, a resposta livre só é permitida até 24 h depois da última mensagem do cliente; depois disso a Meta exige um modelo (template) aprovado.

## Colocar o Chat do Site em outro site
Cole antes de `</body>`:
```html
<script src="https://SEU-ENDERECO/widget.js" data-titulo="Fale com a ACM" data-cor="#0b3d91" defer></script>
```

## Estrutura
```
server.js          rotas HTTP, login, webhooks, chat do site
src/db.js          conexão PostgreSQL e criação das tabelas
src/core.js        menu automático, distribuição, transferência, finalização, relatórios
src/canais.js      envio para WhatsApp/Facebook/Instagram e anexos
src/auth.js        senhas (scrypt) e sessão por cookie assinado
public/index.html  painel da equipe (HTML/CSS/JS puro)
public/widget.js   widget do Chat do Site
test/teste-api.js  teste de ponta a ponta
```
