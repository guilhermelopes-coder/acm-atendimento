// Ações das telas trazidas do ACM Atende: Visão geral, Conversas, Clientes, Atendentes,
// Etiquetas e Observações internas. Só leem os dados que já existem e gravam nas colunas
// e tabelas novas (etiquetas, observações, cadastro do cliente). Webhooks e envio não mudam.
const { q, um, varios } = require('./db');
const core = require('./core');

const FUSO = 'America/Sao_Paulo';
const ROTULO_CANAL = { whatsapp: 'WhatsApp', facebook: 'Facebook', instagram: 'Instagram' };
const COR = /^#[0-9a-fA-F]{6}$/;
const AUTOMATICOS = ['Robô', 'Sistema'];

module.exports = function ({ unidadesDe, gestor, erroHttp, exigirAdmin }) {
  // Monta "WHERE" com os parâmetros na ordem certa ($1, $2...).
  function filtro() {
    const cond = [], p = [];
    return {
      cond, p,
      add(sql, v) { p.push(v); cond.push(sql.replace(/\?/g, '$' + p.length)); },
      onde(extra) { const c = cond.concat(extra || []); return c.length ? 'WHERE ' + c.join(' AND ') : ''; }
    };
  }
  // Atendente e supervisor só veem as suas unidades (e conversas que ainda escolhem a unidade).
  async function limitarUnidades(f, eu, col) {
    const unis = await unidadesDe(eu);
    if (unis) f.add(`(${col || 'unidade'} IS NULL OR ${col || 'unidade'} = '' OR ${col || 'unidade'} = ANY(?))`, unis);
    return unis;
  }
  async function conversaPermitida(eu, id) {
    const c = await core.conversaPorId(Number(id));
    if (!c) throw erroHttp(404, 'Conversa não encontrada.');
    const unis = await unidadesDe(eu);
    if (unis && c.unidade && !unis.includes(c.unidade)) throw erroHttp(403, 'Esta conversa é de outra unidade.');
    return c;
  }
  const exigirGestor = eu => { if (!gestor(eu)) throw erroHttp(403, 'Apenas supervisores e administradores podem fazer isso.'); };
  const num = v => (v == null ? null : Math.round(Number(v)));

  const acoes = {
    // ---------- Visão geral (indicadores e gráficos) ----------
    async painel(d, eu) {
      const dias = [1, 7, 30, 90].includes(Number(d.dias)) ? Number(d.dias) : 30;
      const f = filtro();
      f.add(`iniciada_em >= (date_trunc('day', now() AT TIME ZONE '${FUSO}') - make_interval(days => ?)) AT TIME ZONE '${FUSO}'`, dias - 1);
      if (d.departamento) f.add('departamento = ?', String(d.departamento));
      if (d.canal) f.add('canal = ?', String(d.canal));
      await limitarUnidades(f, eu);
      const onde = f.onde(), p = f.p;
      // "agora" (fila, em atendimento...) não depende do período, só dos outros filtros
      const g = filtro();
      if (d.departamento) g.add('departamento = ?', String(d.departamento));
      if (d.canal) g.add('canal = ?', String(d.canal));
      await limitarUnidades(g, eu);
      const hojeSql = `(now() AT TIME ZONE '${FUSO}')::date`;

      const [agora, periodo, diario, porCanal, porAtendente, porDep, porHora, notas, primeira] = await Promise.all([
        um(`SELECT
              count(*) FILTER (WHERE (iniciada_em AT TIME ZONE '${FUSO}')::date = ${hojeSql})::int AS hoje,
              count(*) FILTER (WHERE status = 'em_atendimento')::int AS "emAtendimento",
              count(*) FILTER (WHERE status = 'fila')::int AS fila,
              count(*) FILTER (WHERE status IN ('menu_unidade','menu_departamento'))::int AS "noMenu",
              count(*) FILTER (WHERE finalizada_em IS NOT NULL AND (finalizada_em AT TIME ZONE '${FUSO}')::date = ${hojeSql})::int AS "finalizadosHoje"
            FROM conversas ${g.onde()}`, g.p),
        um(`SELECT count(*)::int AS total,
              count(*) FILTER (WHERE finalizada_em IS NOT NULL)::int AS finalizados,
              avg(EXTRACT(EPOCH FROM (finalizada_em - iniciada_em)) / 60) FILTER (WHERE finalizada_em IS NOT NULL) AS "resolucaoMin",
              count(nota)::int AS avaliacoes,
              count(*) FILTER (WHERE nota >= 4)::int AS satisfeitos,
              avg(nota) AS "notaMedia"
            FROM conversas ${onde}`, p),
        varios(`SELECT to_char((iniciada_em AT TIME ZONE '${FUSO}')::date, 'YYYY-MM-DD') AS data, count(*)::int AS abertos,
              count(*) FILTER (WHERE finalizada_em IS NOT NULL)::int AS finalizados
            FROM conversas ${onde} GROUP BY 1 ORDER BY 1`, p),
        varios(`SELECT canal, count(*)::int AS total FROM conversas ${onde} GROUP BY 1 ORDER BY 2 DESC`, p),
        varios(`SELECT atendente_nome AS atendente, count(*)::int AS total,
              count(*) FILTER (WHERE finalizada_em IS NOT NULL)::int AS finalizados
            FROM conversas ${f.onde(["atendente_nome IS NOT NULL", "atendente_nome <> ''"])} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`, p),
        varios(`SELECT departamento, count(*)::int AS total FROM conversas ${f.onde(["departamento IS NOT NULL", "departamento <> ''"])} GROUP BY 1 ORDER BY 2 DESC`, p),
        varios(`SELECT EXTRACT(HOUR FROM iniciada_em AT TIME ZONE '${FUSO}')::int AS hora, count(*)::int AS total FROM conversas ${onde} GROUP BY 1 ORDER BY 1`, p),
        varios(`SELECT nota, count(*)::int AS total FROM conversas ${f.onde(['nota IS NOT NULL'])} GROUP BY 1 ORDER BY 1`, p),
        // 1ª resposta: do início da conversa até a primeira mensagem escrita por uma pessoa da equipe
        um(`SELECT avg(EXTRACT(EPOCH FROM (m.primeira - c.iniciada_em)) / 60) AS min FROM conversas c
            JOIN LATERAL (SELECT min(data) AS primeira FROM mensagens
                          WHERE conversa_id = c.id AND direcao = 'saida' AND autor <> ALL($${p.length + 1})) m ON m.primeira IS NOT NULL
            ${onde.replace(/\b(iniciada_em|departamento|canal|unidade)\b/g, 'c.$1')}`, p.concat([AUTOMATICOS]))
      ]);

      // Preenche os dias sem conversas para a linha do gráfico não "pular" datas.
      const mapa = Object.fromEntries(diario.map(x => [x.data, x]));
      const serie = [];
      const hoje = new Date(new Date().toLocaleString('en-US', { timeZone: FUSO }));
      for (let i = dias - 1; i >= 0; i--) {
        const dt = new Date(hoje); dt.setDate(hoje.getDate() - i);
        const k = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
        serie.push(mapa[k] || { data: k, abertos: 0, finalizados: 0 });
      }
      const horas = Array.from({ length: 24 }, (_, h) => ({ hora: h, total: (porHora.find(x => x.hora === h) || {}).total || 0 }));
      const nomesDep = Object.fromEntries((await core.listarDepartamentos(false)).map(x => [x.chave, x.nome + (x.unidade ? ' · ' + x.unidade : '')]));
      return {
        dias,
        cards: {
          hoje: agora.hoje, emAtendimento: agora.emAtendimento, fila: agora.fila, noMenu: agora.noMenu,
          finalizadosHoje: agora.finalizadosHoje, finalizadosPeriodo: periodo.finalizados, totalPeriodo: periodo.total,
          primeiraRespostaMin: num(primeira && primeira.min), resolucaoMin: num(periodo.resolucaoMin),
          avaliacoes: periodo.avaliacoes,
          satisfacaoPct: periodo.avaliacoes ? Math.round(1000 * periodo.satisfeitos / periodo.avaliacoes) / 10 : null,
          notaMedia: periodo.notaMedia == null ? null : Math.round(Number(periodo.notaMedia) * 100) / 100
        },
        diario: serie,
        porCanal: porCanal.map(x => ({ ...x, rotulo: ROTULO_CANAL[x.canal] || x.canal })),
        porAtendente, porHora: horas,
        porDepartamento: porDep.map(x => ({ ...x, rotulo: nomesDep[x.departamento] || x.departamento })),
        satisfacao: [1, 2, 3, 4, 5].map(n => ({ nota: n, total: (notas.find(x => x.nota === n) || {}).total || 0 }))
      };
    },

    // ---------- Funil de contratos (e-mail conferido no Pacto) ----------
    async funilPacto(d, eu) {
      exigirGestor(eu);
      const dias = [1, 7, 30, 90].includes(Number(d.dias)) ? Number(d.dias) : 30;
      return require('./pacto').funil(dias, await unidadesDe(eu));
    },

    // ---------- Conversas (todas, com filtros) ----------
    async buscarConversas(d, eu) {
      const f = filtro();
      if (d.status === 'abertas') f.add('status = ANY(?)', core.STATUS_ABERTOS);
      else if (d.status) f.add('status = ?', String(d.status));
      if (d.canal) f.add('canal = ?', String(d.canal));
      if (d.departamento) f.add('departamento = ?', String(d.departamento));
      if (d.unidade) f.add('unidade = ?', String(d.unidade));
      if (d.atendenteId) f.add('atendente_id = ?', Number(d.atendenteId));
      if (d.etiqueta) f.add('? = ANY(etiquetas)', Number(d.etiqueta));
      if (d.clienteId) f.add('cliente_id = ?', Number(d.clienteId));
      if (d.q) f.add("(cliente_nome ILIKE ? OR externo_id ILIKE ? OR coalesce(ultima_mensagem,'') ILIKE ? OR conexao ILIKE ?)", '%' + String(d.q).trim() + '%');
      await limitarUnidades(f, eu);
      return varios(`SELECT ${core.COL_CONVERSA} FROM conversas ${f.onde()} ORDER BY atualizada_em DESC LIMIT 500`, f.p);
    },

    // ---------- Clientes ----------
    async clientes(d, eu) {
      const f = filtro();
      if (d.canal) f.add('cl.canal = ?', String(d.canal));
      if (d.q) f.add("(cl.nome ILIKE ? OR cl.externo_id ILIKE ? OR cl.email ILIKE ? OR coalesce(cl.telefone,'') ILIKE ?)", '%' + String(d.q).trim() + '%');
      const unis = await unidadesDe(eu);
      if (unis) f.add(`EXISTS (SELECT 1 FROM conversas c WHERE c.cliente_id = cl.id AND (c.unidade IS NULL OR c.unidade = '' OR c.unidade = ANY(?)))`, unis);
      const pagina = Math.max(0, Number(d.pagina) || 0);
      const total = (await um(`SELECT count(*)::int AS n FROM clientes cl ${f.onde()}`, f.p)).n;
      const itens = await varios(`SELECT cl.id AS "_id", cl.canal, cl.externo_id AS "externoId", cl.nome, cl.telefone, cl.email, cl.categoria,
          cl.criado_em AS "criadoEm", x.n AS conversas, x.ultima AS "ultimoContato", x.primeira AS "primeiroContato"
        FROM clientes cl
        LEFT JOIN LATERAL (SELECT count(*)::int AS n, max(atualizada_em) AS ultima, min(iniciada_em) AS primeira FROM conversas WHERE cliente_id = cl.id) x ON true
        ${f.onde()} ORDER BY x.ultima DESC NULLS LAST, cl.id DESC LIMIT 50 OFFSET ${pagina * 50}`, f.p);
      return { total, pagina, itens };
    },

    async cliente(d, eu) {
      const cl = await um(`SELECT id AS "_id", canal, externo_id AS "externoId", nome, telefone, email, categoria, observacoes,
          consentimento_lgpd AS "consentimentoLgpd", criado_em AS "criadoEm" FROM clientes WHERE id = $1`, [Number(d.id)]);
      if (!cl) throw erroHttp(404, 'Cliente não encontrado.');
      const f = filtro();
      f.add('cliente_id = ?', cl._id);
      const unis = await limitarUnidades(f, eu);
      cl.conversas = await varios(`SELECT ${core.COL_CONVERSA} FROM conversas ${f.onde()} ORDER BY iniciada_em DESC LIMIT 100`, f.p);
      if (unis && !cl.conversas.length) throw erroHttp(403, 'Este cliente só falou com outra unidade.');
      return cl;
    },

    async salvarCliente(d, eu) {
      const atual = await acoes.cliente({ id: d._id }, eu); // confere a permissão
      const nome = String(d.nome || '').trim().slice(0, 120);
      const email = String(d.email || '').trim().toLowerCase().slice(0, 160);
      if (email && !/^\S+@\S+\.\S+$/.test(email)) throw erroHttp(400, 'E-mail inválido.');
      await q(`UPDATE clientes SET nome = $2, email = $3, categoria = $4, observacoes = $5, consentimento_lgpd = $6 WHERE id = $1`,
        [atual._id, nome || atual.nome, email, String(d.categoria || '').trim().slice(0, 60), String(d.observacoes || '').slice(0, 4000), !!d.consentimentoLgpd]);
      // O nome corrigido também aparece nas conversas desse cliente.
      if (nome && nome !== atual.nome) await q('UPDATE conversas SET cliente_nome = $2 WHERE cliente_id = $1', [atual._id, nome]);
      return acoes.cliente({ id: atual._id }, eu);
    },

    // ---------- Atendentes (carga e produtividade de hoje) ----------
    async equipe(d, eu) {
      exigirGestor(eu);
      const unis = await unidadesDe(eu);
      const ats = await varios(`SELECT ${core.COL_ATENDENTE}, foto FROM atendentes WHERE ativo ORDER BY nome`);
      const hoje = `(now() AT TIME ZONE '${FUSO}')::date`;
      const est = await varios(`SELECT c.atendente_id AS id,
          count(*) FILTER (WHERE c.status IN ('em_atendimento'))::int AS abertas,
          count(*) FILTER (WHERE (c.iniciada_em AT TIME ZONE '${FUSO}')::date = ${hoje} OR (c.atualizada_em AT TIME ZONE '${FUSO}')::date = ${hoje})::int AS hoje,
          count(*) FILTER (WHERE c.finalizada_em IS NOT NULL AND (c.finalizada_em AT TIME ZONE '${FUSO}')::date = ${hoje})::int AS "finalizadosHoje",
          avg(c.nota) FILTER (WHERE c.nota IS NOT NULL) AS "notaMedia"
        FROM conversas c WHERE c.atendente_id IS NOT NULL GROUP BY 1`);
      const porId = Object.fromEntries(est.map(x => [x.id, x]));
      return ats
        .filter(a => !unis || a.unidades.some(u => unis.includes(u)))
        .map(a => {
          const e = porId[a._id] || {};
          return { ...a, abertas: e.abertas || 0, hoje: e.hoje || 0, finalizadosHoje: e.finalizadosHoje || 0,
            notaMedia: e.notaMedia == null ? null : Math.round(Number(e.notaMedia) * 10) / 10 };
        });
    },

    // ---------- Etiquetas e observações internas ----------
    async etiquetas() {
      return varios('SELECT id AS "_id", nome, cor FROM etiquetas ORDER BY nome');
    },
    async salvarEtiqueta(d, eu) {
      exigirGestor(eu);
      const nome = String(d.nome || '').trim().slice(0, 40);
      const cor = COR.test(String(d.cor || '')) ? d.cor : '#25D366';
      if (!nome) throw erroHttp(400, 'Dê um nome à etiqueta.');
      if (d._id) await q('UPDATE etiquetas SET nome = $2, cor = $3 WHERE id = $1', [Number(d._id), nome, cor]);
      else await q('INSERT INTO etiquetas (nome, cor) VALUES ($1, $2)', [nome, cor]);
      return acoes.etiquetas();
    },
    async excluirEtiqueta(d, eu) {
      exigirGestor(eu);
      await q('UPDATE conversas SET etiquetas = array_remove(etiquetas, $1) WHERE $1 = ANY(etiquetas)', [Number(d.id)]);
      await q('DELETE FROM etiquetas WHERE id = $1', [Number(d.id)]);
      return acoes.etiquetas();
    },
    async etiquetarConversa(d, eu) {
      const c = await conversaPermitida(eu, d.conversaId);
      const validas = (await varios('SELECT id FROM etiquetas')).map(x => x.id);
      const ids = [...new Set((Array.isArray(d.etiquetas) ? d.etiquetas : []).map(Number))].filter(i => validas.includes(i));
      await q('UPDATE conversas SET etiquetas = $2 WHERE id = $1', [c._id, ids]);
      return core.conversaPorId(c._id);
    },
    async observacaoConversa(d, eu) {
      const c = await conversaPermitida(eu, d.conversaId);
      await q('UPDATE conversas SET observacoes = $2 WHERE id = $1', [c._id, String(d.texto || '').slice(0, 4000)]);
      return core.conversaPorId(c._id);
    },

    // Descrição do departamento (aparece na tela Departamentos). Só o administrador edita.
    async descricaoDepartamento(d, eu) {
      exigirAdmin(eu);
      await q('UPDATE departamentos SET descricao = $2 WHERE id = $1', [Number(d._id), String(d.descricao || '').slice(0, 200)]);
      return core.listarDepartamentos(false);
    }
  };
  return acoes;
};
