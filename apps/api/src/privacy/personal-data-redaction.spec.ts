import { REMOVED, redactPersonalData, redactText } from './personal-data-redaction';

const USER_ID = '3f2b1c9e-5a44-4e0b-9a58-0d8c7b6a1e22';
const EMAIL = 'Maria.Silva@Example.com';
const identifiers = [USER_ID, EMAIL, '(41) 99999-1234'];

describe('redactText', () => {
  it('tira o identificador onde ele estiver, sem diferenciar maiúsculas', () => {
    expect(
      redactText(`cobrança de ${EMAIL.toLowerCase()} e ${USER_ID.toUpperCase()}`, identifiers),
    ).toBe(`cobrança de ${REMOVED} e ${REMOVED}`);
  });

  it('trata os caracteres especiais do identificador como texto, não como regex', () => {
    expect(redactText('ligar (41) 99999-1234 hoje', identifiers)).toBe(`ligar ${REMOVED} hoje`);
    expect(redactText('ligar 41 99999 1234', identifiers)).toBe('ligar 41 99999 1234');
  });

  it('ignora identificador curto demais, que apagaria texto que não é dado pessoal', () => {
    expect(redactText('país BR, parcela 1', ['BR', '1'])).toBe('país BR, parcela 1');
  });

  it('sem identificadores, devolve o texto igual', () => {
    expect(redactText('nada a tirar', [])).toBe('nada a tirar');
  });
});

describe('redactPersonalData', () => {
  it('por chave: nome, e-mail, documento, telefone e endereço saem em qualquer profundidade', () => {
    const result = redactPersonalData(
      {
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: 'pay_1',
          customerName: 'Maria Silva',
          email: 'outro@example.com',
          cpfCnpj: '000.000.000-00',
          mobilePhone: '41999990000',
          postalCode: '80240-000',
          items: [{ name: 'Maria', city: 'Curitiba' }],
        },
      },
      [],
    );

    expect(result).toEqual({
      event: 'PAYMENT_CONFIRMED',
      payment: {
        id: 'pay_1',
        customerName: REMOVED,
        email: REMOVED,
        cpfCnpj: REMOVED,
        mobilePhone: REMOVED,
        postalCode: REMOVED,
        items: [{ name: REMOVED, city: REMOVED }],
      },
    });
  });

  it('por valor: o id do usuário no externalReference e o e-mail dentro de uma descrição', () => {
    const result = redactPersonalData(
      { payment: { externalReference: USER_ID, description: `Zeloo de ${EMAIL}` } },
      identifiers,
    );
    expect(result).toEqual({
      payment: { externalReference: REMOVED, description: `Zeloo de ${REMOVED}` },
    });
  });

  it('por chave também quando o valor é número (telefone e CEP sem aspas)', () => {
    expect(
      redactPersonalData({ mobilePhone: 41999990000, postalCode: 80240000, value: 49.9 }, []),
    ).toEqual({ mobilePhone: REMOVED, postalCode: REMOVED, value: 49.9 });
  });

  it('mantém os ids do PSP, que casam o registro com a nota e o extrato', () => {
    const result = redactPersonalData(
      { payment: { id: 'pay_abc123', customer: 'cus_abc123', subscription: 'sub_abc123' } },
      identifiers,
    );
    expect(result).toEqual({
      payment: { id: 'pay_abc123', customer: 'cus_abc123', subscription: 'sub_abc123' },
    });
  });

  it('não altera o original e preserva números, booleanos e nulos', () => {
    const original = { value: 49.9, paid: true, note: null, email: 'a@b.com' };
    const result = redactPersonalData(original, []);
    expect(result).toEqual({ value: 49.9, paid: true, note: null, email: REMOVED });
    expect(original.email).toBe('a@b.com');
  });

  it('estrutura mais funda que o limite vira [removido], em vez de estourar a pilha', () => {
    let deep: Record<string, unknown> = { leaf: 'x' };
    for (let i = 0; i < 40; i += 1) deep = { child: deep };
    expect(() => redactPersonalData(deep, [])).not.toThrow();
    expect(JSON.stringify(redactPersonalData(deep, []))).toContain(REMOVED);
  });
});
