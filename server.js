// ACM Atendimento — servidor Express + PostgreSQL (Railway)
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const db = require('./src/db');
const { q, um, varios } = db;
const auth = require('./src/auth');
const core = require('./src/core');
const { salvarAnexo, baixarMidiaWhatsApp, tipoDoArquivo } = require('./src/canais');
const { buscarNomeMeta, semNome } = require('./src/perfil-meta');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '6mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

const PRODUCAO = process.env.NODE_ENV === 'production' || !!process.env.RAILWAY_ENVIRONMENT;

app.get('/health', async (_req, res) => {
  try { await q('SELECT 1'); res.json({ ok: true }); } catch (e) { res.status(503).json({ ok: false }); }
});

// ---------------- Autenticação ----------------
const tentativas = new Map(); // limite simples contra força bruta: 10 tentativas / 15 min por IP
function limitar(req) {
  const ip = req.ip, agora = Date.now();
  const t = (tentativas.get(ip) || []).filter(x => agora - x < 15 * 60 * 1000);
  t.push(agora); tentativas.set(ip, t);
  return t.length > 10;
}

app.post('/api/login', async (req, res) => {
  if (limitar(req)) return res.status(429).json({ erro: 'Muitas tentativas. Aguarde alguns minutos.' });
  const email = String((req.body || {}).email || '').toLowerCase().trim();
  const senha = String((req.body || {}).senha || '');
  const a = await um('SELECT id, senha_hash, ativo FROM atendentes WHERE email = $1', [email]);
  if (!a || !a.ativo || !auth.conferirSenha(senha, a.senha_hash)) {
    return res.status(401).json({ erro: 'E-mail ou senha incorretos.' });
  }
  tentativas.delete(req.ip);
  auth.criarSessao(res, a.id, PRODUCAO);
  res.json({ ok: true });
});

app.post('/api/logout', async (req, res) => {
  const s = auth.sessao(req);
  if (s) await q('UPDATE atendentes SET online = false WHERE id = $1', [s.id]);
  auth.encerrarSessao(res);
  res.json({ ok: true });
});

async function atendenteLogado(req) {
  const s = auth.sessao(req);
  if (!s) return null;
  return um(`SELECT ${core.COL_ATENDENTE} FROM atendentes WHERE id = $1 AND ativo`, [s.id]);
}

// ---------------- Ações do painel ----------------
// Unidades que o atendente atende (pelas unidades dos seus departamentos). Admin vê todas (null).
const PERFIS = ['admin', 'supervisor', 'atendente'];
const gestor = eu => eu.perfil === 'admin' || eu.perfil === 'supervisor';
async function unidadesDe(eu) {
  if (eu.perfil === 'admin') return null;
  const r = await varios('SELECT DISTINCT unidade FROM departamentos WHERE chave = ANY($1)', [eu.departamentos]);
  return r.map(x => x.unidade);
}
async function conversaPermitida(eu, id) {
  const c = await core.conversaPorId(id);
  if (!c) throw erroHttp(404, 'Conversa não encontrada.');
  const unis = await unidadesDe(eu);
  if (unis && c.unidade && !unis.includes(c.unidade)) throw erroHttp(403, 'Esta conversa é de outra unidade.');
  return c;
}
const exigirGestao = eu => { if (!gestor(eu)) throw erroHttp(403, 'Apenas supervisores e administradores podem usar a Biblioteca de modelos.'); };
const exigirAdmin = eu => { if (eu.perfil !== 'admin') throw erroHttp(403, 'Apenas administradores podem fazer isso.'); };
function erroHttp(status, msg) { const e = new Error(msg); e.status = status; return e; }
const lista = v => (Array.isArray(v) ? v : String(v || '').split(',')).map(s => String(s).trim()).filter(Boolean);

// Nunca devolve o token ao navegador: só se ele existe.
const COL_CONEXAO = `id AS "_id", perfil, canal, page_id AS "pageId", instagram_id AS "instagramId", phone_id AS "phoneId", waba_id AS "wabaId", coexistencia, sincronizado_em AS "sincronizadoEm", unidade, ativo, status, detalhe,
  verificado_em AS "verificadoEm", (token <> '') AS "temToken"`;
// WhatsApp sem token próprio usa o WHATSAPP_TOKEN das variáveis do Railway.
const marcarToken = c => c && Object.assign(c, { usaTokenRailway: c.canal === 'whatsapp' && !c.temToken && !!process.env.WHATSAPP_TOKEN });
const lerConexao = async id => marcarToken(await um(`SELECT ${COL_CONEXAO} FROM conexoes WHERE id = $1`, [id]));
const GRAPH = (process.env.META_GRAPH_URL || 'https://graph.facebook.com') + '/v21.0';
async function grafo(caminho, token) {
  let r;
  try { r = await fetch(GRAPH + caminho + (caminho.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(token), { signal: AbortSignal.timeout(10000) }); }
  catch (e) { throw new Error('Não foi possível falar com a Meta (' + e.message + '). Tente de novo em instantes.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
  return j;
}
// Confere na Meta se o token abre a Página (e o Instagram vinculado). Grava online/offline.
async function testarConexao(id) {
  const c = await um('SELECT * FROM conexoes WHERE id = $1', [id]);
  if (!c) throw erroHttp(404, 'Conexão não encontrada.');
  let status = 'offline', detalhe = '';
  if (c.canal === 'whatsapp') {
    const token = c.token || process.env.WHATSAPP_TOKEN;
    if (!c.phone_id || !token) detalhe = 'Falta ' + [!c.phone_id && 'o Phone Number ID', !token && 'o token'].filter(Boolean).join(' e ') + '.';
    else {
      try {
        const p = await grafo('/' + c.phone_id + '?fields=display_phone_number,verified_name', token);
        status = 'online'; detalhe = [p.verified_name, p.display_phone_number].filter(Boolean).join(' · ');
      } catch (e) { detalhe = e.message.slice(0, 300); }
    }
  } else if (!c.token || !c.page_id) detalhe = 'Falta ' + (!c.page_id ? 'o ID da Página' : '') + (!c.page_id && !c.token ? ' e ' : '') + (!c.token ? 'o token' : '') + '.';
  else {
    try {
      const p = await grafo('/' + c.page_id + '?fields=name,instagram_business_account{id,username}', c.token);
      const ig = p.instagram_business_account;
      status = 'online';
      detalhe = 'Página: ' + p.name + (ig ? ' · Instagram: @' + ig.username : ' · sem Instagram vinculado');
      if (ig && !c.instagram_id) await q('UPDATE conexoes SET instagram_id = $2 WHERE id = $1', [id, ig.id]);
    } catch (e) { detalhe = e.message.slice(0, 300); }
  }
  await q('UPDATE conexoes SET status = $2, detalhe = $3, verificado_em = now() WHERE id = $1', [id, status, detalhe]);
}
const horarios = require('./src/horarios');
const modelos = require('./src/modelos');
const coexistencia = require('./src/coexistencia');
const pacto = require('./src/pacto');
const DIGITOS = v => String(v || '').replace(/\D/g, '');
// Números de WhatsApp que o usuário pode usar: admin todos; supervisor os das suas unidades e os gerais.
async function conexoesWhatsDe(eu) {
  const unis = await unidadesDe(eu);
  const l = await varios(`SELECT id AS "_id", perfil, unidade, phone_id <> '' AS "temPhone", waba_id <> '' AS "temWaba",
                           (token <> '' OR $1) AS "temToken" FROM conexoes WHERE canal = 'whatsapp' AND ativo ORDER BY perfil`, [!!process.env.WHATSAPP_TOKEN]);
  return unis ? l.filter(c => !c.unidade || unis.includes(c.unidade)) : l;
}
async function modeloPermitido(eu, id) {
  const m = await um(`SELECT ${modelos.COL_MODELO} FROM modelos m JOIN conexoes c ON c.id = m.conexao_id WHERE m.id = $1`, [Number(id) || 0]);
  if (!m) throw erroHttp(404, 'Modelo não encontrado.');
  if (!(await conexoesWhatsDe(eu)).some(c => c._id === m.conexaoId)) throw erroHttp(403, 'Este modelo é de um número de outra unidade.');
  return m;
}

const ACOES = {
  async iniciar(_d, eu) {
    const [departamentos, config, atendentes, respostas] = await Promise.all([
      core.listarDepartamentos(false), core.lerConfig(),
      varios(`SELECT ${core.COL_ATENDENTE}, foto FROM atendentes ORDER BY nome`),
      varios('SELECT id AS "_id", atalho, texto, departamento FROM respostas ORDER BY atalho')
    ]);
    const minhas = await unidadesDe(eu);
    const minha = atendentes.find(a => a._id === eu._id);
    return { eu: { ...eu, foto: minha ? minha.foto : '' }, departamentos, config, atendentes, respostas, minhasUnidades: minhas || config.unidades };
  },

  async conversas(d, eu) {
    // Atendente vê só as conversas das suas unidades (e as que ainda estão escolhendo a unidade).
    const unis = await unidadesDe(eu);
    const filtroUni = unis ? 'AND (unidade IS NULL OR unidade = ANY($2))' : '';
    if (d.finalizadas) {
      return varios(`SELECT ${core.COL_CONVERSA} FROM conversas WHERE status = $1 ${filtroUni} ORDER BY atualizada_em DESC LIMIT 200`, unis ? ['finalizada', unis] : ['finalizada']);
    }
    return varios(`SELECT ${core.COL_CONVERSA} FROM conversas WHERE status = ANY($1) ${filtroUni} ORDER BY atualizada_em DESC LIMIT 300`, unis ? [core.STATUS_ABERTOS, unis] : [core.STATUS_ABERTOS]);
  },

  async mensagens(d, eu) {
    await conversaPermitida(eu, d.conversaId);
    await q('UPDATE conversas SET nao_lidas = 0 WHERE id = $1', [d.conversaId]);
    const conversa = await core.conversaPorId(d.conversaId);
    const mensagens = await varios(`SELECT ${core.COL_MENSAGEM} FROM mensagens WHERE conversa_id = $1 ORDER BY id LIMIT 2000`, [d.conversaId]);
    return { conversa, mensagens, janela: await modelos.janela(conversa) };
  },

  async enviar(d, eu) {
    let conversa = await conversaPermitida(eu, d.conversaId);
    if (conversa.status === 'finalizada') throw erroHttp(400, 'Conversa já finalizada.');
    let anexo = null;
    if (d.arquivo && d.arquivo.base64) anexo = await salvarAnexo(d.arquivo.nome, d.arquivo.mime, Buffer.from(d.arquivo.base64, 'base64'));
    if (!String(d.texto || '').trim() && !anexo) throw erroHttp(400, 'Mensagem vazia.');
    if (!(await modelos.janela(conversa)).aberta) throw erroHttp(400, 'Já se passaram mais de 24 horas desde a última mensagem do cliente. O WhatsApp só aceita um modelo aprovado: peça a um supervisor para enviar pela Biblioteca de modelos.');
    if (!conversa.atendenteId) conversa = await core.atribuir(conversa, eu);
    return core.responder(conversa, String(d.texto || ''), eu.nome, anexo);
  },

  async assumir(d, eu) {
    return core.atribuir(await conversaPermitida(eu, d.conversaId), eu);
  },

  async transferir(d, eu) {
    await conversaPermitida(eu, d.conversaId);
    // Escolher o atendente (inclusive trocar de um atendente para outro) é do supervisor e do administrador.
    if (d.atendenteId && !gestor(eu)) throw erroHttp(403, 'Apenas supervisores e administradores escolhem o atendente.');
    if (d.atendenteId && eu.perfil === 'supervisor') {
      const dep = await um('SELECT unidade FROM departamentos WHERE chave = $1', [d.departamento]);
      if (!dep || !(await unidadesDe(eu)).includes(dep.unidade)) throw erroHttp(403, 'Este departamento é de outra unidade.');
    }
    return core.transferir(d.conversaId, d.departamento, d.atendenteId || null, eu.nome);
  },
  async finalizar(d, eu) {
    await conversaPermitida(eu, d.conversaId);
    return core.finalizar(d.conversaId, eu.nome);
  },

  async disponibilidade(d, eu) {
    await q('UPDATE atendentes SET online = $2 WHERE id = $1', [eu._id, !!d.online]);
    if (d.online) {
      const cfg = await core.lerConfig();
      const fila = await varios(`SELECT ${core.COL_CONVERSA} FROM conversas WHERE status = 'fila' AND departamento = ANY($1) ORDER BY atualizada_em LIMIT 50`, [eu.departamentos]);
      for (const c of fila) await core.distribuir(c, cfg);
    }
    return { ...eu, online: !!d.online };
  },

  async alertas(d, eu) {
    if (!gestor(eu)) return { limiteMin: 0, conversas: [] };
    const unis = eu.perfil === 'admin' ? null : await unidadesDe(eu);
    return core.alertasEspera(unis);
  },

  async relatorio(d, eu) {
    if (!gestor(eu)) throw erroHttp(403, 'Os relatórios são para supervisores e administradores.');
    const unis = await unidadesDe(eu);
    return core.relatorio({ ...(d || {}), unidadesPermitidas: unis || undefined });
  },

  // Foto de perfil: cada usuário troca a sua; o administrador também pode trocar a de outros.
  async salvarFoto(d, eu) {
    const id = d.atendenteId && eu.perfil === 'admin' ? Number(d.atendenteId) : eu._id;
    const foto = String(d.foto || '');
    if (foto && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(foto)) throw erroHttp(400, 'Imagem inválida.');
    if (foto.length > 300000) throw erroHttp(400, 'Imagem muito grande.');
    const r = await um('UPDATE atendentes SET foto = $2 WHERE id = $1 RETURNING id', [id, foto]);
    if (!r) throw erroHttp(404, 'Usuário não encontrado.');
    return { _id: id, foto };
  },

  // ----- Conexões (perfis da ACM no Facebook/Instagram) -----
  async conexoes(d, eu) {
    exigirAdmin(eu);
    return { conexoes: (await varios(`SELECT ${COL_CONEXAO} FROM conexoes ORDER BY id`)).map(marcarToken) };
  },
  async salvarConexao(d, eu) {
    exigirAdmin(eu);
    const atual = d._id ? await um('SELECT canal FROM conexoes WHERE id = $1', [d._id]) : null;
    if (d._id && !atual) throw erroHttp(404, 'Conexão não encontrada.');
    const canal = atual ? atual.canal : (d.canal === 'whatsapp' ? 'whatsapp' : 'meta');
    let perfil = String(d.perfil || '').trim();
    if (canal === 'whatsapp') {
      if (perfil.length < 2 || perfil.length > 60) throw erroHttp(400, 'Dê um nome ao número, por exemplo "WhatsApp Lapa".');
    } else {
      perfil = perfil.toLowerCase();
      if (perfil && perfil[0] !== '@') perfil = '@' + perfil;
      if (!/^@[a-z0-9._]{2,40}$/.test(perfil)) throw erroHttp(400, 'Informe o perfil, por exemplo @acmrio.');
    }
    const cfg = await core.lerConfig();
    const unidade = cfg.unidades.includes(d.unidade) ? d.unidade : '';
    const so = v => String(v || '').replace(/\D/g, '');
    const pageId = so(d.pageId), igId = so(d.instagramId), phoneId = so(d.phoneId), wabaId = so(d.wabaId);
    if (await um('SELECT 1 FROM conexoes WHERE lower(perfil) = lower($1) AND id <> $2', [perfil, Number(d._id) || 0])) throw erroHttp(400, 'Já existe uma conexão com esse nome.');
    if (canal === 'whatsapp' && phoneId && await um("SELECT 1 FROM conexoes WHERE canal = 'whatsapp' AND phone_id = $1 AND id <> $2", [phoneId, Number(d._id) || 0])) throw erroHttp(400, 'Este número de WhatsApp já está cadastrado.');
    let r;
    if (d._id) {
      r = await um(`UPDATE conexoes SET perfil=$2, page_id=$3, instagram_id=$4, phone_id=$5, unidade=$6, ativo=$7, waba_id=$8 WHERE id=$1 RETURNING id`, [d._id, perfil, pageId, igId, phoneId, unidade, !!d.ativo, wabaId]);
      await q('UPDATE conversas SET conexao = $2 WHERE conexao_id = $1', [d._id, perfil]);
    } else {
      r = await um(`INSERT INTO conexoes (perfil, canal, page_id, instagram_id, phone_id, unidade, ativo, waba_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [perfil, canal, pageId, igId, phoneId, unidade, !!d.ativo, wabaId]);
    }
    if (d.token) await q(`UPDATE conexoes SET token = $2 WHERE id = $1`, [r.id, String(d.token).trim()]);
    await testarConexao(r.id);
    return lerConexao(r.id);
  },
  // Coexistência: dados públicos para abrir o cadastro incorporado da Meta no navegador.
  async cadastroIncorporado(d, eu) {
    exigirAdmin(eu);
    return coexistencia.configuracao();
  },
  // Fim do cadastro incorporado: troca o código pelo token, assina o webhook na WABA,
  // grava (ou atualiza) o número e pede à Meta os contatos e o histórico do celular.
  async concluirCadastroIncorporado(d, eu) {
    exigirAdmin(eu);
    const cfgES = coexistencia.configuracao();
    if (!cfgES.pronto) throw erroHttp(400, 'Faltam variáveis no Railway: ' + cfgES.faltando.join(', ') + '.');
    const phoneId = DIGITOS(d.phoneId), wabaId = DIGITOS(d.wabaId), code = String(d.code || '').trim();
    if (!code) throw erroHttp(400, 'A Meta não devolveu o código do cadastro. Tente de novo.');
    if (!phoneId || !wabaId) throw erroHttp(400, 'A Meta não informou o número e a conta (WABA). Conclua todas as etapas da janela da Meta.');
    let token;
    try { token = await coexistencia.trocarCodigo(code); } catch (e) { throw erroHttp(502, 'A Meta recusou o código: ' + e.message); }
    const avisos = [];
    try { await coexistencia.assinarWaba(wabaId, token); } catch (e) { avisos.push('Webhook da conta: ' + e.message); }
    const cfg = await core.lerConfig();
    const unidade = cfg.unidades.includes(d.unidade) ? d.unidade : '';
    let perfil = String(d.perfil || '').trim().slice(0, 60);
    const existente = await um("SELECT id, perfil FROM conexoes WHERE canal = 'whatsapp' AND phone_id = $1", [phoneId]);
    if (!perfil) perfil = existente ? existente.perfil : 'WhatsApp ' + phoneId.slice(-4);
    if (perfil.length < 2) throw erroHttp(400, 'Dê um nome ao número, por exemplo "WhatsApp Lapa".');
    if (await um('SELECT 1 FROM conexoes WHERE lower(perfil) = lower($1) AND id <> $2', [perfil, existente ? existente.id : 0])) perfil += ' (' + phoneId.slice(-4) + ')';
    let id;
    if (existente) {
      id = existente.id;
      await q(`UPDATE conexoes SET perfil=$2, waba_id=$3, token=$4, unidade=$5, ativo=true, coexistencia=true WHERE id=$1`, [id, perfil, wabaId, token, unidade]);
      await q('UPDATE conversas SET conexao = $2 WHERE conexao_id = $1', [id, perfil]);
    } else {
      id = (await um(`INSERT INTO conexoes (perfil, canal, phone_id, waba_id, token, unidade, ativo, coexistencia)
                      VALUES ($1,'whatsapp',$2,$3,$4,$5,true,true) RETURNING id`, [perfil, phoneId, wabaId, token, unidade])).id;
    }
    const errosSinc = await coexistencia.pedirSincronizacao(phoneId, token);
    if (errosSinc.length < 2) await q('UPDATE conexoes SET sincronizado_em = now() WHERE id = $1', [id]);
    await testarConexao(id);
    return Object.assign(await lerConexao(id), { avisos: avisos.concat(errosSinc) });
  },
  // Repete o pedido de contatos e histórico (a Meta só aceita nas primeiras 24 horas após a conexão).
  async sincronizarCelular(d, eu) {
    exigirAdmin(eu);
    const c = await um("SELECT id, phone_id, token FROM conexoes WHERE id = $1 AND canal = 'whatsapp'", [Number(d.id)]);
    if (!c) throw erroHttp(404, 'Conexão não encontrada.');
    const token = c.token || process.env.WHATSAPP_TOKEN;
    if (!c.phone_id || !token) throw erroHttp(400, 'Este número não tem Phone Number ID ou token.');
    const erros = await coexistencia.pedirSincronizacao(c.phone_id, token);
    if (erros.length === 2) throw erroHttp(502, erros.join(' · '));
    await q('UPDATE conexoes SET sincronizado_em = now() WHERE id = $1', [c.id]);
    return Object.assign(await lerConexao(c.id), { avisos: erros });
  },
  async testarConexao(d, eu) {
    exigirAdmin(eu);
    await testarConexao(Number(d.id));
    return lerConexao(d.id);
  },

  async alterarSenha(d, eu) {
    const a = await um('SELECT senha_hash FROM atendentes WHERE id = $1', [eu._id]);
    if (!auth.conferirSenha(d.atual || '', a.senha_hash)) throw erroHttp(400, 'Senha atual incorreta.');
    if (String(d.nova || '').length < 8) throw erroHttp(400, 'A nova senha precisa ter ao menos 8 caracteres.');
    await q('UPDATE atendentes SET senha_hash = $2 WHERE id = $1', [eu._id, auth.hashSenha(d.nova)]);
    return true;
  },

  // ----- Administração -----
  async salvarConfig(d, eu) {
    exigirAdmin(eu);
    if (d.horarios) {
      const cfg = await core.lerConfig();
      const H = horarios.normalizar(d.horarios, d.unidades || cfg.unidades);
      for (const [u, dias] of Object.entries(H.unidades)) {
        for (const [dia, x] of Object.entries(dias)) {
          if (x.aberto && x.inicio >= x.fim) throw erroHttp(400, u + ' · ' + dia + ': o horário de início precisa ser antes do fim.');
        }
      }
      if (!String(H.mensagemFora || '').trim()) throw erroHttp(400, 'Escreva a mensagem de fora do horário.');
      d.horarios = H;
    }
    return core.salvarConfig(d);
  },

  // Horários de atendimento de cada unidade e se ela está aberta agora (fuso de São Paulo).
  // ---------- Biblioteca de modelos (supervisor e administrador) ----------
  async modelos(d, eu) {
    exigirGestao(eu);
    const conexoes = await conexoesWhatsDe(eu);
    const lista = conexoes.length ? await varios(`SELECT ${modelos.COL_MODELO} FROM modelos m JOIN conexoes c ON c.id = m.conexao_id
      WHERE m.conexao_id = ANY($1) ORDER BY m.categoria, m.assunto, m.nome`, [conexoes.map(c => c._id)]) : [];
    return { modelos: lista, conexoes, categorias: modelos.CATEGORIAS, status: modelos.STATUS };
  },

  async salvarModelo(d, eu) {
    exigirGestao(eu);
    const v = modelos.validar(d);
    let conexaoId = Number(d.conexaoId);
    if (d._id) {
      const atual = await modeloPermitido(eu, d._id);
      if (!['RASCUNHO', 'REJECTED'].includes(atual.status)) throw erroHttp(400, 'Modelo já enviado à Meta não pode ser editado. Crie um novo modelo.');
      conexaoId = atual.conexaoId;
      if (atual.metaId && v.nome !== atual.nome) throw erroHttp(400, 'O nome de um modelo já enviado à Meta não pode mudar.');
    }
    if (!(await conexoesWhatsDe(eu)).some(c => c._id === conexaoId)) throw erroHttp(400, 'Escolha o número de WhatsApp do modelo.');
    if (await um('SELECT 1 FROM modelos WHERE conexao_id = $1 AND nome = $2 AND idioma = $3 AND id <> $4', [conexaoId, v.nome, v.idioma, Number(d._id) || 0]))
      throw erroHttp(400, 'Já existe um modelo com esse nome neste número.');
    const p = [conexaoId, v.nome, v.idioma, v.categoria, v.assunto, v.corpo, v.rodape, v.exemplos];
    const r = d._id
      ? await um(`UPDATE modelos SET conexao_id=$1, nome=$2, idioma=$3, categoria=$4, assunto=$5, corpo=$6, rodape=$7, exemplos=$8, atualizado_em=now() WHERE id=$9 RETURNING id`, [...p, d._id])
      : await um(`INSERT INTO modelos (conexao_id, nome, idioma, categoria, assunto, corpo, rodape, exemplos, criado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [...p, eu.nome]);
    return modeloPermitido(eu, r.id);
  },

  async enviarModeloAprovacao(d, eu) {
    exigirGestao(eu);
    await modeloPermitido(eu, d.id);
    await modelos.enviarParaAprovacao(Number(d.id));
    return modeloPermitido(eu, d.id);
  },

  async sincronizarModelos(d, eu) {
    exigirGestao(eu);
    const cxs = (await conexoesWhatsDe(eu)).filter(c => !d.conexaoId || c._id === Number(d.conexaoId));
    if (!cxs.length) throw erroHttp(400, 'Nenhum número de WhatsApp disponível.');
    let total = 0; const erros = [];
    for (const c of cxs) {
      try { total += await modelos.sincronizar(c._id); } catch (e) { erros.push(c.perfil + ': ' + e.message); }
    }
    if (erros.length && !total) throw erroHttp(400, erros.join(' | '));
    return { total, erros };
  },

  async excluirModelo(d, eu) {
    exigirGestao(eu);
    await modeloPermitido(eu, d.id);
    await modelos.excluir(Number(d.id));
    return true;
  },

  // Envia um modelo aprovado: numa conversa (mesmo finalizada) ou para um número novo.
  async enviarModelo(d, eu) {
    exigirGestao(eu);
    const m = await modeloPermitido(eu, d.modeloId);
    if (m.status !== 'APPROVED') throw erroHttp(400, 'Só modelos aprovados pela Meta podem ser enviados.');
    const valores = (Array.isArray(d.valores) ? d.valores : []).map(x => String(x || '').trim());
    const nVars = modelos.variaveis(m.corpo).length;
    if (valores.length < nVars || valores.slice(0, nVars).some(x => !x)) throw erroHttp(400, 'Preencha todas as variáveis do modelo.');
    const vals = valores.slice(0, nVars);
    const cx = await modelos.conexaoWhatsApp(m.conexaoId);
    let conversa, telefone, nova = false;
    if (d.conversaId) {
      conversa = await conversaPermitida(eu, d.conversaId);
      if (conversa.canal !== 'whatsapp') throw erroHttp(400, 'Modelos são só para conversas de WhatsApp.');
      if (conversa.conexaoId && conversa.conexaoId !== m.conexaoId) throw erroHttp(400, 'Este modelo é de outro número. Escolha um modelo do número "' + (conversa.conexao || '') + '".');
      telefone = conversa.externoId;
    } else {
      telefone = DIGITOS(d.telefone);
      if (telefone.length === 10 || telefone.length === 11) telefone = '55' + telefone;
      if (telefone.length < 12 || telefone.length > 15) throw erroHttp(400, 'Informe o celular com DDD, por exemplo (21) 99999-0000.');
    }
    // Primeiro envia; só registra no painel se a Meta aceitar.
    await modelos.enviarModelo(m, cx, telefone, vals);
    if (!conversa || conversa.status === 'finalizada') {
      let cliente = conversa ? { id: conversa.clienteId, nome: conversa.clienteNome }
        : await um(`INSERT INTO clientes (canal, externo_id, nome, telefone) VALUES ('whatsapp', $1, $2, $1)
                    ON CONFLICT (canal, externo_id) DO UPDATE SET nome = COALESCE(NULLIF($2, ''), clientes.nome) RETURNING id, nome`,
                   [telefone, String(d.nome || '').trim().slice(0, 80)]);
      const aberta = conversa ? null : await um(`SELECT ${core.COL_CONVERSA} FROM conversas WHERE cliente_id = $1 AND conexao_id = $2 AND status = ANY($3) ORDER BY id DESC LIMIT 1`,
        [cliente.id, cx.id, core.STATUS_ABERTOS]);
      if (aberta) conversa = aberta;
      else {
        let dep = conversa ? conversa.departamento : (d.departamento || null);
        let unidade = conversa ? conversa.unidade : (cx.unidade || null);
        if (dep) {
          const dd = await um('SELECT unidade FROM departamentos WHERE chave = $1', [dep]);
          const unis = await unidadesDe(eu);
          if (!dd || (unis && !unis.includes(dd.unidade))) throw erroHttp(400, 'Departamento inválido.');
          unidade = dd.unidade;
        }
        conversa = await um(`INSERT INTO conversas (cliente_id, cliente_nome, canal, externo_id, status, unidade, departamento, atendente_id, atendente_nome, conexao_id, conexao)
                    VALUES ($1,$2,'whatsapp',$3,'em_atendimento',$4,$5,$6,$7,$8,$9) RETURNING ${core.COL_CONVERSA}`,
          [cliente.id, cliente.nome || 'Cliente', telefone, unidade, dep, eu._id, eu.nome, cx.id, cx.perfil]);
        nova = true;
      }
    }
    if (!conversa.atendenteId) await q(`UPDATE conversas SET atendente_id = $2, atendente_nome = $3, status = 'em_atendimento', fila_desde = NULL WHERE id = $1`, [conversa._id, eu._id, eu.nome]);
    if (!conversa.conexaoId) await q('UPDATE conversas SET conexao_id = $2, conexao = $3 WHERE id = $1', [conversa._id, cx.id, cx.perfil]);
    await core.registrarMensagem(conversa._id, 'saida', eu.nome, modelos.montarTexto(m, vals));
    await core.registrarMensagem(conversa._id, 'sistema', '', '📋 Modelo "' + m.nome + '" enviado por ' + eu.nome + (nova ? ' (nova conversa)' : '') + '. A conversa continua quando o cliente responder.');
    return { conversaId: conversa._id, nova };
  },

  async horarios(d, eu) {
    const cfg = await core.lerConfig();
    const H = horarios.normalizar(cfg.horarios, cfg.unidades);
    const unis = (await unidadesDe(eu)) || cfg.unidades;
    return {
      horarios: H,
      situacao: unis.map(u => ({ ...horarios.situacao(H, u), texto: horarios.textoHorarios(H, u) })),
      feriadosNacionais: horarios.feriadosNacionais(horarios.agoraSP().ano)
    };
  },

  async salvarAtendente(d, eu) {
    exigirAdmin(eu);
    const email = String(d.email || '').toLowerCase().trim();
    if (!d.nome || !/^\S+@\S+\.\S+$/.test(email)) throw erroHttp(400, 'Informe nome e e-mail válido.');
    const perfil = PERFIS.includes(d.perfil) ? d.perfil : 'atendente';
    if (d._id && Number(d._id) === eu._id && (perfil !== 'admin' || !d.ativo)) throw erroHttp(400, 'Você não pode remover seu próprio acesso de administrador.');
    // As unidades do atendente vêm dos departamentos marcados (cada departamento pertence a uma unidade).
    const deps = lista(d.departamentos);
    const unis = (await varios('SELECT DISTINCT unidade FROM departamentos WHERE chave = ANY($1)', [deps])).map(x => x.unidade);
    const vals = [d.nome.trim(), email, perfil, deps, unis, !!d.ativo];
    let r;
    if (d._id) {
      r = await um(`UPDATE atendentes SET nome=$2, email=$3, perfil=$4, departamentos=$5, unidades=$6, ativo=$7
                    WHERE id=$1 RETURNING ${core.COL_ATENDENTE}`, [d._id, ...vals]);
    } else {
      if (String(d.senha || '').length < 8) throw erroHttp(400, 'Defina uma senha inicial com ao menos 8 caracteres.');
      r = await um(`INSERT INTO atendentes (nome, email, perfil, departamentos, unidades, ativo, senha_hash)
                    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${core.COL_ATENDENTE}`, [...vals, auth.hashSenha(d.senha)]);
    }
    if (d._id && d.senha) {
      if (String(d.senha).length < 8) throw erroHttp(400, 'A senha precisa ter ao menos 8 caracteres.');
      await q('UPDATE atendentes SET senha_hash = $2 WHERE id = $1', [d._id, auth.hashSenha(d.senha)]);
    }
    return r;
  },

  async salvarDepartamento(d, eu) {
    exigirAdmin(eu);
    if (!d.nome) throw erroHttp(400, 'Informe o nome.');
    if (d._id) {
      await q('UPDATE departamentos SET nome=$2, ativo=$3 WHERE id=$1', [d._id, d.nome, !!d.ativo]);
    } else {
      const cfg = await core.lerConfig();
      if (!cfg.unidades.includes(d.unidade)) throw erroHttp(400, 'Escolha a unidade do departamento.');
      const chave = db.slug(d.unidade) + '-' + db.slug(d.nome);
      if (await um('SELECT 1 FROM departamentos WHERE chave = $1', [chave])) throw erroHttp(400, 'Esta unidade já tem um departamento com esse nome.');
      await q('INSERT INTO departamentos (chave, nome, unidade, ativo) VALUES ($1,$2,$3,$4)', [chave, d.nome, d.unidade, !!d.ativo]);
      d._id = (await um('SELECT id FROM departamentos WHERE chave = $1', [chave])).id;
    }
    if (d.descricao != null) await q('UPDATE departamentos SET descricao = $2 WHERE id = $1', [d._id, String(d.descricao).slice(0, 200)]);
    return core.listarDepartamentos(false); // lista completa já em ordem alfabética
  },

  async salvarResposta(d, eu) {
    exigirAdmin(eu);
    if (!d.atalho || !d.texto) throw erroHttp(400, 'Preencha atalho e texto.');
    if (d._id) {
      return um(`UPDATE respostas SET atalho=$2, texto=$3, departamento=$4 WHERE id=$1
                 RETURNING id AS "_id", atalho, texto, departamento`, [d._id, d.atalho, d.texto, d.departamento || '']);
    }
    return um(`INSERT INTO respostas (atalho, texto, departamento) VALUES ($1,$2,$3)
               RETURNING id AS "_id", atalho, texto, departamento`, [d.atalho, d.texto, d.departamento || '']);
  },

  async excluir(d, eu) {
    exigirAdmin(eu);
    const tabelas = { Atendentes: 'atendentes', Departamentos: 'departamentos', Respostas: 'respostas', Conexoes: 'conexoes' };
    const t = tabelas[d.colecao];
    if (!t) throw erroHttp(400, 'Coleção não permitida.');
    if (t === 'atendentes' && Number(d.id) === eu._id) throw erroHttp(400, 'Você não pode excluir o seu próprio usuário.');
    await q(`DELETE FROM ${t} WHERE id = $1`, [d.id]);
    return true;
  }
};

// Telas trazidas do ACM Atende (Visão geral, Conversas, Clientes, Atendentes, Etiquetas).
Object.assign(ACOES, require('./src/telas')({ unidadesDe, gestor, erroHttp, exigirAdmin }));

app.post('/api/acao/:acao', async (req, res) => {
  try {
    const eu = await atendenteLogado(req);
    if (!eu) return res.status(401).json({ erro: 'Sessão expirada. Faça login novamente.' });
    const fn = ACOES[req.params.acao];
    if (!fn) return res.status(404).json({ erro: 'Ação desconhecida.' });
    res.json({ ok: true, dados: await fn(req.body || {}, eu) });
  } catch (e) {
    if (!e.status) console.error('[api]', req.params.acao, e);
    res.status(e.status || 500).json({ erro: e.status ? e.message : 'Erro interno: ' + e.message });
  }
});

// ---------------- Anexos (link público com token) ----------------
app.get('/anexos/:token/:nome?', async (req, res) => {
  const a = await um('SELECT nome, mime, tipo, dados FROM anexos WHERE token = $1', [req.params.token]);
  if (!a) return res.status(404).send('Anexo não encontrado');
  const inline = ['imagem', 'audio', 'video', 'pdf'].includes(a.tipo);
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.nome)}`);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(a.dados);
});

// ---------------- Integração com o Pacto (tarefa agendada) ----------------
function exigirTokenPacto(req, res, next) {
  const ok = pacto.tokenValido(req);
  if (ok === null) return res.status(503).json({ erro: 'Integração com o Pacto desligada: defina PACTO_SYNC_TOKEN (16+ caracteres) no Railway.' });
  if (!ok) return res.status(401).json({ erro: 'Token inválido.' });
  next();
}
app.get('/api/integracao/pacto/pendentes', exigirTokenPacto, async (req, res) => {
  try { res.json(await pacto.pendentes(req.query.dias)); } catch (e) { console.error('[pacto]', e); res.status(500).json({ erro: e.message }); }
});
app.post('/api/integracao/pacto', exigirTokenPacto, async (req, res) => {
  try { res.json({ ok: true, ...(await pacto.receber(req.body || {})) }); } catch (e) { console.error('[pacto]', e); res.status(500).json({ erro: e.message }); }
});

// ---------------- Webhooks da Meta ----------------
function verificarWebhook(req, res) {
  const token = process.env.WEBHOOK_VERIFY_TOKEN;
  if (token && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === token) {
    return res.type('text/plain').send(String(req.query['hub.challenge']));
  }
  res.status(403).send('Token inválido');
}

// Aceita a assinatura de qualquer uma das chaves informadas. Sem META_APP_SECRET nem outra chave, a validação é opcional.
function assinaturaValida(req, ...extras) {
  const segredos = [process.env.META_APP_SECRET, ...extras].map(s => String(s || '').trim()).filter(Boolean);
  if (!segredos.length) return true;
  const sig = Buffer.from(String(req.headers['x-hub-signature-256'] || ''));
  return segredos.some(segredo => {
    const esperado = Buffer.from('sha256=' + crypto.createHmac('sha256', segredo).update(req.rawBody || '').digest('hex'));
    return sig.length === esperado.length && crypto.timingSafeEqual(sig, esperado);
  });
}

app.get('/webhooks/whatsapp', verificarWebhook);
app.get('/webhooks/meta', verificarWebhook);

app.post('/webhooks/whatsapp', async (req, res) => {
  // O WhatsApp pode estar em outro app da Meta, com a sua própria chave secreta.
  if (!assinaturaValida(req, process.env.WHATSAPP_APP_SECRET)) return res.sendStatus(401);
  res.send('EVENT_RECEIVED'); // responde já; a Meta reenvia se demorar
  try {
    for (const entry of req.body.entry || []) {
      for (const change of entry.changes || []) {
        const v = change.value || {};
        // metadata.phone_number_id diz qual número da ACM recebeu a mensagem.
        const phoneId = String((v.metadata && v.metadata.phone_number_id) || '');
        const conexao = phoneId ? await um("SELECT id, perfil, unidade, token FROM conexoes WHERE ativo AND canal = 'whatsapp' AND phone_id = $1", [phoneId]) : null;
        // Coexistência: o que a equipe faz no app do celular também chega aqui.
        if (v.message_echoes) await coexistencia.registrarEcos(v, conexao);
        if (v.history) await coexistencia.importarHistorico(v, conexao);
        if (v.state_sync) await coexistencia.sincronizarContatos(v);
        const nomes = {};
        (v.contacts || []).forEach(c => { nomes[c.wa_id] = c.profile && c.profile.name; });
        for (const m of v.messages || []) {
          let texto = '', anexo = null;
          if (m.type === 'text') texto = m.text.body;
          else if (m.type === 'interactive') texto = (m.interactive.button_reply || m.interactive.list_reply || {}).title || '';
          else if (m.type === 'button') texto = m.button.text || '';
          else if (['image', 'audio', 'video', 'document', 'voice', 'sticker'].includes(m.type)) {
            const midia = m[m.type];
            texto = midia.caption || '';
            anexo = await baixarMidiaWhatsApp(midia.id, midia.filename || (m.type + '-' + m.id), conexao && conexao.token);
          } else texto = '[' + m.type + ']';
          await core.receberMensagem({ canal: 'whatsapp', externoId: m.from, nome: nomes[m.from], texto, anexo, conexao });
        }
      }
    }
  } catch (e) { console.error('[webhook whatsapp]', e); }
});

// A Meta não manda o nome no webhook. Quem já tem nome no cadastro não gera consulta;
// quem não tem é procurado na Meta com o token da Página (ou META_PAGE_TOKEN). Falha = segue sem nome.
async function nomeDoCliente(canal, externoId, conexao) {
  try {
    const cli = await um('SELECT nome FROM clientes WHERE canal = $1 AND externo_id = $2', [canal, String(externoId)]);
    if (cli && !semNome(cli.nome)) return '';
    const token = (conexao && conexao.token) || process.env.META_PAGE_TOKEN;
    return await buscarNomeMeta({ canal, id: externoId, token });
  } catch (e) {
    console.warn('[nome meta]', e.message);
    return '';
  }
}

app.post('/webhooks/meta', async (req, res) => {
  if (!assinaturaValida(req)) return res.sendStatus(401);
  res.send('EVENT_RECEIVED');
  const canal = req.body.object === 'instagram' ? 'instagram' : 'facebook';
  try {
    for (const entry of req.body.entry || []) {
      // entry.id = ID da Página (Messenger) ou da conta do Instagram: diz qual perfil da ACM recebeu.
      const conexao = await um(`SELECT id, perfil, unidade, token FROM conexoes WHERE ativo AND canal = 'meta' AND ${canal === 'instagram' ? 'instagram_id' : 'page_id'} = $1`, [String(entry.id || '')]);
      for (const ev of entry.messaging || []) {
        if (!ev.message || ev.message.is_echo) continue;
        let anexo = null;
        const a = (ev.message.attachments || [])[0];
        if (a && a.payload && a.payload.url) {
          const tipos = { image: 'imagem', audio: 'audio', video: 'video', file: 'documento' };
          anexo = { url: a.payload.url, tipo: tipos[a.type] || 'documento', nome: a.type };
        }
        const nome = await nomeDoCliente(canal, ev.sender.id, conexao);
        await core.receberMensagem({ canal, externoId: ev.sender.id, nome, texto: ev.message.text || '', anexo, conexao });
      }
    }
  } catch (e) { console.error('[webhook meta]', e); }
});

// ---------------- Arquivos do painel ----------------
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: '5m' }));

const PORTA = process.env.PORT || 3000;
db.migrar().then(() => {
  app.listen(PORTA, '0.0.0.0', () => console.log('ACM Atendimento no ar na porta ' + PORTA));
}).catch(e => { console.error('Falha ao preparar o banco:', e); process.exit(1); });
