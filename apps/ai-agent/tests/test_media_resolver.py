"""Comprovante no ``media_resolver``: leitura estruturada e rollback (plano 021)."""

from __future__ import annotations

import pytest

import src.services.media_resolver as mr
from src.config import settings
from src.schemas.financial_intent import FinancialIntent, IntentType, TransactionTypeEnum
from src.schemas.receipt_reading import ReceiptDirection, ReceiptParty, ReceiptReading
from src.services.receipt_interpreter import OWN_TRANSFER_PREFIX, Identity


class _FakeClassifier:
    def __init__(self, reading=None, legacy_intent=None):
        self.reading = reading
        self.legacy_intent = legacy_intent
        self.calls: list[str] = []

    async def read_receipt(self, content, mime, caption, context):
        self.calls.append("read_receipt")
        return self.reading

    async def classify_image(self, content, mime, caption, context):
        self.calls.append("classify_image")
        return self.legacy_intent


@pytest.fixture
def classifier(monkeypatch):
    fake = _FakeClassifier()
    monkeypatch.setattr(mr, "intent_classifier", fake)
    monkeypatch.setattr(settings, "receipt_reader", "structured")
    return fake


async def _interpret(identity=None, caption=None):
    return await mr.media_resolver.interpret_image(b"img", "image/jpeg", caption, {}, identity)


async def test_leitura_vira_lancamento_com_confirmacao(classifier):
    classifier.reading = ReceiptReading(
        is_receipt=True,
        amount=150.0,
        date="2026-11-28",
        payer=ReceiptParty(name="MARIA EXEMPLO"),
        payee=ReceiptParty(name="JOAO TESTE"),
    )
    result = await _interpret(Identity(names=("Maria Exemplo",)))

    assert result.fallback_message is None
    assert result.intent.transaction_type == TransactionTypeEnum.expense
    assert "Confirma o lançamento?" in result.confirm_question
    assert result.log_content == "[comprovante]"
    # A leitura bruta segue para auditoria; a identidade não está nela.
    assert result.receipt["payee"]["name"] == "JOAO TESTE"
    assert classifier.calls == ["read_receipt"]


async def test_transferencia_propria_explica_antes_da_resposta(classifier):
    me = ReceiptParty(name="MARIA EXEMPLO")
    classifier.reading = ReceiptReading(is_receipt=True, amount=50.0, payer=me, payee=me)
    result = await _interpret()

    assert result.intent.intent == IntentType.unsupported_movement
    assert result.response_prefix == OWN_TRANSFER_PREFIX


@pytest.mark.parametrize(
    "reading",
    [
        None,  # sem visão ou falha da OpenAI
        ReceiptReading(is_receipt=False),
        ReceiptReading(is_receipt=True, amount=None, direction_label=ReceiptDirection.sent),
    ],
)
async def test_sem_leitura_util_pede_outra_foto(classifier, reading):
    classifier.reading = reading
    result = await _interpret()
    assert result.fallback_message == mr.IMAGE_FALLBACK
    assert result.intent is None


async def test_rollback_usa_a_leitura_antiga(classifier, monkeypatch):
    monkeypatch.setattr(settings, "receipt_reader", "legacy")
    classifier.legacy_intent = FinancialIntent(
        intent=IntentType.create_transaction,
        transaction_type=TransactionTypeEnum.expense,
        amount=80.0,
    )
    result = await _interpret()

    assert classifier.calls == ["classify_image"]
    assert result.intent.amount == 80.0
    assert result.receipt is None


def test_ajuda_so_cita_foto_com_a_flag_ligada():
    from src.services.message_processor import build_help_message

    ligada = build_help_message({"whatsapp_receipts": True})
    desligada = build_help_message({})

    assert "foto de comprovante" in ligada
    assert "foto de comprovante" not in desligada
    assert "*áudio*" in desligada  # o áudio não depende da flag


def test_midia_nao_suportada_nao_promete_foto():
    assert "foto" not in mr.UNSUPPORTED_MEDIA_MESSAGE


def test_boas_vindas_so_cita_foto_com_a_flag_ligada():
    from src.services.welcome_service import build_welcome_message

    assert "comprovante" in build_welcome_message("Maria", receipts=True)
    sem_foto = build_welcome_message("Maria")
    assert "comprovante" not in sem_foto
    assert "áudio" in sem_foto
