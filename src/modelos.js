// Biblioteca de modelos do WhatsApp (message templates).
// Depois de 24 horas da última mensagem do cliente, o WhatsApp só aceita mensagens de modelo aprovado pela Meta.
// Os modelos ficam na conta do WhatsApp Business (WABA) de cada número; o painel guarda uma cópia e o status.
const { q, um, varios } = require('./db');

const GRAPH = (process.env.META_GRAPH_URL || 'https://graph.facebook.com') + '/v21.0';
const CATEGORIAS = { MARKETING: 'Marketing', UTILITY: 'Utilidade', AUTHENTICATION: 'Autenticação' };
const STATUS = { RASCUNHO: 'Rascunho', PENDING: 'Em análise', APPROVED: 'Aprovado', REJECTED: 'Rejeitado', PAUSED: 'Pausado', DISABLED: 'Desativado', IN_APPEAL: 'Em recurso' };
const JANELA_MS = 24 * 60 * 60 * 1000;

const COL_MODELO = `m.id AS "_id", m.conexao_id AS "conexaoId", c.perfil AS conexao, c.unidade, m.nome, m.idioma, m.categoria, m.assunto,
  m.corpo, m.rodape, m.exemplos, m.status, m.meta_id AS "metaId", m.motivo, m.criado_por AS "criadoPor", m.atualizado_em AS "atualizadoEm"`;

function erro(status, msg) { const e = new Error(msg); e.status = status; return e; }

// Números das variáveis {{1}}, {{2}}... usadas no texto.
function variaveis(texto) {
  const n = new Set();
  String(texto || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (_, x) => { n.add(Number(x)); return ''; });
  return [...n].sort((a, b) => a - b);
}

// Confere o modelo com as regras da Meta antes de enviar para aprovação.
function validar(d) {
  const nome = String(d.nome || '').trim().toLowerCase();
  if (!/^[a-z0-9_]{1,512}$/.test(nome)) throw erro(400, 'Nome do modelo: use só letras minúsculas, números e _ (ex.: retorno_matricula).');
  const categoria = String(d.categoria || '').toUpperCase();
  if (!['MARKETING', 'UTILITY'].includes(categoria)) throw erro(400, 'Escolha a categoria Marketing ou Utilidade. Modelos de Autenticação (códigos de verificação) não são criados por aqui.');
  const idioma = /^[a-z]{2}(_[A-Z]{2})?$/.test(String(d.idioma || '')) ? d.idioma : 'pt_BR';
  const corpo = String(d.corpo || '').trim();
  if (!corpo) throw erro(400, 'Escreva o texto do modelo.');
  if (corpo.length > 1024) throw erro(400, 'O texto do modelo pode ter no máximo 1024 caracteres.');
  const vs = variaveis(corpo);
  if (vs.some((v, i) => v !== i + 1)) throw erro(400, 'As variáveis precisam ser numeradas em ordem: {{1}}, {{2}}, {{3}}...');
  if (/^\s*\{\{\s*\d+\s*\}\}/.test(corpo) || /\{\{\s*\d+\s*\}\}\s*[.!?]?\s*$/.test(corpo)) throw erro(400, 'A Meta não aceita variável no começo ou no fim do texto. Coloque uma palavra antes e depois.');
  const exemplos = (Array.isArray(d.exemplos) ? d.exemplos : []).map(x => String(x || '').trim()).slice(0, vs.length);
  if (exemplos.length < vs.length || exemplos.some(x => !x)) throw erro(400, 'Dê um exemplo para cada variável (a Meta usa os exemplos para aprovar o modelo).');
  const rodape = String(d.rodape || '').trim();
  if (rodape.length > 60) throw erro(400, 'O rodapé pode ter no máximo 60 caracteres.');
  return { nome, categoria, idioma, corpo, rodape, exemplos, assunto: String(d.assunto || '').trim().slice(0, 40) };
}

// Troca {{1}}, {{2}}... pelos valores (para mostrar a mensagem no painel).
function montarTexto(m, valores) {
  return String(m.corpo || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (_, x) => {
    const v = valores[Number(x) - 1];
    return v === undefined || v === '' ? '{{' + x + '}}' : v;
  }) + (m.rodape ? '\n\n' + m.rodape : '');
}

// ---------- Meta ----------
async function chamarMeta(metodo, caminho, token, corpo) {
  let r;
  try {
    r = await fetch(GRAPH + caminho, {
      method: metodo,
      headers: { Authorization: 'Bearer ' + token, ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: AbortSignal.timeout(15000)
    });
  } catch (e) { throw erro(502, 'Não foi possível falar com a Meta (' + e.message + '). Tente de novo em instantes.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const e = j.error || {};
    throw erro(502, 'A Meta recusou: ' + (e.error_user_msg || e.message || 'HTTP ' + r.status));
  }
  return j;
}

async function conexaoWhatsApp(id) {
  const cx = await um("SELECT id, perfil, unidade, phone_id AS \"phoneId\", waba_id AS \"wabaId\", token FROM conexoes WHERE id = $1 AND canal = 'whatsapp'", [id]);
  if (!cx) throw erro(404, 'Número de WhatsApp não encontrado.');
  cx.token = cx.token || process.env.WHATSAPP_TOKEN || '';
  return cx;
}
function exigirWaba(cx) {
  if (!cx.wabaId) throw erro(400, 'Falta o ID da conta do WhatsApp Business (WABA) do número "' + cx.perfil + '". O administrador cadastra em Conexões → Editar.');
  if (!cx.token) throw erro(400, 'O número "' + cx.perfil + '" não tem token. O administrador cadastra em Conexões.');
}

function componentesMeta(m) {
  const corpo = { type: 'BODY', text: m.corpo };
  if (m.exemplos.length) corpo.example = { body_text: [m.exemplos] };
  const c = [corpo];
  if (m.rodape) c.push({ type: 'FOOTER', text: m.rodape });
  return c;
}

async function enviarParaAprovacao(id) {
  const m = await um('SELECT * FROM modelos WHERE id = $1', [id]);
  if (!m) throw erro(404, 'Modelo não encontrado.');
  if (!['RASCUNHO', 'REJECTED'].includes(m.status)) throw erro(400, 'Este modelo já foi enviado à Meta.');
  const cx = await conexaoWhatsApp(m.conexao_id); exigirWaba(cx);
  // Modelo rejeitado: a Meta pede para editar o existente; rascunho: cria um novo.
  const r = m.meta_id && m.status === 'REJECTED'
    ? await chamarMeta('POST', '/' + m.meta_id, cx.token, { category: m.categoria, components: componentesMeta(m) })
    : await chamarMeta('POST', '/' + cx.wabaId + '/message_templates', cx.token, { name: m.nome, language: m.idioma, category: m.categoria, components: componentesMeta(m) });
  await q(`UPDATE modelos SET status = $2, meta_id = COALESCE(NULLIF($3, ''), meta_id), categoria = COALESCE(NULLIF($4, ''), categoria),
           motivo = '', atualizado_em = now() WHERE id = $1`, [id, r.status || 'PENDING', r.id || '', r.category || '']);
}

// Traz da Meta todos os modelos do número (inclusive os criados no WhatsApp Manager) e atualiza os status.
async function sincronizar(conexaoId) {
  const cx = await conexaoWhatsApp(conexaoId); exigirWaba(cx);
  let caminho = '/' + cx.wabaId + '/message_templates?fields=id,name,status,category,language,components,rejected_reason&limit=100', n = 0;
  for (let pagina = 0; caminho && pagina < 20; pagina++) {
    const r = await chamarMeta('GET', caminho, cx.token);
    for (const t of r.data || []) {
      const comp = t.components || [];
      const body = comp.find(c => c.type === 'BODY') || {}, footer = comp.find(c => c.type === 'FOOTER') || {};
      const ex = (body.example && body.example.body_text && body.example.body_text[0]) || [];
      const motivo = t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : '';
      await q(`INSERT INTO modelos (conexao_id, nome, idioma, categoria, corpo, rodape, exemplos, status, meta_id, motivo, criado_por)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Meta')
               ON CONFLICT (conexao_id, nome, idioma) DO UPDATE SET categoria = $4, corpo = $5, rodape = $6, exemplos = $7,
                 status = $8, meta_id = $9, motivo = $10, atualizado_em = now()`,
        [cx.id, t.name, t.language || 'pt_BR', t.category || 'UTILITY', body.text || '', footer.text || '', ex.map(String), t.status || 'PENDING', String(t.id || ''), motivo]);
      n++;
    }
    caminho = r.paging && r.paging.next ? r.paging.next.replace(/^https?:\/\/[^/]+\/v[\d.]+/, '') : null;
  }
  return n;
}

async function excluir(id) {
  const m = await um('SELECT * FROM modelos WHERE id = $1', [id]);
  if (!m) throw erro(404, 'Modelo não encontrado.');
  if (m.meta_id) {
    const cx = await conexaoWhatsApp(m.conexao_id); exigirWaba(cx);
    await chamarMeta('DELETE', '/' + cx.wabaId + '/message_templates?name=' + encodeURIComponent(m.nome) + '&hsm_id=' + encodeURIComponent(m.meta_id), cx.token);
  }
  await q('DELETE FROM modelos WHERE id = $1', [id]);
}

// Envia o modelo aprovado para o número do cliente.
async function enviarModelo(m, cx, telefone, valores) {
  if (!cx.phoneId || !cx.token) throw erro(400, 'O número "' + cx.perfil + '" não está configurado (Phone Number ID ou token). Veja em Conexões.');
  const template = { name: m.nome, language: { code: m.idioma } };
  if (valores.length) template.components = [{ type: 'body', parameters: valores.map(t => ({ type: 'text', text: t })) }];
  return chamarMeta('POST', '/' + cx.phoneId + '/messages', cx.token, { messaging_product: 'whatsapp', to: telefone, type: 'template', template });
}

// Janela de 24 horas: conta a partir da última mensagem que o cliente mandou.
async function janela(conversa) {
  if (conversa.canal !== 'whatsapp') return { aplica: false, aberta: true };
  const r = await um(`SELECT max(data) AS ultima FROM mensagens WHERE direcao = 'entrada' AND conversa_id IN
                        (SELECT id FROM conversas WHERE cliente_id = $1 AND conexao_id IS NOT DISTINCT FROM $2)`,
    [conversa.clienteId, conversa.conexaoId]);
  const ultima = r && r.ultima ? new Date(r.ultima) : null;
  return { aplica: true, aberta: !!ultima && Date.now() - ultima.getTime() < JANELA_MS, ultimaEntrada: ultima, fechaEm: ultima ? new Date(ultima.getTime() + JANELA_MS) : null };
}

module.exports = { CATEGORIAS, STATUS, COL_MODELO, variaveis, validar, montarTexto, enviarParaAprovacao, sincronizar, excluir, enviarModelo, janela, conexaoWhatsApp };
