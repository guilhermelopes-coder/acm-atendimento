// Nome de quem escreve pelo Messenger ou pelo Instagram.
// A Meta não manda o nome no webhook (só o ID de quem escreveu), então perguntamos à Graph API
// com o token da Página: Messenger -> first_name/last_name; Instagram -> name/username.
// Regras: nunca derruba o recebimento (qualquer falha devolve ''), não consulta a Meta de novo
// para quem já tem nome no cadastro (isso fica no banco, fora daqui) e, quando a consulta falha,
// espera um tempo antes de tentar de novo para o mesmo cliente.

const GRAPH = (process.env.META_GRAPH_URL || 'https://graph.facebook.com') + '/v21.0';
const ESPERA_APOS_FALHA = 6 * 60 * 60 * 1000; // 6 horas
const LIMITE_CACHE = 5000;

// chave "canal:id" -> { nome, ate }  (nome '' = falhou; tentar de novo depois de "ate")
const cache = new Map();
const emAndamento = new Map(); // evita duas consultas iguais ao mesmo tempo

function guardar(chave, nome, validade) {
  if (cache.size >= LIMITE_CACHE) cache.delete(cache.keys().next().value);
  cache.set(chave, { nome, ate: Date.now() + validade });
}

function montarNome(canal, p) {
  if (canal === 'instagram') {
    const nome = String(p.name || '').trim();
    const usuario = String(p.username || '').trim();
    if (nome && usuario) return nome + ' (@' + usuario + ')';
    return nome || (usuario ? '@' + usuario : '');
  }
  return [p.first_name, p.last_name].map(s => String(s || '').trim()).filter(Boolean).join(' ') || String(p.name || '').trim();
}

async function consultar(canal, id, token, fetchFn) {
  const campos = canal === 'instagram' ? 'name,username' : 'first_name,last_name';
  const url = GRAPH + '/' + encodeURIComponent(id) + '?fields=' + campos + '&access_token=' + encodeURIComponent(token);
  const r = await fetchFn(url, { signal: AbortSignal.timeout(5000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const e = new Error((j.error && j.error.message) || ('HTTP ' + r.status));
    e.codigo = j.error && j.error.code;
    throw e;
  }
  return montarNome(canal, j);
}

// Devolve o nome (texto) ou '' se não deu. Nunca lança erro.
async function buscarNomeMeta({ canal, id, token, fetchFn = fetch, log = console }) {
  id = String(id || '');
  if (!id || !token || (canal !== 'facebook' && canal !== 'instagram')) return '';
  const chave = canal + ':' + id;
  const salvo = cache.get(chave);
  if (salvo && (salvo.nome || salvo.ate > Date.now())) return salvo.nome;
  if (emAndamento.has(chave)) return emAndamento.get(chave);

  const p = (async () => {
    try {
      const nome = (await consultar(canal, id, token, fetchFn)).slice(0, 120);
      guardar(chave, nome, nome ? 24 * 60 * 60 * 1000 : ESPERA_APOS_FALHA);
      return nome;
    } catch (e) {
      guardar(chave, '', ESPERA_APOS_FALHA);
      // A mensagem de erro da Meta não traz o token.
      log.warn('[nome meta] não consegui o nome de um cliente do ' + canal + ': ' + String(e.message).slice(0, 200));
      return '';
    } finally {
      emAndamento.delete(chave);
    }
  })();
  emAndamento.set(chave, p);
  return p;
}

// Nome que ainda não é um nome de verdade (cadastro antigo ficou como 'Cliente').
const semNome = nome => !nome || !String(nome).trim() || String(nome).trim() === 'Cliente';

module.exports = { buscarNomeMeta, montarNome, semNome, _cache: cache };
