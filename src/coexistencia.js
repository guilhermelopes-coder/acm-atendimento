// Coexistência do WhatsApp: o número continua no app WhatsApp Business do celular e passa a chegar no painel.
//
// A conexão é feita pelo cadastro incorporado da Meta (Embedded Signup), com
// featureType "whatsapp_business_app_onboarding". Precisa, nas variáveis do Railway:
//   META_APP_ID (ou WHATSAPP_APP_ID)  -> ID do app da Meta (provedor de tecnologia / parceiro)
//   META_ES_CONFIG_ID                 -> ID da configuração do cadastro incorporado (Login do Facebook para Empresas)
//   META_APP_SECRET (ou WHATSAPP_APP_SECRET) -> chave secreta do mesmo app, para trocar o código pelo token
//
// Depois de conectado, a Meta manda pelo mesmo webhook /webhooks/whatsapp:
//   smb_message_echoes  -> mensagens que a equipe enviou pelo app do celular
//   history             -> histórico de conversas (se o dono aceitou compartilhar)
//   smb_app_state_sync  -> contatos salvos no celular
const { q, um } = require('./db');
const { baixarMidiaWhatsApp } = require('./canais');
const { semNome } = require('./perfil-meta');

const GRAPH = (process.env.META_GRAPH_URL || 'https://graph.facebook.com') + '/v21.0';
const AUTOR_CELULAR = '📱 Celular (WhatsApp Business)';

function credenciais() {
  const doWhats = !!process.env.WHATSAPP_APP_ID;
  const appId = String((doWhats ? process.env.WHATSAPP_APP_ID : process.env.META_APP_ID) || '').trim();
  const segredo = String((doWhats ? process.env.WHATSAPP_APP_SECRET : process.env.META_APP_SECRET) || process.env.WHATSAPP_APP_SECRET || '').trim();
  const configId = String(process.env.META_ES_CONFIG_ID || process.env.WHATSAPP_ES_CONFIG_ID || '').trim();
  return { appId, segredo, configId, varApp: doWhats ? 'WHATSAPP_APP_ID' : 'META_APP_ID', varSegredo: doWhats ? 'WHATSAPP_APP_SECRET' : 'META_APP_SECRET' };
}

// O que o navegador precisa para abrir o cadastro (o ID do app e da configuração são públicos; a chave secreta não sai daqui).
function configuracao() {
  const c = credenciais();
  const faltando = [!c.appId && c.varApp, !c.configId && 'META_ES_CONFIG_ID', !c.segredo && c.varSegredo].filter(Boolean);
  return { pronto: !faltando.length, faltando, appId: c.appId, configId: c.configId, versao: 'v21.0' };
}

async function chamar(metodo, caminho, token, corpo) {
  let r;
  try {
    r = await fetch(GRAPH + caminho, {
      method: metodo,
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: AbortSignal.timeout(15000)
    });
  } catch (e) { throw new Error('Não foi possível falar com a Meta (' + e.message + ').'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error((j.error && (j.error.error_user_msg || j.error.message)) || ('HTTP ' + r.status));
  return j;
}

// Troca o código devolvido pelo cadastro incorporado por um token da empresa (não expira).
async function trocarCodigo(code) {
  const c = credenciais();
  const qs = new URLSearchParams({ client_id: c.appId, client_secret: c.segredo, code: String(code) });
  const j = await chamar('GET', '/oauth/access_token?' + qs.toString());
  if (!j.access_token) throw new Error('A Meta não devolveu o token.');
  return j.access_token;
}

// Assina o webhook do app na conta (WABA) do cliente: sem isso as mensagens não chegam.
const assinarWaba = (wabaId, token) => chamar('POST', '/' + wabaId + '/subscribed_apps', token, {});

// Pede à Meta os contatos e o histórico do app do celular (só vale nas primeiras 24 horas depois da conexão).
async function pedirSincronizacao(phoneId, token) {
  const erros = [];
  for (const tipo of ['smb_app_state_sync', 'history']) {
    try { await chamar('POST', '/' + phoneId + '/smb_app_data', token, { messaging_product: 'whatsapp', sync_type: tipo }); }
    catch (e) { erros.push((tipo === 'history' ? 'Histórico: ' : 'Contatos: ') + e.message); }
  }
  return erros;
}

// Texto e anexo de uma mensagem do WhatsApp (mesmo formato do webhook de mensagens).
async function conteudo(m, token) {
  if (m.type === 'text') return { texto: (m.text && m.text.body) || '' };
  if (m.type === 'interactive') return { texto: ((m.interactive && (m.interactive.button_reply || m.interactive.list_reply)) || {}).title || '' };
  if (m.type === 'button') return { texto: (m.button && m.button.text) || '' };
  if (m.type === 'template') return { texto: '[modelo ' + ((m.template && m.template.name) || '') + ']' };
  if (['image', 'audio', 'video', 'document', 'voice', 'sticker'].includes(m.type)) {
    const midia = m[m.type] || {};
    let anexo = null;
    if (midia.id) { try { anexo = await baixarMidiaWhatsApp(midia.id, midia.filename || (m.type + '-' + m.id), token); } catch (e) { console.warn('[coexistência] mídia', e.message); } }
    const nomes = { image: 'imagem', audio: 'áudio', voice: 'áudio', video: 'vídeo', document: 'documento', sticker: 'figurinha' };
    return { texto: midia.caption || (anexo ? '' : '[' + nomes[m.type] + ']'), anexo };
  }
  return { texto: '[' + m.type + ']' };
}

// Grava a mensagem uma única vez (pelo wamid). Devolve false se já existia.
async function gravar(conversaId, direcao, autor, texto, anexo, wamid, data) {
  const r = await um(`INSERT INTO mensagens (conversa_id, direcao, autor, texto, anexo_url, anexo_tipo, anexo_nome, wamid, data)
                      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9, now()))
                      ON CONFLICT (wamid) WHERE wamid IS NOT NULL DO NOTHING RETURNING id`,
    [conversaId, direcao, autor, texto || '', anexo ? anexo.url : null, anexo ? anexo.tipo : null, anexo ? anexo.nome : null, wamid || null, data || null]);
  return !!r;
}
const quando = ts => (Number(ts) > 0 ? new Date(Number(ts) * 1000) : null);
const so = v => String(v || '').replace(/\D/g, '');

async function cliente(numero, nome) {
  return um(`INSERT INTO clientes (canal, externo_id, nome, telefone) VALUES ('whatsapp',$1,$2,$1)
             ON CONFLICT (canal, externo_id) DO UPDATE SET nome = clientes.nome RETURNING id, nome`, [numero, nome || 'Cliente']);
}

// Mensagem que a equipe mandou pelo celular: entra na conversa do cliente como "saída".
// Sem conversa aberta, vai para a última conversa dele neste número; sem nenhuma, cria uma já finalizada.
async function registrarEcos(v, conexao) {
  for (const m of v.message_echoes || []) {
    const numero = so(m.to);
    if (!numero) continue;
    if (m.id && await um('SELECT 1 FROM mensagens WHERE wamid = $1', [m.id])) continue;
    const cli = await cliente(numero);
    let c = await um(`SELECT id FROM conversas WHERE cliente_id = $1 AND conexao_id IS NOT DISTINCT FROM $2
                      ORDER BY (status <> 'finalizada') DESC, id DESC LIMIT 1`, [cli.id, conexao ? conexao.id : null]);
    if (!c) {
      c = await um(`INSERT INTO conversas (cliente_id, cliente_nome, canal, externo_id, status, unidade, conexao_id, conexao, finalizada_em, origem)
                    VALUES ($1,$2,'whatsapp',$3,'finalizada',$4,$5,$6,now(),'celular') RETURNING id`,
        [cli.id, cli.nome || 'Cliente', numero, (conexao && conexao.unidade) || null, conexao ? conexao.id : null, conexao ? conexao.perfil : '']);
    }
    const { texto, anexo } = await conteudo(m, conexao && conexao.token);
    if (await gravar(c.id, 'saida', AUTOR_CELULAR, texto, anexo, m.id, quando(m.timestamp))) {
      await q('UPDATE conversas SET ultima_mensagem = $2, atualizada_em = now() WHERE id = $1', [c.id, anexo ? '📎 ' + anexo.nome : String(texto).slice(0, 120)]);
    }
  }
}

// Histórico do celular: uma conversa finalizada por contato, com as mensagens nas datas originais.
// Chega em partes (vários webhooks); o wamid evita duplicar.
async function importarHistorico(v, conexao) {
  for (const h of v.history || []) {
    if (h.errors && h.errors.length) console.warn('[coexistência] histórico não compartilhado:', JSON.stringify(h.errors).slice(0, 300));
    for (const t of h.threads || []) {
      const numero = so(t.id);
      const msgs = (t.messages || []).slice().sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
      if (!numero || !msgs.length) continue;
      const cli = await cliente(numero);
      let c = await um(`SELECT id FROM conversas WHERE cliente_id = $1 AND origem = 'historico' AND conexao_id IS NOT DISTINCT FROM $2`, [cli.id, conexao ? conexao.id : null]);
      if (!c) {
        c = await um(`INSERT INTO conversas (cliente_id, cliente_nome, canal, externo_id, status, unidade, conexao_id, conexao, origem, iniciada_em, finalizada_em)
                      VALUES ($1,$2,'whatsapp',$3,'finalizada',$4,$5,$6,'historico',$7,$7) RETURNING id`,
          [cli.id, cli.nome || 'Cliente', numero, (conexao && conexao.unidade) || null, conexao ? conexao.id : null, conexao ? conexao.perfil : '', quando(msgs[0].timestamp) || new Date()]);
        await gravar(c.id, 'sistema', 'Sistema', '📥 Histórico importado do app WhatsApp Business do celular.', null, null, quando(msgs[0].timestamp));
      }
      for (const m of msgs) {
        const doCliente = so(m.from) === numero;
        // No histórico a mídia não é baixada: fica só a indicação do tipo.
        const { texto } = await conteudo(Object.assign({}, m, { [m.type]: Object.assign({}, m[m.type], { id: undefined }) }), null);
        await gravar(c.id, doCliente ? 'entrada' : 'saida', doCliente ? (cli.nome || 'Cliente') : AUTOR_CELULAR, texto, null, m.id, quando(m.timestamp));
      }
      await q(`UPDATE conversas c SET iniciada_em = x.ini, finalizada_em = x.fim, atualizada_em = x.fim, ultima_mensagem = x.ult
               FROM (SELECT min(data) ini, max(data) fim,
                     (SELECT left(texto, 120) FROM mensagens WHERE conversa_id = $1 AND direcao <> 'sistema' ORDER BY data DESC, id DESC LIMIT 1) ult
                     FROM mensagens WHERE conversa_id = $1) x WHERE c.id = $1`, [c.id]);
    }
  }
}

// Contatos salvos no celular: dá nome a quem ainda aparece como "Cliente".
async function sincronizarContatos(v) {
  for (const s of v.state_sync || []) {
    const ct = s.contact || {};
    const numero = so(ct.phone_number), nome = String(ct.full_name || ct.first_name || '').trim();
    if (s.type !== 'contact' || s.action === 'remove' || !numero || !nome) continue;
    const cli = await um(`SELECT id, nome FROM clientes WHERE canal = 'whatsapp' AND externo_id = $1`, [numero]);
    if (!cli || !semNome(cli.nome)) continue;
    await q('UPDATE clientes SET nome = $2 WHERE id = $1', [cli.id, nome]);
    await q(`UPDATE conversas SET cliente_nome = $2 WHERE cliente_id = $1 AND COALESCE(NULLIF(cliente_nome, ''), 'Cliente') = 'Cliente'`, [cli.id, nome]);
  }
}

module.exports = { configuracao, trocarCodigo, assinarWaba, pedirSincronizacao, registrarEcos, importarHistorico, sincronizarContatos, AUTOR_CELULAR };
