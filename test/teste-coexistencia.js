// Coexistência do WhatsApp (app do celular + painel): sobe o servidor com uma Meta simulada.
// Uso: DATABASE_URL=postgres://... ADMIN_EMAIL=... ADMIN_SENHA=... node test/teste-coexistencia.js
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const { Pool } = require('pg');

const PORTA = 3996;
const BASE = 'http://localhost:' + PORTA;
const SEGREDO = 'segredo-teste-coex';
const banco = new Pool({ connectionString: process.env.DATABASE_URL });
let falhas = 0;
const ok = (cond, msg) => { console.log((cond ? '✔' : '✘') + ' ' + msg); if (!cond) falhas++; };
const espera = ms => new Promise(r => setTimeout(r, ms));
const sufixo = String(Date.now()).slice(-6);
const PHONE = '6600' + sufixo, WABA = '6700' + sufixo, NUM_ACM = '552130000000';
const CLI = '55219' + sufixo + '01', CLI2 = '55219' + sufixo + '02', CLI3 = '55219' + sufixo + '03';

// ---------- Meta simulada ----------
const chamadas = [];
const meta = http.createServer((req, res) => {
  let b = '';
  req.on('data', c => b += c);
  req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    const corpo = b ? JSON.parse(b) : null;
    chamadas.push({ metodo: req.method, caminho: u.pathname, query: Object.fromEntries(u.searchParams), corpo, auth: req.headers.authorization });
    const json = (st, j) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (u.pathname === '/v21.0/oauth/access_token') {
      if (u.searchParams.get('code') === 'codigo-ruim') return json(400, { error: { message: 'Invalid verification code format.' } });
      return json(200, { access_token: 'tok-empresa-' + sufixo, token_type: 'bearer' });
    }
    if (req.method === 'POST' && u.pathname === '/v21.0/' + WABA + '/subscribed_apps') return json(200, { success: true });
    if (req.method === 'POST' && u.pathname === '/v21.0/' + PHONE + '/smb_app_data') return json(200, { request_id: 'r1' });
    if (req.method === 'GET' && u.pathname === '/v21.0/' + PHONE) return json(200, { verified_name: 'ACM Celular', display_phone_number: '+55 21 3000-0000' });
    if (req.method === 'POST' && u.pathname === '/v21.0/' + PHONE + '/messages') return json(200, { messages: [{ id: 'wamid.robo' + Math.random() }] });
    json(404, { error: { message: 'rota não simulada ' + req.method + ' ' + u.pathname } });
  });
});

let cookie = '';
async function req(metodo, caminho, corpo, headers) {
  const r = await fetch(BASE + caminho, { method: metodo, headers: Object.assign({ 'Content-Type': 'application/json', cookie }, headers || {}), body: corpo == null ? undefined : (typeof corpo === 'string' ? corpo : JSON.stringify(corpo)) });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; }
  return { status: r.status, j };
}
const acao = (a, d) => req('POST', '/api/acao/' + a, d || {});
const entrar = async (email, senha) => { cookie = ''; return (await req('POST', '/api/login', { email, senha })).status === 200; };
const chamadasDe = (caminho, metodo) => chamadas.filter(c => c.caminho.endsWith(caminho) && (!metodo || c.metodo === metodo));
// Webhook assinado com a chave secreta do app, como a Meta faz.
async function webhook(value, field) {
  const corpo = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: WABA, changes: [{ field: field || 'messages', value: Object.assign({ messaging_product: 'whatsapp', metadata: { display_phone_number: NUM_ACM, phone_number_id: PHONE } }, value) }] }] });
  const sig = 'sha256=' + crypto.createHmac('sha256', SEGREDO).update(corpo).digest('hex');
  const r = await req('POST', '/webhooks/whatsapp', corpo, { 'x-hub-signature-256': sig });
  await espera(400);
  return r;
}
const ts = minAtras => String(Math.floor(Date.now() / 1000) - minAtras * 60);
const msgsDe = async externo => (await banco.query(`SELECT m.direcao, m.autor, m.texto, m.wamid, m.data, c.status, c.origem, c.id AS conversa
  FROM mensagens m JOIN conversas c ON c.id = m.conversa_id WHERE c.externo_id = $1 ORDER BY m.data, m.id`, [externo])).rows;

meta.listen(0, async () => {
  const servidor = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORTA), META_GRAPH_URL: 'http://localhost:' + meta.address().port, SESSION_SECRET: 'teste', WEBHOOK_VERIFY_TOKEN: 'verif',
      WHATSAPP_TOKEN: '', WHATSAPP_PHONE_ID: '', META_APP_ID: '1234567890', META_ES_CONFIG_ID: '9876543210', META_APP_SECRET: SEGREDO, WHATSAPP_APP_ID: '', WHATSAPP_APP_SECRET: '' },
    stdio: ['ignore', 'ignore', 'inherit']
  });
  let cxId = null;
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch (e) { /* subindo */ } await espera(250); }
    ok(await entrar(process.env.ADMIN_EMAIL, process.env.ADMIN_SENHA), 'login do administrador');

    // Configuração do cadastro incorporado
    const cfg = await acao('cadastroIncorporado');
    ok(cfg.status === 200 && cfg.j.dados.pronto && cfg.j.dados.appId === '1234567890' && cfg.j.dados.configId === '9876543210', 'informa o ID do app e da configuração do cadastro incorporado');
    ok(!JSON.stringify(cfg.j).includes(SEGREDO), 'a chave secreta do app não vai para o navegador');

    // Permissões
    const senha = 'Senha12345';
    await acao('salvarAtendente', { nome: 'Supervisor Coex', email: 'sup.coex' + sufixo + '@acm.test', perfil: 'supervisor', departamentos: 'lapa-financeiro', ativo: true, senha });
    await entrar('sup.coex' + sufixo + '@acm.test', senha);
    ok((await acao('cadastroIncorporado')).status === 403, 'supervisor não abre o cadastro do celular');
    ok((await acao('concluirCadastroIncorporado', { code: 'x', phoneId: PHONE, wabaId: WABA })).status === 403, 'supervisor não conecta número');
    await entrar(process.env.ADMIN_EMAIL, process.env.ADMIN_SENHA);

    // Validações e erro da Meta
    ok((await acao('concluirCadastroIncorporado', { phoneId: PHONE, wabaId: WABA })).status === 400, 'sem o código da Meta, recusa');
    ok((await acao('concluirCadastroIncorporado', { code: 'abc', wabaId: WABA })).status === 400, 'sem o número (phone_number_id), recusa');
    const ruim = await acao('concluirCadastroIncorporado', { code: 'codigo-ruim', phoneId: PHONE, wabaId: WABA });
    ok(ruim.status === 502 && /recusou o código/.test(ruim.j.erro), 'código inválido mostra o motivo da Meta');
    ok(!(await banco.query('SELECT 1 FROM conexoes WHERE phone_id = $1', [PHONE])).rowCount, 'código inválido não grava nada');

    // Conexão
    const con = await acao('concluirCadastroIncorporado', { code: 'codigo-bom', phoneId: PHONE, wabaId: WABA, perfil: 'WhatsApp Celular ' + sufixo, unidade: 'Lapa' });
    const cx = con.j.dados || {};
    cxId = cx._id;
    ok(con.status === 200 && cx.coexistencia === true && cx.wabaId === WABA && cx.phoneId === PHONE && cx.unidade === 'Lapa', 'grava o número como coexistência, com WABA e unidade');
    ok(cx.status === 'online' && /ACM Celular/.test(cx.detalhe) && cx.temToken && !('token' in cx), 'testa o número na Meta e não devolve o token');
    ok(Array.isArray(cx.avisos) && !cx.avisos.length && !!cx.sincronizadoEm, 'sem avisos e com a sincronização pedida');
    const troca = chamadasDe('/oauth/access_token').pop();
    ok(troca && troca.query.client_id === '1234567890' && troca.query.client_secret === SEGREDO && troca.query.code === 'codigo-bom', 'troca o código pelo token com o app e a chave certos');
    const ass = chamadasDe('/' + WABA + '/subscribed_apps', 'POST');
    ok(ass.length === 1 && ass[0].auth === 'Bearer tok-empresa-' + sufixo, 'assina o webhook na conta (WABA) com o token novo');
    const sinc = chamadasDe('/' + PHONE + '/smb_app_data', 'POST').map(c => c.corpo.sync_type);
    ok(sinc.includes('smb_app_state_sync') && sinc.includes('history'), 'pede à Meta os contatos e o histórico do celular');
    ok(!chamadasDe('/' + PHONE + '/register').length, 'não registra o número de novo (na coexistência ele segue no app)');
    const tok = (await banco.query('SELECT token FROM conexoes WHERE id = $1', [cxId])).rows[0].token;
    ok(tok === 'tok-empresa-' + sufixo, 'guarda o token da empresa no banco');
    const de_novo = await acao('concluirCadastroIncorporado', { code: 'codigo-bom', phoneId: PHONE, wabaId: WABA, perfil: 'WhatsApp Celular ' + sufixo, unidade: 'Lapa' });
    ok(de_novo.status === 200 && de_novo.j.dados._id === cxId && (await banco.query('SELECT count(*)::int n FROM conexoes WHERE phone_id = $1', [PHONE])).rows[0].n === 1, 'conectar de novo atualiza o mesmo número (sem duplicar)');

    // Webhook
    const semAss = await req('POST', '/webhooks/whatsapp', { entry: [] });
    ok(semAss.status === 401, 'webhook sem assinatura é recusado');

    // Cliente escreve; a equipe responde pelo celular (eco)
    await webhook({ contacts: [{ wa_id: CLI, profile: { name: 'Paula Celular' } }], messages: [{ from: CLI, id: 'wamid.in' + sufixo, timestamp: ts(1), type: 'text', text: { body: 'Oi, quero saber da natação' } }] });
    await webhook({ message_echoes: [{ from: NUM_ACM, to: CLI, id: 'wamid.eco' + sufixo, timestamp: ts(0), type: 'text', text: { body: 'Oi Paula! Respondendo pelo celular.' } }] }, 'smb_message_echoes');
    let m = await msgsDe(CLI);
    const eco = m.filter(x => x.wamid === 'wamid.eco' + sufixo);
    ok(eco.length === 1 && eco[0].direcao === 'saida' && /Celular/.test(eco[0].autor) && eco[0].texto === 'Oi Paula! Respondendo pelo celular.', 'mensagem enviada pelo celular aparece no painel como resposta');
    ok(new Set(m.map(x => x.conversa)).size === 1 && eco[0].status !== 'finalizada', 'entra na mesma conversa aberta do cliente');
    await webhook({ message_echoes: [{ from: NUM_ACM, to: CLI, id: 'wamid.eco' + sufixo, timestamp: ts(0), type: 'text', text: { body: 'Oi Paula! Respondendo pelo celular.' } }] }, 'smb_message_echoes');
    ok((await msgsDe(CLI)).filter(x => x.wamid === 'wamid.eco' + sufixo).length === 1, 'eco repetido pela Meta não duplica');
    const ult = (await banco.query('SELECT ultima_mensagem FROM conversas WHERE externo_id = $1 ORDER BY id DESC LIMIT 1', [CLI])).rows[0].ultima_mensagem;
    ok(ult === 'Oi Paula! Respondendo pelo celular.', 'a lista de conversas mostra a última mensagem do celular');

    // Celular chama um número que nunca falou com o painel
    await webhook({ message_echoes: [{ from: NUM_ACM, to: CLI2, id: 'wamid.eco2' + sufixo, timestamp: ts(0), type: 'text', text: { body: 'Bom dia! Aqui é da ACM.' } }] }, 'smb_message_echoes');
    m = await msgsDe(CLI2);
    ok(m.length === 1 && m[0].status === 'finalizada' && m[0].origem === 'celular' && m[0].direcao === 'saida', 'conversa iniciada pelo celular fica registrada (sem entrar na fila)');

    // Histórico compartilhado (chega em partes)
    const hist = msgs => webhook({ history: [{ metadata: { phase: 0, chunk_order: 1, progress: 100 }, threads: [{ id: CLI3, messages: msgs }] }] }, 'history');
    const h1 = { from: CLI3, id: 'wamid.h1' + sufixo, timestamp: ts(3 * 24 * 60), type: 'text', text: { body: 'Vocês têm hidroginástica?' }, history_context: { status: 'READ' } };
    const h2 = { from: NUM_ACM, to: CLI3, id: 'wamid.h2' + sufixo, timestamp: ts(3 * 24 * 60 - 5), type: 'text', text: { body: 'Temos sim, às terças e quintas.' }, history_context: { status: 'READ' } };
    const h3 = { from: CLI3, id: 'wamid.h3' + sufixo, timestamp: ts(3 * 24 * 60 - 10), type: 'image', image: { id: 'midia1', caption: 'comprovante' } };
    await hist([h1, h2]);
    await hist([h2, h3]);
    m = await msgsDe(CLI3);
    const reais = m.filter(x => x.direcao !== 'sistema');
    ok(reais.length === 3 && new Set(m.map(x => x.conversa)).size === 1, 'histórico em partes vira uma conversa só, sem duplicar mensagens');
    ok(reais[0].direcao === 'entrada' && reais[1].direcao === 'saida' && reais[2].direcao === 'entrada' && reais[2].texto === 'comprovante', 'mensagens do cliente e da ACM com o lado certo');
    ok(m[0].status === 'finalizada' && m[0].origem === 'historico' && Date.now() - new Date(reais[0].data).getTime() > 2 * 864e5, 'histórico fica como conversa finalizada, nas datas originais');
    ok(m.some(x => x.direcao === 'sistema' && /Histórico importado/.test(x.texto)), 'marca que o histórico veio do celular');
    ok(!chamadas.some(c => c.caminho.endsWith('/midia1')), 'histórico não tenta baixar mídia antiga');

    // Contatos do celular dão nome a quem está como "Cliente"
    await banco.query("UPDATE clientes SET nome = 'Cliente' WHERE externo_id = $1", [CLI3]);
    await webhook({ state_sync: [{ type: 'contact', action: 'add', contact: { full_name: 'Roberta Hidro', first_name: 'Roberta', phone_number: CLI3 }, metadata: { timestamp: ts(0) } }] }, 'smb_app_state_sync');
    const nome3 = (await banco.query("SELECT nome FROM clientes WHERE canal = 'whatsapp' AND externo_id = $1", [CLI3])).rows[0].nome;
    const conv3 = (await banco.query('SELECT cliente_nome FROM conversas WHERE externo_id = $1', [CLI3])).rows[0].cliente_nome;
    ok(nome3 === 'Roberta Hidro' && conv3 === 'Roberta Hidro', 'contato salvo no celular dá nome ao cliente');
    await webhook({ state_sync: [{ type: 'contact', action: 'add', contact: { full_name: 'Outro Nome', phone_number: CLI } }] }, 'smb_app_state_sync');
    ok((await banco.query("SELECT nome FROM clientes WHERE externo_id = $1", [CLI])).rows[0].nome === 'Paula Celular', 'não troca o nome de quem já tem nome');

    // Sincronizar de novo pelo botão
    const antes = chamadasDe('/smb_app_data').length;
    const s2 = await acao('sincronizarCelular', { id: cxId });
    ok(s2.status === 200 && chamadasDe('/smb_app_data').length === antes + 2, 'botão "Sincronizar celular" pede contatos e histórico de novo');
  } catch (e) { console.error(e); falhas++; }

  // Limpeza
  try {
    await banco.query('DELETE FROM conversas WHERE externo_id = ANY($1)', [[CLI, CLI2, CLI3]]);
    await banco.query("DELETE FROM clientes WHERE canal = 'whatsapp' AND externo_id = ANY($1)", [[CLI, CLI2, CLI3]]);
    if (cxId) await banco.query('DELETE FROM conexoes WHERE id = $1', [cxId]);
  } catch (e) { console.error('[limpeza]', e.message); }
  servidor.kill(); meta.close(); await banco.end();
  console.log(falhas ? `\n${falhas} falha(s)` : '\nTodos os testes da coexistência passaram.');
  process.exit(falhas ? 1 : 0);
});
