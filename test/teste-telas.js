// Teste das telas trazidas do ACM Atende (Visão geral, Conversas, Clientes, Atendentes,
// Etiquetas e Observações), contra um servidor rodando. Confere também que os webhooks
// do WhatsApp, do Messenger e do Instagram continuam criando conversas.
// Uso: BASE=http://localhost:3000 ADMIN_EMAIL=... ADMIN_SENHA=... node test/teste-telas.js
const BASE = process.env.BASE || 'http://localhost:3000';
let falhas = 0;
const ok = (cond, msg) => { console.log((cond ? '✔' : '✘') + ' ' + msg); if (!cond) falhas++; };
function sessao() {
  let cookie = '';
  const req = async (metodo, caminho, corpo) => {
    const r = await fetch(BASE + caminho, { method: metodo, headers: { 'Content-Type': 'application/json', cookie }, body: corpo ? JSON.stringify(corpo) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; }
    return { status: r.status, j };
  };
  return { req, acao: (a, d) => req('POST', '/api/acao/' + a, d || {}) };
}
const espera = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const adm = sessao();
  ok((await adm.req('POST', '/api/login', { email: process.env.ADMIN_EMAIL, senha: process.env.ADMIN_SENHA })).status === 200, 'login do administrador');
  const horOriginal = (await adm.acao('horarios')).j.dados.horarios;
  await adm.acao('salvarConfig', { horarios: { ...horOriginal, ativo: false } });

  // Webhooks continuam funcionando (mesmas rotas e formato)
  const tel = '55218' + Math.floor(Math.random() * 1e8);
  const w = await adm.req('POST', '/webhooks/whatsapp', { entry: [{ changes: [{ value: { contacts: [{ wa_id: tel, profile: { name: 'Carla Telas' } }], messages: [{ from: tel, id: 'm' + Math.random(), type: 'text', text: { body: 'Oi' } }] } }] }] });
  ok(w.status === 200, 'webhook do WhatsApp responde 200');
  const igId = 'ig' + Math.floor(Math.random() * 1e9), fbId = 'fb' + Math.floor(Math.random() * 1e9);
  ok((await adm.req('POST', '/webhooks/meta', { object: 'instagram', entry: [{ id: '0', messaging: [{ sender: { id: igId }, message: { mid: 'x', text: 'Oi pelo Instagram' } }] }] })).status === 200, 'webhook do Instagram responde 200');
  ok((await adm.req('POST', '/webhooks/meta', { object: 'page', entry: [{ id: '0', messaging: [{ sender: { id: fbId }, message: { mid: 'y', text: 'Oi pelo Messenger' } }] }] })).status === 200, 'webhook do Messenger responde 200');
  await espera(600);
  await adm.req('POST', '/webhooks/whatsapp', { entry: [{ changes: [{ value: { contacts: [{ wa_id: tel, profile: { name: 'Carla Telas' } }], messages: [{ from: tel, id: 'm' + Math.random(), type: 'text', text: { body: '1' } }] } }] }] });
  await espera(400);

  // Conversas (tela com filtros)
  let todas = (await adm.acao('buscarConversas', {})).j.dados;
  const cWa = todas.find(c => c.externoId === tel), cIg = todas.find(c => c.externoId === igId), cFb = todas.find(c => c.externoId === fbId);
  ok(cWa && cIg && cFb, 'as três conversas aparecem na tela Conversas');
  ok(cIg && cIg.canal === 'instagram' && cFb && cFb.canal === 'facebook', 'canal do Instagram e do Messenger identificados');
  ok((await adm.acao('buscarConversas', { canal: 'instagram' })).j.dados.every(c => c.canal === 'instagram'), 'filtro por canal');
  ok((await adm.acao('buscarConversas', { q: 'Carla Telas' })).j.dados.some(c => c._id === cWa._id), 'busca pelo nome do cliente');
  ok((await adm.acao('buscarConversas', { status: 'abertas' })).j.dados.every(c => c.status !== 'finalizada'), 'filtro de conversas abertas');

  // Etiquetas e observações internas
  const etqs = (await adm.acao('salvarEtiqueta', { nome: 'Teste ' + Date.now(), cor: '#123456' })).j.dados;
  const etq = etqs[etqs.length - 1] && etqs.find(e => e.cor === '#123456');
  ok(etq, 'criar etiqueta');
  ok((await adm.acao('salvarEtiqueta', { nome: 'x', cor: 'vermelho' })).j.dados.some(e => e.cor === '#25D366'), 'cor inválida vira a cor padrão');
  let c = (await adm.acao('etiquetarConversa', { conversaId: cWa._id, etiquetas: [etq._id, 999999] })).j.dados;
  ok(c.etiquetas.length === 1 && c.etiquetas[0] === etq._id, 'marcar conversa com etiqueta (ignora etiqueta inexistente)');
  ok((await adm.acao('buscarConversas', { etiqueta: etq._id })).j.dados.map(x => x._id).join() === String(cWa._id), 'filtro por etiqueta');
  c = (await adm.acao('observacaoConversa', { conversaId: cWa._id, texto: 'Ligar amanhã' })).j.dados;
  ok(c.observacoes === 'Ligar amanhã', 'observação interna salva');
  const ms = (await adm.acao('mensagens', { conversaId: cWa._id })).j.dados.mensagens;
  ok(!ms.some(m => m.texto.includes('Ligar amanhã')), 'observação não vira mensagem para o cliente');

  // Clientes
  const cl = (await adm.acao('clientes', { q: tel })).j.dados;
  ok(cl.total === 1 && cl.itens[0].conversas >= 1, 'lista de clientes com contagem de atendimentos');
  const det = (await adm.acao('cliente', { id: cl.itens[0]._id })).j.dados;
  ok(det.conversas.some(x => x._id === cWa._id), 'histórico de atendimentos do cliente');
  const salvo = (await adm.acao('salvarCliente', { _id: det._id, nome: 'Carla Souza', email: 'carla@exemplo.com', categoria: 'Aluno', observacoes: 'ok', consentimentoLgpd: true })).j.dados;
  ok(salvo.nome === 'Carla Souza' && salvo.email === 'carla@exemplo.com' && salvo.consentimentoLgpd === true, 'salvar cadastro do cliente');
  ok((await adm.acao('mensagens', { conversaId: cWa._id })).j.dados.conversa.clienteNome === 'Carla Souza', 'nome corrigido aparece na conversa');
  ok((await adm.acao('salvarCliente', { _id: det._id, email: 'invalido' })).status === 400, 'recusa e-mail inválido');

  // Visão geral e Atendentes
  const p = (await adm.acao('painel', { dias: 7 })).j.dados;
  ok(p && p.cards && p.cards.hoje >= 3 && p.diario.length === 7 && p.porHora.length === 24, 'visão geral com indicadores e séries');
  ok(p.porCanal.some(x => x.canal === 'instagram') && p.porCanal.some(x => x.canal === 'facebook'), 'visão geral conta Instagram e Messenger');
  ok((await adm.acao('painel', { dias: 30, canal: 'instagram' })).j.dados.porCanal.every(x => x.canal === 'instagram'), 'visão geral filtra por canal');
  const eq = (await adm.acao('equipe')).j.dados;
  ok(Array.isArray(eq) && eq.every(a => 'abertas' in a && 'hoje' in a), 'tela Atendentes');

  // Permissões: atendente da Lapa
  const email = 'telas' + Date.now() + '@teste.local';
  ok((await adm.acao('salvarAtendente', { nome: 'Atendente Telas', email, perfil: 'atendente', departamentos: 'lapa-secretaria', ativo: true, senha: 'SenhaForte123' })).status === 200, 'cadastrar atendente da Lapa');
  const at = sessao();
  await at.req('POST', '/api/login', { email, senha: 'SenhaForte123' });
  ok((await at.acao('equipe')).status === 403, 'atendente não vê a tela Atendentes');
  ok((await at.acao('salvarEtiqueta', { nome: 'x' })).status === 403, 'atendente não cria etiqueta');
  ok((await at.acao('etiquetas')).status === 200, 'atendente vê as etiquetas');
  const ilha = (await adm.acao('buscarConversas', { unidade: 'Ilha' })).j.dados[0];
  if (ilha) {
    ok(!(await at.acao('buscarConversas', {})).j.dados.some(x => x.unidade === 'Ilha'), 'atendente da Lapa não vê conversas da Ilha na tela Conversas');
    ok((await at.acao('observacaoConversa', { conversaId: ilha._id, texto: 'x' })).status === 403, 'atendente da Lapa não anota conversa da Ilha');
  }
  ok((await at.acao('painel', { dias: 30 })).status === 200, 'atendente vê a visão geral (das suas unidades)');

  ok((await adm.acao('excluirEtiqueta', { id: etq._id })).status === 200, 'excluir etiqueta');
  ok(!(await adm.acao('mensagens', { conversaId: cWa._id })).j.dados.conversa.etiquetas.includes(etq._id), 'etiqueta excluída sai da conversa');
  await adm.acao('salvarConfig', { horarios: horOriginal });
  console.log(falhas ? '\n' + falhas + ' falha(s).' : '\nTodos os testes das telas passaram.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
