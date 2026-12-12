import { Prisma } from '@prisma/client';

import { NOT_USER_DATA, USER_DATA_CLASSIFICATION } from './account-data-classification';
import { EXPORT_EXCLUDED, EXPORT_SETS, exportableColumns } from './account-export.service';

const SECRET = /hash|token|secret|password/i;

/**
 * A exportação não pode esquecer um dado do titular nem levar um segredo. O primeiro
 * teste é o mesmo "anti-esquecimento" da classificação: tabela nova obriga a decidir.
 */
describe('cobertura da exportação de dados', () => {
  const exported = new Set(EXPORT_SETS.map((set) => set.model as string));
  const excluded = new Set(Object.keys(EXPORT_EXCLUDED));

  it('todo modelo classificado como dado do usuário é exportado ou excluído de propósito', () => {
    const missing = Object.keys(USER_DATA_CLASSIFICATION).filter(
      (name) => !exported.has(name) && !excluded.has(name),
    );
    expect(missing).toEqual([]);
  });

  it('o que não é dado de cliente nunca entra na exportação', () => {
    expect(Object.keys(NOT_USER_DATA).filter((name) => exported.has(name))).toEqual([]);
  });

  it('um modelo não está exportado e excluído ao mesmo tempo', () => {
    expect([...exported].filter((name) => excluded.has(name))).toEqual([]);
  });

  it('só há modelos que existem, e cada exclusão explica o porquê', () => {
    const models = new Set(Prisma.dmmf.datamodel.models.map((model) => model.name));
    expect([...exported, ...excluded].filter((name) => !models.has(name))).toEqual([]);
    for (const reason of Object.values(EXPORT_EXCLUDED)) expect(reason.trim()).not.toBe('');
  });

  it('as chaves das listas exportadas não se repetem', () => {
    const keys = EXPORT_SETS.map((set) => set.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('colunas exportáveis', () => {
  it('nenhuma coluna de segredo sai, em nenhum modelo', () => {
    const leaks = [...EXPORT_SETS.map((set) => set.model), 'User' as const].flatMap((model) =>
      exportableColumns(model)
        .filter((column) => SECRET.test(column))
        .map((column) => `${model}.${column}`),
    );
    expect(leaks).toEqual([]);
  });

  it('o usuário sai sem o hash da senha, mas com e-mail, nome e telefone', () => {
    const columns = exportableColumns('User');
    expect(columns).not.toContain('passwordHash');
    expect(columns).toEqual(expect.arrayContaining(['id', 'email', 'name', 'phone']));
  });

  it('os dados do próprio titular continuam saindo (a lista não ficou vazia)', () => {
    expect(exportableColumns('Transaction')).toEqual(
      expect.arrayContaining(['id', 'amount', 'description']),
    );
    expect(exportableColumns('Payment')).toContain('amount');
  });
});
