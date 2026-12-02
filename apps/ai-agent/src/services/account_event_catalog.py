"""Cliente do registro de eventos da conta (`POST /internal/ops/whatsapp-account-events`).

Mesmo desenho do catálogo de falhas: o agente não fala com o Postgres, e toda
persistência passa pela API principal. Devolver ``None`` significa **não
confirmado** — o consumer levanta e a mensagem volta para a fila, porque um
evento não gravado é justamente o motivo de rejeição que ninguém vai ver.
"""

from __future__ import annotations

import logging

from ..messaging.contracts import WhatsappAccountEventV1
from .api_client import api_client

logger = logging.getLogger(__name__)

PATH = "/internal/ops/whatsapp-account-events"


class AccountEventCatalog:
    async def record(self, event: WhatsappAccountEventV1) -> dict | None:
        """Grava o evento. Devolve ``{id, duplicate}`` ou ``None`` se falhou."""
        corpo = {
            "eventId": event.event_id,
            "field": event.field,
            "value": event.value,
            "receivedAt": event.received_at.isoformat(),
            "correlationId": event.correlation_id,
        }
        if event.waba_id:
            corpo["wabaId"] = event.waba_id

        try:
            resposta = await api_client.post(PATH, json=corpo)
        except Exception:  # noqa: BLE001 - a decisão de retry é do chamador
            logger.exception("Falha ao chamar o registro de eventos da conta")
            return None

        if resposta.status_code not in (200, 201):
            logger.warning(
                "Registro de eventos da conta recusou (%s): %s",
                resposta.status_code,
                resposta.text[:200],
            )
            return None
        return resposta.json()


account_event_catalog = AccountEventCatalog()
