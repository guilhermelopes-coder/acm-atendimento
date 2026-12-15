// Senhas (scrypt) e sessão por cookie assinado (HMAC). Sem dependências externas.
const crypto = require('crypto');

const SEGREDO = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) {
  console.warn('AVISO: SESSION_SECRET não definido; as sessões serão perdidas a cada reinício.');
}
const DURACAO_MS = 12 * 60 * 60 * 1000; // 12 horas
const COOKIE = 'acm_sessao';

function hashSenha(senha) {
  const sal = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(senha), sal, 64).toString('hex');
  return 'scrypt$' + sal + '$' + h;
}

function conferirSenha(senha, armazenado) {
  if (!armazenado || !armazenado.startsWith('scrypt$')) return false;
  const [, sal, h] = armazenado.split('$');
  const calc = crypto.scryptSync(String(senha), sal, 64);
  const esperado = Buffer.from(h, 'hex');
  return esperado.length === calc.length && crypto.timingSafeEqual(esperado, calc);
}

function assinar(dados) {
  const corpo = Buffer.from(JSON.stringify(dados)).toString('base64url');
  const sig = crypto.createHmac('sha256', SEGREDO).update(corpo).digest('base64url');
  return corpo + '.' + sig;
}

function verificar(token) {
  if (!token || token.indexOf('.') < 0) return null;
  const [corpo, sig] = token.split('.');
  const esperado = crypto.createHmac('sha256', SEGREDO).update(corpo).digest('base64url');
  if (sig.length !== esperado.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(esperado))) return null;
  try {
    const d = JSON.parse(Buffer.from(corpo, 'base64url').toString());
    return d.exp > Date.now() ? d : null;
  } catch (e) { return null; }
}

function lerCookie(req, nome) {
  const c = req.headers.cookie || '';
  const m = c.split(';').map(s => s.trim()).find(s => s.startsWith(nome + '='));
  return m ? decodeURIComponent(m.slice(nome.length + 1)) : null;
}

function criarSessao(res, atendenteId, seguro) {
  const token = assinar({ id: atendenteId, exp: Date.now() + DURACAO_MS });
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DURACAO_MS / 1000}${seguro ? '; Secure' : ''}`);
}

function encerrarSessao(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function sessao(req) { return verificar(lerCookie(req, COOKIE)); }

module.exports = { hashSenha, conferirSenha, criarSessao, encerrarSessao, sessao };
