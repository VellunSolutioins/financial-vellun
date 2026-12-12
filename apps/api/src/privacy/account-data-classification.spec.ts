import { Prisma } from '@prisma/client';

import { NOT_USER_DATA, USER_DATA_CLASSIFICATION } from './account-data-classification';

const models = Prisma.dmmf.datamodel.models;
const modelNames = new Set(models.map((model) => model.name));

/** Modelos que apontam para `User` por relação ou que têm a coluna `userId`. */
const linkedToUser = models
  .filter(
    (model) =>
      model.name !== 'User' &&
      model.fields.some(
        (field) => (field.kind === 'object' && field.type === 'User') || field.name === 'userId',
      ),
  )
  .map((model) => model.name);

/**
 * Impede o furo silencioso: tabela nova ligada ao usuário que ninguém lembrou de
 * tratar na exclusão de conta. Falhar aqui obriga a decidir, no mesmo PR.
 */
describe('classificação dos dados do usuário', () => {
  it('toda tabela ligada ao usuário tem um tratamento declarado', () => {
    const declared = new Set([
      ...Object.keys(USER_DATA_CLASSIFICATION),
      ...Object.keys(NOT_USER_DATA),
    ]);
    const missing = linkedToUser.filter((name) => !declared.has(name));
    expect(missing).toEqual([]);
  });

  it('nada declarado é um modelo que não existe mais', () => {
    const stale = [...Object.keys(USER_DATA_CLASSIFICATION), ...Object.keys(NOT_USER_DATA)].filter(
      (name) => !modelNames.has(name),
    );
    expect(stale).toEqual([]);
  });

  it('um modelo não está nas duas listas', () => {
    const both = Object.keys(NOT_USER_DATA).filter((name) => name in USER_DATA_CLASSIFICATION);
    expect(both).toEqual([]);
  });

  it('toda declaração explica o porquê', () => {
    for (const [name, entry] of Object.entries(USER_DATA_CLASSIFICATION)) {
      expect(entry.why.trim()).not.toBe('');
      expect(entry.treatment).toBeTruthy();
      expect(name).toBeTruthy();
    }
  });

  /** A relação em que o modelo guarda a chave do `User` (não o lado inverso). */
  function ownerRelation(name: string) {
    return models
      .find((m) => m.name === name)
      ?.fields.find(
        (field) =>
          field.kind === 'object' &&
          field.type === 'User' &&
          (field.relationFromFields?.length ?? 0) > 0,
      ) as { relationOnDelete?: string } | undefined;
  }

  it('"cascade" só vale para relação com User que apaga em cascata', () => {
    const wrong = Object.entries(USER_DATA_CLASSIFICATION)
      .filter(([, entry]) => entry.treatment === 'cascade')
      .map(([name]) => name)
      .filter((name) => ownerRelation(name)?.relationOnDelete !== 'Cascade');
    expect(wrong).toEqual([]);
  });

  it('"retained" e "explicit" não dependem da cascata: a relação com User é SetNull', () => {
    const wrong = ['Subscription', 'Payment', 'WhatsappContact', 'AiConversation'].filter(
      (name) => ownerRelation(name)?.relationOnDelete !== 'SetNull',
    );
    expect(wrong).toEqual([]);
  });
});
