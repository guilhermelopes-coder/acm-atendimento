// Conexão com o PostgreSQL e criação automática das tabelas.
const { Pool } = require('pg');
const { hashSenha } = require('./auth');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('ERRO: variável DATABASE_URL não definida. No Railway, use ${{Postgres.DATABASE_URL}}.');
  process.exit(1);
}

// Rede interna do Railway (*.railway.internal) não usa SSL; conexões públicas usam.
const ssl = /railway\.internal|localhost|127\.0\.0\.1/.test(url) || process.env.PGSSL === 'off'
  ? false : { rejectUnauthorized: false };

const pool = new Pool({ connectionString: url, ssl, max: 10 });

const q = (texto, params) => pool.query(texto, params);
const um = async (texto, params) => (await pool.query(texto, params)).rows[0] || null;
const varios = async (texto, params) => (await pool.query(texto, params)).rows;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS atendentes (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  senha_hash TEXT,
  perfil TEXT NOT NULL DEFAULT 'atendente',
  departamentos TEXT[] NOT NULL DEFAULT '{}',
  unidades TEXT[] NOT NULL DEFAULT '{}',
  online BOOLEAN NOT NULL DEFAULT false,
  ativo BOOLEAN NOT NULL DEFAULT true,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS departamentos (
  id SERIAL PRIMARY KEY,
  chave TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  ordem INT NOT NULL DEFAULT 1,
  ativo BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS clientes (
  id SERIAL PRIMARY KEY,
  canal TEXT NOT NULL,
  externo_id TEXT NOT NULL,
  nome TEXT,
  telefone TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (canal, externo_id)
);
CREATE TABLE IF NOT EXISTS conversas (
  id SERIAL PRIMARY KEY,
  cliente_id INT REFERENCES clientes(id) ON DELETE CASCADE,
  cliente_nome TEXT,
  canal TEXT NOT NULL,
  externo_id TEXT NOT NULL,
  status TEXT NOT NULL,
  unidade TEXT,
  departamento TEXT,
  atendente_id INT REFERENCES atendentes(id) ON DELETE SET NULL,
  atendente_nome TEXT,
  iniciada_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizada_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  finalizada_em TIMESTAMPTZ,
  nota INT,
  nao_lidas INT NOT NULL DEFAULT 0,
  ultima_mensagem TEXT,
  historico TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS conversas_status_idx ON conversas (status, atualizada_em DESC);
CREATE INDEX IF NOT EXISTS conversas_cliente_idx ON conversas (cliente_id);
CREATE TABLE IF NOT EXISTS anexos (
  id SERIAL PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  mime TEXT NOT NULL,
  tipo TEXT NOT NULL,
  tamanho INT NOT NULL,
  dados BYTEA NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mensagens (
  id SERIAL PRIMARY KEY,
  conversa_id INT NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
  direcao TEXT NOT NULL,
  autor TEXT,
  texto TEXT NOT NULL DEFAULT '',
  anexo_url TEXT,
  anexo_tipo TEXT,
  anexo_nome TEXT,
  data TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mensagens_conversa_idx ON mensagens (conversa_id, id);
CREATE TABLE IF NOT EXISTS respostas (
  id SERIAL PRIMARY KEY,
  atalho TEXT NOT NULL,
  texto TEXT NOT NULL,
  departamento TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS configuracoes (
  chave TEXT PRIMARY KEY,
  valor JSONB NOT NULL
);
`;

async function migrar() {
  await q(SCHEMA);
  const deps = await um('SELECT count(*)::int AS n FROM departamentos');
  if (deps.n === 0) {
    await q(`INSERT INTO departamentos (chave, nome, ordem) VALUES
      ('secretaria','Secretaria',1),('financeiro','Financeiro',2),('esportes','Esportes',3),('eventos','Eventos',4)`);
  }
  const resp = await um('SELECT count(*)::int AS n FROM respostas');
  if (resp.n === 0) {
    await q(`INSERT INTO respostas (atalho, texto, departamento) VALUES
      ('ola','Olá, {cliente}! Em que posso ajudar?',''),
      ('horario','Funcionamos de segunda a sexta, das 6h às 22h, e aos sábados das 8h às 14h.',''),
      ('boleto','Vou gerar a segunda via do seu boleto e envio aqui em instantes.','financeiro'),
      ('matricula','Para a matrícula precisamos de documento com foto, CPF e comprovante de residência.','secretaria')`);
  }
  // Primeiro administrador (definido pelas variáveis ADMIN_EMAIL e ADMIN_SENHA).
  const admins = await um("SELECT count(*)::int AS n FROM atendentes WHERE perfil='admin'");
  if (admins.n === 0) {
    const email = (process.env.ADMIN_EMAIL || '').toLowerCase().trim();
    const senha = process.env.ADMIN_SENHA || '';
    if (email && senha) {
      await q(`INSERT INTO atendentes (nome, email, senha_hash, perfil, departamentos, unidades, ativo)
               VALUES ($1,$2,$3,'admin',ARRAY['secretaria','financeiro','esportes','eventos'],'{}',true)
               ON CONFLICT (email) DO UPDATE SET perfil='admin', senha_hash=EXCLUDED.senha_hash, ativo=true`,
        [process.env.ADMIN_NOME || 'Administrador', email, hashSenha(senha)]);
      console.log('Administrador inicial criado:', email);
    } else {
      console.warn('AVISO: nenhum administrador cadastrado. Defina ADMIN_EMAIL e ADMIN_SENHA e reinicie.');
    }
  }
}

module.exports = { pool, q, um, varios, migrar };
