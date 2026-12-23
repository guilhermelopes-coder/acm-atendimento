# ACM Atendimento

Painel de atendimento multicanal da ACM (unidades **Lapa** e **Ilha**), com **WhatsApp**, **Facebook Messenger**, e **Instagram Direct**.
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
- **Sininho 🔔 para supervisores e administradores**: avisa (com som e o número no ícone) quando um cliente espera mais de **30 minutos** — na fila sem atendente, ou já em atendimento mas sem resposta do atendente. Mostra só as unidades do supervisor; clique no aviso para abrir a conversa. O limite em minutos pode ser mudado em **Automações**.
- **Conexões por perfil**: @acmrio, @acmriolapa, @acmrioilha e @acmrio.araras, cada um com a sua Página do Facebook, o Instagram vinculado e o seu token. Mensagens de um perfil de unidade (ex.: @acmriolapa) já começam nos departamentos daquela unidade; o perfil geral pergunta a unidade. A resposta sai pelo mesmo perfil que recebeu. A tela **Conexões** mostra o status de cada uma (✔ verde = online, ✔ vermelho = offline) e tem o botão **Testar**.
- **Vários números de WhatsApp**: em **Conexões → + Novo WhatsApp**, cada número tem nome (ex.: "WhatsApp Lapa"), Phone Number ID, token próprio (opcional) e unidade. O sistema identifica o número pela mensagem recebida, responde por ele, e o mesmo cliente pode conversar com dois números ao mesmo tempo, em conversas separadas. O número que estava em `WHATSAPP_PHONE_ID` vira a conexão "WhatsApp principal" automaticamente.
- **Foto de perfil**: cada usuário coloca a sua em "Minha foto" (o administrador também pode trocar a de outros). Aparece no menu, na lista de usuários e nas mensagens do atendente no painel.
- **Disponível para atender** fica no topo do menu, acima de "Atendimento": ligado = recebe conversas da fila; desligado = não recebe conversas novas.
- **🕘 Horários de atendimento** por unidade, de segunda a domingo e feriados (todos veem; só o administrador edita). Padrão: **Lapa** seg–sex 8h às 22h, sábado 9h às 13h; **Ilha** seg–sex 6h às 22h, sábado, domingo e feriados 7h às 16h. Com "Responder fora do horário" ligado, o cliente que escreve com a unidade fechada recebe **uma vez por conversa** a mensagem automática com os horários (editável, com `{unidade}` e `{horarios}`), e a conversa continua normalmente para a fila. Feriados nacionais, Carnaval, Sexta-feira Santa e Corpus Christi são calculados sozinhos; outros feriados (ex.: 20/01 e 23/04) são cadastrados em DD/MM ou DD/MM/AAAA. Fuso: America/Sao_Paulo.
- **Telas e visual do ACM Atende**: menu lateral com seções (Atendimento, Gestão, Administração), barra de título, cartões e modo escuro. Telas:
  - **Visão geral**: atendimentos de hoje, em atendimento, na fila, no menu, finalizados, tempo médio da 1ª resposta e de resolução, satisfação; gráficos de evolução diária, por canal, por atendente, por departamento, notas e horários de maior procura (filtros de período, departamento e canal).
  - **Meus atendimentos**: a central já filtrada nas suas conversas.
  - **Conversas**: todas as conversas (inclusive finalizadas) com busca e filtros por canal, status, departamento, atendente e etiqueta; clique para abrir na central.
  - **Clientes**: cadastro com nome, e-mail, categoria, observações e consentimento LGPD, e o histórico de atendimentos.
  - **Atendentes** (supervisor e administrador): disponibilidade, conversas em andamento e produtividade de hoje.
  - **Departamentos** e **Respostas rápidas** em telas próprias; **Configurações** com minha conta, modo escuro, etiquetas e canais conectados.
  - Na conversa, o painel da direita ganhou **etiquetas** e **observações internas** (só a equipe vê).
- **📚 Biblioteca de modelos** (só supervisor e administrador): modelos de mensagem do WhatsApp aprovados pela Meta, para falar com o cliente **depois de 24 horas** da última mensagem dele (regra do WhatsApp). Organizados pelas categorias da Meta (**Utilidade**, **Marketing** e **Autenticação**) e por assunto (Matrícula, Financeiro, Retorno de contato…).
  - Criar o modelo com variáveis `{{1}}`, `{{2}}`… e exemplos, ver a prévia, **enviar para aprovação** e **sincronizar** o status (traz também os modelos criados no WhatsApp Manager). Rejeitados mostram o motivo e podem ser corrigidos.
  - Na conversa de WhatsApp com a janela de 24 h fechada, o painel avisa e bloqueia o texto comum; o supervisor clica em **📋 Modelo** (também funciona em conversa finalizada, abrindo uma nova). Em **Enviar para um número** dá para chamar um cliente novo. Quando o cliente responde, a conversa segue normalmente.
  - Precisa do **ID da conta do WhatsApp Business (WABA)** de cada número em **Conexões → Editar** (WhatsApp Manager → Configurações da conta) e de um token com as permissões `whatsapp_business_management` e `whatsapp_business_messaging`.
- **Cadastro na abordagem e funil de contratos (Pacto)**
  - Depois que o cliente escolhe o setor, o robô pede o **e-mail** (e o **telefone**, para quem vem do Facebook/Instagram) e só então manda para a fila. Respostas inválidas são pedidas de novo; na 3ª o cliente segue sem o dado, para não travar. Quem já tem e-mail não é perguntado de novo. As mensagens ficam em Automações.
  - **Visão geral → Funil de contratos** (supervisor e administrador): contatos do período → com e-mail → encontrados no Pacto → **fecharam contrato**, e o lado dos que **não fecharam** (no Pacto sem compra, e-mail não encontrado, aguardando conferência). A lista mostra quando o cliente entrou em contato, quando fechou a compra, o plano e quantos dias levou. "Fechou" = venda de plano no Pacto na data do primeiro contato ou depois, ligada pelo e-mail (matrícula ou nome do aluno no Pacto).
  - A conferência roda **1 vez por dia** numa tarefa agendada do Claude com o conector do Pacto (ACM - RJ, unidades Lapa e Ilha): ela busca os pendentes em `GET /api/integracao/pacto/pendentes`, procura os e-mails na lista de alunos ativos, junta as vendas de planos e devolve em `POST /api/integracao/pacto`. As duas rotas exigem `Authorization: Bearer <PACTO_SYNC_TOKEN>`.
  - Limite: o e-mail é procurado entre os **alunos ativos** do Pacto; ex-aluno inativo aparece como "não encontrado".
- **📱 WhatsApp do celular (coexistência)** — em **Conexões → 📱 Conectar WhatsApp do celular** (só administrador): o número continua no app WhatsApp Business do celular e passa a chegar também no painel.
  - Antes: no celular, atualize o WhatsApp Business (2.24.17 ou mais nova) e faça backup das conversas.
  - A janela da Meta (cadastro incorporado, `featureType: "whatsapp_business_app_onboarding"`) pede para **conectar a conta existente do app**, mostra um código/QR para confirmar no celular e pergunta se compartilha o histórico. Aparelhos conectados (WhatsApp Web) caem e precisam ser religados.
  - O painel troca o código pelo token, assina o webhook na conta (WABA) e pede à Meta os contatos e o histórico (só aceito nas primeiras 24 h; dá para repetir com **Sincronizar celular**).
  - O que a equipe manda pelo celular aparece na conversa como **📱 Celular**; o histórico vira conversas finalizadas, nas datas originais; contatos salvos no celular dão nome a quem aparece como "Cliente".
  - Requisitos na Meta: app configurado como **provedor de tecnologia / parceiro** com o cadastro incorporado habilitado para números do app WhatsApp Business; o domínio do painel em *Domínios permitidos para o SDK do JavaScript*; webhook `/webhooks/whatsapp` com os campos **messages**, **smb_message_echoes**, **history** e **smb_app_state_sync** assinados. Variáveis: `META_APP_ID`, `META_ES_CONFIG_ID` e `META_APP_SECRET`.
  - Sem esse status de parceiro, o atalho é conectar por um provedor oficial que já ofereça coexistência e apontar o webhook dele para `/webhooks/whatsapp`.
- Administração: automações, respostas rápidas, atendentes (login e senha) e departamentos
- **Modo demonstração** com dados fictícios: `https://SEU-ENDERECO/?demo=1`

## Endereços
| Caminho | Uso |
|---|---|
| `/` | Painel da equipe (pede login) |
| `/?demo=1` | Demonstração com dados fictícios |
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
| `WHATSAPP_APP_SECRET` | se o WhatsApp estiver em outro app | Chave secreta do app da Meta onde está o WhatsApp, quando não é o mesmo do Facebook/Instagram |
| `META_APP_ID` | p/ coexistência | ID do app da Meta (provedor de tecnologia / parceiro) usado no cadastro do WhatsApp do celular |
| `META_ES_CONFIG_ID` | p/ coexistência | ID da configuração do cadastro incorporado (Login do Facebook para Empresas → Configurações) |
| `WHATSAPP_APP_ID` | se o WhatsApp estiver em outro app | Usado no lugar de `META_APP_ID`, junto com `WHATSAPP_APP_SECRET` |
| `PACTO_SYNC_TOKEN` | p/ funil de contratos | Senha (16+ caracteres) da conferência diária no Pacto; a mesma fica salva como credencial do ambiente da tarefa agendada |
| `PUBLIC_URL` | não | Endereço público (se não definido, usa o domínio do Railway) |

Sem os tokens da Meta o painel funciona normalmente. As respostas para WhatsApp, Facebook e Instagram ficam só registradas no painel até os tokens serem configurados.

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
- **Messenger → Webhooks** e **Instagram → Webhooks**: URL `https://SEU-ENDERECO/webhooks/meta`, mesmo token, assinar `messages`. Inscreva no app **as quatro Páginas** (@acmrio, @acmriolapa, @acmrioilha, @acmrio.araras).
- No painel, em **Conexões**, edite cada perfil e informe o **ID da Página** e o **token da Página** (Page Access Token, de preferência de longa duração). O ID do Instagram é preenchido sozinho no teste. O sistema identifica o perfil pela mensagem recebida e responde com o token dele. `META_PAGE_TOKEN` continua valendo como reserva para Páginas que não estejam cadastradas.
- Permissões: `whatsapp_business_messaging`, `pages_messaging`, `instagram_manage_messages`.
- Informe a URL da sua Política de Privacidade.

> No WhatsApp, a resposta livre só é permitida até 24 h depois da última mensagem do cliente; depois disso a Meta exige um modelo (template) aprovado.

## Estrutura
```
server.js          rotas HTTP, login e webhooks
src/db.js          conexão PostgreSQL e criação das tabelas
src/core.js        menu automático, distribuição, transferência, finalização, relatórios
src/canais.js      envio para WhatsApp/Facebook/Instagram e anexos
src/auth.js        senhas (scrypt) e sessão por cookie assinado
src/telas.js       Visão geral, Conversas, Clientes, Atendentes, Etiquetas e Observações
public/index.html  painel da equipe (HTML/CSS/JS puro)
test/teste-api.js  teste de ponta a ponta
test/teste-telas.js teste das telas novas (node test/teste-telas.js)
```
