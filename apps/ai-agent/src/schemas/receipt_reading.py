"""O que o modelo de visão leu num comprovante, **sem interpretar** (plano 021).

O modelo só transcreve: quem pagou, quem recebeu, valor, data, status. Quem
decide se isso é despesa, receita, transferência entre contas do usuário, baixa
de conta ou pagamento de fatura é ``services/receipt_interpreter.py``, que
compara pagador e recebedor com a identidade do usuário — dado que nunca vai
para o modelo.
"""

from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field


class ReceiptOperation(str, Enum):
    pix = "pix"
    ted_doc = "ted_doc"  # TED ou DOC
    internal_transfer = "internal_transfer"  # transferência entre contas do mesmo banco
    boleto = "boleto"
    utility_bill = "utility_bill"  # convênio: luz, água, telefone, tributo
    card_invoice = "card_invoice"  # pagamento de fatura de cartão
    card_purchase = "card_purchase"  # via de maquininha, débito ou crédito
    store_receipt = "store_receipt"  # cupom ou nota fiscal de loja
    deposit = "deposit"
    withdrawal = "withdrawal"  # saque
    other = "other"


class ReceiptDirection(str, Enum):
    sent = "sent"
    received = "received"
    unknown = "unknown"


class ReceiptStatus(str, Enum):
    completed = "completed"
    scheduled = "scheduled"
    unknown = "unknown"


class ReceiptParty(BaseModel):
    name: str | None = Field(default=None, description="nome como aparece")
    document_masked: str | None = Field(
        default=None, description="CPF ou CNPJ como aparece, com os asteriscos"
    )
    institution: str | None = Field(default=None, description="banco ou instituição")


class ReceiptReading(BaseModel):
    is_receipt: bool = Field(description="é um comprovante financeiro legível")
    operation: ReceiptOperation = ReceiptOperation.other
    operation_label: str | None = Field(
        default=None, description='título como aparece, ex.: "Comprovante de Pix enviado"'
    )
    direction_label: ReceiptDirection = Field(
        default=ReceiptDirection.unknown,
        description='"sent"/"received" só se o comprovante disser ("enviado", "você recebeu")',
    )
    status: ReceiptStatus = ReceiptStatus.unknown
    amount: float | None = Field(default=None, description="valor total, ponto decimal")
    date: str | None = Field(default=None, description="data da operação (YYYY-MM-DD)")
    scheduled_date: str | None = Field(
        default=None, description="data agendada, se for agendamento (YYYY-MM-DD)"
    )
    due_date: str | None = Field(default=None, description="vencimento do boleto (YYYY-MM-DD)")
    payer: ReceiptParty | None = None
    payee: ReceiptParty | None = None
    merchant: str | None = Field(default=None, description="estabelecimento (cupom, maquininha)")
    card_last_digits: str | None = None
    installments: int | None = None
    transaction_id: str | None = Field(
        default=None, description="ID/E2E do Pix, autenticação ou NSU, como aparece"
    )
    category_name: str | None = Field(
        default=None, description="categoria do usuário, nome exato da lista"
    )
    account_name: str | None = Field(
        default=None, description="conta ou cartão do usuário usado, nome exato da lista"
    )
    card_name: str | None = Field(
        default=None, description="na fatura: o cartão do usuário cuja fatura foi paga"
    )
    legibility: float = Field(default=0.0, ge=0.0, le=1.0)
