"""Regras do ``receipt_interpreter`` (plano 021, Fase 2), sem LLM nem rede."""

from __future__ import annotations

import pytest

from src.schemas.financial_intent import IntentType, RecurrenceTypeEnum, TransactionTypeEnum
from src.schemas.receipt_reading import (
    ReceiptDirection,
    ReceiptOperation,
    ReceiptParty,
    ReceiptReading,
    ReceiptStatus,
)
from src.services import receipt_interpreter as ri
from src.services.receipt_interpreter import Identity, document_matches, name_matches, to_intent


def _digits(seed: int, length: int) -> str:
    """Documento fictício gerado (o hook do repositório recusa CPF literal)."""
    return "".join(str((seed * 7 + i * 3) % 10) for i in range(length))


USER_CPF = _digits(1, 11)
OTHER_CPF = _digits(4, 11)
USER_CNPJ = _digits(2, 14)


def _masked_cpf(cpf: str) -> str:
    """Como os bancos mostram no Pix: ``***.456.789-**``."""
    return f"***.{cpf[3:6]}.{cpf[6:9]}-**"


def _cnpj(cnpj: str) -> str:
    return f"{cnpj[:2]}.{cnpj[2:5]}.{cnpj[5:8]}/{cnpj[8:12]}-{cnpj[12:]}"


USER = Identity(names=("Maria Exemplo da Silva",), documents=(USER_CPF,))
COMPANY = Identity(
    names=("Loja Exemplo", "Exemplo Comercio Ltda"), documents=(USER_CNPJ,)
)

ME = ReceiptParty(name="MARIA EXEMPLO DA SILVA", document_masked=_masked_cpf(USER_CPF))
SOMEONE = ReceiptParty(name="JOAO TESTE FICTICIO", document_masked=_masked_cpf(OTHER_CPF))


def _reading(**kwargs) -> ReceiptReading:
    base = {
        "is_receipt": True,
        "operation": ReceiptOperation.pix,
        "amount": 150.0,
        "date": "2026-11-28",
        "legibility": 0.9,
    }
    base.update(kwargs)
    return ReceiptReading(**base)


# ── Identidade ──────────────────────────────────────────────────────────────


def test_documento_mascarado_confere_digitos_visiveis():
    assert document_matches(_masked_cpf(USER_CPF), (USER_CPF,)) is True
    assert document_matches(_masked_cpf(OTHER_CPF), (USER_CPF,)) is False


def test_documento_com_outras_mascaras():
    bullets = _masked_cpf(USER_CPF).replace("*", "•")
    assert document_matches(bullets, (USER_CPF,)) is True
    full = f"{USER_CPF[:3]}.{USER_CPF[3:6]}.{USER_CPF[6:9]}-{USER_CPF[9:]}"
    assert document_matches(full, (USER_CPF,)) is True


def test_documento_com_poucos_digitos_nao_decide():
    assert document_matches(f"***.{USER_CPF[3:6]}.***-**", (USER_CPF,)) is None


def test_cpf_contra_usuario_que_so_tem_cnpj_e_outra_pessoa():
    assert document_matches(_masked_cpf(OTHER_CPF), (USER_CNPJ,)) is False
    assert document_matches(_cnpj(USER_CNPJ), (USER_CNPJ,)) is True


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("MARIA EXEMPLO DA SILVA", True),
        ("MARIA E SILVA", True),  # inicial
        ("MARIA EXEMP", True),  # truncado
        ("Maria Exemplo", True),
        ("JOAO TESTE FICTICIO", False),
        ("MARIA SOUZA", False),  # mesmo primeiro nome, sobrenome diferente
        ("MARIA", None),  # uma palavra só não decide
    ],
)
def test_nome(name, expected):
    assert name_matches(name, USER.names) is expected


def test_nome_da_empresa():
    assert name_matches("EXEMPLO COMERCIO LTDA", COMPANY.names) is True
    assert name_matches("EXEMPLO COM", COMPANY.names) is True


def test_documento_vence_o_nome():
    # Homônimo: o nome bate, o documento não.
    homonym = ReceiptParty(name="MARIA EXEMPLO DA SILVA", document_masked=_masked_cpf(OTHER_CPF))
    assert ri.party_is_user(homonym, USER) is False


def test_identidade_vem_da_api():
    identity = Identity.from_api(
        {"names": ["Maria", " ", None], "documents": [f"{USER_CPF[:3]}.{USER_CPF[3:]}", ""]}
    )
    assert identity == Identity(names=("Maria",), documents=(USER_CPF,))
    assert Identity.from_api(None).empty


# ── Regras ──────────────────────────────────────────────────────────────────


def test_nao_e_comprovante():
    assert to_intent(_reading(is_receipt=False), USER).outcome == ri.NOT_RECEIPT
    assert to_intent(_reading(amount=None), USER).intent is None
    assert to_intent(_reading(amount=0), USER).outcome == ri.NOT_RECEIPT


def test_pix_enviado_pelo_usuario_e_despesa():
    result = to_intent(_reading(payer=ME, payee=SOMEONE), USER)
    assert result.outcome == ri.EXPENSE
    assert result.intent.intent == IntentType.create_transaction
    assert result.intent.transaction_type == TransactionTypeEnum.expense
    assert result.intent.description == "Joao Teste Ficticio"
    assert result.intent.amount == 150.0
    assert result.intent.transaction_date == "2026-11-28"


def test_pix_recebido_pelo_usuario_e_receita():
    # Mesmo com o rótulo errado: o documento decide.
    reading = _reading(payer=SOMEONE, payee=ME, direction_label=ReceiptDirection.sent)
    result = to_intent(reading, USER)
    assert result.outcome == ri.INCOME
    assert result.intent.transaction_type == TransactionTypeEnum.income
    assert result.intent.description == "Joao Teste Ficticio"


def test_transferencia_entre_contas_do_usuario():
    other_bank = ME.model_copy(update={"institution": "Outro Banco"})
    result = to_intent(_reading(payer=ME, payee=other_bank), USER)
    assert result.outcome == ri.OWN_TRANSFER
    assert result.intent.intent == IntentType.unsupported_movement
    assert result.response_prefix == ri.OWN_TRANSFER_PREFIX


def test_mesma_pessoa_dos_dois_lados_sem_identidade():
    assert to_intent(_reading(payer=SOMEONE, payee=SOMEONE)).outcome == ri.OWN_TRANSFER


@pytest.mark.parametrize("operation", [ReceiptOperation.deposit, ReceiptOperation.withdrawal])
def test_deposito_e_saque_nao_sao_receita_nem_despesa(operation):
    assert to_intent(_reading(operation=operation), USER).outcome == ri.OWN_TRANSFER


def test_fatura_do_cartao():
    reading = _reading(
        operation=ReceiptOperation.card_invoice, card_name="Nubank", account_name="Itaú"
    )
    result = to_intent(reading, USER)
    assert result.outcome == ri.PAY_INVOICE
    assert result.intent.intent == IntentType.pay_invoice
    assert result.intent.card_name == "Nubank"
    assert result.intent.account_name == "Itaú"


@pytest.mark.parametrize("operation", [ReceiptOperation.boleto, ReceiptOperation.utility_bill])
def test_boleto_pago_pelo_usuario_da_baixa(operation):
    copel = ReceiptParty(name="COPEL DISTRIBUICAO S.A.")
    result = to_intent(_reading(operation=operation, payer=ME, payee=copel), USER)
    assert result.outcome == ri.SETTLE_BILL
    assert result.intent.intent == IntentType.settle_bill
    assert result.intent.transaction_type == TransactionTypeEnum.expense
    assert result.intent.description == "Copel Distribuicao S.A."


def test_boleto_sem_pagador_tambem_e_baixa():
    assert to_intent(_reading(operation=ReceiptOperation.boleto), USER).outcome == ri.SETTLE_BILL


@pytest.mark.parametrize(
    "operation", [ReceiptOperation.store_receipt, ReceiptOperation.card_purchase]
)
def test_compra_e_despesa(operation):
    result = to_intent(_reading(operation=operation, merchant="SUPERMERCADO BOM PRECO"), USER)
    assert result.outcome == ri.EXPENSE
    assert result.intent.description == "Supermercado Bom Preco"


def test_compra_parcelada_na_maquininha():
    reading = _reading(operation=ReceiptOperation.card_purchase, installments=3, amount=300.0)
    result = to_intent(reading, USER)
    assert result.intent.recurrence_type == RecurrenceTypeEnum.parcelado
    assert result.intent.installments == 3


def test_usuario_em_nenhum_dos_lados_pergunta():
    third = ReceiptParty(name="ANA TERCEIRA", document_masked=_masked_cpf(_digits(7, 11)))
    reading = _reading(payer=SOMEONE, payee=third, direction_label=ReceiptDirection.sent)
    result = to_intent(reading, USER)
    assert result.outcome == ri.ASK_DIRECTION
    assert result.intent.intent == IntentType.create_transaction
    assert result.intent.transaction_type is None


def test_sem_identidade_vale_o_rotulo():
    sent = _reading(payer=SOMEONE, direction_label=ReceiptDirection.sent)
    received = _reading(payer=SOMEONE, direction_label=ReceiptDirection.received)
    assert to_intent(sent).outcome == ri.EXPENSE
    assert to_intent(received).outcome == ri.INCOME


def test_sem_identidade_e_sem_rotulo_pergunta():
    assert to_intent(_reading(payee=SOMEONE)).outcome == ri.ASK_DIRECTION


@pytest.mark.parametrize(
    ("caption", "expected"),
    [
        ("recebi do cliente", ri.INCOME),
        ("paguei o João", ri.EXPENSE),
        ("transferi pra minha conta", ri.OWN_TRANSFER),
    ],
)
def test_legenda_explicita_vence_a_inferencia(caption, expected):
    # Sem identidade nem rótulo, só a legenda decide.
    assert to_intent(_reading(payee=SOMEONE), Identity(), caption).outcome == expected


def test_documento_vence_a_legenda_ambigua():
    """Revisão: "pagamento do cliente Ana" num Pix recebido pelo usuário virava despesa."""
    reading = _reading(payer=SOMEONE, payee=ME)
    assert to_intent(reading, USER, "pagamento do cliente Ana").outcome == ri.INCOME
    # Mesmo uma legenda com o sentido explícito não desmente o documento.
    assert to_intent(reading, USER, "paguei").outcome == ri.INCOME


def test_legenda_ambigua_nao_decide_sem_prova():
    # "Pagamento" e "compra" descrevem, não dizem o sentido: o agente pergunta.
    assert to_intent(_reading(payee=SOMEONE), Identity(), "pagamento").outcome == ri.ASK_DIRECTION


def test_juros_na_legenda_nao_e_movimentacao():
    """Revisão: "juros do empréstimo" virava transferência entre contas."""
    reading = _reading(operation=ReceiptOperation.boleto, payer=ME)
    result = to_intent(reading, USER, "juros do empréstimo")
    assert result.outcome == ri.SETTLE_BILL


def test_movimentacao_pela_legenda_nao_afirma_contas_proprias():
    result = to_intent(_reading(payer=ME, payee=SOMEONE), USER, "resgate do investimento")
    assert result.outcome == ri.OWN_TRANSFER
    assert result.response_prefix == ri.MOVEMENT_CAPTION_PREFIX


def test_agendamento_lanca_na_data_agendada():
    reading = _reading(
        payer=ME,
        payee=SOMEONE,
        status=ReceiptStatus.scheduled,
        date="2026-11-28",
        scheduled_date="2026-12-05",
    )
    assert to_intent(reading, USER).intent.transaction_date == "2026-12-05"


def test_categoria_so_vale_no_grupo_do_tipo_decidido():
    context = {"expense_categories": ["Mercado"], "income_categories": ["Salário"]}
    reading = _reading(payer=SOMEONE, payee=ME, category_name="Mercado")
    assert to_intent(reading, USER, None, context).intent.category_name is None
    reading = _reading(payer=ME, payee=SOMEONE, category_name="Mercado")
    assert to_intent(reading, USER, None, context).intent.category_name == "Mercado"


def test_empresa_recebendo_por_cnpj():
    company = ReceiptParty(name="EXEMPLO COMERCIO LTDA", document_masked=_cnpj(USER_CNPJ))
    result = to_intent(_reading(payer=SOMEONE, payee=company), COMPANY)
    assert result.outcome == ri.INCOME


# ── Referência do comprovante (Fase 3) ──────────────────────────────────────


def test_referencia_usa_o_id_da_transacao_normalizado():
    a = _reading(transaction_id="E0000 0000-2026.1128")
    b = _reading(transaction_id="e00000000-20261128", amount=999.0)
    assert ri.receipt_ref(a) == "id:E00000000202611" + "28"
    assert ri.receipt_ref(a) == ri.receipt_ref(b)  # o ID decide, não o valor


def test_referencia_sem_id_usa_valor_data_e_recebedor():
    base = _reading(payee=SOMEONE, transaction_id="123")  # ID curto demais
    same = _reading(payee=SOMEONE)
    other_amount = _reading(payee=SOMEONE, amount=151.0)
    other_payee = _reading(payee=ME)
    ref = ri.receipt_ref(base)
    assert ref is not None and ref.startswith("h:")
    assert ref == ri.receipt_ref(same)
    assert ref != ri.receipt_ref(other_amount)
    assert ref != ri.receipt_ref(other_payee)


def test_sem_valor_ou_data_nao_ha_referencia():
    assert ri.receipt_ref(_reading(amount=None)) is None
    assert ri.receipt_ref(_reading(date=None)) is None


# ── Texto da confirmação (Fase 3) ───────────────────────────────────────────


def _text(reading, identity=USER, caption=None, context=None):
    return ri.confirmation_text(reading, to_intent(reading, identity, caption, context))


def test_confirmacao_de_pix_enviado_mostra_para_quem():
    text = _text(_reading(payer=ME, payee=SOMEONE))
    assert text == (
        "Li um Pix para *Joao Teste Ficticio*: despesa de R$ 150,00 em 28/11/2026. "
        "Confirma o lançamento? (sim/não)"
    )


def test_confirmacao_de_pix_recebido_mostra_de_quem_e_a_categoria():
    context = {"expense_categories": [], "income_categories": ["Vendas"]}
    reading = _reading(payer=SOMEONE, payee=ME, amount=2000.0, category_name="Vendas")
    text = _text(reading, context=context)
    assert text.startswith("Li um Pix de *Joao Teste Ficticio*: receita de R$ 2.000,00")
    assert ", categoria Vendas." in text


def test_confirmacao_de_compra_mostra_onde():
    reading = _reading(operation=ReceiptOperation.store_receipt, merchant="MERCADO BOM")
    assert _text(reading).startswith("Li uma compra em *Mercado Bom*: despesa de R$ 150,00")


def test_confirmacao_de_agendamento_avisa_que_fica_em_aberto():
    reading = _reading(
        payer=ME, payee=SOMEONE, status=ReceiptStatus.scheduled, scheduled_date="2026-12-05"
    )
    assert "agendamento para 05/12/2026, que fica em aberto até lá" in _text(reading)


def test_sentido_incerto_pergunta_na_primeira_mensagem():
    third = ReceiptParty(name="ANA TERCEIRA", document_masked=_masked_cpf(_digits(7, 11)))
    text = _text(_reading(payer=SOMEONE, payee=third))
    assert text == (
        "Li um Pix de R$ 150,00 em 28/11/2026 entre *Joao Teste Ficticio* e "
        "*Ana Terceira*, mas não sei se o dinheiro saiu ou entrou na sua conta. "
        "Foi uma *despesa* ou uma *receita*?"
    )


def test_transferencia_propria_e_fatura_nao_tem_texto_de_lancamento():
    assert _text(_reading(payer=ME, payee=ME)) is None
    assert _text(_reading(operation=ReceiptOperation.card_invoice)) is None
