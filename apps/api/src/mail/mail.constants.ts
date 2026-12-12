import type { CONTACT_EMAIL as SHARED_CONTACT_EMAIL } from '@financial-vellun/shared';

/**
 * Canal de atendimento do Zeloo: aparece no rodapé dos e-mails e é para onde
 * vai a resposta de quem responde a um deles (`Reply-To`).
 *
 * O endereço é definido em `packages/shared/src/policy.ts`, de onde o web o lê
 * para os Termos e a Política de Privacidade. A API não importa valores desse
 * pacote (só tipos), então repete o valor aqui e o amarra por tipo: se um lado
 * mudar e o outro não, o projeto deixa de compilar.
 */
export const CONTACT_EMAIL: typeof SHARED_CONTACT_EMAIL = 'contato@zeloo.app.br';
