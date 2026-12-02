"""Consumer dos eventos da conta do WhatsApp (painel de operações).

Mesma garantia do catálogo de falhas: **grava antes de ackar**. Com a API fora,
o handler levanta e a política do broker reagenda — a decisão do nome de
exibição não pode sumir porque a API estava reiniciando.
"""

from __future__ import annotations

import httpx
import pytest

from src.consumers import AccountEventMessageConsumer
from src.messaging.base import BrokerMessage, PermanentError, TransientError
from src.messaging.contracts import WhatsappAccountEventV1
from src.services.account_event_catalog import PATH, AccountEventCatalog


def _evento(**overrides) -> WhatsappAccountEventV1:
    dados = {
        "field": "phone_number_name_update",
        "waba_id": "waba-1",
        "value": {"decision": "REJECTED", "rejection_reason": "NAME_NOT_CONSISTENT"},
        "correlation_id": "corr-1",
    }
    dados.update(overrides)
    return WhatsappAccountEventV1(**dados)


def _mensagem(evento: WhatsappAccountEventV1) -> BrokerMessage:
    return BrokerMessage(body=evento.to_json().encode(), routing_key="account_events")


class FakeCatalogo:
    def __init__(self, resposta: dict | None) -> None:
        self.resposta = resposta
        self.gravados: list[WhatsappAccountEventV1] = []

    async def record(self, event):
        self.gravados.append(event)
        return self.resposta


async def test_grava_o_evento_e_acka():
    catalogo = FakeCatalogo({"id": "e1", "duplicate": False})
    evento = _evento()

    await AccountEventMessageConsumer(catalogo).handle(_mensagem(evento))

    [gravado] = catalogo.gravados
    assert gravado.event_id == evento.event_id
    assert gravado.value["rejection_reason"] == "NAME_NOT_CONSISTENT"


async def test_duplicado_acka_sem_erro():
    catalogo = FakeCatalogo({"id": "e1", "duplicate": True})

    await AccountEventMessageConsumer(catalogo).handle(_mensagem(_evento()))

    assert len(catalogo.gravados) == 1


async def test_api_fora_levanta_transitorio_para_reagendar():
    catalogo = FakeCatalogo(None)

    with pytest.raises(TransientError):
        await AccountEventMessageConsumer(catalogo).handle(_mensagem(_evento()))


async def test_contrato_invalido_e_permanente():
    catalogo = FakeCatalogo({"id": "e1", "duplicate": False})
    mensagem = BrokerMessage(body=b'{"schemaVersion": 1, "field": ""}', routing_key="x")

    with pytest.raises(PermanentError):
        await AccountEventMessageConsumer(catalogo).handle(mensagem)
    assert catalogo.gravados == []


class FakeApi:
    def __init__(self, resposta: httpx.Response | Exception) -> None:
        self.resposta = resposta
        self.chamadas: list[tuple[str, dict]] = []

    async def post(self, path, json):
        self.chamadas.append((path, json))
        if isinstance(self.resposta, Exception):
            raise self.resposta
        return self.resposta


@pytest.fixture
def fake_api(monkeypatch):
    import src.services.account_event_catalog as module

    def usar(resposta):
        api = FakeApi(resposta)
        monkeypatch.setattr(module, "api_client", api)
        return api

    return usar


async def test_catalogo_envia_o_contrato_do_endpoint(fake_api):
    api = fake_api(httpx.Response(201, json={"id": "e1", "duplicate": False}))
    evento = _evento()

    resultado = await AccountEventCatalog().record(evento)

    assert resultado == {"id": "e1", "duplicate": False}
    [(path, corpo)] = api.chamadas
    assert path == PATH
    assert corpo["eventId"] == evento.event_id
    assert corpo["field"] == "phone_number_name_update"
    assert corpo["wabaId"] == "waba-1"
    assert corpo["value"] == evento.value
    assert corpo["correlationId"] == "corr-1"
    assert corpo["receivedAt"] == evento.received_at.isoformat()


async def test_catalogo_sem_waba_nao_envia_o_campo(fake_api):
    api = fake_api(httpx.Response(201, json={"id": "e1", "duplicate": False}))

    await AccountEventCatalog().record(_evento(waba_id=None))

    assert "wabaId" not in api.chamadas[0][1]


@pytest.mark.parametrize(
    "resposta",
    [httpx.Response(500, text="erro"), httpx.Response(400, text="invalido"), ConnectionError()],
)
async def test_catalogo_devolve_none_quando_nao_confirmado(fake_api, resposta):
    fake_api(resposta)

    assert await AccountEventCatalog().record(_evento()) is None
