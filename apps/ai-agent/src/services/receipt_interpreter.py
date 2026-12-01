"""Decide o lançamento a partir do que o comprovante diz (plano 021, Fase 2).

O modelo de visão só lê (``ReceiptReading``). Aqui, sem rede e sem LLM, a
leitura vira um ``FinancialIntent``:

1. não é comprovante, ou sem valor → nada (o agente pede outra foto);
2. legenda falando de transferência entre contas → transferência própria;
3. pagamento de fatura → ``pay_invoice``;
4. pagador e recebedor são o usuário (ou a mesma pessoa), depósito ou saque →
   transferência própria, que não é receita nem despesa;
5. recebedor é o usuário → receita; pagador é o usuário → despesa (boleto e
   conta de consumo viram ``settle_bill``, que dá baixa no que estiver em
   aberto ou cai num lançamento novo);
6. sem essa prova, legenda com o sentido explícito ("recebi", "paguei") →
   vale a legenda;
7. o usuário comprovadamente não está em nenhum dos lados → perguntar;
8. sem identidade conclusiva, vale o que o comprovante diz ("enviado",
   "recebido") e, por fim, o tipo de operação (cupom e maquininha são compra);
9. nada disso → perguntar se o dinheiro saiu ou entrou.

Agendamento vira lançamento na **data agendada**; com data futura, a API o
deixa em aberto (plano 021, decisão 3).

A identidade do usuário (nomes e documentos) só é comparada aqui: não vai para
o modelo, para o job publicado nem para o log.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from datetime import date as _date

from ..schemas.financial_intent import (
    FinancialIntent,
    IntentType,
    RecurrenceTypeEnum,
    TransactionTypeEnum,
)
from ..schemas.receipt_reading import (
    ReceiptDirection,
    ReceiptOperation,
    ReceiptParty,
    ReceiptReading,
    ReceiptStatus,
)
from .confirmation_rules import format_brl
from .intent_classifier import MOVEMENT_KEYWORDS
from .reply_parsers import parse_direction, tokens

# Resultados (também usados pelo placar de scripts/eval_receipts.py).
EXPENSE = "expense"
INCOME = "income"
OWN_TRANSFER = "own_transfer"
SETTLE_BILL = "settle_bill"
PAY_INVOICE = "pay_invoice"
ASK_DIRECTION = "ask_direction"
NOT_RECEIPT = "not_receipt"

OWN_TRANSFER_PREFIX = "Li o comprovante: é dinheiro entre contas suas.\n"
#: Movimentação dita na legenda (empréstimo, aporte, resgate...): o comprovante
#: não prova que foi entre contas do usuário, então o texto não afirma isso.
MOVEMENT_CAPTION_PREFIX = "Li o comprovante.\n"

_BILLS = (ReceiptOperation.boleto, ReceiptOperation.utility_bill)
_PURCHASES = (ReceiptOperation.card_purchase, ReceiptOperation.store_receipt)
_OWN_MOVEMENTS = (ReceiptOperation.deposit, ReceiptOperation.withdrawal)

#: Caracteres que os bancos usam para esconder dígitos do documento.
_MASK_CHARS = frozenset("*•●xX#")
#: Dígitos visíveis mínimos para o documento decidir sozinho.
_MIN_VISIBLE_DIGITS = 5
#: Palavras de nome que não identificam ninguém.
_NAME_STOPWORDS = frozenset(
    {"da", "de", "do", "das", "dos", "e", "ltda", "me", "mei", "epp", "eireli", "sa", "s", "a"}
)
_LOWER_WORDS = frozenset({"da", "de", "do", "das", "dos", "e"})
_UPPER_WORDS = frozenset({"ltda", "me", "mei", "epp", "eireli", "sa", "cia"})


@dataclass(frozen=True)
class Identity:
    """Quem é o usuário: nomes (pessoa, razão social, fantasia) e documentos."""

    names: tuple[str, ...] = ()
    documents: tuple[str, ...] = ()  # só dígitos

    @classmethod
    def from_api(cls, data: dict | None) -> Identity:
        data = data or {}
        names = tuple(n for n in data.get("names") or [] if isinstance(n, str) and n.strip())
        documents = tuple(
            "".join(c for c in d if c.isdigit())
            for d in data.get("documents") or []
            if isinstance(d, str)
        )
        return cls(names=names, documents=tuple(d for d in documents if d))

    @property
    def empty(self) -> bool:
        return not self.names and not self.documents


@dataclass
class Interpretation:
    outcome: str
    intent: FinancialIntent | None = None
    #: Texto antes da resposta do agente, quando ela não mostra o que foi lido.
    response_prefix: str = ""
    payer_is_user: bool | None = None
    payee_is_user: bool | None = None
    notes: list[str] = field(default_factory=list)


# ── Identidade ──────────────────────────────────────────────────────────────


def _document_pattern(masked: str) -> str:
    """``"***.456.789-**"`` → ``"***456789**"``: dígitos e máscara, sem pontuação."""
    out = []
    for char in masked:
        if char.isdigit():
            out.append(char)
        elif char in _MASK_CHARS:
            out.append("*")
    return "".join(out)


def document_matches(masked: str, documents: tuple[str, ...]) -> bool | None:
    """Os dígitos visíveis batem, posição a posição, com algum documento?

    ``None`` quando não dá para afirmar: poucos dígitos visíveis ou um formato
    que não é CPF nem CNPJ inteiro (ex.: só um trecho).
    """
    pattern = _document_pattern(masked)
    if sum(c.isdigit() for c in pattern) < _MIN_VISIBLE_DIGITS:
        return None
    same_length = [d for d in documents if len(d) == len(pattern)]
    if not same_length:
        # CPF contra um usuário que só tem CNPJ (ou o contrário) é outra pessoa.
        return False if len(pattern) in (11, 14) and documents else None
    return any(
        all(p == "*" or p == digit for p, digit in zip(pattern, document))
        for document in same_length
    )


def _name_tokens(name: str) -> list[str]:
    return [t for t in tokens(name) if t not in _NAME_STOPWORDS]


def name_matches(name: str, names: tuple[str, ...]) -> bool | None:
    """Mesmo primeiro nome e mais um nome (ou inicial, ou começo) em comum.

    Bancos truncam e abreviam ("BRUNO F SILVA", "EXEMPLO COM"). ``None``
    quando um dos lados tem uma palavra só: não dá para afirmar nada.
    """
    party = _name_tokens(name)
    if len(party) < 2:
        return None
    compared = False
    for candidate in names:
        known = _name_tokens(candidate)
        if len(known) < 2:
            continue
        compared = True
        if party[0] != known[0]:
            continue
        rest = known[1:]
        if any(any(word.startswith(token) for word in rest) for token in party[1:]):
            return True
    return False if compared else None


def party_is_user(party: ReceiptParty | None, identity: Identity) -> bool | None:
    """O documento decide quando é legível; senão, o nome; senão, ``None``."""
    if party is None or identity.empty:
        return None
    if party.document_masked and identity.documents:
        by_document = document_matches(party.document_masked, identity.documents)
        if by_document is not None:
            return by_document
    if party.name and identity.names:
        return name_matches(party.name, identity.names)
    return None


def _same_party(payer: ReceiptParty | None, payee: ReceiptParty | None) -> bool:
    """Pagador e recebedor são a mesma pessoa, mesmo sem saber quem é o usuário."""
    if payer is None or payee is None or not payer.name or not payee.name:
        return False
    payer_tokens, payee_tokens = _name_tokens(payer.name), _name_tokens(payee.name)
    if len(payer_tokens) < 2 or payer_tokens != payee_tokens:
        return False
    if payer.document_masked and payee.document_masked:
        return _document_pattern(payer.document_masked) == _document_pattern(
            payee.document_masked
        )
    return True


# ── Decisão ─────────────────────────────────────────────────────────────────


#: Como no texto (intent_classifier): juros, tarifa e rendimento de um
#: empréstimo ou investimento são receita ou despesa, não movimentação.
_NOT_MOVEMENT = ("juros", "tarifa", "rendimento", "rendeu")


def _mentions_movement(caption: str) -> bool:
    text = caption.lower()
    return any(keyword in text for keyword in MOVEMENT_KEYWORDS) and not any(
        word in text for word in _NOT_MOVEMENT
    )


def _decide(
    reading: ReceiptReading,
    caption: str | None,
    payer_user: bool | None,
    payee_user: bool | None,
) -> str:
    def spent() -> str:
        return SETTLE_BILL if reading.operation in _BILLS else EXPENSE

    if caption and _mentions_movement(caption):
        return OWN_TRANSFER
    if reading.operation == ReceiptOperation.card_invoice:
        return PAY_INVOICE
    if (payer_user and payee_user) or _same_party(reading.payer, reading.payee):
        return OWN_TRANSFER
    if reading.operation in _OWN_MOVEMENTS:
        return OWN_TRANSFER

    # O documento ou o nome do usuário num dos lados é prova: vale mais que a
    # legenda, que pode descrever o lançamento ("pagamento do cliente Ana").
    if payee_user:
        return INCOME
    if payer_user:
        return spent()

    # Sem prova, vale a legenda, se disser o sentido com todas as letras.
    caption_type = parse_direction(caption) if caption else None
    if caption_type == TransactionTypeEnum.income:
        return INCOME
    if caption_type == TransactionTypeEnum.expense:
        return spent()

    if payer_user is False and payee_user is False:
        # O usuário não aparece em nenhum dos lados: chutar seria pior que perguntar.
        return ASK_DIRECTION

    if reading.direction_label == ReceiptDirection.received:
        return INCOME
    if reading.direction_label == ReceiptDirection.sent:
        return spent()
    if reading.operation in _BILLS:
        return SETTLE_BILL
    if reading.operation in _PURCHASES:
        return EXPENSE
    return ASK_DIRECTION


def _display_name(name: str | None) -> str | None:
    """``"JOAO DA SILVA"`` → ``"Joao da Silva"``; texto já misto fica como está."""
    if not name or not name.strip():
        return None
    name = " ".join(name.split())
    if name != name.upper():
        return name
    def word(i: int, w: str) -> str:
        if "." in w or "/" in w or w.lower() in _UPPER_WORDS:
            return w  # "S.A.", "S/A", "LTDA", "ME" continuam em maiúsculas
        lower = w.lower()
        return lower if i > 0 and lower in _LOWER_WORDS else lower[:1].upper() + lower[1:]

    return " ".join(word(i, w) for i, w in enumerate(name.split(" ")))


def _counterpart(reading: ReceiptReading, outcome: str) -> str | None:
    """Com quem foi: o recebedor numa saída, o pagador numa entrada."""
    party = reading.payer if outcome == INCOME else reading.payee
    name = (party.name if party else None) or reading.merchant or reading.operation_label
    return _display_name(name)


def _category_for(
    name: str | None, tx_type: TransactionTypeEnum | None, context: dict | None
) -> str | None:
    """A categoria lida só vale se for do grupo do tipo decidido aqui."""
    if not name or tx_type is None or not context:
        return name
    key = "income_categories" if tx_type == TransactionTypeEnum.income else "expense_categories"
    if key not in context:
        return name
    return name if name in (context.get(key) or []) else None


def to_intent(
    reading: ReceiptReading,
    identity: Identity | None = None,
    caption: str | None = None,
    context: dict | None = None,
) -> Interpretation:
    """Transforma a leitura num ``FinancialIntent``, com as regras do módulo."""
    if not reading.is_receipt or reading.amount is None or reading.amount <= 0:
        return Interpretation(outcome=NOT_RECEIPT)

    identity = identity or Identity()
    payer_user = party_is_user(reading.payer, identity)
    payee_user = party_is_user(reading.payee, identity)
    outcome = _decide(reading, caption, payer_user, payee_user)

    date = reading.date
    if reading.status == ReceiptStatus.scheduled and reading.scheduled_date:
        date = reading.scheduled_date

    result = Interpretation(outcome=outcome, payer_is_user=payer_user, payee_is_user=payee_user)
    confidence = max(min(reading.legibility, 1.0), 0.0)

    if outcome == OWN_TRANSFER:
        result.intent = FinancialIntent(
            intent=IntentType.unsupported_movement,
            amount=reading.amount,
            transaction_date=date,
            confidence=confidence,
        )
        result.response_prefix = (
            MOVEMENT_CAPTION_PREFIX
            if caption and _mentions_movement(caption)
            else OWN_TRANSFER_PREFIX
        )
        return result

    if outcome == PAY_INVOICE:
        result.intent = FinancialIntent(
            intent=IntentType.pay_invoice,
            transaction_type=TransactionTypeEnum.expense,
            amount=reading.amount,
            card_name=reading.card_name,
            account_name=reading.account_name,
            transaction_date=date,
            confidence=confidence,
        )
        return result

    tx_type = {
        INCOME: TransactionTypeEnum.income,
        EXPENSE: TransactionTypeEnum.expense,
        SETTLE_BILL: TransactionTypeEnum.expense,
    }.get(outcome)
    intent = FinancialIntent(
        intent=IntentType.settle_bill if outcome == SETTLE_BILL else IntentType.create_transaction,
        transaction_type=tx_type,
        amount=reading.amount,
        description=_counterpart(reading, outcome),
        category_name=_category_for(reading.category_name, tx_type, context),
        account_name=reading.account_name,
        transaction_date=date,
        confidence=confidence,
    )
    if (
        reading.operation == ReceiptOperation.card_purchase
        and reading.installments
        and reading.installments > 1
        and tx_type == TransactionTypeEnum.expense
    ):
        intent.recurrence_type = RecurrenceTypeEnum.parcelado
        intent.installments = reading.installments
    result.intent = intent
    return result


# ── Referência do comprovante (Fase 3) ──────────────────────────────────────

#: ID lido curto demais não identifica nada (ex.: "123").
_MIN_TRANSACTION_ID = 8


def receipt_ref(reading: ReceiptReading) -> str | None:
    """Identifica o comprovante, para perceber quando ele chega de novo.

    O ID da transação (E2E do Pix, autenticação, NSU) quando legível; senão,
    uma impressão de valor, data e recebedor. Sem valor e data, ``None``.
    """
    if reading.transaction_id:
        normalized = "".join(c for c in reading.transaction_id.upper() if c.isalnum())
        if len(normalized) >= _MIN_TRANSACTION_ID:
            return f"id:{normalized[:100]}"
    if reading.amount is None or not (reading.date or reading.scheduled_date):
        return None
    payee = reading.payee
    who = ""
    if payee is not None:
        who = _document_pattern(payee.document_masked or "") or " ".join(
            _name_tokens(payee.name or "")
        )
    who = who or " ".join(_name_tokens(reading.merchant or ""))
    basis = f"{reading.amount:.2f}|{reading.date or reading.scheduled_date}|{who}"
    return "h:" + hashlib.sha256(basis.encode("utf-8")).hexdigest()[:32]


# ── Texto da confirmação (Fase 3) ───────────────────────────────────────────

_OPERATION_TEXT = {
    ReceiptOperation.pix: "um Pix",
    ReceiptOperation.ted_doc: "uma transferência",
    ReceiptOperation.internal_transfer: "uma transferência",
    ReceiptOperation.boleto: "um pagamento de boleto",
    ReceiptOperation.utility_bill: "um pagamento de conta",
    ReceiptOperation.card_purchase: "uma compra no cartão",
    ReceiptOperation.store_receipt: "uma compra",
}


def _br_date(iso: str | None) -> str | None:
    try:
        return _date.fromisoformat((iso or "")[:10]).strftime("%d/%m/%Y")
    except ValueError:
        return None


def confirmation_text(reading: ReceiptReading, result: Interpretation) -> str | None:
    """O que foi lido, com quem e em que sentido, antes do "Confirma?".

    Só para lançamento novo (despesa, receita ou sentido a perguntar). Baixa e
    fatura têm a pergunta do ``action_processor``; transferência própria não
    pergunta nada.
    """
    intent = result.intent
    if intent is None or intent.amount is None:
        return None
    if intent.intent != IntentType.create_transaction and result.outcome != SETTLE_BILL:
        return None

    what = _OPERATION_TEXT.get(reading.operation, "um comprovante")
    amount = format_brl(intent.amount)
    when = _br_date(intent.transaction_date)
    scheduled = reading.status == ReceiptStatus.scheduled

    if result.outcome == ASK_DIRECTION:
        names = [
            _display_name(p.name)
            for p in (reading.payer, reading.payee)
            if p is not None and p.name
        ]
        between = f" entre *{names[0]}* e *{names[1]}*" if len(names) == 2 else ""
        on = f" em {when}" if when else ""
        return (
            f"Li {what} de {amount}{on}{between}, mas não sei se o dinheiro saiu ou "
            "entrou na sua conta. Foi uma *despesa* ou uma *receita*?"
        )

    income = intent.transaction_type == TransactionTypeEnum.income
    preposition = "de" if income else ("em" if reading.operation in _PURCHASES else "para")
    who = f" {preposition} *{intent.description}*" if intent.description else ""
    kind = "receita" if income else "despesa"
    details = f"{kind} de {amount}"
    if scheduled and when:
        details += f", agendamento para {when}, que fica em aberto até lá"
    elif when:
        details += f" em {when}"
    if intent.category_name:
        details += f", categoria {intent.category_name}"
    return f"Li {what}{who}: {details}. Confirma o lançamento? (sim/não)"
