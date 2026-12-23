// Regras de negócio: menu automático (unidade -> departamento), fila e distribuição,
// mensagens, transferência, finalização, pesquisa de satisfação e relatórios.
const { q, um, varios } = require('./db');
const horarios = require('./horarios');
const { enviarParaCanal } = require('./canais');

const STATUS_ABERTOS = ['menu_unidade', 'menu_departamento', 'cadastro_email', 'cadastro_telefone', 'fila', 'em_atendimento', 'aguardando_avaliacao'];
// Cadastro na abordagem: e-mail (conferido depois no Pacto) e telefone (quem vem do Facebook/Instagram).
const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TENTATIVAS_CADASTRO = 3;

const PADRAO = {
  unidades: ['Lapa', 'Ilha'],
  boasVindas: 'Olá! 👋 Bem-vindo(a) à ACM. Para começar, escolha a unidade:',
  escolhaDepartamento: 'Ótimo! Agora escolha o setor com o qual deseja falar:',
  opcaoInvalida: 'Não entendi. Responda apenas com o número de uma das opções.',
  fila: 'Obrigado! Você está na fila e logo um atendente vai falar com você.',
  atendenteAssumiu: 'Você agora está falando com {atendente}, do setor {departamento}.',
  finalizacao: 'Seu atendimento foi finalizado. Obrigado pelo contato!',
  pesquisaAtiva: true,
  pesquisa: 'Como você avalia este atendimento? Responda de 1 (ruim) a 5 (ótimo).',
  agradecimentoPesquisa: 'Obrigado pela avaliação! 💙',
  distribuicaoAutomatica: true,
  alertaEsperaMin: 30,
  boasVindasUnidade: 'Olá! 👋 Bem-vindo(a) à ACM {unidade}.',
  pedirEmail: 'Para darmos sequência, informe o seu e-mail:',
  emailInvalido: 'Esse e-mail não parece válido. Digite novamente, por exemplo: nome@gmail.com',
  pedirTelefone: 'Agora informe o seu telefone com DDD (ex.: 21 99999-0000):',
  telefoneInvalido: 'Não consegui entender o telefone. Digite com DDD, por exemplo: 21 99999-0000',
  horarios: horarios.PADRAO
};

// Colunas no formato usado pelo painel (camelCase, _id).
const COL_CONVERSA = `id AS "_id", cliente_id AS "clienteId", cliente_nome AS "clienteNome", canal,
  externo_id AS "externoId", status, unidade, departamento, atendente_id AS "atendenteId",
  atendente_nome AS "atendenteNome", iniciada_em AS "iniciadaEm", atualizada_em AS "atualizadaEm",
  finalizada_em AS "finalizadaEm", fila_desde AS "filaDesde", conexao_id AS "conexaoId", conexao, nota, nao_lidas AS "naoLidas", ultima_mensagem AS "ultimaMensagem", historico,
  etiquetas, observacoes`;
const COL_MENSAGEM = `id AS "_id", conversa_id AS "conversaId", direcao, autor, texto,
  anexo_url AS "anexoUrl", anexo_tipo AS "anexoTipo", anexo_nome AS "anexoNome", data`;
const COL_ATENDENTE = `id AS "_id", nome, email, perfil, departamentos, unidades, online, ativo`;

// ---------- Configurações ----------
async function lerConfig() {
  const linhas = await varios('SELECT chave, valor FROM configuracoes');
  const cfg = { ...PADRAO };
  linhas.forEach(l => { cfg[l.chave] = l.valor; });
  return cfg;
}

async function salvarConfig(obj) {
  for (const chave of Object.keys(obj)) {
    if (!(chave in PADRAO)) continue;
    await q(`INSERT INTO configuracoes (chave, valor) VALUES ($1, $2)
             ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor`, [chave, JSON.stringify(obj[chave])]);
  }
  return lerConfig();
}

const tpl = (txt, v) => String(txt).replace(/\{(\w+)\}/g, (_, k) => (v[k] != null ? v[k] : ''));
const menu = l => l.map((t, i) => (i + 1) + ' - ' + t).join('\n');

// Cada unidade tem os seus departamentos. A lista vem agrupada por unidade (na ordem das
// unidades configuradas) e, dentro de cada uma, em ordem alfabética (A→Z, sem considerar acentos).
// "numero" é a posição no menu do cliente daquela unidade (1, 2, 3...), contada só entre os ativos.
const ALFABETICA = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
async function listarDepartamentos(somenteAtivos, unidade) {
  const cond = [], p = [];
  if (somenteAtivos) cond.push('ativo');
  if (unidade) { p.push(unidade); cond.push('unidade = $1'); }
  const deps = await varios(`SELECT id AS "_id", chave, nome, unidade, ativo, descricao FROM departamentos
                 ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''}`, p);
  const ordemUni = (await lerConfig()).unidades;
  const pos = u => { const i = ordemUni.indexOf(u); return i < 0 ? 999 : i; };
  deps.sort((a, b) => pos(a.unidade) - pos(b.unidade) || ALFABETICA.compare(a.unidade, b.unidade) || ALFABETICA.compare(a.nome, b.nome));
  const cont = {};
  deps.forEach(d => { d.numero = d.ativo ? (cont[d.unidade] = (cont[d.unidade] || 0) + 1) : null; });
  return deps;
}

const conversaPorId = id => um(`SELECT ${COL_CONVERSA} FROM conversas WHERE id = $1`, [id]);

// ---------- Mensagens ----------
async function registrarMensagem(conversaId, direcao, autor, texto, anexo) {
  const m = await um(`INSERT INTO mensagens (conversa_id, direcao, autor, texto, anexo_url, anexo_tipo, anexo_nome)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${COL_MENSAGEM}`,
    [conversaId, direcao, autor, texto || '', anexo ? anexo.url : null, anexo ? anexo.tipo : null, anexo ? anexo.nome : null]);
  if (direcao !== 'sistema') {
    await q(`UPDATE conversas SET ultima_mensagem = $2, atualizada_em = now(),
             nao_lidas = nao_lidas + $3 WHERE id = $1`,
      [conversaId, anexo ? '📎 ' + anexo.nome : String(texto || '').slice(0, 120), direcao === 'entrada' ? 1 : 0]);
  }
  return m;
}

async function log(conversaId, texto) {
  const linha = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + ' — ' + texto;
  await q(`UPDATE conversas SET historico = CASE WHEN historico = '' THEN $2 ELSE historico || E'\\n' || $2 END WHERE id = $1`, [conversaId, linha]);
  await registrarMensagem(conversaId, 'sistema', 'Sistema', texto);
}

// Envia ao cliente e registra. Falha no envio é registrada no histórico, sem derrubar o fluxo.
async function responder(conversa, texto, autor, anexo) {
  const m = await registrarMensagem(conversa._id, 'saida', autor || 'ACM', texto, anexo);
  // Responde pela conexão (perfil ou número de WhatsApp) que recebeu a mensagem, com o token dela.
  const cx = conversa.conexaoId ? await um('SELECT id, token, phone_id AS "phoneId" FROM conexoes WHERE id = $1', [conversa.conexaoId]) : null;
  try {
    const r = await enviarParaCanal(conversa.canal, conversa.externoId, texto, anexo, cx);
    if (r && r.pulado) console.warn('[envio]', r.pulado, '- mensagem registrada apenas no painel.');
    else if (cx) await q(`UPDATE conexoes SET status = 'online', detalhe = '', verificado_em = now() WHERE id = $1`, [cx.id]);
  } catch (e) {
    console.error('[envio]', e.message);
    await log(conversa._id, '⚠️ Falha ao entregar a mensagem pelo canal: ' + e.message.slice(0, 200));
    if (cx) await q(`UPDATE conexoes SET status = 'offline', detalhe = $2, verificado_em = now() WHERE id = $1`, [cx.id, e.message.slice(0, 300)]);
  }
  return m;
}

// ---------- Entrada (webhooks do WhatsApp, Facebook e Instagram) ----------
async function obterCliente(canal, externoId, nome) {
  const cliente = await um(`INSERT INTO clientes (canal, externo_id, nome, telefone) VALUES ($1,$2,$3,$4)
             ON CONFLICT (canal, externo_id) DO UPDATE SET nome = COALESCE(NULLIF($5,''), clientes.nome)
             RETURNING id, nome`, [canal, externoId, nome || 'Cliente', canal === 'whatsapp' ? externoId : null, nome || '']);
  // Quando o nome chega depois (ex.: buscado na Meta), as conversas que mostravam "Cliente" passam a mostrar o nome.
  if (nome) {
    await q(`UPDATE conversas SET cliente_nome = $2 WHERE cliente_id = $1 AND COALESCE(NULLIF(cliente_nome, ''), 'Cliente') = 'Cliente'`,
      [cliente.id, nome]);
  }
  return cliente;
}

// Conversa aberta do cliente naquela conexão: o mesmo cliente pode falar com dois números da ACM
// ao mesmo tempo. Conversas antigas, sem conexão, são adotadas pela conexão que recebeu a mensagem.
async function conversaAberta(clienteId, conexao) {
  const cid = conexao ? conexao.id : null;
  const c = await um(`SELECT ${COL_CONVERSA} FROM conversas WHERE cliente_id = $1 AND status = ANY($2)
             AND (conexao_id IS NOT DISTINCT FROM $3 OR conexao_id IS NULL)
             ORDER BY (conexao_id IS NOT DISTINCT FROM $3) DESC, id DESC LIMIT 1`, [clienteId, STATUS_ABERTOS, cid]);
  if (c && cid && !c.conexaoId) {
    await q('UPDATE conversas SET conexao_id = $2, conexao = $3 WHERE id = $1', [c._id, cid, conexao.perfil]);
    c.conexaoId = cid; c.conexao = conexao.perfil;
  }
  return c;
}

// Fora do horário da unidade: avisa o cliente (uma vez por conversa) com os horários dela.
// A conversa segue normalmente (menu e fila) para ser respondida quando a unidade abrir.
async function avisarForaHorario(c, unidade, cfg) {
  const H = horarios.normalizar(cfg.horarios, cfg.unidades);
  if (!H.ativo || !H.responderFora || !unidade) return;
  const s = horarios.situacao(H, unidade);
  if (s.aberta) return;
  await responder(c, tpl(H.mensagemFora, { unidade, horarios: horarios.textoHorarios(H, unidade) }), 'Robô');
  await log(c._id, 'Cliente escreveu fora do horário de atendimento (' + unidade + '); mensagem automática enviada.');
}

async function receberMensagem({ canal, externoId, nome, texto, anexo, conexao }) {
  const cfg = await lerConfig();
  const cliente = await obterCliente(canal, String(externoId), nome);
  let c = await conversaAberta(cliente.id, conexao);

  if (!c) {
    // Perfil de uma unidade (ex.: @acmriolapa) já começa naquela unidade; o perfil geral pergunta a unidade.
    const uni = conexao && conexao.unidade && cfg.unidades.includes(conexao.unidade) ? conexao.unidade : null;
    c = await um(`INSERT INTO conversas (cliente_id, cliente_nome, canal, externo_id, status, unidade, conexao_id, conexao)
                  VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${COL_CONVERSA}`,
      [cliente.id, cliente.nome || 'Cliente', canal, String(externoId), uni ? 'menu_departamento' : 'menu_unidade', uni,
       conexao ? conexao.id : null, conexao ? conexao.perfil : '']);
    await registrarMensagem(c._id, 'entrada', cliente.nome, texto, anexo);
    if (uni) {
      await avisarForaHorario(c, uni, cfg);
      const deps = await listarDepartamentos(true, uni);
      await responder(c, tpl(cfg.boasVindasUnidade, { unidade: uni }) + '\n\n' + cfg.escolhaDepartamento + '\n\n' + menu(deps.map(d => d.nome)), 'Robô');
    } else {
      await responder(c, cfg.boasVindas + '\n\n' + menu(cfg.unidades), 'Robô');
    }
    return c;
  }

  await registrarMensagem(c._id, 'entrada', cliente.nome, texto, anexo);
  const n = parseInt(String(texto || '').trim(), 10);

  if (c.status === 'menu_unidade') {
    const unidade = cfg.unidades[n - 1];
    if (!unidade) return responder(c, cfg.opcaoInvalida + '\n\n' + menu(cfg.unidades), 'Robô');
    await q(`UPDATE conversas SET unidade = $2, status = 'menu_departamento' WHERE id = $1`, [c._id, unidade]);
    await avisarForaHorario(c, unidade, cfg);
    const deps = await listarDepartamentos(true, unidade);
    return responder(c, cfg.escolhaDepartamento + '\n\n' + menu(deps.map(d => d.nome)), 'Robô');
  }

  if (c.status === 'menu_departamento') {
    const deps = await listarDepartamentos(true, c.unidade);
    const dep = deps[n - 1];
    if (!dep) return responder(c, cfg.opcaoInvalida + '\n\n' + menu(deps.map(d => d.nome)), 'Robô');
    await q(`UPDATE conversas SET departamento = $2 WHERE id = $1`, [c._id, dep.chave]);
    await log(c._id, 'Cliente escolheu ' + c.unidade + ' / ' + dep.nome + '.');
    return proximoCadastro(await conversaPorId(c._id), cfg);
  }

  if (c.status === 'cadastro_email') {
    const email = String(texto || '').trim().toLowerCase().replace(/^mailto:/, '');
    if (EMAIL_OK.test(email) && email.length <= 120) {
      await q('UPDATE clientes SET email = $2 WHERE id = $1', [c.clienteId, email]);
      await q('UPDATE conversas SET tentativas_cadastro = 0 WHERE id = $1', [c._id]);
      await log(c._id, 'Cliente informou o e-mail ' + email + '.');
      return proximoCadastro(c, cfg);
    }
    return tentarDeNovo(c, cfg, cfg.emailInvalido, 'e-mail');
  }

  if (c.status === 'cadastro_telefone') {
    let tel = String(texto || '').replace(/\D/g, '');
    if (tel.length === 10 || tel.length === 11) tel = '55' + tel;
    if (tel.length >= 12 && tel.length <= 13) {
      await q('UPDATE clientes SET telefone = $2 WHERE id = $1', [c.clienteId, tel]);
      await q('UPDATE conversas SET tentativas_cadastro = 0 WHERE id = $1', [c._id]);
      await log(c._id, 'Cliente informou o telefone ' + tel + '.');
      return proximoCadastro(c, cfg);
    }
    return tentarDeNovo(c, cfg, cfg.telefoneInvalido, 'telefone');
  }

  if (c.status === 'aguardando_avaliacao') {
    if (n >= 1 && n <= 5 && String(texto).trim().length <= 2) {
      await q(`UPDATE conversas SET nota = $2, status = 'finalizada' WHERE id = $1`, [c._id, n]);
      await log(c._id, 'Avaliação recebida: ' + n + '/5.');
      return responder(c, cfg.agradecimentoPesquisa, 'Robô');
    }
    // Escreveu outra coisa: encerra a pesquisa e abre um novo atendimento.
    await q(`UPDATE conversas SET status = 'finalizada' WHERE id = $1`, [c._id]);
    await q('DELETE FROM mensagens WHERE id = (SELECT max(id) FROM mensagens WHERE conversa_id = $1)', [c._id]);
    return receberMensagem({ canal, externoId, nome, texto, anexo, conexao });
  }
  return c; // fila / em_atendimento: apenas registra
}

// Depois do setor: pede o que falta no cadastro (e-mail; telefone se não veio pelo WhatsApp) e só então vai para a fila.
async function proximoCadastro(c, cfg) {
  const cli = await um('SELECT email, telefone FROM clientes WHERE id = $1', [c.clienteId]);
  if (cli && !EMAIL_OK.test(cli.email || '') && !(await jaDesistiu(c, 'e-mail'))) {
    await q(`UPDATE conversas SET status = 'cadastro_email', tentativas_cadastro = 0 WHERE id = $1`, [c._id]);
    return responder(c, cfg.pedirEmail, 'Robô');
  }
  const semTelefone = c.canal !== 'whatsapp' && cli && String(cli.telefone || '').replace(/\D/g, '').length < 12;
  if (semTelefone && !(await jaDesistiu(c, 'telefone'))) {
    await q(`UPDATE conversas SET status = 'cadastro_telefone', tentativas_cadastro = 0 WHERE id = $1`, [c._id]);
    return responder(c, cfg.pedirTelefone, 'Robô');
  }
  await q(`UPDATE conversas SET status = 'fila', fila_desde = now(), tentativas_cadastro = 0 WHERE id = $1`, [c._id]);
  await responder(c, cfg.fila, 'Robô');
  if (cfg.distribuicaoAutomatica) await distribuir(await conversaPorId(c._id), cfg);
  return c;
}
// Resposta inválida: pede de novo; na 3ª tentativa segue sem o dado, para não travar o cliente.
async function tentarDeNovo(c, cfg, mensagem, campo) {
  const r = await um('UPDATE conversas SET tentativas_cadastro = tentativas_cadastro + 1 WHERE id = $1 RETURNING tentativas_cadastro AS n', [c._id]);
  if (r.n < TENTATIVAS_CADASTRO) return responder(c, mensagem, 'Robô');
  await log(c._id, '⚠️ Cliente não informou um ' + campo + ' válido; seguiu sem ele.');
  return proximoCadastro(c, cfg);
}
async function jaDesistiu(c, campo) {
  return !!(await um(`SELECT 1 FROM mensagens WHERE conversa_id = $1 AND direcao = 'sistema' AND texto LIKE $2`, [c._id, '%não informou um ' + campo + '%']));
}

// ---------- Distribuição ----------
async function distribuir(conversa, cfg) {
  const a = await um(`SELECT ${COL_ATENDENTE},
      (SELECT count(*) FROM conversas c WHERE c.atendente_id = a.id AND c.status = 'em_atendimento') AS carga
    FROM atendentes a
    WHERE ativo AND online AND $1 = ANY(departamentos)
    ORDER BY carga ASC, random() LIMIT 1`, [conversa.departamento]);
  if (!a) return null;
  return atribuir(conversa, a, cfg);
}

async function atribuir(conversa, atendente, cfg) {
  cfg = cfg || await lerConfig();
  await q(`UPDATE conversas SET atendente_id = $2, atendente_nome = $3, status = 'em_atendimento', fila_desde = NULL WHERE id = $1`,
    [conversa._id, atendente._id, atendente.nome]);
  await log(conversa._id, 'Atendimento assumido por ' + atendente.nome + '.');
  const dep = (await listarDepartamentos(false)).find(d => d.chave === conversa.departamento);
  await responder(conversa, tpl(cfg.atendenteAssumiu, { atendente: atendente.nome, departamento: dep ? dep.nome : '' }), 'Robô');
  return conversaPorId(conversa._id);
}

// Troca o atendente sem mudar de departamento (usado por supervisor e administrador).
async function trocarAtendente(conversa, atendente, quem) {
  const cfg = await lerConfig();
  const anterior = conversa.atendenteNome;
  await q(`UPDATE conversas SET atendente_id = $2, atendente_nome = $3, status = 'em_atendimento', fila_desde = NULL WHERE id = $1`,
    [conversa._id, atendente._id, atendente.nome]);
  await log(conversa._id, quem + ' transferiu o atendimento' + (anterior ? ' de ' + anterior : '') + ' para ' + atendente.nome + '.');
  const dep = (await listarDepartamentos(false)).find(d => d.chave === conversa.departamento);
  await responder(conversa, tpl(cfg.atendenteAssumiu, { atendente: atendente.nome, departamento: dep ? dep.nome : '' }), 'Robô');
  return conversaPorId(conversa._id);
}

async function transferir(conversaId, departamento, atendenteId, quem) {
  const conversa = await conversaPorId(conversaId);
  if (!conversa) throw new Error('Conversa não encontrada.');
  const dep = (await listarDepartamentos(false)).find(d => d.chave === departamento);
  if (!dep) throw new Error('Departamento inválido.');
  if (atendenteId) {
    const at = await um(`SELECT ${COL_ATENDENTE} FROM atendentes WHERE id = $1 AND ativo`, [atendenteId]);
    if (!at) throw new Error('Atendente não encontrado ou inativo.');
    if (!at.departamentos.includes(departamento)) throw new Error(at.nome + ' não atende o departamento ' + dep.nome + '.');
    if (departamento === conversa.departamento && conversa.status === 'em_atendimento') {
      if (Number(conversa.atendenteId) === Number(at._id)) throw new Error('A conversa já está com ' + at.nome + '.');
      return trocarAtendente(conversa, at, quem);
    }
  }
  await q(`UPDATE conversas SET departamento = $2, unidade = $3, status = 'fila', fila_desde = now(), atendente_id = NULL, atendente_nome = NULL WHERE id = $1`, [conversaId, departamento, dep.unidade]);
  await log(conversaId, quem + ' transferiu para ' + dep.nome + ' (' + dep.unidade + ').');
  await responder(conversa, 'Estou transferindo você para o setor ' + dep.nome + '. Aguarde um instante.', 'Robô');
  const atual = await conversaPorId(conversaId);
  if (atendenteId) {
    const at = await um(`SELECT ${COL_ATENDENTE} FROM atendentes WHERE id = $1 AND ativo`, [atendenteId]);
    if (at) return atribuir(atual, at);
  }
  return (await distribuir(atual, await lerConfig())) || atual;
}

async function finalizar(conversaId, quem) {
  const cfg = await lerConfig();
  const conversa = await conversaPorId(conversaId);
  if (!conversa) throw new Error('Conversa não encontrada.');
  await q(`UPDATE conversas SET finalizada_em = now(), status = $2 WHERE id = $1`,
    [conversaId, cfg.pesquisaAtiva ? 'aguardando_avaliacao' : 'finalizada']);
  await log(conversaId, 'Atendimento finalizado por ' + quem + '.');
  await responder(conversa, cfg.finalizacao, 'Robô');
  if (cfg.pesquisaAtiva) await responder(conversa, cfg.pesquisa, 'Robô');
  return conversaPorId(conversaId);
}

// ---------- Relatórios ----------
async function relatorio(f) {
  const cond = [], p = [];
  const add = (sql, v) => { p.push(v); cond.push(sql.replace('?', '$' + p.length)); };
  if (f.de) add('iniciada_em >= ?::date', f.de);
  if (f.ate) add("iniciada_em < (?::date + interval '1 day')", f.ate);
  if (f.departamento) add('departamento = ?', f.departamento);
  if (f.canal) add('canal = ?', f.canal);
  if (f.unidade) add('unidade = ?', f.unidade);
  if (f.atendenteId) add('atendente_id = ?', f.atendenteId);
  if (f.unidadesPermitidas) add('unidade = ANY(?)', f.unidadesPermitidas);
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  const itens = await varios(`SELECT ${COL_CONVERSA} FROM conversas ${where} ORDER BY iniciada_em DESC LIMIT 2000`, p);
  const notas = itens.filter(i => i.nota);
  const dur = itens.filter(i => i.finalizadaEm).map(i => (new Date(i.finalizadaEm) - new Date(i.iniciadaEm)) / 60000);
  const contar = campo => itens.reduce((a, i) => { const k = i[campo] || '—'; a[k] = (a[k] || 0) + 1; return a; }, {});
  return {
    total: itens.length,
    finalizadas: itens.filter(i => i.status === 'finalizada' || i.status === 'aguardando_avaliacao').length,
    emAberto: itens.filter(i => STATUS_ABERTOS.includes(i.status) && i.status !== 'aguardando_avaliacao').length,
    notaMedia: notas.length ? +(notas.reduce((a, i) => a + i.nota, 0) / notas.length).toFixed(2) : null,
    duracaoMediaMin: dur.length ? Math.round(dur.reduce((a, b) => a + b, 0) / dur.length) : null,
    porCanal: contar('canal'), porDepartamento: contar('departamento'), porUnidade: contar('unidade'),
    porAtendente: contar('atendenteNome'), conversas: itens.slice(0, 500),
    aguardando: await aguardando24h(f)
  };
}

// Quadro "Aguardando atendimento (24 h)": conversas na fila, sem atendente, que entraram na fila
// nas últimas 24 horas. As que esperam há mais de 24 horas são contadas à parte, como alerta.
// Usa os filtros de departamento, canal e unidade, mas não o período (é sempre "agora").
async function aguardando24h(f) {
  const cond = ["status = 'fila'"], p = [];
  const add = (sql, v) => { p.push(v); cond.push(sql.replace('?', '$' + p.length)); };
  if (f.departamento) add('departamento = ?', f.departamento);
  if (f.canal) add('canal = ?', f.canal);
  if (f.unidade) add('unidade = ?', f.unidade);
  if (f.unidadesPermitidas) add('unidade = ANY(?)', f.unidadesPermitidas);
  const todas = await varios(`SELECT ${COL_CONVERSA},
      EXTRACT(EPOCH FROM (now() - coalesce(fila_desde, atualizada_em))) / 60 AS "esperaMin"
    FROM conversas WHERE ${cond.join(' AND ')} ORDER BY coalesce(fila_desde, atualizada_em)`, p);
  todas.forEach(c => { c.esperaMin = Math.max(0, Math.round(Number(c.esperaMin))); });
  const dentro = todas.filter(c => c.esperaMin <= 24 * 60);
  const contar = campo => dentro.reduce((a, i) => { const k = i[campo] || '—'; a[k] = (a[k] || 0) + 1; return a; }, {});
  return {
    total: dentro.length,
    esperaMediaMin: dentro.length ? Math.round(dentro.reduce((a, c) => a + c.esperaMin, 0) / dentro.length) : null,
    maiorEsperaMin: dentro.length ? Math.max(...dentro.map(c => c.esperaMin)) : null,
    maisDe24h: todas.length - dentro.length,
    porUnidade: contar('unidade'), porDepartamento: contar('departamento'),
    conversas: dentro.sort((a, b) => b.esperaMin - a.esperaMin).slice(0, 200)
  };
}

// Sininho do supervisor: clientes esperando além do limite (padrão 30 min).
// - na fila, sem atendente: conta desde que entrou na fila;
// - em atendimento: a última mensagem é do cliente e ninguém respondeu ainda.
async function alertasEspera(unidadesPermitidas) {
  const cfg = await lerConfig();
  const limiteMin = Math.max(1, Number(cfg.alertaEsperaMin) || 30);
  const p = [limiteMin];
  let filtro = '';
  if (unidadesPermitidas) { p.push(unidadesPermitidas); filtro = ' AND unidade = ANY($2)'; }
  const lista = await varios(`SELECT * FROM (
      SELECT ${COL_CONVERSA},
        CASE WHEN status = 'fila' THEN coalesce(fila_desde, atualizada_em)
             ELSE (SELECT CASE WHEN m.direcao = 'entrada' THEN m.data END FROM mensagens m
                   WHERE m.conversa_id = conversas.id AND m.direcao <> 'sistema' ORDER BY m.id DESC LIMIT 1)
        END AS "esperandoDesde"
      FROM conversas WHERE status IN ('fila', 'em_atendimento')${filtro}
    ) x WHERE "esperandoDesde" < now() - make_interval(mins => $1)
    ORDER BY "esperandoDesde" LIMIT 100`, p);
  lista.forEach(c => {
    c.esperaMin = Math.round((Date.now() - new Date(c.esperandoDesde).getTime()) / 60000);
    c.motivo = c.status === 'fila' ? 'fila' : 'sem_resposta';
  });
  return { limiteMin, conversas: lista };
}

module.exports = {
  STATUS_ABERTOS, EMAIL_OK, COL_CONVERSA, COL_MENSAGEM, COL_ATENDENTE, lerConfig, salvarConfig, listarDepartamentos,
  conversaPorId, registrarMensagem, responder, receberMensagem, distribuir, atribuir, transferir, finalizar, relatorio, alertasEspera
};
