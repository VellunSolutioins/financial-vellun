import { DOCUMENT_KEYS, EMAIL_KEYS, NAME_KEYS, PHONE_KEYS } from '../ops/payments/payment-masking';

/** O que fica no lugar do dado pessoal. */
export const REMOVED = '[removido]';

/** Endereço, nos contratos do PSP. */
const ADDRESS_KEYS = new Set([
  'postalCode',
  'address',
  'addressNumber',
  'complement',
  'province',
  'street',
  'neighborhood',
  'city',
  'state',
]);

const PERSONAL_KEYS = new Set([
  ...EMAIL_KEYS,
  ...DOCUMENT_KEYS,
  ...NAME_KEYS,
  ...PHONE_KEYS,
  ...ADDRESS_KEYS,
]);

const MAX_DEPTH = 12;

/** Identificadores curtos demais (`BR`, `1`) apagariam texto que não é dado pessoal. */
const MIN_IDENTIFIER_LENGTH = 8;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Os identificadores do titular que valem a pena procurar dentro de um texto. */
function usable(identifiers: readonly string[]): string[] {
  return [...new Set(identifiers.filter((id) => id.length >= MIN_IDENTIFIER_LENGTH))];
}

/**
 * Tira de um texto livre qualquer ocorrência dos identificadores do titular
 * (e-mail, id do usuário, documento, telefone), sem diferenciar maiúsculas.
 */
export function redactText(text: string, identifiers: readonly string[]): string {
  let result = text;
  for (const id of usable(identifiers)) {
    result = result.replace(new RegExp(escapeRegExp(id), 'gi'), REMOVED);
  }
  return result;
}

/**
 * Copia um JSON tirando o que identifica o titular, para a cobrança que a lei
 * manda guardar não identificar ninguém.
 *
 * Duas regras, porque o payload do PSP é de formato nosso desconhecido:
 *
 * 1. **Por chave:** nome, e-mail, documento, telefone e endereço saem sempre, onde
 *    quer que apareçam (as mesmas listas da máscara do painel, para não haver
 *    duas definições de "dado pessoal").
 * 2. **Por valor:** em qualquer texto, as ocorrências de `identifiers`. É o que
 *    pega o id do usuário, que o PSP devolve como `externalReference`, e um
 *    e-mail dentro de uma descrição.
 *
 * Ficam, de propósito, os ids do PSP (`cus_…`, `sub_…`, `pay_…`): são o que casa
 * este registro com a nota fiscal e com o extrato, e sozinhos não dizem de quem é.
 */
export function redactPersonalData(
  value: unknown,
  identifiers: readonly string[],
  depth = 0,
): unknown {
  if (depth > MAX_DEPTH) return REMOVED;
  if (typeof value === 'string') return redactText(value, identifiers);
  if (Array.isArray(value))
    return value.map((item) => redactPersonalData(item, identifiers, depth + 1));
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] =
        PERSONAL_KEYS.has(key) && (typeof item === 'string' || typeof item === 'number')
          ? REMOVED
          : redactPersonalData(item, identifiers, depth + 1);
    }
    return result;
  }
  return value;
}
