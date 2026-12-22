// Biblioteca de modelos do WhatsApp: sobe o servidor com uma Meta simulada (não usa a conta real).
// Uso: DATABASE_URL=postgres://... node test/teste-modelos.js
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const { Pool } = require('pg');

const PORTA = 3997;
const BASE = 'http://localhost:' + PORTA;
const banco = new Pool({ connectionString: process.env.DATABASE_URL });
let falhas = 0;
const ok = (cond, msg) => { console.log((cond ? '✔' : '✘') + ' ' + msg); if (!cond) falhas++; };
const espera = ms => new Promise(r => setTimeout(r, ms));
const sufixo = String(Date.now()).slice(-6);
const PHONE = '7700' + sufixo, WABA = '8800' + sufixo;

// ---------- Meta simulada ----------
const chamadas = [];
let modelosMeta = [], falharEnvio = false;
const meta = http.createServer((req, res) => {
  let b = '';
  req.on('data', c => b += c);
  req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    const corpo = b ? JSON.parse(b) : null;
    chamadas.push({ metodo: req.method, caminho: u.pathname, query: Object.fromEntries(u.searchParams), corpo, auth: req.headers.authorization });
    const json = (st, j) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.method === 'GET' && u.pathname === '/v21.0/' + PHONE) return json(200, { verified_name: 'ACM Teste', display_phone_number: '+55 21 3000-0000' });
    if (req.method === 'POST' && u.pathname === '/v21.0/' + WABA + '/message_templates') return json(200, { id: 'tpl_' + corpo.name, status: 'PENDING', category: corpo.category });
    if (req.method === 'GET' && u.pathname === '/v21.0/' + WABA + '/message_templates') return json(200, { data: modelosMeta });
    if (req.method === 'DELETE' && u.pathname === '/v21.0/' + WABA + '/message_templates') return json(200, { success: true });
    if (req.method === 'POST' && /^\/v21\.0\/tpl_/.test(u.pathname)) return json(200, { success: true });
    if (req.method === 'POST' && u.pathname === '/v21.0/' + PHONE + '/messages') {
      if (falharEnvio) return json(400, { error: { message: 'Template name does not exist in the translation', code: 132001 } });
      return json(200, { messages: [{ id: 'wamid.teste' }] });
    }
    json(404, { error: { message: 'rota não simulada ' + req.method + ' ' + u.pathname } });
  });
});

let cookie = '';
async function req(metodo, caminho, corpo) {
  const r = await fetch(BASE + caminho, { method: metodo, headers: { 'Content-Type': 'application/json', cookie }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; }
  return { status: r.status, j };
}
const acao = (a, d) => req('POST', '/api/acao/' + a, d || {});
const entrar = async (email, senha) => { cookie = ''; return (await req('POST', '/api/login', { email, senha })).status === 200; };
const ultima = (caminho, metodo) => [...chamadas].reverse().find(c => c.caminho.endsWith(caminho) && (!metodo || c.metodo === metodo));
const wa = (from, nome, texto) => req('POST', '/webhooks/whatsapp', { entry: [{ changes: [{ value: { metadata: { phone_number_id: PHONE }, contacts: [{ wa_id: from, profile: { name: nome } }], messages: [{ from, id: 'm' + Math.random(), type: 'text', text: { body: texto } }] } }] }] });

meta.listen(0, async () => {
  const servidor = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORTA), META_GRAPH_URL: 'http://localhost:' + meta.address().port, SESSION_SECRET: 'teste', WEBHOOK_VERIFY_TOKEN: 'verif', WHATSAPP_TOKEN: '', WHATSAPP_PHONE_ID: '' },
    stdio: ['ignore', 'ignore', 'inherit']
  });
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch (e) { /* subindo */ } await espera(250); }
    ok(await entrar(process.env.ADMIN_EMAIL, process.env.ADMIN_SENHA), 'login do administrador');

    // Número de WhatsApp com WABA
    const cx = await acao('salvarConexao', { canal: 'whatsapp', perfil: 'WhatsApp Teste ' + sufixo, phoneId: PHONE, wabaId: WABA, token: 'tok-' + sufixo, unidade: 'Lapa', ativo: true });
    ok(cx.status === 200 && cx.j.dados.wabaId === WABA && cx.j.dados.status === 'online', 'Conexões guarda o ID da conta WhatsApp Business (WABA)');
    const cxId = cx.j.dados._id;

    // Permissões
    const senha = 'Senha12345';
    await acao('salvarAtendente', { nome: 'Atendente Mod', email: 'at.mod' + sufixo + '@acm.test', perfil: 'atendente', departamentos: 'lapa-financeiro', ativo: true, senha });
    await acao('salvarAtendente', { nome: 'Supervisor Ilha', email: 'sup.ilha' + sufixo + '@acm.test', perfil: 'supervisor', departamentos: 'ilha-financeiro', ativo: true, senha });
    await entrar('at.mod' + sufixo + '@acm.test', senha);
    ok((await acao('modelos')).status === 403, 'atendente não abre a Biblioteca de modelos');
    ok((await acao('salvarModelo', { conexaoId: cxId, nome: 'x_y', categoria: 'UTILITY', corpo: 'Oi' })).status === 403, 'atendente não cria modelo');
    await entrar('sup.ilha' + sufixo + '@acm.test', senha);
    const vIlha = await acao('modelos');
    ok(vIlha.status === 200 && !vIlha.j.dados.conexoes.some(c => c._id === cxId), 'supervisor da Ilha não vê o número da Lapa');
    ok((await acao('salvarModelo', { conexaoId: cxId, nome: 'teste_ilha', categoria: 'UTILITY', corpo: 'Olá, tudo bem?' })).status === 400, 'supervisor da Ilha não cria modelo no número da Lapa');
    await entrar(process.env.ADMIN_EMAIL, process.env.ADMIN_SENHA);

    // Validações
    const base = { conexaoId: cxId, nome: 'retorno_' + sufixo, categoria: 'UTILITY', assunto: 'Retorno de contato', corpo: 'Olá, {{1}}! Retornando sobre {{2}}. Podemos ajudar?', exemplos: ['Maria', 'a matrícula'], rodape: 'ACM Rio' };
    const erro = async (d, trecho, msg) => { const r = await acao('salvarModelo', { ...base, ...d }); ok(r.status === 400 && new RegExp(trecho, 'i').test(r.j.erro), msg); };
    await erro({ nome: 'Retorno Contato' }, 'minúsculas', 'recusa nome com maiúsculas/espaços');
    await erro({ categoria: 'AUTHENTICATION' }, 'Autenticação', 'recusa criar modelo de Autenticação');
    await erro({ corpo: '{{1}}, retornando o contato.', exemplos: ['Maria'] }, 'começo ou no fim', 'recusa variável no começo do texto');
    await erro({ corpo: 'Olá {{1}} e {{3}}, tudo bem?', exemplos: ['a', 'b'] }, 'ordem', 'recusa variáveis fora de ordem');
    await erro({ exemplos: ['Maria'] }, 'exemplo', 'exige exemplo para cada variável');
    await erro({ corpo: 'x'.repeat(1025) }, '1024', 'recusa texto acima de 1024 caracteres');

    // Criar, enviar para aprovação, sincronizar
    const s1 = await acao('salvarModelo', base);
    ok(s1.status === 200 && s1.j.dados.status === 'RASCUNHO' && s1.j.dados.categoria === 'UTILITY', 'salva rascunho');
    const modId = s1.j.dados._id;
    ok((await acao('salvarModelo', base)).status === 400, 'não deixa repetir o nome no mesmo número');
    const ap = await acao('enviarModeloAprovacao', { id: modId });
    const cri = ultima('/' + WABA + '/message_templates', 'POST');
    ok(ap.status === 200 && ap.j.dados.status === 'PENDING' && ap.j.dados.metaId === 'tpl_' + base.nome, 'envia para aprovação e fica "Em análise"');
    ok(cri && cri.auth === 'Bearer tok-' + sufixo && cri.corpo.language === 'pt_BR' && cri.corpo.category === 'UTILITY'
      && cri.corpo.components[0].type === 'BODY' && JSON.stringify(cri.corpo.components[0].example.body_text) === '[["Maria","a matrícula"]]'
      && cri.corpo.components[1].type === 'FOOTER', 'pedido à Meta com texto, exemplos e rodapé no formato certo');
    ok((await acao('salvarModelo', { ...base, _id: modId })).status === 400, 'modelo em análise não pode ser editado');

    modelosMeta = [
      { id: 'tpl_' + base.nome, name: base.nome, status: 'APPROVED', category: 'UTILITY', language: 'pt_BR', components: [{ type: 'BODY', text: base.corpo, example: { body_text: [base.exemplos] } }, { type: 'FOOTER', text: 'ACM Rio' }] },
      { id: 'tpl_promo_' + sufixo, name: 'promo_' + sufixo, status: 'REJECTED', rejected_reason: 'PROMOTIONAL', category: 'MARKETING', language: 'pt_BR', components: [{ type: 'BODY', text: 'Promoção para {{1}} hoje!', example: { body_text: [['Ana']] } }] },
      { id: 'tpl_cod_' + sufixo, name: 'codigo_' + sufixo, status: 'APPROVED', category: 'AUTHENTICATION', language: 'pt_BR', components: [{ type: 'BODY', text: '{{1}} é o seu código.' }] }
    ];
    const sinc = await acao('sincronizarModelos', { conexaoId: cxId });
    ok(sinc.status === 200 && sinc.j.dados.total === 3, 'sincroniza os modelos da Meta (inclusive os criados no WhatsApp Manager)');
    let lista = (await acao('modelos')).j.dados.modelos.filter(m => m.conexaoId === cxId);
    const aprovado = lista.find(m => m._id === modId), rejeitado = lista.find(m => m.nome === 'promo_' + sufixo);
    ok(aprovado && aprovado.status === 'APPROVED', 'status atualizado para Aprovado');
    ok(rejeitado && rejeitado.status === 'REJECTED' && rejeitado.motivo === 'PROMOTIONAL' && rejeitado.categoria === 'MARKETING', 'traz modelo rejeitado com o motivo e a categoria');
    ok(lista.some(m => m.categoria === 'AUTHENTICATION'), 'categoria Autenticação aparece na biblioteca');
    const ed = await acao('salvarModelo', { _id: rejeitado._id, conexaoId: cxId, nome: rejeitado.nome, categoria: 'UTILITY', corpo: 'Olá, {{1}}, temos novidades na sua turma.', exemplos: ['Ana'] });
    ok(ed.status === 200 && ed.j.dados.categoria === 'UTILITY', 'modelo rejeitado pode ser corrigido');
    await acao('enviarModeloAprovacao', { id: rejeitado._id });
    const reenvio = ultima('/tpl_promo_' + sufixo, 'POST');
    ok(reenvio && reenvio.corpo.category === 'UTILITY', 'correção de modelo rejeitado reenvia o mesmo modelo à Meta');

    // Janela de 24 horas numa conversa
    const tel = '55219' + sufixo + '01';
    await wa(tel, 'Cliente Janela', 'Oi'); await espera(300);
    let c = (await acao('conversas')).j.dados.find(x => x.externoId === tel);
    let m = (await acao('mensagens', { conversaId: c._id })).j.dados;
    ok(m.janela.aplica && m.janela.aberta, 'janela aberta logo depois da mensagem do cliente');
    await banco.query("UPDATE mensagens SET data = now() - interval '25 hours' WHERE conversa_id IN (SELECT id FROM conversas WHERE externo_id = $1)", [tel]);
    m = (await acao('mensagens', { conversaId: c._id })).j.dados;
    ok(!m.janela.aberta, 'janela fechada 25 horas depois');
    const tx = await acao('enviar', { conversaId: c._id, texto: 'Olá?' });
    ok(tx.status === 400 && /24 horas/.test(tx.j.erro), 'texto comum é bloqueado com a janela fechada');

    await entrar('at.mod' + sufixo + '@acm.test', senha);
    ok((await acao('enviarModelo', { conversaId: c._id, modeloId: modId, valores: ['Cliente', 'x'] })).status === 403, 'atendente não envia modelo');
    await entrar(process.env.ADMIN_EMAIL, process.env.ADMIN_SENHA);
    ok((await acao('enviarModelo', { conversaId: c._id, modeloId: modId, valores: ['Cliente'] })).status === 400, 'exige todas as variáveis');
    ok((await acao('enviarModelo', { conversaId: c._id, modeloId: rejeitado._id, valores: ['Ana'] })).status === 400, 'não envia modelo que não está aprovado');
    const env = await acao('enviarModelo', { conversaId: c._id, modeloId: modId, valores: ['Cliente', 'a sua matrícula'] });
    const msgMeta = ultima('/' + PHONE + '/messages', 'POST');
    ok(env.status === 200 && env.j.dados.conversaId === c._id, 'envia o modelo na conversa');
    ok(msgMeta && msgMeta.corpo.type === 'template' && msgMeta.corpo.to === tel && msgMeta.corpo.template.name === base.nome
      && msgMeta.corpo.template.language.code === 'pt_BR' && msgMeta.corpo.template.components[0].parameters.map(p => p.text).join('|') === 'Cliente|a sua matrícula',
      'mensagem de modelo no formato da API do WhatsApp');
    m = (await acao('mensagens', { conversaId: c._id })).j.dados;
    ok(m.mensagens.some(x => x.direcao === 'saida' && x.texto === 'Olá, Cliente! Retornando sobre a sua matrícula. Podemos ajudar?\n\nACM Rio'), 'mensagem enviada aparece no painel com as variáveis preenchidas');
    ok(m.conversa.atendenteId && m.conversa.status === 'em_atendimento', 'conversa fica com quem enviou');
    const iModelo = m.mensagens.findIndex(x => x.direcao === 'saida' && /^Olá, Cliente!/.test(x.texto));
    ok(!m.mensagens.slice(iModelo + 1).some(x => x.direcao === 'saida'), 'não manda texto automático depois do modelo (a Meta recusaria)');
    await wa(tel, 'Cliente Janela', 'Oi, pode falar'); await espera(300);
    m = (await acao('mensagens', { conversaId: c._id })).j.dados;
    ok(m.janela.aberta && (await acao('enviar', { conversaId: c._id, texto: 'Ótimo!' })).status === 200, 'cliente respondeu: janela reabre e texto volta a funcionar');

    // Conversa finalizada → nova conversa
    await acao('finalizar', { conversaId: c._id });
    await banco.query("UPDATE conversas SET status = 'finalizada', finalizada_em = now() WHERE id = $1", [c._id]); // pula a pesquisa de satisfação
    await banco.query("UPDATE mensagens SET data = now() - interval '3 days' WHERE conversa_id IN (SELECT id FROM conversas WHERE externo_id = $1)", [tel]);
    const env2 = await acao('enviarModelo', { conversaId: c._id, modeloId: modId, valores: ['Cliente', 'o retorno'] });
    ok(env2.status === 200 && env2.j.dados.nova && env2.j.dados.conversaId !== c._id, 'conversa finalizada: abre uma nova conversa com o modelo');
    const nova = (await acao('mensagens', { conversaId: env2.j.dados.conversaId })).j.dados.conversa;
    ok(nova.departamento === c.departamento && nova.conexaoId === cxId && nova.status === 'em_atendimento', 'nova conversa mantém departamento e número');

    // Número novo
    const telNovo = '21 9' + sufixo.slice(0, 4) + '-' + sufixo.slice(2);
    const env3 = await acao('enviarModelo', { telefone: telNovo, nome: 'Pessoa Nova', departamento: 'lapa-secretaria', modeloId: modId, valores: ['Pessoa', 'a sua inscrição'] });
    ok(env3.status === 200 && env3.j.dados.nova, 'envia para um número novo e abre a conversa');
    const cNova = (await acao('mensagens', { conversaId: env3.j.dados.conversaId })).j.dados.conversa;
    ok(cNova.externoId === '55' + telNovo.replace(/\D/g, '') && cNova.clienteNome === 'Pessoa Nova' && cNova.departamento === 'lapa-secretaria', 'número com 55, nome e departamento certos');
    ok((await acao('enviarModelo', { telefone: '123', modeloId: modId, valores: ['a', 'b'] })).status === 400, 'recusa telefone inválido');

    // Erro da Meta não registra nada
    falharEnvio = true;
    const antes = (await banco.query('SELECT count(*)::int AS n FROM mensagens')).rows[0].n;
    const env4 = await acao('enviarModelo', { conversaId: env3.j.dados.conversaId, modeloId: modId, valores: ['a', 'b'] });
    const depois = (await banco.query('SELECT count(*)::int AS n FROM mensagens')).rows[0].n;
    ok(env4.status === 502 && /Meta recusou/.test(env4.j.erro) && antes === depois, 'se a Meta recusa, mostra o motivo e não registra a mensagem');
    falharEnvio = false;

    // Excluir
    const ex = await acao('excluirModelo', { id: rejeitado._id });
    const del = ultima('/' + WABA + '/message_templates', 'DELETE');
    ok(ex.status === 200 && del && del.query.name === rejeitado.nome && del.query.hsm_id === 'tpl_promo_' + sufixo, 'excluir apaga também na Meta');

    // Limpeza
    for (const t of [tel, cNova.externoId]) await banco.query("UPDATE conversas SET status = 'finalizada' WHERE externo_id = $1", [t]);
    await banco.query('DELETE FROM modelos WHERE conexao_id = $1', [cxId]);
    await acao('excluir', { colecao: 'Conexoes', id: cxId });
  } catch (e) { console.error(e); falhas++; }
  servidor.kill(); meta.close(); await banco.end();
  console.log(falhas ? `\n${falhas} falha(s)` : '\nTodos os testes da Biblioteca de modelos passaram.');
  process.exit(falhas ? 1 : 0);
});
