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


# ── Fase 3: confirmação clara e comprovante repetido ────────────────────────


class _FakeHistory:
    def __init__(self, launched=None):
        self.launched = launched
        self.asked: list[tuple[str, str]] = []

    async def find_launched(self, user_id, ref):
        self.asked.append((user_id, ref))
        return self.launched


def _pix_enviado(**kwargs):
    base = {
        "is_receipt": True,
        "operation": "pix",
        "amount": 150.0,
        "date": "2026-11-28",
        "payer": ReceiptParty(name="MARIA EXEMPLO"),
        "payee": ReceiptParty(name="JOAO TESTE"),
        "transaction_id": "E0000000020261128TESTE",
    }
    base.update(kwargs)
    return ReceiptReading(**base)


async def test_confirmacao_mostra_o_que_foi_lido_e_leva_a_referencia(classifier, monkeypatch):
    history = _FakeHistory()
    monkeypatch.setattr(mr, "receipt_history", history)
    classifier.reading = _pix_enviado()

    result = await mr.media_resolver.interpret_image(
        b"img", "image/jpeg", None, {}, Identity(names=("Maria Exemplo",)), "u1"
    )

    assert result.confirm_question.startswith("Li um Pix para *Joao Teste*: despesa de R$ 150,00")
    assert result.receipt_ref == "id:E0000000020261128TESTE"
    assert history.asked == [("u1", "id:E0000000020261128TESTE")]


async def test_comprovante_ja_lancado_avisa_antes_da_pergunta(classifier, monkeypatch):
    history = _FakeHistory(
        {"launchedAt": "2026-11-28T15:00:00Z", "description": "Joao Teste", "amount": 150.0}
    )
    monkeypatch.setattr(mr, "receipt_history", history)
    classifier.reading = _pix_enviado()

    result = await mr.media_resolver.interpret_image(
        b"img", "image/jpeg", None, {}, Identity(names=("Maria Exemplo",)), "u1"
    )

    assert result.confirm_question.startswith(
        "⚠️ Esse comprovante já foi lançado em 28/11/2026 (Joao Teste, R$ 150,00)."
    )
    assert result.confirm_question.endswith("Confirma o lançamento? (sim/não)")


async def test_sem_usuario_ou_sem_lancamento_nao_consulta(classifier, monkeypatch):
    history = _FakeHistory()
    monkeypatch.setattr(mr, "receipt_history", history)
    me = ReceiptParty(name="MARIA EXEMPLO")

    classifier.reading = _pix_enviado()
    await mr.media_resolver.interpret_image(b"img", "image/jpeg", None, {})  # sem user_id
    classifier.reading = _pix_enviado(payer=me, payee=me)  # transferência própria
    await mr.media_resolver.interpret_image(b"img", "image/jpeg", None, {}, None, "u1")

    assert history.asked == []


def test_aviso_de_repetido_sem_dados_do_lancamento():
    from src.services.receipt_history import duplicate_notice

    assert duplicate_notice({}) == (
        "⚠️ Esse comprovante já foi lançado. "
        "Se for outro pagamento igual, responda *sim*; se não, *não*.\n"
    )


class _Response:
    def __init__(self, status_code, body=None):
        self.status_code = status_code
        self._body = body

    def json(self):
        return self._body


@pytest.mark.parametrize(
    ("response", "expected"),
    [
        (_Response(200, {"transactionId": "t1"}), {"transactionId": "t1"}),
        (_Response(404), None),
        (_Response(500), None),
        (RuntimeError("rede"), None),  # sem aviso, o lançamento segue
    ],
)
async def test_consulta_de_repetido(monkeypatch, response, expected):
    import src.services.receipt_history as rh

    paths: list[str] = []

    async def fake_get(path):
        paths.append(path)
        if isinstance(response, Exception):
            raise response
        return response

    monkeypatch.setattr(rh.api_client, "get", fake_get)
    assert await rh.receipt_history.find_launched("u1", "h:abc/def") == expected
    assert paths == ["/internal/users/u1/receipts/h%3Aabc%2Fdef"]


def test_aviso_de_repetido_usa_o_dia_de_brasilia():
    """Revisão: lançado às 22h30 de 12/11 (01h30Z do dia 13) aparecia como 13/11."""
    from src.services.receipt_history import duplicate_notice

    notice = duplicate_notice({"launchedAt": "2026-11-13T01:30:00.000Z"})
    assert "já foi lançado em 12/11/2026." in notice
