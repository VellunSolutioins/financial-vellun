"""Testes do placar de ``scripts/eval_receipts.py`` (sem chamar a OpenAI)."""

from __future__ import annotations

import asyncio
import importlib.util
import json
from pathlib import Path

import pytest

from src.schemas.financial_intent import FinancialIntent, IntentType, TransactionTypeEnum

_SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "eval_receipts.py"
_spec = importlib.util.spec_from_file_location("eval_receipts", _SCRIPT)
assert _spec is not None and _spec.loader is not None
er = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(er)


def _intent(**kwargs) -> FinancialIntent:
    return FinancialIntent(**kwargs)


# ── outcome_of_intent ───────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("intent", "expected"),
    [
        (None, "not_receipt"),
        (_intent(intent=IntentType.create_transaction), "not_receipt"),
        (_intent(intent=IntentType.create_transaction, amount=0), "not_receipt"),
        (
            _intent(
                intent=IntentType.create_transaction,
                amount=10,
                transaction_type=TransactionTypeEnum.expense,
            ),
            "expense",
        ),
        (
            # Com valor, o fluxo atual trata "unknown" como lançamento.
            _intent(intent=IntentType.unknown, amount=10, transaction_type=TransactionTypeEnum.income),
            "income",
        ),
        (_intent(intent=IntentType.create_transaction, amount=10), "ask_direction"),
        (_intent(intent=IntentType.pay_invoice, amount=10), "pay_invoice"),
        (_intent(intent=IntentType.settle_bill, amount=10), "settle_bill"),
        (_intent(intent=IntentType.unsupported_movement, amount=10), "own_transfer"),
        (_intent(intent=IntentType.query_summary, amount=10), "other"),
    ],
)
def test_outcome_of_intent(intent, expected):
    assert er.outcome_of_intent(intent) == expected


# ── score ───────────────────────────────────────────────────────────────────


def test_score_acerto_completo():
    expected = {"outcome": "expense", "amount": 150.0, "date": "2026-11-28"}
    result = er.score(expected, "expense", 150.0, "2026-11-28")
    assert result == {
        "outcome_ok": True,
        "inverted": False,
        "false_launch": False,
        "amount_ok": True,
        "date_ok": True,
        "status_ok": None,
        "operation_ok": None,
    }


def test_score_status_e_operacao_so_na_leitura_estruturada():
    expected = {
        "outcome": "expense",
        "amount": None,
        "date": None,
        "status": "scheduled",
        "operation": "pix",
    }
    reading = {"status": "completed", "operation": "pix"}
    structured = er.score(expected, "expense", 1.0, None, reading, structured=True)
    assert structured["status_ok"] is False
    assert structured["operation_ok"] is True
    # Sem leitura (falha da API), conta como erro.
    assert er.score(expected, "not_receipt", None, None, None, structured=True)["status_ok"] is False
    # Na leitura antiga não há o que medir.
    assert er.score(expected, "expense", 1.0, None)["status_ok"] is None


def test_load_identity_aceita_documento_unico_ou_lista(tmp_path: Path):
    assert er.load_identity(tmp_path) == {"names": [], "documents": []}
    (tmp_path / "identity.json").write_text(
        json.dumps({"names": ["Maria"], "document": "1", "documents": ["2"]}), "utf-8"
    )
    assert er.load_identity(tmp_path) == {"names": ["Maria"], "documents": ["2", "1"]}


def test_score_sentido_invertido():
    expected = {"outcome": "income", "amount": 2000.0, "date": None}
    result = er.score(expected, "expense", 2000.0, "2026-11-28")
    assert result["inverted"] is True
    assert result["outcome_ok"] is False
    assert result["amount_ok"] is True
    assert result["date_ok"] is None  # sem data esperada, não conta


@pytest.mark.parametrize("want", ["not_receipt", "own_transfer"])
def test_score_lancamento_indevido(want):
    result = er.score({"outcome": want, "amount": 50.0, "date": None}, "expense", 50.0, None)
    assert result["false_launch"] is True


def test_score_nao_comprovante_ignora_valor_e_data():
    result = er.score({"outcome": "not_receipt", "amount": 1.0, "date": "2026-01-01"}, "not_receipt", None, None)
    assert result["outcome_ok"] is True
    assert result["amount_ok"] is None
    assert result["date_ok"] is None


def test_score_perguntar_sentido_nao_e_invertido():
    result = er.score({"outcome": "ask_direction", "amount": None, "date": None}, "expense", 1.0, None)
    assert result["outcome_ok"] is False
    assert result["inverted"] is False
    assert result["false_launch"] is False


# ── parse_amount ────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("1.500,00", 1500.0),
        ("R$ 47,50", 47.5),
        ("47.5", 47.5),
        (150, 150.0),
        (None, None),
        ("", None),
    ],
)
def test_parse_amount(value, expected):
    assert er.parse_amount(value) == expected


# ── coleção ─────────────────────────────────────────────────────────────────


def test_init_cria_modelos_sem_sobrescrever(tmp_path: Path):
    (tmp_path / "nubank-pix-1.jpg").write_bytes(b"x")
    (tmp_path / "itau-boleto.png").write_bytes(b"x")
    (tmp_path / "leia-me.txt").write_text("não é imagem")

    created = er.init_collection(tmp_path)
    assert set(created) == {"context.json", "identity.json", "nubank-pix-1.json", "itau-boleto.json"}
    label = json.loads((tmp_path / "nubank-pix-1.json").read_text("utf-8"))
    assert label["bank"] == "nubank"
    assert label["expected"]["outcome"] is None

    (tmp_path / "nubank-pix-1.json").write_text('{"editado": true}', "utf-8")
    assert er.init_collection(tmp_path) == []
    assert json.loads((tmp_path / "nubank-pix-1.json").read_text("utf-8")) == {"editado": True}


def _label(folder: Path, name: str, outcome, group="pix_enviado", amount="10,00"):
    (folder / f"{name}.jpg").write_bytes(b"x")
    (folder / f"{name}.json").write_text(
        json.dumps(
            {
                "bank": name.split("-")[0],
                "group": group,
                "expected": {"outcome": outcome, "amount": amount, "date": None},
            }
        ),
        "utf-8",
    )


def test_load_items_pula_sem_rotulo_e_invalidos(tmp_path: Path):
    _label(tmp_path, "nubank-1", "expense")
    _label(tmp_path, "itau-1", None)
    _label(tmp_path, "bb-1", "despesa")
    (tmp_path / "caixa-1.jpg").write_bytes(b"x")

    items, warnings = er.load_items(tmp_path)
    assert [i["name"] for i in items] == ["nubank-1"]
    assert items[0]["expected"]["amount"] == 10.0
    assert items[0]["mime"] == "image/jpeg"
    assert len(warnings) == 3


def test_load_items_filtra_por_nome_e_grupo(tmp_path: Path):
    _label(tmp_path, "nubank-1", "expense", group="pix_enviado")
    _label(tmp_path, "nubank-2", "income", group="pix_recebido")
    _label(tmp_path, "itau-1", "expense", group="pix_enviado")

    items, _ = er.load_items(tmp_path, only="nubank-*")
    assert [i["name"] for i in items] == ["nubank-1", "nubank-2"]
    items, _ = er.load_items(tmp_path, group="pix_enviado")
    assert [i["name"] for i in items] == ["itau-1", "nubank-1"]


# ── summarize ───────────────────────────────────────────────────────────────


def _result(name, group, bank, outcome_ok, amount_ok=True, inverted=False, tokens=1000):
    return {
        "name": name,
        "group": group,
        "bank": bank,
        "expected": {"outcome": "income", "amount": 10.0, "date": None},
        "got": {"outcome": "expense", "amount": 10.0, "date": None},
        "outcome_ok": outcome_ok,
        "amount_ok": amount_ok,
        "date_ok": None,
        "inverted": inverted,
        "false_launch": False,
        "latency_ms": 100.0,
        "prompt_tokens": tokens,
        "completion_tokens": 100,
        "error": None,
    }


def test_summarize_agrupa_e_calcula_custo():
    results = [
        _result("a", "pix_enviado", "nubank", True),
        _result("b", "pix_recebido", "nubank", False, inverted=True),
        _result("c", "pix_enviado", "itau", True, amount_ok=False),
    ]
    summary = er.summarize(results, prices=(1.0, 2.0))
    assert summary["overall"]["outcome"] == (2, 3)
    assert summary["overall"]["amount"] == (2, 3)
    assert summary["overall"]["date"] == (0, 0)
    assert summary["inverted"] == 1
    assert summary["by_group"]["pix_enviado"]["outcome"] == (2, 2)
    assert summary["by_bank"]["nubank"]["outcome"] == (1, 2)
    # (1000 * 1 + 100 * 2) / 1e6 por imagem
    assert summary["cost"]["per_image_usd"] == pytest.approx(0.0012)
    assert "Sentido invertido 1" in er.render(summary, results, {"model": "m", "detail": "auto"})


def test_summarize_sem_preco_nao_calcula_custo():
    assert er.summarize([_result("a", "g", "b", True)])["cost"] is None


# ── captura de uso ──────────────────────────────────────────────────────────


class _Usage:
    prompt_tokens = 1234
    completion_tokens = 56


class _Completion:
    usage = _Usage()


class _Completions:
    async def parse(self, *args, **kwargs):
        if kwargs.get("fail"):
            raise RuntimeError("boom")
        return _Completion()


class _Provider:
    def __init__(self):
        completions = _Completions()

        class _Chat:
            pass

        class _Beta:
            pass

        class _Client:
            pass

        self._client = _Client()
        self._client.beta = _Beta()
        self._client.beta.chat = _Chat()
        self._client.beta.chat.completions = completions


def test_record_usage_guarda_tokens_e_erro_por_caso():
    provider = _Provider()
    er._record_usage(provider)
    parse = provider._client.beta.chat.completions.parse

    async def caso(fail: bool) -> dict:
        call: dict = {}
        er._current_call.set(call)
        try:
            await parse(fail=fail)
        except RuntimeError:
            pass
        return call

    async def main():
        return await asyncio.gather(caso(False), caso(True))

    ok, falhou = asyncio.run(main())
    assert ok == {"prompt_tokens": 1234, "completion_tokens": 56}
    assert falhou == {"error": "RuntimeError: boom"}


def test_cliente_openai_reaproveita_completions():
    """``_record_usage`` troca o método no objeto: o SDK precisa devolver o mesmo."""
    from openai import AsyncOpenAI

    client = AsyncOpenAI(api_key="teste")
    assert client.beta.chat.completions is client.beta.chat.completions
