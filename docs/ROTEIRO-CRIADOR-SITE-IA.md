# Roteiro para criador de sites por IA — ACM Atendimento

Este roteiro tem **dois prompts prontos para copiar e colar**:

- **Prompt A — Criador de sites com IA** (qualquer construtor de sites com IA). Monta o site institucional; o Chat do Site da ACM entra colando uma linha com o `widget.js` (ver README).
- **Prompt B — Ferramentas de IA que geram código** (Lovable, Bolt, v0, Claude etc.). Descreve o sistema inteiro na versão atual (GitHub + Railway + PostgreSQL). Use o código deste repositório como referência.

---

## Prompt A — Criador de sites com IA

> Copie o texto abaixo no assistente de criação de sites com IA de sua preferência.

```
Crie um site institucional para a ACM (Associação Cristã de Moços), com duas unidades no Rio de Janeiro: Lapa e Ilha do Governador.
Tom: acolhedor, comunitário e profissional. Cores principais: verde (#14532d e #15803d) e branco, com o logotipo da ACM.
Idioma: português do Brasil.

Páginas:
1. Início — apresentação da ACM, atividades (esportes, educação, eventos), as duas unidades com endereço e horário, e um botão "Fale conosco" que abre o chat.
2. Unidades — uma seção para Lapa e outra para Ilha, com mapa, telefone/WhatsApp e horário de funcionamento.
3. Fale Conosco — formulário de contato e links para WhatsApp, Facebook e Instagram.
4. Política de Privacidade — texto explicando que as mensagens recebidas por WhatsApp, Facebook, Instagram e chat do site são armazenadas para fins de atendimento e relatórios internos, e como solicitar exclusão dos dados (exigência da Meta e da LGPD).
5. Área da equipe — um link discreto no rodapé "Área da equipe" apontando para o painel de atendimento (endereço do Railway).

Recursos:
- Deixe um espaço para um código personalizado no fim de todas as páginas (o chat de atendimento será colado ali).
- Rodapé com redes sociais (WhatsApp, Facebook, Instagram), endereço das duas unidades e link para a Política de Privacidade.
```

**Depois que a IA terminar**, cole esta linha no fim de todas as páginas (área de "código personalizado" do construtor):

`<script src="https://SEU-ENDERECO.up.railway.app/widget.js" defer></script>`

---

## Prompt B — Ferramentas de IA que geram código

> Copie o texto abaixo na ferramenta. Se ela aceitar arquivos, anexe a pasta `acm-atendimento` deste pacote como referência.

```
Construa o "ACM Atendimento", um painel de atendimento multicanal em português do Brasil para a ACM, com unidades Lapa e Ilha.
Tecnologia: Node.js 20+ com Express e PostgreSQL (biblioteca pg), código no GitHub e publicação no Railway (healthcheck em /health, porta pela variável PORT, banco por DATABASE_URL). Painel em HTML/CSS/JS puro servido pelo próprio Express. Tabelas criadas automaticamente na inicialização.

CANAIS (com etiqueta colorida e logo em cada conversa):
- WhatsApp (verde #25D366) — WhatsApp Cloud API, webhook GET/POST em /webhooks/whatsapp
- Facebook Messenger (azul #1877F2) — Graph API, webhook /webhooks/meta (object = "page")
- Instagram Direct (rosa #E1306C) — Graph API, mesmo webhook (object = "instagram")
- Chat do Site (azul-claro #38BDF8) — widget.js colável em qualquer site, que envia por POST /api/site/enviar e busca respostas por GET /api/site/mensagens (CORS liberado)
Tokens em variáveis de ambiente: WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, META_PAGE_TOKEN, WEBHOOK_VERIFY_TOKEN, META_APP_SECRET (validação x-hub-signature-256).

TABELAS: atendentes (nome, email único, senha_hash scrypt, perfil admin|supervisor|atendente, departamentos text[], unidades text[], online, ativo), departamentos (chave, nome, unidade, ativo) — cada unidade tem os seus próprios departamentos, clientes (canal, externo_id, nome, telefone), conversas (cliente, canal, status, unidade, fila_desde (quando entrou na fila), departamento, atendente, datas de início/atualização/fim, nota, não lidas, última mensagem, histórico), mensagens (conversa, direção entrada|saida|sistema, autor, texto, anexo), anexos (token público, nome, mime, bytea até 3 MB), respostas (atalho, texto, departamento), configuracoes (chave, valor jsonb).

FLUXO AUTOMÁTICO DO CLIENTE:
1. Primeira mensagem → boas-vindas + menu numerado de UNIDADES (Lapa, Ilha). Status menu_unidade.
2. Resposta numérica → grava unidade, envia menu numerado só com os DEPARTAMENTOS ativos daquela unidade, em ordem alfabética. Status menu_departamento.
3. Resposta numérica (departamentos listados em ordem alfabética) → status fila, mensagem de fila, distribui para o atendente online e ativo do departamento/unidade com menos conversas em_atendimento.
4. Atendente assume → status em_atendimento, cliente recebe "Você agora está falando com {atendente}, do setor {departamento}".
5. Finalizar → mensagem de finalização + pesquisa de 1 a 5 (aguardando_avaliacao). Nota → finalizada. Outro texto → abre nova conversa.
Opção inválida repete o menu. Toda ação vira linha no histórico e mensagem "sistema".

PAINEL (login por e-mail e senha; tema verde #14532d/#15803d com o logotipo da ACM no menu lateral e na tela de login). Atendente só vê conversas das unidades dos seus departamentos; administrador vê todas e filtra por unidade:
- Atendimento: lista com busca, filtros em botões com logo de cada canal, abas Todos/Minhas/Fila/Finalizadas, não lidas; chat com anexos (PDF, documentos, áudio, imagem, vídeo — até 3 MB), respostas rápidas com "/"; Assumir, Transferir, Finalizar; painel lateral com Canal, Contato, Status, Unidade, Departamento, Responsável, Início/Fim, Avaliação e Histórico. Atualização a cada 5 s. Interruptor "Disponível para atender".
- Relatórios (admin e supervisor): no topo, quadro "Aguardando atendimento — últimas 24 horas" (conversas na fila agora: total, espera média, maior espera, quantas passaram de 24 h, tabela por ordem de espera com clique para abrir); filtros de período, departamento, canal e unidade; cartões (total, finalizadas, em aberto, satisfação média, duração média); quebras por canal, departamento, unidade e atendente; exportar CSV.
- Automações (só admin): mensagens automáticas, unidades, distribuição automática, pesquisa; respostas rápidas.
- Usuários (só admin): atendentes com senha, perfil, departamentos e unidades; departamentos sempre em ordem alfabética, numerados nessa ordem no menu do cliente.

SEGURANÇA: sessão por cookie HttpOnly assinado com SESSION_SECRET; limite de tentativas de login; primeiro admin criado por ADMIN_EMAIL/ADMIN_SENHA; ações administrativas exigem perfil admin; supervisor vê os atendimentos e relatórios das suas unidades e pode transferir escolhendo ou trocando o atendente; atendente transfere só para departamento e não vê relatórios; webhooks respondem 200 e validam hub.verify_token.

MODO DEMONSTRAÇÃO: com ?demo=1, dados fictícios em memória e simulador de cliente.
Responsivo, sem rolagem horizontal no celular.
```

---

## Dicas para obter um bom resultado

- Peça uma coisa de cada vez quando a IA errar: "corrija apenas o fluxo do menu de unidades" funciona melhor do que repetir o prompt inteiro.
- Peça sempre para manter o endpoint `/health` e ler a porta de `PORT`: o Railway depende disso para publicar.
- Nunca coloque tokens no código; use as variáveis de ambiente do Railway.
