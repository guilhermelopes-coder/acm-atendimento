// Conferência no Pacto: o e-mail que o cliente informou ao robô é procurado no Pacto (ACM - RJ)
// e as vendas de planos são ligadas a ele, para saber se fechou contrato depois do contato.
//
// O painel não consulta o Pacto sozinho: uma tarefa agendada (Claude, com o conector do Pacto)
// pega os pendentes em GET /api/integracao/pacto/pendentes e devolve o resultado em
// POST /api/integracao/pacto. As duas rotas exigem "Authorization: Bearer <PACTO_SYNC_TOKEN>".
const crypto = require('crypto');
const { q, um, varios } = require('./db');

const FUSO = 'America/Sao_Paulo';
const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Nome sem acento, em maiúsculas e com espaços simples (o Pacto grava assim).
const normNome = n => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const so = v => String(v == null ? '' : v).replace(/\D/g, '');
// Aceita 22/12/2026 ou 2026-12-22.
function data(v) {
  const t = String(v || '').trim();
  let m = t.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function tokenValido(req) {
  const esperado = String(process.env.PACTO_SYNC_TOKEN || '').trim();
  if (esperado.length < 16) return null; // integração desligada
  const veio = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  const a = Buffer.from(veio), b = Buffer.from(esperado);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Clientes com e-mail que entraram em contato nos últimos "dias" e ainda não têm compra ligada a eles.
async function pendentes(dias) {
  const d = Math.min(Math.max(Number(dias) || 120, 1), 365);
  const lista = await varios(`
    WITH contato AS (SELECT cliente_id, min(iniciada_em) AS em FROM conversas WHERE origem <> 'historico' GROUP BY cliente_id)
    SELECT cl.id, lower(cl.email) AS email, cl.nome, cl.telefone, cl.pacto_status AS "pactoStatus", cl.pacto_matricula AS matricula,
           to_char(ct.em AT TIME ZONE '${FUSO}', 'YYYY-MM-DD"T"HH24:MI') AS "primeiroContato",
           (SELECT unidade FROM conversas WHERE cliente_id = cl.id AND unidade IS NOT NULL ORDER BY iniciada_em DESC LIMIT 1) AS unidade
    FROM clientes cl JOIN contato ct ON ct.cliente_id = cl.id
    WHERE cl.email <> '' AND ct.em >= now() - make_interval(days => $1)
      AND NOT EXISTS (SELECT 1 FROM pacto_vendas v WHERE v.data >= (ct.em AT TIME ZONE '${FUSO}')::date
                      AND ((cl.pacto_matricula <> '' AND v.matricula = cl.pacto_matricula) OR (cl.pacto_nome <> '' AND v.nome = cl.pacto_nome)))
    ORDER BY ct.em`, [d]);
  const ultimas = await varios(`SELECT unidade, to_char(max(data), 'YYYY-MM-DD') AS "ultimaVenda", max(recebido_em) AS "recebidoEm" FROM pacto_vendas GROUP BY unidade`);
  return { dias: d, total: lista.length, pendentes: lista.filter(x => EMAIL_OK.test(x.email)), vendasRecebidas: ultimas };
}

// Resultado da conferência: alunos achados pelo e-mail, e-mails não achados e vendas de planos.
async function receber(b) {
  const r = { alunos: 0, naoEncontrados: 0, vendas: 0, ignorados: 0 };
  for (const a of (Array.isArray(b.alunos) ? b.alunos : []).slice(0, 5000)) {
    const email = String(a.email || '').trim().toLowerCase();
    if (!EMAIL_OK.test(email)) { r.ignorados++; continue; }
    const x = await q(`UPDATE clientes SET pacto_status = 'encontrado', pacto_matricula = $2, pacto_nome = $3, pacto_unidade = $4,
                         pacto_cadastro = $5, pacto_verificado_em = now() WHERE lower(email) = $1`,
      [email, so(a.matricula), normNome(a.nome), String(a.unidade || '').slice(0, 40), data(a.cadastro)]);
    r.alunos += x.rowCount;
  }
  for (const e of (Array.isArray(b.naoEncontrados) ? b.naoEncontrados : []).slice(0, 5000)) {
    const email = String(e || '').trim().toLowerCase();
    if (!EMAIL_OK.test(email)) { r.ignorados++; continue; }
    const x = await q(`UPDATE clientes SET pacto_status = 'nao_encontrado', pacto_verificado_em = now()
                       WHERE lower(email) = $1 AND pacto_status <> 'encontrado'`, [email]);
    r.naoEncontrados += x.rowCount;
  }
  for (const v of (Array.isArray(b.vendas) ? b.vendas : []).slice(0, 20000)) {
    const dt = data(v.data || v.dataVenda);
    if (!dt || (!so(v.matricula) && !normNome(v.nome))) { r.ignorados++; continue; }
    const x = await q(`INSERT INTO pacto_vendas (unidade, contrato, matricula, nome, plano, tipo, data, valor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
                       ON CONFLICT (unidade, contrato, matricula, plano, data) DO NOTHING`,
      [String(v.unidade || '').slice(0, 40), String(v.contrato || '').slice(0, 40), so(v.matricula), normNome(v.nome),
       String(v.plano || '').slice(0, 160), String(v.tipo || v.tipoVenda || '').slice(0, 40), dt, Number.isFinite(Number(v.valor)) ? Number(v.valor) : null]);
    r.vendas += x.rowCount;
  }
  return r;
}

// Funil da Visão geral: contatos do período -> com e-mail -> encontrados no Pacto -> fecharam contrato.
// "Fechou" = venda de plano no Pacto na data do primeiro contato ou depois.
async function funil(dias, unidades) {
  const p = [dias - 1];
  let filtroUni = '';
  if (unidades) { p.push(unidades); filtroUni = `AND EXISTS (SELECT 1 FROM conversas cu WHERE cu.cliente_id = cl.id AND (cu.unidade IS NULL OR cu.unidade = ANY($${p.length})))`; }
  const linhas = await varios(`
    WITH contato AS (SELECT cliente_id, min(iniciada_em) AS em FROM conversas WHERE origem <> 'historico' GROUP BY cliente_id)
    SELECT cl.id, cl.nome, cl.email, cl.canal, cl.pacto_status AS "pactoStatus", cl.pacto_unidade AS "pactoUnidade",
           ct.em AS "contatoEm", to_char(v.data, 'YYYY-MM-DD') AS "compraEm", v.plano, v.tipo, v.unidade AS "unidadeCompra",
           (SELECT unidade FROM conversas WHERE cliente_id = cl.id AND unidade IS NOT NULL ORDER BY iniciada_em DESC LIMIT 1) AS unidade
    FROM clientes cl JOIN contato ct ON ct.cliente_id = cl.id
    LEFT JOIN LATERAL (SELECT data, plano, tipo, unidade FROM pacto_vendas v
                       WHERE v.data >= (ct.em AT TIME ZONE '${FUSO}')::date
                         AND ((cl.pacto_matricula <> '' AND v.matricula = cl.pacto_matricula) OR (cl.pacto_nome <> '' AND v.nome = cl.pacto_nome))
                       ORDER BY v.data LIMIT 1) v ON true
    WHERE ct.em >= (date_trunc('day', now() AT TIME ZONE '${FUSO}') - make_interval(days => $1)) AT TIME ZONE '${FUSO}' ${filtroUni}
    ORDER BY ct.em DESC`, p);
  const comEmail = linhas.filter(x => EMAIL_OK.test(x.email || ''));
  const fecharam = comEmail.filter(x => x.compraEm);
  const encontrados = comEmail.filter(x => x.pactoStatus === 'encontrado' || x.compraEm);
  const diasAte = x => Math.max(0, Math.round((new Date(x.compraEm + 'T12:00:00-03:00') - new Date(x.contatoEm)) / 864e5));
  const media = fecharam.length ? Math.round(10 * fecharam.reduce((a, x) => a + diasAte(x), 0) / fecharam.length) / 10 : null;
  const ult = await um(`SELECT max(recebido_em) AS em FROM pacto_vendas`);
  const ultVer = await um(`SELECT max(pacto_verificado_em) AS em FROM clientes`);
  const situacao = x => (x.compraEm ? 'fechou' : x.pactoStatus === 'encontrado' ? 'aluno_sem_compra' : x.pactoStatus === 'nao_encontrado' ? 'nao_encontrado' : 'aguardando');
  return {
    contatos: linhas.length,
    comEmail: comEmail.length,
    semEmail: linhas.length - comEmail.length,
    encontrados: encontrados.length,
    fecharam: fecharam.length,
    naoFecharam: comEmail.length - fecharam.length,
    naoEncontrados: comEmail.filter(x => !x.compraEm && x.pactoStatus === 'nao_encontrado').length,
    alunoSemCompra: comEmail.filter(x => !x.compraEm && x.pactoStatus === 'encontrado').length,
    aguardando: comEmail.filter(x => !x.compraEm && !x.pactoStatus).length,
    taxaPct: comEmail.length ? Math.round(1000 * fecharam.length / comEmail.length) / 10 : null,
    diasMedio: media,
    ultimaSincronizacao: [ult && ult.em, ultVer && ultVer.em].filter(Boolean).sort().pop() || null,
    integracaoLigada: String(process.env.PACTO_SYNC_TOKEN || '').trim().length >= 16,
    lista: comEmail.slice(0, 300).map(x => ({
      nome: x.nome, email: x.email, canal: x.canal, unidade: x.unidade, contatoEm: x.contatoEm,
      compraEm: x.compraEm, plano: x.plano, tipo: x.tipo, dias: x.compraEm ? diasAte(x) : null,
      situacao: situacao(x)
    }))
  };
}

module.exports = { tokenValido, pendentes, receber, funil, normNome };
