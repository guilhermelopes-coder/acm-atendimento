// Teste de ponta a ponta contra um servidor rodando.
// Uso: BASE=http://localhost:3000 ADMIN_EMAIL=... ADMIN_SENHA=... WEBHOOK_VERIFY_TOKEN=... npm test
const BASE = process.env.BASE || 'http://localhost:3000';
let cookie = '', falhas = 0;
const ok = (cond, msg) => { console.log((cond ? '✔' : '✘') + ' ' + msg); if (!cond) falhas++; };
async function req(metodo, caminho, corpo) {
  const r = await fetch(BASE + caminho, { method: metodo, headers: { 'Content-Type': 'application/json', cookie }, body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; }
  return { status: r.status, j };
}
const acao = (a, d) => req('POST', '/api/acao/' + a, d || {});
const wa = (from, nome, texto) => req('POST', '/webhooks/whatsapp', { entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: nome } }], messages: [{ from, id: 'm' + Math.random(), type: 'text', text: { body: texto } }] } }] }] });
const waPara = (phoneId, from, nome, texto) => req('POST', '/webhooks/whatsapp', { entry: [{ changes: [{ value: { metadata: { phone_number_id: phoneId }, contacts: [{ wa_id: from, profile: { name: nome } }], messages: [{ from, id: 'm' + Math.random(), type: 'text', text: { body: texto } }] } }] }] });
const espera = ms => new Promise(r => setTimeout(r, ms));
// Com DATABASE_URL o teste "envelhece" conversas para conferir o sininho (sem esperar 30 minutos).
const banco = process.env.DATABASE_URL ? new (require('pg').Pool)({ connectionString: process.env.DATABASE_URL }) : null;

(async () => {
  const v = await req('GET', '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=' + process.env.WEBHOOK_VERIFY_TOKEN + '&hub.challenge=123');
  ok(v.status === 200 && String(v.j) === '123', 'verificação do webhook');
  ok((await req('GET', '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=1')).status === 403, 'webhook recusa token errado');
  ok((await acao('iniciar')).status === 401, 'painel exige login');
  ok((await req('POST', '/api/login', { email: process.env.ADMIN_EMAIL, senha: 'errada' })).status === 401, 'login recusa senha errada');
  ok((await req('POST', '/api/login', { email: process.env.ADMIN_EMAIL, senha: process.env.ADMIN_SENHA })).status === 200, 'login do administrador');
  const ini = await acao('iniciar');
  ok(ini.status === 200 && ini.j.dados.eu.perfil === 'admin' && ini.j.dados.departamentos.length === 8, 'iniciar painel');
  await acao('disponibilidade', { online: true });
  // Horários desligados durante os testes gerais (o resultado não depende da hora em que o teste roda).
  const horOriginal = (await acao('horarios')).j.dados.horarios;
  await acao('salvarConfig', { horarios: { ...horOriginal, ativo: false } });

  const tel = '55219' + Math.floor(Math.random() * 1e8);
  await wa(tel, 'Maria Teste', 'Oi'); await espera(300);
  await wa(tel, 'Maria Teste', '9'); await espera(300);
  await wa(tel, 'Maria Teste', '1'); await espera(300);
  await wa(tel, 'Maria Teste', '3'); await espera(500); // 3 = Financeiro (ordem alfabética)
  let lista = (await acao('conversas')).j.dados;
  let c = lista.find(x => x.externoId === tel);
  ok(c && c.status === 'em_atendimento' && c.unidade === 'Lapa' && c.departamento === 'lapa-financeiro', 'menu unidade → departamento → distribuição (' + (c && c.status) + ')');
  ok(c && c.atendenteNome === ini.j.dados.eu.nome, 'atribuída ao atendente online');
  let ms = (await acao('mensagens', { conversaId: c._id })).j.dados.mensagens;
  ok(ms.some(m => m.texto.startsWith('Não entendi')), 'opção inválida repete o menu');
  const menuDep = ms.find(m => m.texto.includes('escolha o setor'));
  ok(menuDep && menuDep.texto.includes('1 - Esportes\n2 - Eventos\n3 - Financeiro\n4 - Secretaria'), 'departamentos em ordem alfabética no menu');

  ok((await acao('enviar', { conversaId: c._id, texto: 'Olá Maria!' })).status === 200, 'enviar texto');
  const env = await acao('enviar', { conversaId: c._id, texto: '', arquivo: { nome: 'boleto.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4 teste').toString('base64') } });
  ok(env.status === 200 && env.j.dados.anexoUrl, 'enviar anexo PDF');
  const url = new URL(env.j.dados.anexoUrl);
  const an = await fetch(BASE + url.pathname);
  ok(an.status === 200 && an.headers.get('content-type') === 'application/pdf', 'anexo disponível no link público');
  const grande = await acao('enviar', { conversaId: c._id, texto: '', arquivo: { nome: 'g.bin', mime: 'application/octet-stream', base64: Buffer.alloc(3 * 1024 * 1024 + 10).toString('base64') } });
  ok(grande.status >= 400, 'recusa anexo acima de 3 MB');

  ok((await acao('transferir', { conversaId: c._id, departamento: 'lapa-esportes' })).status === 200, 'transferir para Esportes');
  c = (await acao('mensagens', { conversaId: c._id })).j.dados.conversa;
  ok(c.departamento === 'lapa-esportes' && c.status === 'em_atendimento', 'após transferência redistribuída (' + c.status + ')');
  ok((await acao('finalizar', { conversaId: c._id })).status === 200, 'finalizar');
  await wa(tel, 'Maria Teste', '5'); await espera(400);
  c = (await acao('mensagens', { conversaId: c._id })).j.dados.conversa;
  ok(c.status === 'finalizada' && c.nota === 5, 'pesquisa de satisfação registrada');

  // Chat do site foi removido
  ok((await req('POST', '/api/site/enviar', { visitante: 'teste12345', texto: 'Olá' })).status === 404, 'chat do site desativado');
  ok((await req('GET', '/widget.js')).status === 404, 'widget do site removido');

  // Administração
  const novo = await acao('salvarAtendente', { nome: 'Carlos Teste', email: 'carlos' + Date.now() + '@acm.test', perfil: 'atendente', departamentos: 'lapa-financeiro', ativo: true, senha: 'senha12345' });
  ok(novo.status === 200 && novo.j.dados.departamentos[0] === 'lapa-financeiro' && novo.j.dados.unidades[0] === 'Lapa', 'cadastrar atendente');
  ok((await acao('salvarConfig', { pesquisaAtiva: true, unidades: ['Lapa', 'Ilha'] })).status === 200, 'salvar automações');
  const rr = await acao('salvarResposta', { atalho: 'teste', texto: 'Resposta teste', departamento: '' });
  ok(rr.status === 200, 'salvar resposta rápida');
  ok((await acao('excluir', { colecao: 'Respostas', id: rr.j.dados._id })).status === 200, 'excluir resposta rápida');
  const rel = await acao('relatorio', { de: '2000-01-01', ate: '2100-01-01' });
  ok(rel.status === 200 && rel.j.dados.total >= 1 && rel.j.dados.notaMedia, 'relatório');
  ok(rel.j.dados.aguardando && typeof rel.j.dados.aguardando.maisDe24h === 'number', 'relatório tem o quadro aguardando atendimento');

  // Foto de perfil
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  ok((await acao('salvarFoto', { foto: png })).status === 200, 'usuário salva a própria foto');
  ok((await acao('iniciar')).j.dados.eu.foto === png, 'foto volta ao abrir o painel');
  ok((await acao('salvarFoto', { foto: 'data:text/html;base64,PHNjcmlwdD4=' })).status === 400, 'recusa arquivo que não é imagem');
  ok((await acao('salvarFoto', { foto: '' })).status === 200, 'remove a foto');
  const ed = await acao('salvarAtendente', { ...novo.j.dados, nome: 'Carlos Teste', departamentos: 'lapa-financeiro', ativo: true });
  ok(ed.status === 200 && ed.j.dados._id === novo.j.dados._id, 'editar atendente existente');

  // Conexões: perfis @acmrio, @acmriolapa, @acmrioilha, @acmrio.araras
  const cxs = (await acao('conexoes')).j.dados;
  const perfis = cxs.conexoes.map(c => c.perfil);
  ok(['@acmrio', '@acmriolapa', '@acmrioilha', '@acmrio.araras'].every(p => perfis.includes(p)), 'conexões dos 4 perfis criadas');
  ok(cxs.conexoes.find(c => c.perfil === '@acmriolapa').unidade === 'Lapa' && cxs.conexoes.find(c => c.perfil === '@acmrio').unidade === '', 'perfil da Lapa ligado à unidade Lapa');
  const idLapa = cxs.conexoes.find(c => c.perfil === '@acmriolapa')._id, idGeral = cxs.conexoes.find(c => c.perfil === '@acmrio')._id;
  const igLapa = '1784' + Math.floor(Math.random() * 1e9), pgGeral = '1010' + Math.floor(Math.random() * 1e9);
  const sc = await acao('salvarConexao', { _id: idLapa, perfil: '@acmriolapa', unidade: 'Lapa', pageId: '1020' + Math.floor(Math.random() * 1e9), instagramId: igLapa, token: 'token-de-teste', ativo: true });
  ok(sc.status === 200 && sc.j.dados.temToken === true && !('token' in sc.j.dados) && ['online', 'offline'].includes(sc.j.dados.status), 'salvar conexão (token nunca volta ao navegador)');
  await acao('salvarConexao', { _id: idGeral, perfil: '@acmrio', unidade: '', pageId: pgGeral, instagramId: '', ativo: true });
  const igCli = 'igcli' + Date.now();
  await req('POST', '/webhooks/meta', { object: 'instagram', entry: [{ id: igLapa, messaging: [{ sender: { id: igCli }, message: { mid: 'x1', text: 'Oi' } }] }] });
  await espera(400);
  let cl = (await acao('conversas')).j.dados.find(x => x.externoId === igCli);
  ok(cl && cl.conexao === '@acmriolapa' && cl.unidade === 'Lapa' && cl.status === 'menu_departamento', 'mensagem do @acmriolapa já começa na Lapa');
  const mcl = cl ? (await acao('mensagens', { conversaId: cl._id })).j.dados.mensagens : [];
  ok(mcl.some(m => m.texto.includes('ACM Lapa') && m.texto.includes('1 - Esportes')), 'robô mostra os departamentos da Lapa');
  const fbCli = 'fbcli' + Date.now();
  await req('POST', '/webhooks/meta', { object: 'page', entry: [{ id: pgGeral, messaging: [{ sender: { id: fbCli }, message: { mid: 'x2', text: 'Olá' } }] }] });
  await espera(400);
  cl = (await acao('conversas')).j.dados.find(x => x.externoId === fbCli);
  ok(cl && cl.conexao === '@acmrio' && cl.status === 'menu_unidade', 'mensagem do @acmrio pergunta a unidade');

  // Vários números de WhatsApp
  const ph1 = '1090' + Math.floor(Math.random() * 1e9), ph2 = '1091' + Math.floor(Math.random() * 1e9), sfx = Date.now();
  const w1 = await acao('salvarConexao', { canal: 'whatsapp', perfil: 'WhatsApp Ilha ' + sfx, phoneId: ph1, unidade: 'Ilha', token: 'tk', ativo: true });
  const w2 = await acao('salvarConexao', { canal: 'whatsapp', perfil: 'WhatsApp Geral ' + sfx, phoneId: ph2, unidade: '', ativo: true });
  ok(w1.status === 200 && w1.j.dados.canal === 'whatsapp' && w1.j.dados.phoneId === ph1 && !('token' in w1.j.dados), 'cadastrar 1º número de WhatsApp');
  ok(w2.status === 200 && w2.j.dados.canal === 'whatsapp', 'cadastrar 2º número de WhatsApp');
  ok((await acao('salvarConexao', { canal: 'whatsapp', perfil: 'Repetido ' + sfx, phoneId: ph1, ativo: true })).status === 400, 'recusa o mesmo número duas vezes');
  ok((await acao('conexoes')).j.dados.conexoes.filter(c => c.canal === 'whatsapp').length >= 2, 'lista com mais de um WhatsApp');
  const telM = '55216' + Math.floor(Math.random() * 1e8);
  await waPara(ph1, telM, 'Rita Dois', 'Oi'); await espera(300);
  await waPara(ph2, telM, 'Rita Dois', 'Oi'); await espera(400);
  const deRita = (await acao('conversas')).j.dados.filter(x => x.externoId === telM);
  const cIlha = deRita.find(x => x.conexaoId === w1.j.dados._id), cGeral = deRita.find(x => x.conexaoId === w2.j.dados._id);
  ok(cIlha && cIlha.unidade === 'Ilha' && cIlha.status === 'menu_departamento' && cIlha.conexao === 'WhatsApp Ilha ' + sfx, 'número da Ilha já começa na Ilha');
  ok(cGeral && cGeral.status === 'menu_unidade', 'número geral pergunta a unidade');
  ok(deRita.length === 2, 'mesmo cliente em dois números = duas conversas separadas');
  await waPara(ph1, telM, 'Rita Dois', '1'); await espera(400);
  const cIlha2 = (await acao('mensagens', { conversaId: cIlha._id })).j.dados.conversa;
  ok(cIlha2.departamento === 'ilha-esportes', 'resposta do cliente vai para a conversa do número certo');
  await acao('finalizar', { conversaId: cIlha._id }); await acao('finalizar', { conversaId: cGeral._id });
  await acao('excluir', { colecao: 'Conexoes', id: w1.j.dados._id }); await acao('excluir', { colecao: 'Conexoes', id: w2.j.dados._id });

  // Assistente com IA (o servidor de teste roda sem ANTHROPIC_API_KEY)
  ok(ini.j.dados.iaAtiva === !!process.env.ANTHROPIC_API_KEY, 'iniciar informa se a IA está configurada');
  const sIa = await acao('sugerirResposta', { conversaId: c._id, rascunho: 'oi' });
  if (!process.env.ANTHROPIC_API_KEY) ok(sIa.status === 400 && /ANTHROPIC_API_KEY/.test(sIa.j.erro), 'sugerir sem chave: aviso claro para configurar');
  ok((await acao('sugerirResposta', { conversaId: 999999999 })).status === 404, 'sugerir em conversa inexistente: 404');

  // Horários de atendimento
  const hr = (await acao('horarios')).j.dados;
  ok(hr.horarios.unidades.Lapa.seg.inicio === '08:00' && hr.horarios.unidades.Lapa.sab.fim === '13:00' && !hr.horarios.unidades.Lapa.dom.aberto, 'horário padrão da Lapa (seg-sex 8h-22h, sáb 9h-13h)');
  ok(hr.horarios.unidades.Ilha.seg.inicio === '06:00' && hr.horarios.unidades.Ilha.dom.aberto && hr.horarios.unidades.Ilha.feriado.fim === '16:00', 'horário padrão da Ilha (seg-sex 6h-22h, sáb/dom/feriado 7h-16h)');
  ok(hr.situacao.length === 2 && hr.situacao.every(x => typeof x.aberta === 'boolean'), 'situação agora de cada unidade');
  const dia = (a, i, f) => ({ aberto: a, inicio: i, fim: f });
  const todos = x => ({ seg: x, ter: x, qua: x, qui: x, sex: x, sab: x, dom: x, feriado: x });
  ok((await acao('salvarConfig', { horarios: { ...horOriginal, unidades: { ...horOriginal.unidades, Lapa: todos(dia(true, '10:00', '09:00')) } } })).status === 400, 'recusa horário com início depois do fim');
  await acao('salvarConfig', { horarios: { ...horOriginal, ativo: true, responderFora: true, unidades: { Lapa: todos(dia(false, '08:00', '18:00')), Ilha: todos(dia(true, '00:00', '24:00')) } } });
  const telF = '55214' + Math.floor(Math.random() * 1e8);
  await wa(telF, 'Fora Horário', 'Oi'); await espera(300);
  await wa(telF, 'Fora Horário', '1'); await espera(400);
  let cF = (await acao('conversas')).j.dados.find(x => x.externoId === telF);
  let mF = (await acao('mensagens', { conversaId: cF._id })).j.dados.mensagens;
  ok(mF.some(m => m.texto.includes('fora do horário') && m.texto.includes('ACM Lapa') && m.texto.includes('Segunda a Domingo: fechado')), 'fora do horário: cliente recebe a mensagem automática com os horários');
  ok(mF.some(m => m.texto.includes('1 - Esportes')) && cF.status === 'menu_departamento', 'fora do horário: o atendimento continua (menu de departamentos)');
  await wa(telF, 'Fora Horário', '2'); await espera(300);
  mF = (await acao('mensagens', { conversaId: cF._id })).j.dados.mensagens;
  ok(mF.filter(m => m.direcao === 'saida' && m.texto.includes('fora do horário')).length === 1, 'mensagem fora do horário só uma vez por conversa');
  const telA = '55213' + Math.floor(Math.random() * 1e8);
  await wa(telA, 'Dentro Horário', 'Oi'); await espera(300);
  await wa(telA, 'Dentro Horário', '2'); await espera(400);
  const cA = (await acao('conversas')).j.dados.find(x => x.externoId === telA);
  ok(!(await acao('mensagens', { conversaId: cA._id })).j.dados.mensagens.some(m => m.texto.includes('fora do horário')), 'dentro do horário (Ilha aberta): sem mensagem automática');
  await acao('salvarConfig', { horarios: { ...horOriginal, ativo: true, responderFora: false, unidades: { Lapa: todos(dia(false, '08:00', '18:00')), Ilha: todos(dia(false, '08:00', '18:00')) } } });
  const telN = '55212' + Math.floor(Math.random() * 1e8);
  await wa(telN, 'Sem Resposta', 'Oi'); await espera(300);
  await wa(telN, 'Sem Resposta', '1'); await espera(400);
  const cN = (await acao('conversas')).j.dados.find(x => x.externoId === telN);
  ok(!(await acao('mensagens', { conversaId: cN._id })).j.dados.mensagens.some(m => m.texto.includes('fora do horário')), 'opção de responder fora do horário desligada: não responde');
  for (const c of [cF, cA, cN]) await acao('finalizar', { conversaId: c._id });
  await acao('salvarConfig', { horarios: { ...horOriginal, ativo: false } });

  // Departamento novo só na Ilha
  const dn = await acao('salvarDepartamento', { nome: 'Natação', unidade: 'Ilha', ativo: true });
  ok(dn.status === 200 && dn.j.dados.some(d => d.chave === 'ilha-natacao' && d.unidade === 'Ilha'), 'criar departamento só para a Ilha');
  ok((await acao('salvarDepartamento', { nome: 'Natação', unidade: 'Ilha', ativo: true })).status === 400, 'recusa departamento repetido na mesma unidade');
  const tel2 = '55218' + Math.floor(Math.random() * 1e8);
  await wa(tel2, 'Jorge Ilha', 'Oi'); await espera(300);
  await wa(tel2, 'Jorge Ilha', '2'); await espera(300);
  let ilha = (await acao('conversas')).j.dados.find(x => x.externoId === tel2);
  let msIlha = (await acao('mensagens', { conversaId: ilha._id })).j.dados.mensagens;
  ok(msIlha.some(m => m.texto.includes('1 - Esportes\n2 - Eventos\n3 - Financeiro\n4 - Natação\n5 - Secretaria')), 'menu da Ilha tem os departamentos da Ilha');
  await wa(tel2, 'Jorge Ilha', '4'); await espera(400);
  ilha = (await acao('mensagens', { conversaId: ilha._id })).j.dados.conversa;
  ok(ilha.departamento === 'ilha-natacao' && ilha.unidade === 'Ilha', 'cliente da Ilha cai no departamento da Ilha');

  // Atendente da Lapa: não vê a Ilha e não acessa administração
  const cookieAdmin = cookie; cookie = '';
  await req('POST', '/api/login', { email: novo.j.dados.email, senha: 'senha12345' });
  ok((await acao('salvarConfig', { fila: 'x' })).status === 403, 'atendente comum bloqueado na administração');
  ok((await acao('conexoes')).status === 403, 'atendente comum não vê as conexões');
  ok((await acao('salvarFoto', { foto: png })).status === 200, 'atendente comum troca a própria foto');
  const listaLapa = (await acao('conversas')).j.dados;
  ok(!listaLapa.some(x => x.unidade === 'Ilha'), 'atendente da Lapa não vê conversas da Ilha');
  ok((await acao('mensagens', { conversaId: ilha._id })).status === 403, 'atendente da Lapa não abre conversa da Ilha');
  const ini2 = (await acao('iniciar')).j.dados;
  ok(ini2.minhasUnidades.length === 1 && ini2.minhasUnidades[0] === 'Lapa', 'atendente da Lapa só tem a unidade Lapa');
  cookie = cookieAdmin;

  // Supervisor: vê os atendimentos da sua unidade, troca o atendente e acessa o relatório
  await acao('disponibilidade', { online: false });
  const sup = await acao('salvarAtendente', { nome: 'Renata Sup', email: 'sup' + Date.now() + '@acm.test', perfil: 'supervisor', departamentos: 'lapa-secretaria,lapa-financeiro,lapa-esportes,lapa-eventos', ativo: true, senha: 'senha12345' });
  ok(sup.status === 200 && sup.j.dados.perfil === 'supervisor', 'cadastrar supervisor');
  const bia = await acao('salvarAtendente', { nome: 'Bia Teste', email: 'bia' + Date.now() + '@acm.test', perfil: 'atendente', departamentos: 'lapa-financeiro', ativo: true, senha: 'senha12345' });
  const tel3 = '55217' + Math.floor(Math.random() * 1e8);
  await wa(tel3, 'Paula Fila', 'Oi'); await espera(300);
  await wa(tel3, 'Paula Fila', '1'); await espera(300);
  await wa(tel3, 'Paula Fila', '3'); await espera(400);
  let cf = (await acao('conversas')).j.dados.find(x => x.externoId === tel3);
  ok(cf.status === 'fila' && cf.filaDesde, 'conversa na fila guarda o horário de entrada');
  ok(!(await acao('alertas')).j.dados.conversas.some(x => x._id === cf._id), 'sininho não avisa antes de 30 min');
  if (banco) await banco.query("UPDATE conversas SET fila_desde = now() - interval '31 minutes' WHERE id = $1 OR (status = 'fila' AND unidade = 'Ilha')", [cf._id]);
  cookie = '';
  await req('POST', '/api/login', { email: sup.j.dados.email, senha: 'senha12345' });
  const listaSup = (await acao('conversas')).j.dados;
  ok(listaSup.some(x => x._id === cf._id) && !listaSup.some(x => x.unidade === 'Ilha'), 'supervisor vê os atendimentos da Lapa e não os da Ilha');
  if (banco) {
    const al = (await acao('alertas')).j.dados;
    ok(al.limiteMin === 30 && al.conversas.some(x => x._id === cf._id && x.motivo === 'fila' && x.esperaMin >= 31), 'sininho do supervisor avisa cliente na fila há mais de 30 min');
    ok(!al.conversas.some(x => x.unidade === 'Ilha'), 'sininho do supervisor só mostra a sua unidade');
  }
  const relSup = await acao('relatorio', { de: '2000-01-01', ate: '2100-01-01' });
  const ag = relSup.j.dados && relSup.j.dados.aguardando;
  ok(relSup.status === 200 && ag && ag.conversas.some(x => x._id === cf._id && x.esperaMin >= 0) && ag.total >= 1, 'relatório do supervisor traz o quadro aguardando 24 h');
  ok(ag && !ag.conversas.some(x => x.unidade === 'Ilha'), 'quadro aguardando respeita a unidade do supervisor');
  let tr = await acao('transferir', { conversaId: cf._id, departamento: 'lapa-financeiro', atendenteId: novo.j.dados._id });
  ok(tr.status === 200 && tr.j.dados.atendenteId == novo.j.dados._id && tr.j.dados.status === 'em_atendimento', 'supervisor entrega a conversa da fila para um atendente');
  tr = await acao('transferir', { conversaId: cf._id, departamento: 'lapa-financeiro', atendenteId: bia.j.dados._id });
  ok(tr.status === 200 && tr.j.dados.atendenteId == bia.j.dados._id, 'supervisor troca o atendente da conversa');
  const msTroca = (await acao('mensagens', { conversaId: cf._id })).j.dados;
  ok(msTroca.conversa.filaDesde == null && JSON.stringify(msTroca).includes('transferiu o atendimento de Carlos Teste para Bia Teste'), 'troca de atendente registrada no histórico');
  ok((await acao('transferir', { conversaId: cf._id, departamento: 'lapa-financeiro', atendenteId: bia.j.dados._id })).status >= 400, 'recusa trocar para o mesmo atendente');
  ok((await acao('transferir', { conversaId: cf._id, departamento: 'ilha-natacao', atendenteId: novo.j.dados._id })).status === 403, 'supervisor não escolhe atendente em departamento de outra unidade');
  if (banco) {
    ok(!(await acao('alertas')).j.dados.conversas.some(x => x._id === cf._id), 'sininho limpa quando o atendente assume');
    await wa(tel3, 'Paula Fila', 'Alguém aí?'); await espera(300);
    await banco.query("UPDATE mensagens SET data = now() - interval '35 minutes' WHERE id = (SELECT max(id) FROM mensagens WHERE conversa_id = $1)", [cf._id]);
    const al2 = (await acao('alertas')).j.dados.conversas.find(x => x._id === cf._id);
    ok(al2 && al2.motivo === 'sem_resposta' && al2.atendenteNome === 'Bia Teste', 'sininho avisa cliente sem resposta do atendente há mais de 30 min');
  }
  ok((await acao('salvarConfig', { fila: 'x' })).status === 403, 'supervisor não acessa as automações');
  ok((await acao('salvarAtendente', { nome: 'X', email: 'x@x.test', perfil: 'admin' })).status === 403, 'supervisor não cadastra usuários');

  // Atendente comum: sem relatório e sem escolher atendente
  cookie = '';
  await req('POST', '/api/login', { email: novo.j.dados.email, senha: 'senha12345' });
  ok((await acao('relatorio', {})).status === 403, 'atendente comum não acessa o relatório');
  ok((await acao('alertas')).j.dados.conversas.length === 0, 'atendente comum não recebe o sininho');
  ok((await acao('transferir', { conversaId: cf._id, departamento: 'lapa-financeiro', atendenteId: novo.j.dados._id })).status === 403, 'atendente comum não escolhe o atendente na transferência');
  cookie = cookieAdmin;
  await acao('finalizar', { conversaId: cf._id });
  await acao('excluir', { colecao: 'Atendentes', id: sup.j.dados._id });
  await acao('excluir', { colecao: 'Atendentes', id: bia.j.dados._id });
  await acao('excluir', { colecao: 'Departamentos', id: dn.j.dados.find(d => d.chave === 'ilha-natacao')._id });
  await acao('excluir', { colecao: 'Atendentes', id: novo.j.dados._id });

  console.log(falhas ? `\n${falhas} falha(s).` : '\nTodos os testes passaram.');
  cookie = cookieAdmin; await acao('salvarConfig', { horarios: horOriginal });
  if (banco) await banco.end();
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
